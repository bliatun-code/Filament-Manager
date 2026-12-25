//! A short-lived review receipt avoids downloading the same archive again
//! on confirmation. It lives only on the authority. Never cache raw G-code,
//! credentials, slot IDs, or the printer's file list.
use super::{
    database_work, plate_ftps::fetch_archive_at, plate_lookup::PlateRequest, PrinterObserver,
};
use crate::backend::{
    bambu_print_plate::BambuPrintPlate,
    database_plate_usage::RecoveryFile,
    database_printer_models::BambuLiveIntegrationRow,
    database_result::{InventoryError, InventoryResult},
    filament_database::FilamentDatabase,
};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::watch;

struct Review {
    path: String,
    library: String,
    generation: u64,
    printer: String,
    binding: BambuLiveIntegrationRow,
    session: String,
    file: RecoveryFile,
    at: Instant,
}

static REVIEWS: Mutex<VecDeque<Review>> = Mutex::new(VecDeque::new());
const LIFETIME: Duration = Duration::from_secs(10 * 60);

pub(crate) async fn preview(
    observer: &PrinterObserver,
    session: String,
) -> Result<Option<BambuPrintPlate>, String> {
    preview_at(observer, session, 990).await
}

async fn preview_at(
    observer: &PrinterObserver,
    session: String,
    port: u16,
) -> Result<Option<BambuPrintPlate>, String> {
    let context = observer.clone();
    let review = session.clone();
    let job = database_work(move || {
        context
            .with_media_binding(|db, cfg| {
                if !cfg.observed_state.as_ref().is_some_and(|s| s.online) {
                    return Ok(None);
                }
                db.recovery_job(&context.entry.printer_id, &review)
                    .map_err(|e| e.to_string())
            })
            .map(Option::flatten)
    })
    .await?;
    let Some(job) = job else { return Ok(None) };
    // Inferred requests verify the G-code header's layer count even on
    // single-plate files, and try only the exact .gcode.3mf alternative.
    let request = PlateRequest {
        name: job.name.clone(),
        index: Some(job.plate),
        total_layers: Some(job.layers),
        inferred: true,
    };
    let (_keep, stop) = watch::channel(false);
    let (mut plate, _) = tokio::time::timeout(
        Duration::from_secs(24),
        fetch_archive_at(observer, &request, stop, port, true),
    )
    .await
    .map_err(|_| "Usage file timed out")??;
    plate.objects.clear();
    let file = RecoveryFile {
        layers: job.layers,
        plate,
    };
    if !request.matches(&file.plate)
        || file.plate.filaments.len() > 256
        || serde_json::to_vec(&file).map_or(true, |b| b.len() > 262144)
    {
        return Ok(None);
    }
    let context = observer.clone();
    database_work(move || {
        context
            .with_media_binding(|db, cfg| {
                let printer = &context.entry.printer_id;
                if db
                    .recovery_job(printer, &session)
                    .map_err(|e| e.to_string())?
                    .as_ref()
                    != Some(&job)
                    || !db
                        .usable_recovery_file(printer, &session, &file)
                        .map_err(|e| e.to_string())?
                {
                    return Ok(None);
                }
                let mut binding = cfg.clone();
                binding.observed_state = None;
                let mut reviews = REVIEWS.lock().map_err(|_| "Review unavailable")?;
                reviews.retain(|r| {
                    r.at.elapsed() < LIFETIME
                        && !(r.path == context.db_path
                            && r.session == session
                            && r.printer == *printer)
                });
                if reviews.len() >= 16 {
                    reviews.pop_front();
                }
                reviews.push_back(Review {
                    path: context.db_path.clone(),
                    library: context.authority.library_id.clone(),
                    generation: context.authority.target_generation,
                    printer: printer.clone(),
                    binding,
                    session,
                    file: file.clone(),
                    at: Instant::now(),
                });
                Ok(Some(file.plate))
            })
            .map(Option::flatten)
    })
    .await
}

fn invalid() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "common.invalid_request",
        message: "Print file review expired".into(),
    }
}

// Called under the desktop/paired Host authority gate, right before the
// transaction. The digest selects a receipt, it never authorizes a write.
pub(crate) fn reviewed(
    db: &FilamentDatabase,
    path: &str,
    printer: &str,
    session: &str,
    digest: &str,
) -> InventoryResult<RecoveryFile> {
    let status = db.get_library_sync_page_status()?;
    let (binding, file) = REVIEWS
        .lock()
        .map_err(|_| invalid())?
        .iter()
        .find(|r| {
            r.path == path
                && r.library == status.library_id
                && r.generation == status.target_generation
                && r.printer == printer
                && r.session == session
                && r.file.plate.content_sha256 == digest
                && r.at.elapsed() < LIFETIME
        })
        .map(|r| (r.binding.clone(), r.file.clone()))
        .ok_or_else(invalid)?;
    if !db.bambu_live_connection_is_current(printer, &binding)?
        || !db.get_bambu_live_integration(printer)?.is_some_and(|c| {
            c.enabled
                && c.media_enabled
                && c.access_code_configured
                && c.access_code_binding_id.is_some()
                && crate::printer_settings_commands::tls_trust_state(c.tls_identity.as_ref())
                    == "TRUSTED"
        })
    {
        return Err(invalid());
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::database_project_library::{ProjectPatch, ProjectRequest};
    use crate::bambu_live::{
        plate_archive,
        plate_ftps::tests::{fixture_server, printer},
    };
    use crate::bambu_live_observation::default_offline_state;
    use serde_json::json;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn usage_recovery_checks_the_exact_ftps_export_and_the_printer_binding() {
        let (_dir, mut observer) = printer();
        let db = FilamentDatabase::open(&observer.db_path).unwrap();
        let cfg = &mut observer.entry.config;
        cfg.media_enabled = true;
        let mut online = default_offline_state();
        online.online = true;
        cfg.observed_state = Some(online);
        db.save_bambu_live_integration("fixture", cfg).unwrap();
        let evidence = json!({
            "execution":{"file":"plate_1.gcode","plate":1,"layers":240},
            "feeders":{"fixture_ams_1_slot_1":["s"]}, "feeder_history_from_start":true,
            "mapped_slots":{"4":"fixture_ams_1_slot_1"}
        });
        db.connection().execute_batch("INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor) VALUES('m','PLA','Test','Test','Test');
            INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g) VALUES ('s','m','IN_STOCK',300,300);").unwrap();
        db.connection().execute(
            "INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,source,job_name,plate_evidence_json)
            VALUES ('boat','fixture','s1','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1,'BAMBU_LIVE','Boat v2.324',?1)",
            [evidence.to_string()]).unwrap();
        let data = plate_archive::tests::sliced_example();
        // Use the same raw archive through both production parsers. The
        // project receipt predates the simulated execution on 2026-01-01.
        let name = "Boat v2.324.gcode.3mf";
        let mut slice = plate_archive::usage_slice(name, &data).unwrap();
        slice.imported_at = 1_735_689_600; // 2025-01-01 UTC
        let project = slice.files[0].plate.content_sha256.clone();
        let run = db.project_run("fixture", "boat").unwrap().unwrap();
        let journal = json!({"version":1, "value":[{"stage":"completed","run":{
            "id":run.id,"printerId":"fixture","finished":run.finished,"grams":null
        }}]});
        let model = json!({"project":{"digest":project,"filename":name,"plates":[{"index":1}]},
            "saved":slice.imported_at * 1000,"archived":false});
        db.project_library(&ProjectRequest::Save {
            entries: vec![ProjectPatch {
                id: project.clone(),
                model: Some(model.to_string()),
                preferences: Some([(format!("plates:{project}:1"), journal.to_string())].into()),
                usage_slice: Some(slice),
                ..Default::default()
            }],
        })
        .unwrap();
        let saved = db
            .saved_print_usage(&project, "fixture", "boat")
            .unwrap()
            .unwrap();
        assert!(saved.compare_printer);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(preview_at(&observer, "other".into(), port)
            .await
            .unwrap()
            .is_none());
        let (result, transcript) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(
                preview_at(&observer, "boat".into(), port),
                fixture_server(listener, false, false, &data, data.len())
            )
        })
        .await
        .unwrap();
        let plate = result.unwrap().unwrap();
        assert_eq!(plate.file_name, "Boat v2.324.gcode.3mf");
        assert_eq!(plate.weight_g, 11.39);
        assert!(plate.objects.is_empty());
        assert_eq!(
            transcript.iter().filter(|s| s.starts_with("RETR")).count(),
            1
        );
        let hash = &plate.content_sha256;
        let read = |session, digest| reviewed(&db, &observer.db_path, "fixture", session, digest);
        let download = read("boat", hash).unwrap();
        assert_eq!(download.plate, saved.file.plate);
        assert_eq!(download.layers, saved.file.layers);
        assert!(read("other", hash).is_err());
        let wrong = "a".repeat(64);
        assert!(read("boat", &wrong).is_err());
        assert!(reviewed(&db, "other", "fixture", "boat", hash).is_err());
        assert_eq!(
            db.recovery_job("fixture", "boat").unwrap().unwrap().layers,
            240
        );
        assert!(db
            .record_project_usage(&project, "fixture", "boat", hash, Some(&download))
            .unwrap());
        assert!(!db
            .record_missing_print_usage("fixture", "boat", &plate, download.layers, None)
            .unwrap());
        assert_eq!(
            db.project_run("fixture", "boat").unwrap().unwrap().grams,
            Some(11.39)
        );
        assert_eq!(
            db.get_spool_by_id("s").unwrap().unwrap().remaining_g,
            Some(300)
        );
        let allocations: (i64, i64) = db
            .connection()
            .query_row(
                "SELECT count(*),sum(plate_added_mg) FROM printer_live_usage_session_spools
             WHERE session_id='boat' AND spool_id='s'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(allocations, (1, 11_390));

        let mut changed = observer.entry.config.clone();
        changed.media_enabled = false;
        db.save_bambu_live_integration("fixture", &changed).unwrap();
        assert!(read("boat", hash).is_err());
        changed.media_enabled = true;
        changed.access_code_binding_id = Some("11111111111111111111111111111111".into());
        db.save_bambu_live_integration("fixture", &changed).unwrap();
        assert!(read("boat", hash).is_err());
    }
}
