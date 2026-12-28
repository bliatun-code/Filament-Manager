use crate::backend::database_printer_models::PrinterActiveJobRow;
use crate::backend::filament_database::PrinterOverviewRow;
use crate::companion_error::CompanionApiError;
use crate::companion_state::CompanionApiState;
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

#[derive(Clone, Default)]
pub(crate) struct ProjectStatusCache(Arc<Mutex<Option<Snapshot>>>);

struct Snapshot {
    library: String,
    generation: u64,
    updated: Instant,
    rows: Vec<StatusUpdate>,
}

#[derive(Deserialize)]
pub(crate) struct StatusUpdate {
    printer_id: String,
    plate: i64,
    name: Option<String>,
    file: Option<String>,
    status: ProjectStatus,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ProjectPhase {
    Preparing,
    Printing,
    Paused,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ProjectHold {
    CurrentPrint,
    Review,
}

#[derive(Clone, Serialize, Deserialize)]
struct ProjectStatus {
    #[serde(skip_deserializing)]
    expires_at: u64,
    phase: Option<ProjectPhase>,
    hold: Option<ProjectHold>,
    covered: u64,
    required: u64,
    next: Option<u32>,
    change_at: Option<i64>,
    #[serde(default)]
    reminder: bool,
    rolls: Vec<Roll>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Roll {
    reference: String,
    color: String,
    load: bool,
}

#[derive(Serialize)]
pub(crate) struct BrowserPrinter {
    #[serde(flatten)]
    row: PrinterOverviewRow,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<ProjectStatus>,
}

impl StatusUpdate {
    fn matches(&self, printer: &str, job: &PrinterActiveJobRow) -> bool {
        self.printer_id == printer
            && job.plate_index == Some(self.plate)
            && self.name == job.name
            && self.file == job.gcode_file
            && (self.name.is_some() || self.file.is_some())
    }
}

#[tauri::command]
pub(crate) async fn publish_project_status(
    app: tauri::AppHandle,
    attention: bool,
    state: tauri::State<'_, AppState>,
    expected_library_id: String,
    expected_target_generation: u64,
    rows: Vec<StatusUpdate>,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let _gate = crate::secure_credential_mutation::lock_secure_credential_mutation()?;
        crate::active_library_gateway::require_reviewed_local_library_under_gate(
            &state,
            &expected_library_id,
            expected_target_generation,
        )?;
        if rows.len() > 128
            || rows.iter().any(|r| {
                r.plate <= 0
                    || r.status.required == 0
                    || r.status.covered > r.status.required
                    || r.status.rolls.len() > 256
                    || r.status.rolls.iter().any(|roll| {
                        roll.reference.len() > 32
                            || roll.color.len() != 7
                            || !roll.color.starts_with('#')
                            || !roll.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
                    })
            })
        {
            return Err("Invalid project status".into());
        }
        let mut cache = state
            .companion
            .trusted_lan
            .projects
            .0
            .lock()
            .map_err(|e| e.to_string())?;
        let signal = attention
            && rows
                .iter()
                .any(|row| row.status.reminder && row.status.next.is_some());
        *cache = (!rows.is_empty()).then(|| Snapshot {
            library: expected_library_id,
            generation: expected_target_generation,
            updated: Instant::now(),
            rows,
        });
        drop(cache);
        drop(_gate);
        if signal
            && let Some(window) = app.get_webview_window("main")
            && matches!(window.is_focused(), Ok(false))
        {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
        Ok(())
    })
    .await
}

// Attach only to the authenticated browser overview, never the sync snapshot.
// Job identifiers remain private to the match, and no project file is stored.
pub(crate) fn browser_printers(
    state: &CompanionApiState,
    rows: Vec<PrinterOverviewRow>,
) -> Result<Vec<BrowserPrinter>, CompanionApiError> {
    let mut views: Vec<_> = rows
        .into_iter()
        .map(|row| BrowserPrinter { row, project: None })
        .collect();
    if !views.iter().any(|view| view.row.active_job.is_some()) {
        return Ok(views);
    }
    state.with_authoritative_db(|db| {
        let cache = state
            .runtime
            .projects
            .0
            .lock()
            .map_err(|e| CompanionApiError::Internal(e.to_string()))?;
        let Some(snapshot) = cache.as_ref() else {
            return Ok(());
        };
        let age = snapshot.updated.elapsed();
        if age >= Duration::from_secs(60) {
            return Ok(());
        }
        let expires_at = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            + (Duration::from_secs(60) - age))
            .as_millis() as u64;
        let target = db.get_library_sync_page_status()?;
        if target.library_id != snapshot.library || target.target_generation != snapshot.generation
        {
            return Ok(());
        }
        for view in &mut views {
            if let Some(job) = &view.row.active_job {
                view.project = snapshot
                    .rows
                    .iter()
                    .find(|entry| entry.matches(&view.row.printer.id, job))
                    .map(|entry| ProjectStatus {
                        expires_at,
                        ..entry.status.clone()
                    });
            }
        }
        Ok(())
    })?;
    Ok(views)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_status_only_transports_known_phases_and_holds() {
        let mut status = serde_json::json!({
            "covered":0,"required":3,"next":null,"rolls":[],
            "phase":"printing","hold":"current_print"
        });
        let parsed: ProjectStatus = serde_json::from_value(status.clone()).unwrap();
        let sent = serde_json::to_value(parsed).unwrap();
        assert_eq!(sent["phase"], "printing");
        assert_eq!(sent["hold"], "current_print");
        status["hold"] = "unknown".into();
        assert!(serde_json::from_value::<ProjectStatus>(status.clone()).is_err());
        status["hold"] = "review".into();
        status["phase"] = "finished".into();
        assert!(serde_json::from_value::<ProjectStatus>(status).is_err());
    }

    #[test]
    fn project_status_requires_same_printer_job_and_plate_and_hides_keys() {
        let update: StatusUpdate = serde_json::from_value(serde_json::json!({
            "printer_id":"p", "plate":2, "name":"Demo", "file":"plate_2.gcode",
            "status":{"covered":1,"required":4,"next":4,"rolls":[]}
        }))
        .unwrap();
        let mut job: PrinterActiveJobRow = serde_json::from_value(serde_json::json!({
            "last_seen_at":"2026-12-13T12:00:00Z", "name":"Demo", "gcode_file":"plate_2.gcode","plate_index":2
        })).unwrap();
        assert!(update.matches("p", &job));
        assert!(!update.matches("another", &job));
        job.plate_index = Some(3);
        assert!(!update.matches("p", &job));
        job.plate_index = Some(2);
        job.name = Some("Other".into());
        assert!(!update.matches("p", &job));
        let json = serde_json::to_string(&update.status).unwrap();
        assert!(!json.contains("Demo") && !json.contains("gcode"));
    }
}
