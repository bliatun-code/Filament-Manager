use super::{
    database_work,
    live_security::bambu_client_config,
    plate_archive::{read_checked_plate, read_plate, valid_file_name, MAX_ARCHIVE_BYTES},
    plate_lookup::PlateRequest,
    subscription_cancelled,
    tls_identity::{assess_trust, identity_from_leaf_der, BambuTlsPin, BambuTlsTrustDecision},
    trusted_pin_from_config, CredentialKey, PrinterObserver,
};
use crate::backend::bambu_print_plate::{BambuPrintPlate, MakerWorldIdentity};
use rustls::pki_types::ServerName;
use std::{
    io::Write,
    net::SocketAddr,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    sync::{watch, Semaphore},
    time::timeout,
};
use tokio_rustls::{client::TlsStream, TlsConnector};
use zeroize::Zeroizing;

type Socket = TlsStream<TcpStream>;
type Control = BufReader<Socket>;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(8);
static PLATE_READERS: Semaphore = Semaphore::const_new(2);
const FILE_NOT_FOUND: &str = "the reported print archive is not available on the printer";

pub(super) async fn fetch_print_plate(
    observer: &PrinterObserver,
    request: &PlateRequest,
    stop: watch::Receiver<bool>,
) -> Result<BambuPrintPlate, String> {
    let Download { plate, png, design } =
        download_plate(observer, request, stop, 990, false).await?;
    {
        // A cache or disk failure must never interrupt usage accounting.
        let observer = observer.clone();
        let plate = plate.clone();
        tokio::spawn(async move {
            let _ = super::plate_preview::cache_active_design(observer, plate, png, design).await;
        });
    }
    Ok(plate)
}

pub(super) async fn fetch_archive(
    observer: &PrinterObserver,
    request: &PlateRequest,
    stop: watch::Receiver<bool>,
    media_only: bool,
) -> Result<(BambuPrintPlate, Option<Vec<u8>>), String> {
    fetch_archive_at(observer, request, stop, 990, media_only).await
}

pub(super) async fn fetch_archive_at(
    observer: &PrinterObserver,
    request: &PlateRequest,
    stop: watch::Receiver<bool>,
    port: u16,
    media_only: bool,
) -> Result<(BambuPrintPlate, Option<Vec<u8>>), String> {
    let Download { plate, png, .. } =
        download_plate(observer, request, stop, port, media_only).await?;
    Ok((plate, png))
}

struct Download {
    plate: BambuPrintPlate,
    png: Option<Vec<u8>>,
    design: Option<MakerWorldIdentity>,
}

async fn download_plate(
    observer: &PrinterObserver,
    request: &PlateRequest,
    mut stop: watch::Receiver<bool>,
    port: u16,
    media_only: bool,
) -> Result<Download, String> {
    if !valid_file_name(&request.name) || request.index.is_some_and(|i| i <= 0) {
        return Err("invalid print plate selection".into());
    }
    if subscription_cancelled(&stop) {
        return Err("plate read cancelled".into());
    }
    let stopped = stop.clone();
    tokio::select! {
        biased;
        _ = stop.changed() => Err("plate read cancelled".into()),
        result = timeout(Duration::from_secs(100), async {
            let permit = PLATE_READERS.acquire().await.map_err(|_| "plate reader closed")?;
            let (file_name, bytes) = download(observer, request, stopped, port, media_only).await?;
            let PlateRequest { index: plate_index, total_layers, inferred, .. } = *request;
            let observer = observer.clone();
            // The permit remains with a bounded parse even if the observer is cancelled.
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                // The long-lived MQTT worker may predate a media preference change.
                // Config and cache failures must not change the outcome for accounting.
                let preview = media_only || observer.with_media_binding(|_, _| Ok(())).ok().flatten().is_some();
                let (plate, png) = if inferred {
                    read_checked_plate(&file_name, plate_index, total_layers, &bytes, preview, true)
                } else {
                    read_plate(&file_name, plate_index, total_layers, &bytes, preview)
                }?;
                let design = if preview && !media_only {
                    crate::makerworld_cover::identity(&bytes)
                } else {
                    None
                };
                Ok(Download { plate, png, design })
            }).await.map_err(|_| "plate parser stopped")?
        }) => result.map_err(|_| "plate read timed out".to_owned())?,
    }
}

pub(super) struct Pinned {
    tls: TlsConnector,
    name: ServerName<'static>,
    serial: String,
    pin: BambuTlsPin,
}

impl Pinned {
    pub(super) fn new(observer: &PrinterObserver) -> Result<Self, String> {
        let cfg = &observer.entry.config;
        let serial = cfg
            .printer_serial
            .as_deref()
            .ok_or("missing printer identity")?
            .trim()
            .to_ascii_uppercase();
        let pin = trusted_pin_from_config(&serial, cfg.tls_identity.as_ref())?
            .ok_or("printer TLS trust is required")?;
        let name = ServerName::try_from(serial.clone()).map_err(|_| "invalid printer identity")?;
        let config = bambu_client_config(&serial, Some(&pin), Arc::new(OnceLock::new()))?;
        Ok(Self {
            tls: TlsConnector::from(Arc::new(config)),
            name,
            serial,
            pin,
        })
    }

    pub(super) async fn wrap(&self, tcp: TcpStream) -> Result<Socket, String> {
        let stream = timeout(CONTROL_TIMEOUT, self.tls.connect(self.name.clone(), tcp))
            .await
            .map_err(|_| "printer FTPS handshake timed out")?
            .map_err(|_| "printer FTPS TLS handshake failed")?;
        let cert = stream
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|c| c.first())
            .ok_or("missing printer FTPS certificate")?;
        let identity = identity_from_leaf_der(cert.as_ref())
            .map_err(|_| "invalid printer FTPS certificate")?;
        if !matches!(
            assess_trust(&self.serial, Some(&self.pin), &identity)?,
            BambuTlsTrustDecision::Trusted { .. }
        ) {
            return Err("printer FTPS identity changed".into());
        }
        Ok(stream)
    }
}

struct Reply {
    code: u16,
    line: String,
}

async fn reply(control: &mut Control) -> Result<Reply, String> {
    timeout(CONTROL_TIMEOUT, async {
        let mut code = None;
        let mut bytes = Vec::new();
        for _ in 0..32 {
            bytes.clear();
            (&mut *control)
                .take(2049)
                .read_until(b'\n', &mut bytes)
                .await
                .map_err(|_| "FTPS reply failed")?;
            if bytes.len() > 2048 || !bytes.ends_with(b"\n") {
                return Err("invalid FTPS reply".into());
            }
            let line = std::str::from_utf8(&bytes)
                .map_err(|_| "invalid FTPS reply")?
                .trim_end_matches(['\r', '\n']);
            if let Some(expected) = code {
                if line.get(..3).and_then(|s| s.parse::<u16>().ok()) == Some(expected)
                    && bytes.get(3) == Some(&b' ')
                {
                    return Ok(Reply {
                        code: expected,
                        line: line.to_owned(),
                    });
                }
            } else {
                let first = line
                    .get(..3)
                    .and_then(|s| s.parse::<u16>().ok())
                    .filter(|v| (100..=599).contains(v))
                    .ok_or("invalid FTPS status")?;
                match bytes.get(3) {
                    Some(b' ') => {
                        return Ok(Reply {
                            code: first,
                            line: line.to_owned(),
                        })
                    }
                    Some(b'-') => code = Some(first),
                    _ => return Err("invalid FTPS reply".into()),
                }
            }
        }
        Err("FTPS reply exceeds limit".into())
    })
    .await
    .map_err(|_| "printer FTPS reply timed out")?
}

async fn command(control: &mut Control, command: &str) -> Result<Reply, String> {
    // Send one complete command line, including CRLF, in the same TLS write.
    let line = format!("{command}\r\n");
    control
        .get_mut()
        .write_all(line.as_bytes())
        .await
        .map_err(|_| "FTPS command failed")?;
    control
        .get_mut()
        .flush()
        .await
        .map_err(|_| "FTPS command failed")?;
    reply(control).await
}

fn expect(reply: Reply, codes: &[u16]) -> Result<(), String> {
    if codes.contains(&reply.code) {
        Ok(())
    } else {
        Err(format!("printer FTPS status {}", reply.code))
    }
}

async fn login(
    observer: &PrinterObserver,
    control: Control,
    stop: watch::Receiver<bool>,
    media_only: bool,
) -> Result<Control, String> {
    let observer = observer.clone();
    let mut control = database_work(move || {
        let authenticate = || {
            if subscription_cancelled(&stop) {
                return Err("plate read cancelled".into());
            }
            let binding = observer
                .entry
                .config
                .access_code_binding_id
                .as_deref()
                .ok_or("missing printer credential binding")?;
            let key = CredentialKey::bambu_access_code(&observer.entry.printer_id, binding)
                .map_err(|_| "invalid printer credential binding")?;
            let secret = observer
                .credentials
                .get(&key)
                .map_err(|_| "printer credential unavailable")?
                .ok_or("printer credential unavailable")?;
            let password = secret
                .expose_utf8()
                .map_err(|_| "invalid printer credential")?;
            if password.chars().any(char::is_control) || subscription_cancelled(&stop) {
                return Err("invalid or cancelled printer credential".into());
            }
            let pass = Zeroizing::new(format!("PASS {password}\r\n"));
            let mut control = control;
            // Admit the password on the exact pinned control stream under the authority lock.
            control
                .get_mut()
                .get_mut()
                .1
                .writer()
                .write_all(pass.as_bytes())
                .map_err(|_| "FTPS login failed")?;
            Ok(control)
        };
        (if media_only {
            observer.with_media_binding(|_, _| authenticate())
        } else {
            observer.with_binding(|_| authenticate())
        })?
        .ok_or_else(|| "printer binding changed".into())
    })
    .await?;
    control
        .get_mut()
        .flush()
        .await
        .map_err(|_| "FTPS login failed")?;
    expect(reply(&mut control).await?, &[230])?;
    Ok(control)
}

fn passive_port(line: &str, extended: bool) -> Option<u16> {
    let block = line.rsplit_once('(')?.1.split_once(')')?.0;
    if extended {
        let delimiter = block.chars().next()?;
        let parts: Vec<_> = block.split(delimiter).collect();
        if parts.len() != 5 || parts[0..3] != ["", "", ""] || !parts[4].is_empty() {
            return None;
        }
        return parts[3].parse().ok().filter(|p| *p > 0);
    }
    let parts: Vec<u8> = block
        .split(',')
        .map(|v| v.trim().parse::<u8>())
        .collect::<Result<_, _>>()
        .ok()?;
    if parts.len() != 6 {
        return None;
    }
    let port = u16::from_be_bytes([parts[4], parts[5]]);
    (port > 0).then_some(port)
}

async fn download(
    observer: &PrinterObserver,
    request: &PlateRequest,
    stop: watch::Receiver<bool>,
    port: u16,
    media_only: bool,
) -> Result<(String, Vec<u8>), String> {
    let binding = observer.clone();
    if database_work(move || {
        if media_only {
            binding.with_media_binding(|_, _| Ok(()))
        } else {
            binding.with_binding(|_| Ok(()))
        }
    })
    .await?
    .is_none()
    {
        return Err("printer binding changed".into());
    }
    let pinned = Pinned::new(observer)?;
    let host = observer
        .entry
        .config
        .host
        .as_deref()
        .ok_or("missing printer address")?;
    let tcp = timeout(CONTROL_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| "FTPS connection timed out")?
        .map_err(|_| "printer FTPS connection unavailable")?;
    let peer = tcp.peer_addr().map_err(|_| "missing FTPS peer")?;
    let mut control = BufReader::new(pinned.wrap(tcp).await?);
    expect(reply(&mut control).await?, &[220])?;
    expect(command(&mut control, "USER bblp").await?, &[331])?;
    let mut control = login(observer, control, stop, media_only).await?;
    for op in ["PBSZ 0", "PROT P", "TYPE I"] {
        expect(command(&mut control, op).await?, &[200])?;
    }
    // Try the Studio export suffix on the same pinned connection only when
    // both exact paths returned 550. Never retry on a pin or archive error.
    let alternate = request.alternate();
    let names = std::iter::once(&request.name).chain(alternate.as_ref());
    for (name, path) in
        names.flat_map(|name| [(name, format!("/cache/{name}")), (name, format!("/{name}"))])
    {
        let size_reply = command(&mut control, &format!("SIZE {path}")).await?;
        let size = match size_reply.code {
            550 => continue,
            213 => Some(
                size_reply
                    .line
                    .get(4..)
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .filter(|n| *n > 0 && *n <= MAX_ARCHIVE_BYTES)
                    .ok_or("printer archive exceeds size limit or is empty")?,
            ),
            500..=504 => None,
            _ => return Err("printer archive unavailable".into()),
        };
        let mut pasv = command(&mut control, "EPSV").await?;
        let extended = pasv.code == 229;
        if !extended {
            pasv = command(&mut control, "PASV").await?;
            if pasv.code != 227 {
                return Err("FTPS passive mode is unavailable".into());
            }
        }
        let port = passive_port(&pasv.line, extended).ok_or("invalid passive FTPS port")?;
        // Ignore a server-supplied PASV IP. Both channels must connect to the authenticated peer.
        let data = timeout(
            CONTROL_TIMEOUT,
            TcpStream::connect(SocketAddr::new(peer.ip(), port)),
        )
        .await
        .map_err(|_| "FTPS data connection timed out")?
        .map_err(|_| "FTPS data connection failed")?;
        let start = command(&mut control, &format!("RETR {path}")).await?;
        if start.code == 550 {
            continue;
        }
        expect(start, &[125, 150])?;
        let mut data = pinned.wrap(data).await?;
        let mut bytes = Vec::with_capacity(size.unwrap_or(0));
        let mut buffer = vec![0u8; 32768];
        loop {
            let n = match timeout(CONTROL_TIMEOUT, data.read(&mut buffer))
                .await
                .map_err(|_| "FTPS data timed out")?
            {
                Ok(n) => n,
                // Some printer firmwares close TCP without TLS close_notify. Accept this only
                // with an exact advertised size and a successful protected control reply below.
                Err(e)
                    if e.kind() == std::io::ErrorKind::UnexpectedEof
                        && size == Some(bytes.len()) =>
                {
                    0
                }
                Err(_) => return Err("FTPS data transfer failed".into()),
            };
            if n == 0 {
                break;
            }
            if bytes.len() + n > size.unwrap_or(MAX_ARCHIVE_BYTES) {
                return Err("printer archive exceeded declared size".into());
            }
            bytes.extend_from_slice(&buffer[..n]);
        }
        if size.is_some_and(|n| n != bytes.len()) {
            return Err("printer archive transfer was incomplete".into());
        }
        drop(data);
        expect(reply(&mut control).await?, &[226, 250])?;
        return Ok((name.clone(), bytes));
    }
    Err(FILE_NOT_FOUND.into())
}

#[cfg(test)]
#[path = "bambu_plate_ftps_tests.rs"]
pub(super) mod tests;
