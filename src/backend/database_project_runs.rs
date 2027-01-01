use super::bambu_print_plate::{BambuPrintPlate, MakerWorldIdentity};
use super::database_core::FilamentDatabase;
use super::database_result::InventoryResult;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[path = "database_project_capture.rs"]
mod capture;
#[path = "database_project_identity.rs"]
mod identity;
#[path = "database_project_standard.rs"]
mod standard;
pub use capture::{ActiveProjectRun, ClosedProjectRun, LocalProjectCapture};

#[derive(Deserialize, Serialize)]
pub struct ProjectRun {
    pub id: String,
    pub name: Option<String>,
    pub file: Option<String>,
    pub plate: Option<i64>,
    pub finished: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate_digest: Option<String>,
    /// Local-only evidence for a failed attempt. Never a successful slice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_plate_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_key: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub history_only: bool,
    pub grams: Option<f64>,
    pub success: bool,
    #[serde(default)]
    pub estimated: Option<bool>,
    #[serde(default)]
    pub seconds: Option<i64>,
    #[serde(default)]
    pub cost: Option<std::collections::BTreeMap<String, f64>>,
    /// Standalone comparison for a print without any assigned rolls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub standard_cost: Option<std::collections::BTreeMap<String, f64>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub colors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub filaments: Vec<String>,
    #[serde(default)]
    pub archived_plate: bool,
    pub planned_grams: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_layers: Option<i64>,
}

fn basename(value: Option<String>) -> Option<String> {
    let raw = value?.trim().to_owned();
    if raw.contains("://") || raw.chars().any(char::is_control) {
        return None;
    }
    let name = raw.split(['?', '#']).next()?.rsplit(['/', '\\']).next()?;
    (!name.is_empty() && name.len() <= 512).then(|| name.to_owned())
}

pub struct ArchivedPlate {
    pub metadata: BambuPrintPlate,
    pub makerworld: Option<MakerWorldIdentity>,
    pub picture: Option<Vec<u8>>,
    pub captured_at: String,
}

impl FilamentDatabase {
    pub fn project_capture_enabled(&self) -> InventoryResult<Option<bool>> {
        Ok(self
            .connection()
            .query_row(
                "SELECT enabled FROM project_capture_settings WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn set_project_capture(&self, enabled: bool) -> InventoryResult<()> {
        self.connection().execute(
            "INSERT INTO project_capture_settings VALUES(1,?1)
             ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled WHERE enabled<>excluded.enabled",
            [enabled],
        )?;
        Ok(())
    }

    // The active download may finish before the execution ledger has its plan.
    // Deduplicate content, never executions. A later read can add a missing image.
    pub fn archive_project_plate(
        &self,
        printer: &str,
        plate: &BambuPrintPlate,
        picture: Option<&[u8]>,
    ) -> InventoryResult<()> {
        self.archive_project_design(printer, plate, picture, None)
    }

    pub fn archive_project_design(
        &self,
        printer: &str,
        plate: &BambuPrintPlate,
        picture: Option<&[u8]>,
        design: Option<&MakerWorldIdentity>,
    ) -> InventoryResult<()> {
        // Keep the optional provenance in the existing archive. It is never
        // copied into live telemetry, usage evidence or the printer cache.
        let mut metadata = serde_json::to_value(plate)
            .map_err(|e| super::database_result::InventoryError::Db(e.to_string()))?;
        if let Some(design) = design {
            metadata["makerworld"] = serde_json::json!(design);
        }
        self.connection().execute(
            "INSERT INTO project_plate_archive(printer_id,digest,plate,metadata,picture)
             SELECT ?1,?2,?3,?4,?5 FROM project_capture_settings WHERE enabled=1
             ON CONFLICT(printer_id,digest,plate) DO UPDATE SET
               picture=coalesce(picture,excluded.picture),
               metadata=CASE WHEN json_type(metadata,'$.makerworld') IS NULL
                        AND json_type(excluded.metadata,'$.makerworld')='object'
                        THEN excluded.metadata ELSE metadata END
             WHERE (picture IS NULL AND excluded.picture IS NOT NULL)
                OR (json_type(metadata,'$.makerworld') IS NULL AND json_type(excluded.metadata,'$.makerworld')='object')",
            params![
                printer,
                plate.content_sha256,
                plate.plate_index,
                metadata.to_string(),
                picture
            ],
        )?;
        Ok(())
    }

    pub fn archived_project_plate(
        &self,
        printer: &str,
        run: &str,
    ) -> InventoryResult<Option<ArchivedPlate>> {
        self.project_artwork(printer, run, false)
    }

    // The local capture monitor can show the actual running plate. Other
    // callers retain the existing verified-completion-only history contract.
    pub fn project_artwork(
        &self,
        printer: &str,
        run: &str,
        local_capture: bool,
    ) -> InventoryResult<Option<ArchivedPlate>> {
        let row = self
            .connection()
            .query_row(
                "SELECT a.metadata,a.picture,a.captured_at,
                        CASE WHEN ?3 AND json_valid(a.metadata) THEN json_extract(a.metadata,'$.makerworld') END
                 FROM printer_live_usage_sessions AS u
             JOIN project_plate_archive AS a ON a.printer_id=u.printer_id
             AND a.digest=json_extract(u.plate_evidence_json,'$.plan.sha256')
             AND a.plate=json_extract(u.plate_evidence_json,'$.plan.plate')
             WHERE u.id=?1 AND u.printer_id=?2 AND json_valid(u.plate_evidence_json)
             AND json_extract(a.metadata,'$.content_sha256')=a.digest
             AND json_extract(a.metadata,'$.plate_index')=a.plate
             AND ((u.status='COMPLETED' AND u.success=1 AND julianday(u.finished_at) IS NOT NULL)
               OR (?3 AND u.source='BAMBU_LIVE' AND u.status='RUNNING' AND u.success IS NULL
                   AND u.finished_at IS NULL AND EXISTS(SELECT 1 FROM project_capture_settings WHERE enabled=1)
                   AND NOT EXISTS(SELECT 1 FROM printer_live_usage_sessions s WHERE s.printer_id=?2
                       AND s.source='BAMBU_LIVE' AND s.status='RUNNING' AND s.finished_at IS NULL AND s.id<>?1)))
             AND NOT coalesce(json_extract(u.plate_evidence_json,'$.conflict'),0)
             AND coalesce(json_extract(u.plate_evidence_json,'$.execution.plate')=a.plate,1)",
                params![run, printer,local_capture],
                |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?,row.get::<_,Option<String>>(3)?)),
            )
            .optional()?;
        Ok(row.and_then(|(json, picture, captured_at, identity)| {
            let metadata: BambuPrintPlate = serde_json::from_str(&json).ok()?;
            let makerworld = identity.and_then(|s| serde_json::from_str(&s).ok());
            Some(ArchivedPlate {
                metadata,
                makerworld,
                picture,
                captured_at,
            })
        }))
    }

    // One execution per session, regardless of the number of spools involved.
    pub fn recent_project_runs(&self, printer: &str) -> InventoryResult<Vec<ProjectRun>> {
        self.project_runs(printer, None, false)
    }

    // Only the desktop observing this printer needs the interval and the
    // digest of the settled G-code archive to link a watched execution.
    pub fn recent_local_project_runs(&self, printer: &str) -> InventoryResult<Vec<ProjectRun>> {
        self.project_runs(printer, None, true)
    }

    // Linked history must outlive the recent jobs window. Fetch evidence by
    // permanent session ID instead of guessing from file names and dates.
    pub fn project_run(&self, printer: &str, session: &str) -> InventoryResult<Option<ProjectRun>> {
        Ok(self.project_runs(printer, Some(session), false)?.pop())
    }

    fn project_runs(
        &self,
        printer: &str,
        session: Option<&str>,
        local: bool,
    ) -> InventoryResult<Vec<ProjectRun>> {
        // Only use rolls with recorded consumption in this session. The
        // current AMS slot and the slicer palette can both differ on a reprint.
        let mut materials = self.connection().prepare_cached(
            "SELECT DISTINCT CASE WHEN length(m.hex_color) = 7 AND substr(m.hex_color,1,1) = '#'
                    AND substr(m.hex_color,2) NOT GLOB '*[^A-Fa-f0-9]*' THEN upper(m.hex_color) END AS color,
                    trim(coalesce(m.vendor,'') || ' ' || coalesce(m.material,'') || ' ' ||
                         coalesce(m.filament_name,'') || ' ' || coalesce(m.color_name,'')) AS label
             FROM printer_live_usage_session_spools us
             JOIN filament_spools s ON s.id = us.spool_id
             JOIN filament_master_list m ON m.id = s.master_id
             WHERE us.session_id = ?1 AND (us.used_g > 0 OR us.plate_added_mg > 0)
             ORDER BY color, label",
        )?;
        let mut parts = self.connection().prepare_cached(
            "SELECT us.used_g, CASE WHEN ?2 THEN us.plate_added_mg END,
                    s.id, s.initial_weight_g, s.purchase_price, s.purchase_currency
             FROM printer_live_usage_session_spools us
             LEFT JOIN filament_spools s ON s.id=us.spool_id WHERE us.session_id=?1",
        )?;
        // Keep exact journal lookups on the session primary key, even for
        // printers with years of history. The recent list uses the same fields.
        let selection = if session.is_some() {
            "id=?2"
        } else {
            "?2 IS NULL"
        };
        let mut statement = self.connection().prepare_cached(
            &format!("WITH {} SELECT id, job_name, json_extract(plate_evidence_json,'$.execution.file'),
                    coalesce(json_extract(plate_evidence_json,'$.execution.plate'),
                             json_extract(plate_evidence_json,'$.plan.plate')),
                    strftime('%Y-%m-%dT%H:%M:%fZ',finished_at),
                    coalesce(file_mg / 1000.0, nullif(total_used_g,0), plate_estimated_mg / 1000.0), success,
                    json_extract(plate_evidence_json,'$.plan.total_mg') / 1000.0,
                    unixepoch(finished_at) - unixepoch(started_at),
                    plate_estimated_mg IS NOT NULL, file_mg IS NOT NULL,
                    EXISTS(SELECT 1 FROM project_plate_archive a WHERE a.printer_id=?1
                           AND a.digest=json_extract(plate_evidence_json,'$.plan.sha256')
                           AND a.plate=json_extract(plate_evidence_json,'$.plan.plate')),
                    CASE WHEN success=1 AND source='BAMBU_LIVE' AND total_used_g=0
                         AND plate_usage_source IS NULL AND plate_estimated_mg IS NULL
                         AND NOT EXISTS(SELECT 1 FROM printer_live_usage_session_spools us WHERE us.session_id=live_jobs.id)
                         THEN plate_evidence_json END,
                    CASE WHEN ?3 AND julianday(started_at) < julianday(finished_at)
                         THEN strftime('%Y-%m-%dT%H:%M:%fZ',started_at) END,
                    CASE WHEN ?3 AND success=1 AND source='BAMBU_LIVE' AND file_mg > 0
                         AND file_mg=json_extract(plate_evidence_json,'$.plan.total_mg')
                         AND (coalesce(json_extract(plate_evidence_json,'$.history_only'),0)=0
                           OR (json_extract(plate_evidence_json,'$.conflict_resolution.decision')='verified_archive_rfid'
                               AND json_extract(plate_evidence_json,'$.conflict_resolution.archive_sha256')
                                   =json_extract(plate_evidence_json,'$.plan.sha256')))
                         AND json_type(plate_evidence_json,'$.execution.plate')='integer'
                         AND json_type(plate_evidence_json,'$.plan.plate')='integer'
                         AND json_extract(plate_evidence_json,'$.plan.plate') > 0
                         AND json_type(plate_evidence_json,'$.plan.sha256')='text'
                         THEN json_extract(plate_evidence_json,'$.plan.sha256') END,
                    ?3 AND coalesce(json_extract(plate_evidence_json,'$.history_only'),0)=1
             FROM live_jobs
             WHERE printer_id = ?1 AND {selection} AND ((status='COMPLETED' AND success=1) OR (status='FAILED' AND success=0))
               AND julianday(finished_at) IS NOT NULL
               AND CASE WHEN plate_evidence_json IS NULL THEN 1 WHEN json_valid(plate_evidence_json)
                   THEN NOT coalesce(json_extract(plate_evidence_json,'$.conflict'),0)
                    AND coalesce(json_extract(plate_evidence_json,'$.execution.plate')
                               = json_extract(plate_evidence_json,'$.plan.plate'),1) ELSE 0 END
             ORDER BY julianday(finished_at) DESC, id DESC LIMIT 150", super::statistics::LIVE_JOB_MASS),
        )?;
        let rows = statement.query_map(params![printer, session, local], |r| {
            let id: String = r.get(0)?;
            let grams: Option<f64> = r.get(5)?;
            let file_mass = r.get(10)?;
            let cost = match grams {
                Some(g) if g > 0.0 => super::statistics_value_cost::project_material_cost(
                    &mut parts, &id, file_mass, g,
                )?,
                _ => None,
            };
            let mut colors = std::collections::BTreeSet::new();
            let mut filaments = std::collections::BTreeSet::new();
            let mut used = materials.query([&id])?;
            while let Some(row) = used.next()? {
                if let Some(color) = row.get::<_, Option<String>>(0)? {
                    colors.insert(color);
                }
                let label: String = row.get(1)?;
                if !label.is_empty() && label.len() <= 512 && !label.chars().any(char::is_control) {
                    filaments.insert(label);
                }
            }
            let raw_name: Option<String> = r.get(1)?;
            let recovery_layers = super::database_plate_usage::recovery_layers(
                self.connection(),
                &id,
                raw_name.as_deref(),
                r.get::<_, Option<String>>(12)?.as_deref(),
            )?;
            let name = basename(raw_name);
            let mut file = basename(r.get(2)?);
            let plate: Option<i64> = r.get(3)?;
            if (file_mass || recovery_layers.is_some())
                && plate.is_some()
                && file
                    .as_deref()
                    .and_then(super::bambu_print_plate::member_index)
                    == plate
            {
                // The internal member is not independent filename evidence.
                file = None;
            }
            let success: bool = r.get(6)?;
            let archived_plate: bool = r.get(11)?;
            let started: Option<String> = r.get(13)?;
            let failed_plate_digest =
                if local && !success && started.is_some() && archived_plate && file_mass {
                    super::database_plate_usage::interrupted_archive(self.connection(), &id)?
                } else {
                    None
                };
            Ok(ProjectRun {
                standard_cost: None,
                model_key: None,
                preview_key: None,
                colors: colors.into_iter().take(16).collect(),
                filaments: filaments.into_iter().take(64).collect(),
                id,
                cost,
                estimated: r.get(9)?,
                seconds: r.get::<_, Option<i64>>(8)?.filter(|s| *s > 0),
                name,
                file,
                plate,
                finished: r.get(4)?,
                started,
                failed_plate_digest,
                history_only: r.get(15)?,
                plate_digest: r
                    .get::<_, Option<String>>(14)?
                    .filter(|hash| super::database_project_library::digest(hash)),
                grams,
                success,
                planned_grams: r.get(7)?,
                archived_plate,
                recovery_layers,
            })
        })?;
        let mut runs = rows.collect::<Result<Vec<_>, _>>()?;
        if local {
            identity::include(self, printer, &mut runs)?;
        }
        Ok(runs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_history_identifies_settled_live_archives() {
        let db = FilamentDatabase::open(std::path::Path::new(":memory:")).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        let digest = "ab".repeat(32);
        let evidence = serde_json::json!({
            "execution": {"file":"plate_2.gcode", "plate":2},
            "plan": {"plate":2, "total_mg":7680, "sha256":digest},
            "file_usage_settled":true
        });
        db.connection().execute("INSERT INTO printer_live_usage_sessions
            (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,plate_evidence_json,plate_estimated_mg)
            VALUES('job','p','1','2026-12-01T10:15:00.123+01:00','','2026-12-01 10:00:00','COMPLETED',1,?1,7680)",
            [evidence.to_string()]).unwrap();
        let local = || db.recent_local_project_runs("p").unwrap().remove(0);
        let run = local();
        assert_eq!(run.started.as_deref(), Some("2026-12-01T09:15:00.123Z"));
        assert_eq!(run.plate_digest.as_ref(), Some(&digest));
        assert_eq!(run.file, None);
        for shared in [
            db.recent_project_runs("p").unwrap().remove(0),
            db.project_run("p", "job").unwrap().unwrap(),
        ] {
            let json = serde_json::to_value(shared).unwrap();
            assert!(json.get("started").is_none() && json.get("plate_digest").is_none());
            assert!(serde_json::from_value::<ProjectRun>(json).is_ok());
        }

        for change in [
            "source='manual'",
            "status='FAILED',success=0",
            "plate_estimated_mg=7679",
            "plate_evidence_json=json_remove(plate_evidence_json,'$.file_usage_settled')",
            "plate_evidence_json=json_set(plate_evidence_json,'$.history_only',1)",
            "plate_evidence_json=json_remove(plate_evidence_json,'$.execution.plate')",
            "plate_evidence_json=json_remove(plate_evidence_json,'$.plan.plate')",
            "plate_evidence_json=json_set(plate_evidence_json,'$.plan.sha256',42)",
            "plate_evidence_json=json_set(plate_evidence_json,'$.plan.sha256','abc')",
            "plate_evidence_json=json_set(plate_evidence_json,'$.plan.sha256',upper(json_extract(plate_evidence_json,'$.plan.sha256')))",
        ] {
            db.connection()
                .execute_batch(&format!(
                    "SAVEPOINT weak; UPDATE printer_live_usage_sessions SET {change};"
                ))
                .unwrap();
            assert!(local().plate_digest.is_none(), "{change}");
            db.connection()
                .execute_batch("ROLLBACK TO weak; RELEASE weak")
                .unwrap();
        }
        for start in ["invalid", "2026-12-01 10:01:00"] {
            db.connection()
                .execute(
                    "UPDATE printer_live_usage_sessions SET started_at=?1",
                    [start],
                )
                .unwrap();
            assert!(local().started.is_none());
        }
    }

    #[test]
    fn local_capture_reads_artwork_only_for_the_current_matching_plate_and_session() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        db.set_project_capture(true).unwrap();
        let plate = BambuPrintPlate {
            file_name: "Model.3mf".into(),
            content_sha256: "b".repeat(64),
            plate_index: 2,
            prediction_seconds: None,
            weight_g: 2.51,
            objects: vec![],
            filaments: vec![],
        };
        let design = MakerWorldIdentity {
            model: "USabc123".into(),
            profile: "321".into(),
            region: Some("US".into()),
        };
        db.connection()
            .execute(
                "INSERT INTO printer_live_usage_sessions
            (id,printer_id,session_key,started_at,last_seen_at,status,source,plate_evidence_json)
            VALUES('job','p','1','2026-12-01 10:00:00','2026-12-01 10:01:00','RUNNING','BAMBU_LIVE',
            json_object('plan',json_object('plate',2,'sha256',?1)))",
                [&plate.content_sha256],
            )
            .unwrap();
        let active = || db.local_project_capture("p").unwrap().active.unwrap();
        let artwork = || db.project_artwork("p", "job", true).unwrap();
        assert!(active().artwork_digest.is_none());
        db.archive_project_plate("p", &plate, Some(&[5])).unwrap();
        assert!(!active().has_design);
        db.archive_project_design("p", &plate, None, Some(&design))
            .unwrap();
        assert_eq!(
            active().artwork_digest.as_ref(),
            Some(&plate.content_sha256)
        );
        assert!(active().has_design);
        assert_eq!(artwork().unwrap().makerworld, Some(design));
        assert_eq!(artwork().unwrap().picture, Some(vec![5]));
        assert!(db.archived_project_plate("p", "job").unwrap().is_none());
        assert!(db.project_artwork("other", "job", true).unwrap().is_none());
        assert!(db.project_artwork("p", "other", true).unwrap().is_none());
        db.set_project_capture(false).unwrap();
        assert!(artwork().is_none());
        db.set_project_capture(true).unwrap();
        db.connection().execute_batch("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.execution.plate',1)").unwrap();
        assert!(artwork().is_none());
        assert!(active().artwork_digest.is_none());
        db.connection().execute_batch("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.execution.plate',2,'$.conflict',1)").unwrap();
        assert!(artwork().is_none());
        assert!(active().artwork_digest.is_none());
    }

    #[test]
    fn archive_survives_restart_and_requires_matching_evidence() {
        let path = std::env::temp_dir().join(format!("plate-{}.db", rand::random::<u64>()));
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        let mut plate = BambuPrintPlate {
            file_name: "Snow.3mf".into(),
            content_sha256: "a".repeat(64),
            plate_index: 2,
            prediction_seconds: Some(123),
            weight_g: 4.1,
            objects: vec![],
            filaments: vec![],
        };
        db.connection().execute("INSERT INTO printer_live_usage_sessions
            (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,plate_evidence_json)
            VALUES('job','p','1','','','2026-12-01 10:00:00','COMPLETED',1,
            json_object('plan',json_object('plate',2,'sha256',?1)))",[&plate.content_sha256]).unwrap();
        db.archive_project_plate("p", &plate, Some(&[1])).unwrap();
        assert!(!db.recent_project_runs("p").unwrap()[0].archived_plate);
        db.set_project_capture(true).unwrap();
        plate.plate_index = 1;
        db.archive_project_plate("p", &plate, Some(&[1])).unwrap();
        assert!(db.archived_project_plate("p", "job").unwrap().is_none());
        plate.plate_index = 2;
        db.archive_project_plate("p", &plate, None).unwrap();
        db.archive_project_plate("p", &plate, Some(&[2])).unwrap();
        db.set_project_capture(false).unwrap();
        drop(db);
        let db = FilamentDatabase::open(&path).unwrap();
        assert!(db.recent_project_runs("p").unwrap()[0].archived_plate);
        let saved = db.archived_project_plate("p", "job").unwrap().unwrap();
        assert_eq!(saved.metadata, plate);
        assert_eq!(saved.picture, Some(vec![2]));
        assert!(db.archived_project_plate("other", "job").unwrap().is_none());
        db.connection().execute("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.conflict',1)",[]).unwrap();
        assert!(db.archived_project_plate("p", "job").unwrap().is_none());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn project_runs_exclude_unfinished_and_conflicting_evidence() {
        let db = FilamentDatabase::open(std::path::Path::new(":memory:")).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        db.connection().execute_batch(r#"INSERT INTO printer_live_usage_sessions
        (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,plate_evidence_json,plate_estimated_mg)
        VALUES ('ok','p','1','2026-12-01 09:15:00','','2026-12-01 10:00:00','COMPLETED',1,'{"execution":{"file":"/private/Test_plate_2.3mf"},"plan":{"plate":2,"total_mg":7680},"file_usage_settled":true}',7680),
        ('err','p','2','','','2026-12-01 09:00:00','FAILED',0,'{"execution":{"plate":3}}',1600),
        ('mismatch','p','5','','','2026-12-01 09:00:00','COMPLETED',1,'{"execution":{"plate":3},"plan":{"plate":1}}',NULL),
        ('bad','p','3','','','2026-12-01 11:00:00','COMPLETED',1,'{"conflict":true}',NULL),
        ('live','p','4','','',NULL,'ACTIVE',NULL,NULL,NULL)"#).unwrap();
        db.connection().execute_batch(
            "INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor,hex_color)
             VALUES ('pla','PLA','Basic','Red','Generic','#c12e1f');
             INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g,purchase_price,purchase_currency)
             VALUES ('roll','pla','ASSIGNED','OWNED',1000,996,100,'NOK'),
                    ('roll2','pla','IN_STOCK','OWNED',500,496,50,'EUR');
             INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES ('a','ok','roll',4,4000), ('b','ok','roll2',4,3680);"
        ).unwrap();
        assert!(db.recent_project_runs("other").unwrap().is_empty());
        let runs = db.recent_project_runs("p").unwrap();
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].file.as_deref(), Some("Test_plate_2.3mf"));
        assert_eq!(runs[0].colors, ["#C12E1F"]);
        assert!(runs[1].colors.is_empty());
        assert_eq!(runs[0].filaments, ["Generic PLA Basic Red"]);
        assert!(runs[1].filaments.is_empty());
        assert_eq!(runs[0].plate, Some(2));
        assert_eq!(runs[0].grams, Some(7.68));
        assert_eq!(runs[0].planned_grams, Some(7.68));
        assert_eq!(runs[0].seconds, Some(2700));
        assert_eq!(runs[0].estimated, Some(true));
        let cost = runs[0].cost.as_ref().unwrap();
        assert!((cost["NOK"] - 0.4).abs() < 1e-9 && (cost["EUR"] - 0.368).abs() < 1e-9);
        assert!(runs[1].seconds.is_none() && runs[1].cost.is_none());
        db.connection()
            .execute(
                "UPDATE filament_spools SET purchase_price=NULL WHERE id='roll2'",
                [],
            )
            .unwrap();
        assert!(db.recent_project_runs("p").unwrap()[0].cost.is_none());
        assert_eq!(runs[1].plate, Some(3));
        assert!(!runs[1].success);
    }
}
