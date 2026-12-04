use crate::backend::database_bambu_live_settings::same_poll_binding;
use crate::backend::filament_database::BambuLiveIntegrationRow;
use crate::bambu_live::PrinterObserver;
use crate::bambu_live_authority::{capture_bambu_live_poll_batch, BambuLivePollAuthority};
use crate::state::AppState;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Notify, Semaphore};

static CONFIG_CHANGED: Notify = Notify::const_new();
pub(crate) fn wake_live_observer() {
    CONFIG_CHANGED.notify_one();
}

struct RunningPrinter {
    binding: (BambuLivePollAuthority, BambuLiveIntegrationRow),
    stop: watch::Sender<bool>,
    worker: tokio::task::JoinHandle<()>,
}

pub(crate) async fn run_live_observer(state: AppState, mut shutdown: watch::Receiver<bool>) {
    let slots = Arc::new(Semaphore::new(3));
    let mut running: HashMap<String, RunningPrinter> = HashMap::new();
    while !*shutdown.borrow() {
        let load = state.clone();
        let loading = tokio::task::spawn_blocking(move || {
            capture_bambu_live_poll_batch(&load.db_path, &load.credentials)
        });
        let batch = tokio::select! {
            biased;
            _ = shutdown.changed() => break,
            batch = loading => batch,
        };
        let mut wanted = HashMap::new();
        match batch {
            Ok(Ok(Some((authority, credentials, entries)))) => {
                for entry in entries.into_iter().filter(|entry| entry.config.enabled) {
                    wanted.insert(
                        entry.printer_id.clone(),
                        PrinterObserver {
                            db_path: state.db_path.clone(),
                            credentials: credentials.clone(),
                            authority: authority.clone(),
                            entry,
                        },
                    );
                }
            }
            Ok(Ok(None)) => {}
            Ok(Err(e)) => eprintln!("Bambu live configuration unavailable: {e}"),
            Err(e) => eprintln!("Bambu live configuration task failed: {e}"),
        }
        if *shutdown.borrow() {
            break;
        }
        running.retain(|printer, active| {
            if active.worker.is_finished() {
                return false;
            }
            if wanted.get(printer).is_none_or(|observer| {
                active.binding.0 != observer.authority
                    || !same_poll_binding(&active.binding.1, &observer.entry.config)
            }) {
                let _ = active.stop.send(true);
            }
            true
        });
        for (printer, mut observer) in wanted {
            if running.contains_key(&printer) {
                continue;
            }
            let binding = (observer.authority.clone(), observer.entry.config.clone());
            let (stop, cancelled) = watch::channel(false);
            let slots = Arc::clone(&slots);
            let worker = tokio::spawn(async move {
                observer.monitor(cancelled, slots).await;
                wake_live_observer();
            });
            running.insert(
                printer,
                RunningPrinter {
                    binding,
                    stop,
                    worker,
                },
            );
        }
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = CONFIG_CHANGED.notified() => {},
            _ = tokio::time::sleep(Duration::from_secs(10)) => {},
        }
    }
    for active in running.values() {
        let _ = active.stop.send(true);
    }
    for (_, active) in running {
        let _ = active.worker.await;
    }
}
