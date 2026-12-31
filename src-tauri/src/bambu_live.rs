use crate::backend::filament_database::{BambuLiveIntegrationEntryRow, BambuLiveObservedStateRow};
use crate::bambu_live_authority::{with_current_bambu_live_authority, BambuLivePollAuthority};
use crate::bambu_live_observation::{
    annotate_capture_poll_metadata, default_offline_state, merge_idle_observation,
    merge_poll_payload, MQTT_TIMEOUT_SECS,
};
use crate::bambu_live_persistence::persist_observation;
pub(crate) use crate::bambu_live_poll_scheduler::{run_live_observer, wake_live_observer};
use crate::bambu_live_sync::enrich_with_match_status;

use crate::credential_store::{CredentialKey, CredentialStore};
use crate::printer_bambu_discovery_commands::{
    auto_recover_bambu_live_host, discover_bambu_live_recovery_hosts,
};

use std::collections::HashMap;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const BAMBU_MQTT_PORT: u16 = 8883;

const AUTO_RECOVERY_COOLDOWN: Duration = Duration::from_secs(5 * 60);
type RecoveryAttempts = HashMap<(BambuLivePollAuthority, String), Instant>;
static AUTO_RECOVERY_ATTEMPTS: OnceLock<Mutex<RecoveryAttempts>> = OnceLock::new();

#[path = "bambu_tls_identity.rs"]
pub(crate) mod tls_identity;

#[path = "bambu_live_security.rs"]
mod live_security;
#[cfg(test)]
pub(crate) use live_security::format_mqtt_connect_errors_for_platform;
use live_security::{format_mqtt_connect_errors, record_observed_tls_identity, BambuLivePollError};
pub(crate) use live_security::{
    probe_printer_tls_identity, probe_printer_tls_identity_with_pin, trusted_pin_from_config,
};

#[path = "bambu_camera.rs"]
pub(crate) mod camera;
#[path = "bambu_plate_archive.rs"]
pub(crate) mod plate_archive;
#[path = "bambu_plate_ftps.rs"]
mod plate_ftps;
#[path = "bambu_live_plate_lookup.rs"]
pub(crate) mod plate_lookup;
#[path = "bambu_live_plate_preview.rs"]
pub(crate) mod plate_preview;
#[path = "bambu_live_stream_reports.rs"]
mod reports;
#[path = "bambu_rtsps.rs"]
pub(crate) mod rtsps;
#[path = "bambu_live_stream.rs"]
mod stream;
#[path = "bambu_usage_recovery.rs"]
pub(crate) mod usage_recovery;
use plate_ftps::fetch_print_plate;

#[derive(Clone)]
pub(crate) struct PrinterObserver {
    pub(crate) db_path: String,
    pub(crate) credentials: CredentialStore,
    pub(crate) authority: BambuLivePollAuthority,
    pub(crate) entry: BambuLiveIntegrationEntryRow,
}

// The permit follows the blocking task even if the awaiting worker is cancelled.
static DATABASE_WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);

async fn database_work<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = DATABASE_WORKERS
        .acquire()
        .await
        .map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|e| e.to_string())?
}

fn subscription_cancelled(stop: &tokio::sync::watch::Receiver<bool>) -> bool {
    *stop.borrow() || stop.has_changed().is_err()
}

// Limit handshakes and credential work. An established printer must never
// reserve a permit while other printers are waiting for their first report.
async fn start_subscription<T>(
    slots: &tokio::sync::Semaphore,
    stop: &mut tokio::sync::watch::Receiver<bool>,
    connect: impl std::future::Future<Output = T>,
) -> Option<T> {
    if subscription_cancelled(stop) {
        return None;
    }
    tokio::select! {
        biased;
        _ = stop.changed() => None,
        result = async {
            let _permit = slots.acquire().await.ok()?;
            Some(connect.await)
        } => result,
    }
}

impl PrinterObserver {
    // Matching and usage accounting can write before the final observation CAS.
    // Check the complete printer binding under the same role/credential gate first.
    pub(super) fn with_binding<T>(
        &self,
        work: impl FnOnce(&crate::backend::filament_database::FilamentDatabase) -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        with_current_bambu_live_authority(&self.db_path, &self.authority, |db| {
            if !db
                .bambu_live_connection_is_current(&self.entry.printer_id, &self.entry.config)
                .map_err(|e| e.to_string())?
            {
                return Ok(None);
            }
            work(db).map(Some)
        })
        .map(Option::flatten)
    }

    pub(crate) async fn monitor(
        &mut self,
        mut stop: tokio::sync::watch::Receiver<bool>,
        slots: std::sync::Arc<tokio::sync::Semaphore>,
    ) {
        // Existing registrations predate the history repair. Check them once
        // per active binding, independently of printer reachability/reconnects.
        let observer = self.clone();
        let stop_check = stop.clone();
        if let Err(error) = database_work(move || {
            if subscription_cancelled(&stop_check) {
                return Ok(None);
            }
            observer.with_binding(|db| {
                db.reconcile_legacy_rfid_usage(&observer.entry.printer_id, &observer.entry.config)
                    .map_err(|e| e.to_string())
            })
        })
        .await
        {
            eprintln!("Bambu Live historical RFID link failed: {error}");
        }
        let mut retry_secs = 2;
        while !subscription_cancelled(&stop) {
            let started = Instant::now();
            let connect_stop = stop.clone();
            let Some(connection) =
                start_subscription(&slots, &mut stop, stream::subscribe(self, connect_stop)).await
            else {
                return;
            };
            let failure = match connection {
                Ok((stream, reader, identity)) => {
                    record_observed_tls_identity(&mut self.entry, &identity);
                    match reports::read_reports(
                        self,
                        stream,
                        reader,
                        &mut stop,
                        reports::PING_INTERVAL,
                    )
                    .await
                    {
                        Ok(()) => return,
                        Err(error) => BambuLivePollError::with_identity(error, identity),
                    }
                }
                Err(error) => error,
            };
            if subscription_cancelled(&stop) {
                return;
            }
            let observer = self.clone();
            let stop_check = stop.clone();
            // Discovery can include blocking OS address probes. Keep their permit
            // until the blocking work exits, including when its owner is cancelled.
            let recovery_slot = tokio::select! {
                biased;
                _ = stop.changed() => return,
                permit = slots.clone().acquire_owned() => match permit { Ok(p) => p, Err(_) => return },
            };
            let handle = tokio::task::spawn_blocking(move || {
                let _permit = recovery_slot;
                observer.record_failure(failure, &stop_check)
            });
            let result = tokio::select! {
                biased;
                _ = stop.changed() => return,
                result = handle => result,
            };
            match result {
                Ok(Ok(Some(offline))) => self.entry.config.observed_state = Some(offline),
                Ok(Ok(None)) => return,
                Ok(Err(e)) => eprintln!("Bambu live observation failed: {e}"),
                Err(e) => eprintln!("Bambu live error handler failed: {e}"),
            }
            if started.elapsed() >= Duration::from_secs(60) {
                retry_secs = 2;
            }
            tokio::select! {
                _ = stop.changed() => return,
                _ = tokio::time::sleep(Duration::from_secs(retry_secs)) => {}
            }
            retry_secs = (retry_secs * 2).min(120);
        }
    }

    fn record_failure(
        &self,
        error: BambuLivePollError,
        stop: &tokio::sync::watch::Receiver<bool>,
    ) -> Result<Option<BambuLiveObservedStateRow>, String> {
        if subscription_cancelled(stop) {
            return Ok(None);
        }
        if error.observed_identity.is_none()
            && self
                .entry
                .config
                .tls_identity
                .as_ref()
                .is_some_and(|i| i.trusted_spki_sha256.is_some())
            && self.with_binding(|_| Ok(()))?.is_some()
            && claim_auto_recovery_attempt(&self.authority, &self.entry.printer_id, Instant::now())
        {
            match auto_recover_bambu_live_host(
                &self.db_path,
                &self.authority,
                &self.entry,
                || subscription_cancelled(stop),
                discover_bambu_live_recovery_hosts,
                probe_printer_tls_identity_with_pin,
            ) {
                Ok(Some(_)) => {
                    wake_live_observer();
                    return Ok(None);
                }
                Ok(None) => {}
                Err(e) => eprintln!("Bambu live address recovery failed: {e}"),
            }
        }
        self.with_binding(|_| {
            let mut entry = self.entry.clone();
            let mut next = entry
                .config
                .observed_state
                .clone()
                .unwrap_or_else(default_offline_state);
            next.online = false;
            next.mqtt_connected = false;
            next.raw_status_note = Some(error.message.clone());
            if !subscription_cancelled(stop) {
                if let Some(i) = error.observed_identity.as_ref() {
                    record_observed_tls_identity(&mut entry, i);
                }
                persist_observation(
                    &self.db_path,
                    &entry,
                    Some(next.clone()),
                    Some(error.message),
                    error
                        .observed_identity
                        .as_ref()
                        .and(entry.config.tls_identity.as_ref()),
                    self.entry.config.observed_state.as_ref(),
                    Some(&next),
                )?;
            }
            Ok(next)
        })
    }

    fn save_report(
        &self,
        raw: BambuLiveObservedStateRow,
        stop: &tokio::sync::watch::Receiver<bool>,
    ) -> Result<Option<BambuLiveObservedStateRow>, String> {
        self.with_binding(|db| {
            if subscription_cancelled(stop) {
                return Ok(None);
            }
            let previous = self.entry.config.observed_state.as_ref();
            let next = enrich_with_match_status(db, &self.entry.printer_id, raw)
                .map_err(|e| e.to_string())?;
            persist_observation(
                &self.db_path,
                &self.entry,
                Some(next.clone()),
                None,
                self.entry.config.tls_identity.as_ref(),
                previous,
                Some(&next),
            )?;
            Ok(Some(next))
        })
        .map(Option::flatten)
    }
}

fn claim_auto_recovery_attempt(
    authority: &BambuLivePollAuthority,
    printer_id: &str,
    now: Instant,
) -> bool {
    let attempts = AUTO_RECOVERY_ATTEMPTS.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut attempts) = attempts.lock() else {
        return false;
    };
    attempts.retain(|_, last| now.saturating_duration_since(*last) < AUTO_RECOVERY_COOLDOWN);
    let key = (authority.clone(), printer_id.to_string());
    if attempts.contains_key(&key) {
        return false;
    }
    attempts.insert(key, now);
    true
}

pub(crate) fn connect_printer_mqtt_tcp(host: &str) -> Result<TcpStream, String> {
    let addresses = resolve_printer_mqtt_addresses(host)?;
    let mut attempts = Vec::new();

    for address in addresses {
        match TcpStream::connect_timeout(&address, Duration::from_secs(5)) {
            Ok(stream) => return Ok(stream),
            Err(error) => attempts.push((address, error)),
        }
    }

    Err(format_mqtt_connect_errors(&attempts))
}

fn resolve_printer_mqtt_addresses(host: &str) -> Result<Vec<SocketAddr>, String> {
    let addresses = (host, BAMBU_MQTT_PORT)
        .to_socket_addrs()
        .map_err(|error| format!("failed to resolve printer host: {error}"))?
        .collect::<Vec<_>>();

    if addresses.is_empty() {
        return Err("no printer address resolved".to_string());
    }

    Ok(addresses)
}

#[cfg(test)]
use crate::bambu_live_authority::capture_bambu_live_poll_batch;
#[cfg(test)]
use crate::bambu_live_observation::{
    is_live_print_running, merge_print_payload, merge_tray_payload, merge_tray_snapshots,
    now_iso_string,
};
#[cfg(test)]
use crate::bambu_live_persistence::log_state_changes;

#[cfg(test)]
#[path = "bambu_live_architecture_tests.rs"]
mod architecture_tests;

#[cfg(test)]
#[path = "bambu_live_tls_identity_tests.rs"]
mod tls_identity_tests;

#[cfg(test)]
#[path = "bambu_live_tests.rs"]
mod tests;
