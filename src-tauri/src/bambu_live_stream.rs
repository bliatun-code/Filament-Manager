use super::live_security::{
    bambu_client_config, handshake_failure, run_after_trusted_identity, BambuLivePollError,
};
use super::tls_identity::{
    assess_trust, identity_from_leaf_der, write_connect_after_trust, BambuTlsIdentity,
};
use super::{
    trusted_pin_from_config, CredentialKey, PrinterObserver, BAMBU_MQTT_PORT, MQTT_TIMEOUT_SECS,
};
use crate::bambu_mqtt::{build_connect_packet, build_subscribe_packet, MqttReader};
use rustls::pki_types::ServerName;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio_rustls::client::TlsStream;
use zeroize::Zeroizing;

pub(super) async fn subscribe(
    observer: &PrinterObserver,
    stop: watch::Receiver<bool>,
) -> Result<(TlsStream<TcpStream>, MqttReader, BambuTlsIdentity), BambuLivePollError> {
    // Reconnects can race a role change before the scheduler next reconciles.
    let context = observer.clone();
    let current = super::database_work(move || context.with_binding(|_| Ok(())))
        .await
        .map_err(BambuLivePollError::without_identity)?;
    if current.is_none() || super::subscription_cancelled(&stop) {
        return Err(BambuLivePollError::without_identity(
            "printer subscription binding changed",
        ));
    }
    let config = &observer.entry.config;
    let host = config
        .host
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| BambuLivePollError::without_identity("missing printer address"))?;
    let serial = config
        .printer_serial
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| BambuLivePollError::without_identity("missing printer serial"))?;
    let pin = trusted_pin_from_config(serial, config.tls_identity.as_ref())
        .map_err(BambuLivePollError::without_identity)?;
    let name = ServerName::try_from(serial.to_ascii_uppercase())
        .map_err(|_| BambuLivePollError::without_identity("invalid printer serial for TLS"))?;
    let seen = Arc::new(OnceLock::new());
    let tls = bambu_client_config(serial, pin.as_ref(), seen.clone())
        .map_err(BambuLivePollError::without_identity)?;
    let timeout = Duration::from_secs(MQTT_TIMEOUT_SECS);
    let tcp = tokio::time::timeout(timeout, connect_tcp(host))
        .await
        .map_err(|_| BambuLivePollError::without_identity("printer TCP connection timed out"))?
        .map_err(BambuLivePollError::without_identity)?;
    let connector = tokio_rustls::TlsConnector::from(Arc::new(tls));
    let mut stream = tokio::time::timeout(timeout, connector.connect(name, tcp))
        .await
        .map_err(|_| "TLS handshake timed out".to_string())
        .and_then(|result| result.map_err(|error| error.to_string()))
        .map_err(|message| handshake_failure(serial, pin.as_ref(), seen.get(), message))?;
    let peer = stream
        .get_ref()
        .1
        .peer_certificates()
        .and_then(|chain| chain.first())
        .ok_or_else(|| BambuLivePollError::without_identity("missing printer TLS certificate"))?;
    let leaf = peer.as_ref().to_vec();
    let identity = identity_from_leaf_der(&leaf).map_err(BambuLivePollError::without_identity)?;
    let trust = assess_trust(serial, pin.as_ref(), &identity)
        .map_err(BambuLivePollError::without_identity)?;
    let ((), identity) = run_after_trusted_identity(trust, || Ok(()))?;
    let failure = |message| BambuLivePollError::with_identity(message, identity.clone());

    // Obtain the immutable, profile-scoped credential only after pin verification on
    // this exact socket. A cancelled lookup cannot subsequently write CONNECT.
    let context = observer.clone();
    let expected_serial = serial.to_owned();
    let mut stream = super::database_work(move || {
        context
            .with_binding(|_| {
                if super::subscription_cancelled(&stop) {
                    return Err("printer subscription was cancelled".into());
                }
                let binding = context
                    .entry
                    .config
                    .access_code_binding_id
                    .as_deref()
                    .ok_or("missing printer access-code binding")?;
                let key = CredentialKey::bambu_access_code(&context.entry.printer_id, binding)
                    .map_err(|e| e.to_string())?;
                let secret = context
                    .credentials
                    .get(&key)
                    .map_err(|e| e.to_string())?
                    .ok_or("printer access code is missing")?;
                let packet = Zeroizing::new(build_connect_packet(
                    &format!("bfm{:016x}", rand::random::<u64>()),
                    "bblp",
                    secret.expose_utf8().map_err(|e| e.to_string())?,
                ));
                if super::subscription_cancelled(&stop) {
                    return Err("printer subscription was cancelled".into());
                }
                // Admit CONNECT to this exact TLS session while authority is locked.
                // The rustls writer buffers the bytes locally and performs no network I/O.
                write_connect_after_trust(
                    &mut stream.get_mut().1.writer(),
                    &expected_serial,
                    pin.as_ref(),
                    &leaf,
                    &packet,
                )
                .map_err(|e| e.to_string())?;
                Ok(stream)
            })?
            .ok_or_else(|| "printer subscription binding changed".to_string())
    })
    .await
    .map_err(failure)?;

    let mut reader = MqttReader::new();
    let negotiate = async {
        stream.flush().await.map_err(|e| e.to_string())?;
        let (header, ack) = reader.next(&mut stream).await?;
        if header != 0x20 || ack.as_slice() != [0, 0] {
            return Err("printer rejected MQTT connection".into());
        }
        stream
            .write_all(&build_subscribe_packet(&format!("device/{serial}/report")))
            .await
            .map_err(|e| e.to_string())?;
        stream.flush().await.map_err(|e| e.to_string())?;
        reader.await_subscription(&mut stream).await?;
        stream
            .write_all(&crate::bambu_mqtt::build_status_request(serial))
            .await
            .map_err(|e| e.to_string())?;
        stream.flush().await.map_err(|e| e.to_string())
    };
    tokio::time::timeout(timeout, negotiate)
        .await
        .map_err(|_| failure("MQTT subscription timed out".into()))?
        .map_err(failure)?;
    Ok((stream, reader, identity))
}

async fn connect_tcp(host: &str) -> Result<TcpStream, String> {
    let addresses = tokio::net::lookup_host((host, BAMBU_MQTT_PORT))
        .await
        .map_err(|error| format!("failed to resolve printer host: {error}"))?;
    let mut attempts = Vec::new();
    for address in addresses {
        match tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(address)).await {
            Ok(Ok(stream)) => return Ok(stream),
            Ok(Err(error)) => attempts.push((address, error)),
            Err(_) => attempts.push((address, std::io::ErrorKind::TimedOut.into())),
        }
    }
    Err(super::format_mqtt_connect_errors(&attempts))
}
