//! Printer names and late RFID costs can change without a project revision.
//! Resolve only journal-linked jobs. Never send the rest of the usage ledger.
use super::database_core::FilamentDatabase;
use super::database_project_runs::ProjectRun;
use super::{database_project_library::ProjectResponse, database_result::InventoryResult};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
struct Model {
    project: History,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    history_run: Option<String>,
    history_printer_id: Option<String>,
}

fn journal_plate(key: &str, digest: &str) -> Option<u32> {
    let suffix = key
        .strip_prefix("plates:")
        .and_then(|v| v.strip_prefix(digest))
        .and_then(|v| v.strip_prefix(':'))?;
    let plate = if let Some(round) = suffix.strip_prefix("round:") {
        let (index, plate) = round.split_once(':')?;
        index.parse::<u32>().ok()?;
        plate
    } else {
        suffix
    };
    plate.parse().ok()
}

fn legacy_runs(
    reply: &ProjectResponse,
    missing: &mut BTreeSet<String>,
    unpriced: &mut BTreeSet<String>,
) -> BTreeSet<String> {
    let mut runs = BTreeSet::new();
    for row in &reply.rows {
        if row.deleted || row.id == "shared" {
            continue;
        }
        // Skip images and other large model fields while deserializing.
        if let Some(model) = row
            .model
            .as_deref()
            .and_then(|s| serde_json::from_str::<Model>(s).ok())
            && model
                .project
                .history_printer_id
                .as_deref()
                .is_none_or(|id| id.trim().is_empty())
            && let Some(id) = model.project.history_run
        {
            runs.insert(id);
        }
        let Some(prefs) = row
            .preferences
            .as_deref()
            .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(s).ok())
        else {
            continue;
        };
        for (key, raw) in prefs {
            if journal_plate(&key, &row.id).is_none() {
                continue;
            }
            let Ok(data) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if data["version"] != 1 {
                continue;
            }
            for event in data["value"].as_array().into_iter().flatten() {
                let run = &event["run"];
                if let Some(id) = run["id"].as_str() {
                    if event["stage"] == "completed"
                        && run["failed"] != true
                        && (run["grams"].is_null() || run["grams"].as_f64() == Some(0.0))
                    {
                        missing.insert(id.to_owned());
                    } else if run["estimated"].is_boolean()
                        && run["cost"].is_null()
                        && run["grams"].as_f64().is_some_and(|g| g > 0.0)
                    {
                        unpriced.insert(id.to_owned());
                    }
                }
                if run["printerId"]
                    .as_str()
                    .is_none_or(|id| id.trim().is_empty())
                    && let Some(id) = run["id"].as_str()
                {
                    runs.insert(id.to_owned());
                }
            }
        }
    }
    runs
}

fn needs_cost(plate: u32, event: &Value, printer: &str, job: &ProjectRun) -> bool {
    let run = &event["run"];
    let same_result = if job.success {
        event["stage"] == "completed" && (run["failed"].is_null() || run["failed"] == false)
    } else {
        run["failed"] == true
    };
    // Only measured legacy jobs can lack both a plate and a saved printer ID.
    // In that case the Host resolves the printer by the permanent session ID.
    let same_source = match job.estimated {
        Some(false) => {
            job.plate.is_none()
                && run["estimated"] == false
                && (run["printerId"].is_null() || run["printerId"] == printer)
        }
        Some(true) => {
            Some(i64::from(plate)) == job.plate
                && run["estimated"] == true
                && run["printerId"] == printer
        }
        None => false,
    };
    same_result
        && same_source
        && plate > 0
        && run["id"] == job.id
        && run["finished"] == job.finished
        && run["grams"].as_f64() == job.grams
        && run["cost"].is_null()
}

fn include_rfid_costs(
    db: &FilamentDatabase,
    reply: &mut ProjectResponse,
    unpriced: BTreeSet<String>,
) -> InventoryResult<()> {
    // A delta without project edits still needs to refresh open cards. Bound
    // this case separately. A full load checks every linked ID on each page.
    let refresh = reply.rows.is_empty();
    if !refresh && unpriced.is_empty() {
        return Ok(());
    }
    let conn = db.connection();
    let mut sessions = conn.prepare(
        "SELECT id, printer_id FROM printer_live_usage_sessions
         WHERE (?1 OR id IN (SELECT value FROM json_each(?2)))
           AND source='BAMBU_LIVE' AND ((status='COMPLETED' AND success=1) OR (status='FAILED' AND success=0))
           AND plate_estimated_mg>0 AND instr(plate_evidence_json,'\"rfid_linked\"')>0
           AND CASE WHEN json_valid(plate_evidence_json) THEN
             json_extract(plate_evidence_json,'$.rfid_linked')=1
             AND json_extract(plate_evidence_json,'$.file_usage_settled')=1 END
         ORDER BY (SELECT max(part.rowid) FROM printer_live_usage_session_spools part
                   WHERE part.session_id=printer_live_usage_sessions.id) DESC
         LIMIT CASE WHEN ?1 THEN 64 ELSE -1 END",
    )?;
    let unpriced = Value::from_iter(unpriced).to_string();
    let mut candidates = sessions
        .query_map(rusqlite::params![refresh, unpriced], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    // The primary key prefix identifies verified repairs independently of
    // event retention. Never consider an ordinary weight sample a repair.
    let mut measured = conn.prepare(
        "SELECT u.id, u.printer_id FROM printer_live_usage_session_spools part
         CROSS JOIN printer_live_usage_sessions u ON u.id=part.session_id
         WHERE part.id GLOB 'legacy_rfid:*' AND part.id='legacy_rfid:' || part.session_id
           AND (?1 OR u.id IN (SELECT value FROM json_each(?2)))
           AND u.source='BAMBU_LIVE' AND ((u.status='COMPLETED' AND u.success=1) OR (u.status='FAILED' AND u.success=0))
           AND u.plate_evidence_json IS NULL AND u.plate_estimated_mg IS NULL AND u.plate_usage_source IS NULL
           AND part.plate_added_mg IS NULL AND part.used_g>0 AND part.used_g=u.total_used_g
           AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools other
                           WHERE other.session_id=part.session_id AND other.id<>part.id)
         ORDER BY part.rowid DESC LIMIT CASE WHEN ?1 THEN 64 ELSE -1 END",
    )?;
    for row in measured.query_map(rusqlite::params![refresh, unpriced], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (id, printer) = row?;
        candidates.insert(id, printer);
    }
    if candidates.is_empty() {
        return Ok(());
    }
    let linked = Value::from_iter(candidates.keys().cloned()).to_string();
    let mut visit = |project: &str, raw: &str| -> InventoryResult<bool> {
        let Ok(prefs) = serde_json::from_str::<BTreeMap<String, String>>(raw) else {
            return Ok(false);
        };
        for (key, entry) in prefs {
            let Some(plate) = journal_plate(&key, project) else {
                continue;
            };
            let Ok(data) = serde_json::from_str::<Value>(&entry) else {
                continue;
            };
            if data["version"] != 1 {
                continue;
            }
            for event in data["value"].as_array().into_iter().flatten() {
                if let Some(id) = event["run"]["id"].as_str()
                    && let Some(printer) = candidates.get(id)
                    && let Some(job) = db.project_run(printer, id)?
                    && job.cost.is_some()
                    && needs_cost(plate, event, printer, &job)
                {
                    if event["run"]["printerId"].is_null() {
                        reply.run_printers.insert(id.to_owned(), printer.clone());
                    }
                    reply
                        .run_usage
                        .insert(id.to_owned(), (printer.clone(), job));
                    candidates.remove(id);
                    if candidates.is_empty() {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    };
    if refresh {
        // One pass over journal text, and never load model data or images.
        let mut journals = conn.prepare(
            "SELECT id, preferences FROM project_library WHERE deleted=0 AND id<>'shared'
             AND preferences IS NOT NULL AND EXISTS (
                 SELECT 1 FROM json_each(?1) WHERE instr(project_library.preferences,value)>0
             )",
        )?;
        let mut rows = journals.query([linked])?;
        while let Some(row) = rows.next()? {
            if visit(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?)? {
                break;
            }
        }
    } else {
        for row in &reply.rows {
            if !row.deleted
                && row.id != "shared"
                && let Some(raw) = row.preferences.as_deref()
                && visit(&row.id, raw)?
            {
                break;
            }
        }
    }
    Ok(())
}

pub(super) fn include_printers(
    db: &FilamentDatabase,
    reply: &mut ProjectResponse,
) -> InventoryResult<()> {
    let conn = db.connection();
    // Send the current names even on an empty changes page. No project edits,
    // credentials, AMS data or printer connections are needed for a rename.
    let mut printers = conn.prepare("SELECT id, name FROM printers")?;
    reply.printer_names = Some(
        printers
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?,
    );
    let mut missing = BTreeSet::new();
    let mut unpriced = BTreeSet::new();
    let runs = legacy_runs(reply, &mut missing, &mut unpriced);
    include_rfid_costs(db, reply, unpriced)?;
    if !missing.is_empty() {
        let mut sessions = conn.prepare(
            "SELECT id, printer_id FROM printer_live_usage_sessions
             WHERE id IN (SELECT value FROM json_each(?1))
              AND status='COMPLETED' AND success=1 AND plate_estimated_mg IS NOT NULL
              AND json_valid(plate_evidence_json) AND json_extract(plate_evidence_json,'$.history_only')=1"
        )?;
        let mut ids = sessions.query([Value::from_iter(missing).to_string()])?;
        while let Some(row) = ids.next()? {
            let (id, printer) = (row.get::<_, String>(0)?, row.get::<_, String>(1)?);
            if let Some(run) = db.project_run(&printer, &id)? {
                reply.run_usage.insert(id, (printer, run));
            }
        }
    }
    if !runs.is_empty() {
        // The session primary key is permanent. The recent-jobs window, display
        // names, filenames and dates cannot identify an old printer reliably.
        let mut sessions = conn.prepare(
            "SELECT id, printer_id FROM printer_live_usage_sessions
             WHERE id IN (SELECT value FROM json_each(?1))",
        )?;
        reply.run_printers = sessions
            .query_map([Value::from_iter(runs).to_string()], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        database_core::FilamentDatabase,
        database_project_library::{ProjectPatch, ProjectRequest, TrashAction},
    };
    use serde_json::json;

    #[test]
    fn repaired_ams_price_follows_the_exact_legacy_session_without_a_plate_or_journal_edit() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Renamed", 1, 4)
            .unwrap();
        let conn = db.connection();
        conn.execute_batch(
            "INSERT INTO printer_live_usage_sessions
              (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,total_used_g)
             VALUES ('job','p','one','2026-06-01','2026-06-02','2026-06-02','COMPLETED',1,110);
             INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor,hex_color)
             VALUES ('abs','ABS','ABS','Yellow','Generic','#FFC72C');
             INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g,purchase_price,purchase_currency)
             VALUES ('roll','abs','IN_STOCK','OWNED',1000,510,339,'NOK');
             INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g)
             VALUES ('ordinary','job','roll',110);",
        ).unwrap();
        let id = "b".repeat(64);
        let receipt = json!({"id":"job","printer":"Original","finished":"2026-06-02T00:00:00.000Z",
            "grams":110,"estimated":false,"cost":null});
        let prefs = |stage: &str, run: &Value| {
            BTreeMap::from([(
                format!("plates:{id}:1"),
                json!({"version":1,"value":[{"stage":stage,"run":run}]}).to_string(),
            )])
        };
        let preferences = prefs("completed", &receipt);
        db.project_library(&ProjectRequest::Save {
            entries: vec![ProjectPatch {
                id: id.clone(),
                preferences: Some(preferences.clone()),
                model: Some(json!({"project":{"digest":id,"historyRun":"job","filename":"Clip.3mf","plates":[]},
                    "saved":1,"archived":false}).to_string()),
                ..Default::default()
            }],
        }).unwrap();
        let changes = |after| {
            db.project_library(&ProjectRequest::Changes { after })
                .unwrap()
        };
        assert!(changes(0).run_usage.is_empty());
        conn.execute_batch("UPDATE printer_live_usage_session_spools SET id='legacy_rfid:other'")
            .unwrap();
        assert!(changes(1).run_usage.is_empty());
        conn.execute_batch("UPDATE printer_live_usage_session_spools SET id='legacy_rfid:job'")
            .unwrap();
        let delta = changes(1);
        assert!(delta.rows.is_empty());
        let (printer, job) = &delta.run_usage["job"];
        assert_eq!(printer, "p");
        assert_eq!(delta.run_printers["job"], "p");
        assert_eq!(
            (job.estimated, job.plate, job.grams),
            (Some(false), None, Some(110.0))
        );
        assert!((job.cost.as_ref().unwrap()["NOK"] - 37.29).abs() < 1e-9);
        let all = changes(0);
        assert_eq!(all.run_usage.len(), 1);
        assert_eq!(
            all.rows[0].preferences,
            Some(serde_json::to_string(&preferences).unwrap())
        );
        assert_eq!(all.rows[0].revision, 1);
        for (field, value) in [
            ("printerId", json!("other")),
            ("id", json!("other")),
            ("estimated", json!(true)),
            ("grams", json!(109)),
            ("finished", json!("2026-06-02T00:00:01.000Z")),
            ("failed", json!(true)),
            ("cost", json!({"NOK":0})),
        ] {
            let mut other = receipt.clone();
            other[field] = value;
            assert!(
                !needs_cost(1, &json!({"stage":"completed","run":other}), printer, job),
                "{field}"
            );
        }
        for mutation in [
            "UPDATE printer_live_usage_sessions SET plate_evidence_json='{}'",
            "UPDATE printer_live_usage_sessions SET total_used_g=109",
            "UPDATE printer_live_usage_session_spools SET plate_added_mg=110000",
            "UPDATE filament_spools SET purchase_price=NULL",
        ] {
            conn.execute_batch("SAVEPOINT invalid_link").unwrap();
            conn.execute_batch(mutation).unwrap();
            assert!(changes(1).run_usage.is_empty(), "{mutation}");
            conn.execute_batch("ROLLBACK TO invalid_link; RELEASE invalid_link")
                .unwrap();
        }
        conn.execute_batch("UPDATE printer_live_usage_sessions SET status='FAILED',success=0")
            .unwrap();
        assert!(changes(1).run_usage.is_empty());
        let mut failed = receipt;
        failed["failed"] = json!(true);
        conn.execute(
            "UPDATE project_library SET preferences=?1",
            [serde_json::to_string(&prefs("planned", &failed)).unwrap()],
        )
        .unwrap();
        assert!(!changes(1).run_usage["job"].1.success);
    }

    #[test]
    fn late_rfid_cost_requires_an_exact_unpriced_link_and_refreshes_without_a_revision() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("a", "P1S", "Desk", 1, 4)
            .unwrap();
        db.connection().execute_batch(r#"
            INSERT INTO printer_live_usage_sessions
              (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,
               plate_usage_source,plate_estimated_mg,total_used_g,plate_evidence_json)
            VALUES ('job','a','one','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1,
               'plate',2510,3,'{"execution":{"plate":2},"plan":{"plate":2,"total_mg":2510},"file_usage_settled":true}');
            INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor,hex_color)
             VALUES ('pla','PLA','Basic','Red','Generic','#C12E1F');
            INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g,purchase_price,purchase_currency)
             VALUES ('roll','pla','IN_STOCK','OWNED',1000,997,200,'NOK');"#).unwrap();
        let id = "c".repeat(64);
        let receipt = json!({"id":"job","printerId":"a","finished":"2026-01-02T00:00:00.000Z",
            "grams":2.51,"estimated":true,"cost":null});
        let prefs = |plate, run: &Value| {
            BTreeMap::from([(
                format!("plates:{id}:round:1:{plate}"),
                json!({"version":1,"value":[{"stage":"completed","run":run}]}).to_string(),
            )])
        };
        let preferences = prefs(2, &receipt);
        db.project_library(&ProjectRequest::Save {
            entries: vec![ProjectPatch {
                id: id.clone(),
                preferences: Some(preferences.clone()),
                model: Some(
                    json!({"project":{"digest":id,"filename":"One.3mf","plates":[]},
                "saved":1, "archived":true})
                    .to_string(),
                ),
                ..Default::default()
            }],
        })
        .unwrap();
        let changes = |after| {
            db.project_library(&ProjectRequest::Changes { after })
                .unwrap()
        };
        assert!(changes(0).run_usage.is_empty());
        db.connection().execute_batch(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES('use','job','roll',3,2510);"
        ).unwrap();
        assert!(changes(0).run_usage.is_empty());
        db.connection().execute_batch(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.rfid_linked',json('true'));"
        ).unwrap();
        let delta = changes(1);
        assert!(delta.rows.is_empty());
        let (printer, run) = &delta.run_usage["job"];
        assert_eq!(printer, "a");
        assert_eq!(run.grams, Some(2.51));
        assert!((run.cost.as_ref().unwrap()["NOK"] - 0.502).abs() < 1e-9);
        let all = changes(0);
        assert_eq!(all.run_usage.len(), 1);
        assert_eq!(all.rows[0].revision, 1);
        assert_eq!(
            all.rows[0].preferences,
            Some(serde_json::to_string(&preferences).unwrap())
        );
        let matches = |plate, event: &Value| {
            needs_cost(
                plate,
                &json!({"stage":"completed", "run":event}),
                printer,
                run,
            )
        };
        assert!(!matches(1, &receipt));
        for (field, value) in [
            ("printerId", json!("b")),
            ("id", json!("another")),
            ("finished", json!("2026-01-01T00:00:00.000Z")),
            ("estimated", json!(false)),
            ("failed", json!(true)),
            ("cost", json!({"NOK":0})),
            ("grams", json!(2.5)),
        ] {
            let mut other = receipt.clone();
            other[field] = value;
            assert!(!matches(2, &other), "{field}");
        }
        db.connection()
            .execute(
                "UPDATE printer_live_usage_sessions SET status='FAILED',success=0",
                [],
            )
            .unwrap();
        assert!(changes(1).run_usage.is_empty());
        let mut failed = receipt.clone();
        failed["failed"] = json!(true);
        let failed_prefs = BTreeMap::from([(
            format!("plates:{id}:2"),
            json!({"version":1,"value":[{"stage":"planned","run":failed}]}).to_string(),
        )]);
        db.connection()
            .execute(
                "UPDATE project_library SET preferences=?1",
                [serde_json::to_string(&failed_prefs).unwrap()],
            )
            .unwrap();
        assert!(!changes(0).run_usage["job"].1.success);
        assert!(!changes(1).run_usage["job"].1.success);
        db.connection()
            .execute("UPDATE project_library SET deleted=1 WHERE id=?1", [&id])
            .unwrap();
        assert!(changes(1).run_usage.is_empty());
    }

    #[test]
    fn rename_resolves_only_referenced_runs_across_rounds_without_editing_projects() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("a", "P1S", "Brutus", 1, 4)
            .unwrap();
        db.upsert_printer_with_ams("b", "P3C", "Desk", 1, 7)
            .unwrap();
        db.connection()
            .execute_batch(
                "INSERT INTO printer_live_usage_sessions
             (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success) VALUES
             ('early','a','one','2025-01-01','2025-01-02','2025-01-02','COMPLETED',1),
             ('late','a','two','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1),
             ('failed','b','one','2026-01-01','2026-01-02','2026-01-02','FAILED',0);
             WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n<150)
             INSERT INTO printer_live_usage_sessions
             (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success)
             SELECT 'other'||n,'a',n,'2026-05-01','2026-05-02','2026-05-02','COMPLETED',1
             FROM series;",
            )
            .unwrap();
        let recent = db.recent_project_runs("a").unwrap();
        assert_eq!(recent.len(), 150);
        assert!(recent.iter().all(|run| run.id != "early"));

        let id = "c".repeat(64);
        let model = json!({"project":{"digest":id,"filename":"snow.3mf","plates":[],
            "historyRun":"early","printer":"Brutus"},"saved":1,"archived":true})
        .to_string();
        let journal = |run| json!({"version":1,"value":[{"run":run}]}).to_string();
        let prefs = BTreeMap::from([
            (
                format!("plates:{id}:1"),
                journal(json!({"id":"failed","failed":true,"printer":"Brutus"})),
            ),
            (
                format!("plates:{id}:round:2:3"),
                journal(json!({"id":"late","printer":"Brutus"})),
            ),
            (
                format!("plates:{id}:round:2:4"),
                journal(json!({"id":"unknown","printer":"Brutus"})),
            ),
            (
                format!("plates:{id}:round:2:note"),
                journal(json!({"id":"other1"})),
            ),
            (
                format!("plates:{id}:2"),
                journal(json!({"id":"other2","printerId":"a"})),
            ),
        ]);
        let save = |entry| {
            db.project_library(&ProjectRequest::Save {
                entries: vec![entry],
            })
            .unwrap()
        };
        let changes = |after| {
            db.project_library(&ProjectRequest::Changes { after })
                .unwrap()
        };
        save(ProjectPatch {
            id: id.clone(),
            model: Some(model.clone()),
            preferences: Some(prefs.clone()),
            ..Default::default()
        });
        let before = changes(0);
        assert_eq!(before.printer_names.unwrap()["a"], "Brutus");
        assert_eq!(
            before.run_printers,
            BTreeMap::from([
                ("early".into(), "a".into()),
                ("failed".into(), "b".into()),
                ("late".into(), "a".into())
            ])
        );

        db.upsert_printer_with_ams("a", "P1S", "Desk", 1, 4)
            .unwrap();
        let delta = changes(1);
        assert!(delta.rows.is_empty() && delta.run_printers.is_empty());
        assert_eq!(
            delta.printer_names.unwrap(),
            BTreeMap::from([("a".into(), "Desk".into()), ("b".into(), "Desk".into())])
        );
        let all = changes(0);
        assert_eq!(all.rows[0].revision, 1);
        assert_eq!(all.rows[0].model.as_ref(), Some(&model));
        assert_eq!(
            all.rows[0].preferences,
            Some(serde_json::to_string(&prefs).unwrap())
        );

        let trash = |expected, action| {
            save(ProjectPatch {
                id: id.clone(),
                expected,
                trash: Some(action),
                ..Default::default()
            })
        };
        trash(1, TrashAction::Move);
        assert!(changes(0).run_printers.is_empty());
        let restored = trash(2, TrashAction::Restore);
        assert_eq!(restored.run_printers, before.run_printers);
        assert_eq!(restored.printer_names.unwrap()["a"], "Desk");
    }

    #[test]
    fn replies_without_a_printer_directory_remain_compatible() {
        let original =
            json!({"rows":[],"more":false,"revisions":{},"original":null,"trash_supported":true});
        let reply: ProjectResponse = serde_json::from_value(original.clone()).unwrap();
        assert!(reply.printer_names.is_none() && reply.run_printers.is_empty());
        assert_eq!(serde_json::to_value(reply).unwrap(), original);
    }
}
