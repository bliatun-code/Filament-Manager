//! Local history can follow the lifetime of an execution without a print plan.
//! A conflicted run provides status only, never materials or usage evidence.
use super::{basename, FilamentDatabase, InventoryResult};
use crate::backend::bambu_print_plate::valid_file_name;
use rusqlite::OptionalExtension;
use serde::Serialize;

#[derive(Serialize)]
pub struct ActiveProjectRun {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artwork_digest: Option<String>,
    pub has_design: bool,
    pub id: String,
    pub name: Option<String>,
    pub file: Option<String>,
    pub plate: Option<i64>,
    pub started: String,
    pub seen: String,
}

#[derive(Serialize)]
pub struct ClosedProjectRun {
    pub id: String,
    pub success: bool,
    pub finished: String,
}

#[derive(Default)]
pub struct LocalProjectCapture {
    pub active: Option<ActiveProjectRun>,
    pub closed: Vec<ClosedProjectRun>,
}

impl FilamentDatabase {
    fn active_project_run(&self, printer: &str) -> InventoryResult<Option<ActiveProjectRun>> {
        // Count open rows before validating times. Never pick the newest of two
        // possible executions, even if one has incomplete metadata.
        Ok(self.connection().query_row(
            "WITH running AS (
                SELECT id, job_name, started_at, last_seen_at, success,
                       CASE WHEN json_valid(plate_evidence_json) THEN plate_evidence_json END AS evidence
                FROM printer_live_usage_sessions
                WHERE printer_id=?1 AND source='BAMBU_LIVE' AND status='RUNNING' AND finished_at IS NULL
                LIMIT 2
             )
             SELECT id, job_name, json_extract(evidence,'$.execution.file'),
                    coalesce(json_extract(evidence,'$.execution.plate'),
                             CASE WHEN NOT coalesce(json_extract(evidence,'$.conflict'),0)
                                  THEN json_extract(evidence,'$.plan.plate') END),
                    strftime('%Y-%m-%dT%H:%M:%fZ',started_at),
                    strftime('%Y-%m-%dT%H:%M:%fZ',last_seen_at),
                    a.digest, coalesce(json_type(a.metadata,'$.makerworld')='object',0)
             FROM running LEFT JOIN project_plate_archive a
               ON a.printer_id=?1 AND a.digest=json_extract(evidence,'$.plan.sha256')
               AND a.plate=json_extract(evidence,'$.plan.plate')
               AND NOT coalesce(json_extract(evidence,'$.conflict'),0)
               AND coalesce(json_extract(evidence,'$.execution.plate')=a.plate,1)
             WHERE (SELECT count(*) FROM running)=1 AND success IS NULL
               AND julianday(started_at)<=julianday(last_seen_at)",
            [printer],
            |row| Ok(ActiveProjectRun {
                id: row.get(0)?,
                name: basename(row.get(1)?),
                file: basename(row.get_ref(2)?.as_str().ok().map(str::to_owned))
                    .filter(|file| valid_file_name(file)),
                plate: row.get_ref(3)?.as_i64().ok().filter(|n| *n > 0),
                started: row.get(4)?,
                seen: row.get(5)?,
                artwork_digest: row.get(6)?,
                has_design: row.get(7)?,
            }),
        ).optional()?)
    }

    pub fn local_project_capture(&self, printer: &str) -> InventoryResult<LocalProjectCapture> {
        let active = if self.project_capture_enabled()? == Some(true) {
            self.active_project_run(printer)?
        } else {
            None
        };

        // A card created before capture was disabled can still close. Leave
        // ordinary history authoritative for all conflict-free jobs.
        let mut statement = self.connection().prepare(
            "SELECT id, success, strftime('%Y-%m-%dT%H:%M:%fZ',finished_at)
             FROM printer_live_usage_sessions
             WHERE printer_id=?1 AND source='BAMBU_LIVE'
               AND ((status='COMPLETED' AND success=1) OR (status='FAILED' AND success=0))
               AND julianday(finished_at) IS NOT NULL
               AND CASE WHEN json_valid(plate_evidence_json) THEN
                    json_extract(plate_evidence_json,'$.conflict')=1 OR
                    json_extract(plate_evidence_json,'$.execution.plate')<>json_extract(plate_evidence_json,'$.plan.plate')
               END
             ORDER BY julianday(finished_at) DESC, id DESC LIMIT 150",
        )?;
        let closed = statement
            .query_map([printer], |row| {
                Ok(ClosedProjectRun {
                    id: row.get(0)?,
                    success: row.get(1)?,
                    finished: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(LocalProjectCapture { active, closed })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::database_printer_usage_sessions::{
        LiveExecutionWitness, LiveUsageSessionInput, LIVE_USAGE_PROVISIONAL_SESSION_KEY,
    };
    use serde_json::json;

    fn database() -> FilamentDatabase {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        db
    }

    #[test]
    fn capture_follows_one_execution_before_a_plan_and_across_promotion() {
        let db = database();
        let track = |key, at, file| {
            db.track_live_execution(
                LiveUsageSessionInput {
                    printer_id: "p",
                    session_key: key,
                    job_name: Some("Sample"),
                    print_type: None,
                    observed_at: Some(at),
                },
                LiveExecutionWitness {
                    file_name: Some(file),
                    plate: Some(2),
                    total_layers: Some(120),
                    ..Default::default()
                },
            )
            .unwrap()
            .unwrap()
        };
        let first = track(
            LIVE_USAGE_PROVISIONAL_SESSION_KEY,
            "2026-12-01T10:00:00+01:00",
            "plate_2.gcode",
        );
        let active = || db.local_project_capture("p").unwrap().active;
        assert!(active().is_none());
        db.set_project_capture(true).unwrap();
        assert!(db.local_project_capture("other").unwrap().active.is_none());
        assert_eq!(
            serde_json::to_value(active().unwrap()).unwrap(),
            json!({
                "id":first.id, "name":"Sample", "file":null, "plate":2, "has_design":false,
                "started":"2026-12-01T09:00:00.000Z", "seen":"2026-12-01T09:00:00.000Z"
            })
        );
        let named = track("subtask:12", "2026-12-01T09:01:00Z", "plate_2.gcode");
        assert_eq!(first.id, named.id);
        let live = active().unwrap();
        assert_eq!(live.id, first.id);
        assert_eq!(live.seen, "2026-12-01T09:01:00.000Z");
        db.connection()
            .execute_batch(
                "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(
                plate_evidence_json,'$.execution.file','/cache/Sample.gcode.3mf','$.conflict',1);",
            )
            .unwrap();
        assert_eq!(active().unwrap().file.as_deref(), Some("Sample.gcode.3mf"));
        db.set_project_capture(false).unwrap();
        assert!(active().is_none());
        db.finish_live_usage_with_plate(
            "p",
            &named.session_key,
            Some("2026-12-01T09:10:00Z"),
            true,
            None,
        )
        .unwrap();
        assert!(db.recent_local_project_runs("p").unwrap().is_empty());
        let closed = db.local_project_capture("p").unwrap().closed;
        assert_eq!(
            serde_json::to_value(closed).unwrap(),
            json!([{
                "id":first.id, "success":true, "finished":"2026-12-01T09:10:00.000Z"
            }])
        );
    }

    #[test]
    fn ambiguous_active_rows_are_hidden_and_only_conflicts_supply_status() {
        let db = database();
        db.set_project_capture(true).unwrap();
        db.connection().execute_batch(r#"INSERT INTO printer_live_usage_sessions
            (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,source,plate_evidence_json)
            VALUES ('a','p','a','2026-01-01','2026-01-01',NULL,'RUNNING',NULL,'BAMBU_LIVE','{"execution":{"file":"https://example.test/private.3mf"}}'),
                   ('b','p','b','invalid','2026-01-01',NULL,'RUNNING',NULL,'BAMBU_LIVE',NULL),
                   ('c','p','c','','','2026-01-01','FAILED',0,'BAMBU_LIVE','{"execution":{"plate":1},"plan":{"plate":2}}'),
                   ('d','p','d','','','2026-01-01','FAILED',0,'BAMBU_LIVE',NULL),
                   ('e','p','e','','','2026-01-01','FAILED',0,'manual','{"conflict":true}'),
                   ('f','p','f','','','2026-01-01','COMPLETED',0,'BAMBU_LIVE','{"conflict":true}')"#).unwrap();
        let capture = db.local_project_capture("p").unwrap();
        assert!(capture.active.is_none());
        assert_eq!(capture.closed.len(), 1);
        assert_eq!(capture.closed[0].id, "c");
        assert!(!capture.closed[0].success);
        assert!(db.local_project_capture("other").unwrap().closed.is_empty());
        db.connection()
            .execute(
                "UPDATE printer_live_usage_sessions SET source='manual' WHERE id='b'",
                [],
            )
            .unwrap();
        let active = db.local_project_capture("p").unwrap().active.unwrap();
        assert_eq!(active.id, "a");
        assert!(active.file.is_none() && active.name.is_none() && active.plate.is_none());
    }
}
