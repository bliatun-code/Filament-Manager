//! Printer names and spool prices can change without a project revision.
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

#[derive(Default)]
struct JournalLinks {
    owners: BTreeSet<String>,
    missing: BTreeSet<String>,
    unpriced: BTreeMap<String, Vec<(u32, Value)>>,
}

#[derive(Deserialize)]
struct Journal {
    version: u32,
    value: Vec<Value>,
}

impl JournalLinks {
    fn collect(&mut self, project: &str, raw: &str, on_page: bool) {
        let Ok(prefs) = serde_json::from_str::<BTreeMap<String, String>>(raw) else {
            return;
        };
        for (key, entry) in prefs {
            let Some(plate) = journal_plate(&key, project) else {
                continue;
            };
            let Ok(journal) = serde_json::from_str::<Journal>(&entry) else {
                continue;
            };
            if journal.version != 1 {
                continue;
            }
            for event in journal.value {
                let run = &event["run"];
                let Some(id) = run["id"].as_str() else {
                    continue;
                };
                if on_page
                    && run["printerId"]
                        .as_str()
                        .is_none_or(|id| id.trim().is_empty())
                {
                    self.owners.insert(id.to_owned());
                }
                if event["stage"] == "completed"
                    && run["failed"] != true
                    && (run["grams"].is_null() || run["grams"].as_f64() == Some(0.0))
                {
                    self.missing.insert(id.to_owned());
                } else if run["estimated"].is_boolean()
                    && run["cost"].is_null()
                    && run["grams"].as_f64().is_some_and(|g| g > 0.0)
                {
                    self.unpriced
                        .entry(id.to_owned())
                        .or_default()
                        .push((plate, event));
                }
            }
        }
    }
}

fn journal_links(
    db: &FilamentDatabase,
    reply: &ProjectResponse,
    after: i64,
) -> InventoryResult<JournalLinks> {
    let mut links = JournalLinks::default();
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
            links.owners.insert(id);
        }
        if let Some(raw) = row.preferences.as_deref() {
            links.collect(&row.id, raw, true);
        }
    }
    if after > 0 && !reply.more {
        // A price edit doesn't advance the project revision. On the last
        // page, also check older journals, even if another project changed.
        let mut journals = db.connection().prepare(
            "SELECT id, preferences FROM project_library WHERE deleted=0 AND id<>'shared'
             AND revision<=?1 AND preferences IS NOT NULL",
        )?;
        let mut rows = journals.query([after])?;
        while let Some(row) = rows.next()? {
            links.collect(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?, false);
        }
    }
    Ok(links)
}

fn needs_cost(plate: u32, event: &Value, printer: &str, job: &ProjectRun, repaired: bool) -> bool {
    let run = &event["run"];
    let same_result = if job.success {
        event["stage"] == "completed" && (run["failed"].is_null() || run["failed"] == false)
    } else {
        run["failed"] == true
    };
    // Only measured legacy jobs can lack both a plate and a saved printer ID.
    // In that case the Host resolves the printer by the permanent session ID.
    let same_source = match job.estimated {
        Some(false) if job.plate.is_none() => {
            run["estimated"] == false
                && (run["printerId"] == printer || (repaired && run["printerId"].is_null()))
        }
        Some(estimated) => {
            Some(i64::from(plate)) == job.plate
                && run["estimated"] == estimated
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

fn include_missing_costs(
    db: &FilamentDatabase,
    reply: &mut ProjectResponse,
    unpriced: BTreeMap<String, Vec<(u32, Value)>>,
) -> InventoryResult<()> {
    if unpriced.is_empty() {
        return Ok(());
    }
    // The session identifies the print, regardless of how it was linked.
    // Use the same mass basis as statistics. Only a verified legacy repair
    // can supply a missing printer ID on a measured receipt.
    let mut sessions = db.connection().prepare(&format!(
        "WITH {} SELECT u.id, u.printer_id,
            u.plate_evidence_json IS NULL AND u.plate_usage_source IS NULL
            AND u.plate_estimated_mg IS NULL AND EXISTS (
                SELECT 1 FROM printer_live_usage_session_spools part
                WHERE part.session_id=u.id AND part.id='legacy_rfid:' || u.id
                  AND part.used_g=u.total_used_g AND part.plate_added_mg IS NULL
                  AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools other
                                  WHERE other.session_id=u.id AND other.id<>part.id))
         FROM live_jobs u
         WHERE u.id IN (SELECT value FROM json_each(?1)) AND u.source='BAMBU_LIVE'
           AND EXISTS (SELECT 1 FROM printer_live_usage_session_spools part WHERE part.session_id=u.id)
           AND (u.file_mg>0 OR (u.total_used_g>0 AND (
                u.plate_usage_source IN ('observed_weight','plate_with_observed_weight')
                OR (u.plate_estimated_mg IS NULL AND u.plate_usage_source IS NULL
                    AND NOT EXISTS (SELECT 1 FROM printer_live_usage_session_spools part
                                    WHERE part.session_id=u.id AND part.plate_added_mg IS NOT NULL)))))",
        super::statistics::LIVE_JOB_MASS
    ))?;
    let mut rows = sessions.query([Value::from_iter(unpriced.keys().cloned()).to_string()])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let printer: String = row.get(1)?;
        let repaired: bool = row.get(2)?;
        // A cost exists only when priced allocations account for the entire
        // recorded mass. Absence from a page alone cannot invalidate a cost.
        if let Some(job) = db.project_run(&printer, &id)?
            && unpriced[&id]
                .iter()
                .any(|(plate, event)| needs_cost(*plate, event, &printer, &job, repaired))
        {
            if job.cost.is_none() {
                reply.run_cost_missing.push(id);
                continue;
            }
            if repaired {
                reply.run_printers.insert(id.clone(), printer.clone());
            }
            reply.run_usage.insert(id, (printer, job));
        }
    }
    Ok(())
}

pub(super) fn include_printers(
    db: &FilamentDatabase,
    reply: &mut ProjectResponse,
    after: i64,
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
    let JournalLinks {
        owners,
        missing,
        unpriced,
    } = journal_links(db, reply, after)?;
    include_missing_costs(db, reply, unpriced)?;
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
    if !owners.is_empty() {
        // The session primary key is permanent. The recent-jobs window, display
        // names, filenames and dates cannot identify an old printer reliably.
        let mut sessions = conn.prepare(
            "SELECT id, printer_id FROM printer_live_usage_sessions
             WHERE id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = sessions.query([Value::from_iter(owners).to_string()])?;
        while let Some(row) = rows.next()? {
            reply.run_printers.insert(row.get(0)?, row.get(1)?);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{
        database_core::FilamentDatabase,
        database_project_library::{ProjectPatch, ProjectRequest, TrashAction},
        purchase_receipt_metadata::PurchaseReceiptMetadata,
    };
    use serde_json::json;

    #[test]
    fn pricing_the_last_roll_completes_old_sliced_and_measured_costs_on_read_only_refresh() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Desk", 1, 4)
            .unwrap();
        let conn = db.connection();
        conn.execute_batch(r#"
            INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor,hex_color)
            VALUES ('pla','PLA','Basic','White','Generic','#FFFFFF');
            INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g,purchase_price,purchase_currency)
            VALUES ('a','pla','IN_STOCK','OWNED',1000,100,300,'NOK'),
                   ('b','pla','IN_STOCK','OWNED',1000,200,300,'NOK'),
                   ('c','pla','IN_STOCK','OWNED',1000,300,300,'NOK'),
                   ('support','pla','IN_STOCK','OWNED',250,125,NULL,NULL);
            INSERT INTO printer_live_usage_sessions
              (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,
               plate_usage_source,plate_estimated_mg,total_used_g,plate_evidence_json)
            VALUES ('file','p','one','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1,
                    'plate',82040,82,'{"execution":{"plate":1},"plan":{"plate":1,"total_mg":82040},"file_usage_settled":true}'),
                   ('scale','p','two','2026-01-01','2026-01-02','2026-01-02','FAILED',0,
                    NULL,NULL,3,NULL);
            INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
            VALUES ('1','file','a',51,51510),('2','file','b',19,19250),('3','file','c',10,9610),
                   ('4','file','support',2,1670),('5','scale','support',3,NULL);
            WITH RECURSIVE later(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM later WHERE n<160)
            INSERT INTO printer_live_usage_sessions
              (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,
               plate_usage_source,plate_estimated_mg,total_used_g,plate_evidence_json)
            SELECT 'later'||n,'p',n,'2026-02-01','2026-02-02','2026-02-02','COMPLETED',1,
                   'plate',1000,1,'{"execution":{"plate":1},"file_usage_settled":true,"rfid_linked":true}' FROM later;
            INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
            SELECT id,id,'support',1,1000 FROM printer_live_usage_sessions WHERE id LIKE 'later%';
            "#).unwrap();
        let id = "d".repeat(64);
        let finished = "2026-01-02T00:00:00.000Z";
        let journal = json!({"version":1,"value":[
            {"stage":"planned","run":{"id":"scale","printerId":"p","failed":true,
                "estimated":false,"finished":finished,"grams":3}},
            {"stage":"completed","run":{"id":"file","printerId":"p","automatic":true,
                "estimated":true,"finished":finished,"grams":82.04,"cost":null}}
        ]});
        db.project_library(&ProjectRequest::Save {
            entries: vec![ProjectPatch {
                id: id.clone(),
                preferences: Some(BTreeMap::from([(
                    format!("plates:{id}:1"),
                    journal.to_string(),
                )])),
                model: Some(
                    json!({"project":{"digest":id,"filename":"One.3mf","plates":[]},
                    "saved":1,"archived":false})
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
        let before = changes(0);
        assert!(before.run_usage.is_empty() && changes(1).run_usage.is_empty());
        conn.execute_batch("INSERT INTO project_library(id,revision) VALUES('shared',2)")
            .unwrap();
        db.update_spool_purchase_metadata(
            "support",
            &PurchaseReceiptMetadata {
                purchase_price: Some(100.0),
                purchase_currency: Some("NOK".into()),
                ..Default::default()
            },
        )
        .unwrap();
        conn.execute_batch("PRAGMA query_only=ON").unwrap();
        for after in [1, 2, 2, 0] {
            let result = changes(after);
            assert_eq!(result.rows.is_empty(), after == 2);
            assert!(result.run_cost_missing.is_empty());
            assert_eq!(result.run_usage.len(), 2);
            for (job, expected) in [("file", 80.37 * 0.3 + 1.67 * 0.4), ("scale", 3.0 * 0.4)] {
                let actual = result.run_usage[job].1.cost.as_ref().unwrap()["NOK"];
                assert!((actual - expected).abs() < 1e-9);
            }
        }
        assert_eq!(changes(0).rows[0].preferences, before.rows[0].preferences);
        conn.execute_batch("PRAGMA query_only=OFF").unwrap();
        db.update_spool_purchase_metadata("support", &PurchaseReceiptMetadata::default())
            .unwrap();
        let cleared = changes(2);
        assert!(cleared.run_usage.is_empty());
        assert_eq!(
            cleared
                .run_cost_missing
                .into_iter()
                .collect::<BTreeSet<_>>(),
            BTreeSet::from(["file".to_owned(), "scale".to_owned()])
        );
        assert_eq!(
            conn.query_row(
                "SELECT remaining_g FROM filament_spools WHERE id='support'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            125
        );
    }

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
                !needs_cost(
                    1,
                    &json!({"stage":"completed","run":other}),
                    printer,
                    job,
                    true
                ),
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
    fn late_cost_requires_an_exact_unpriced_link_and_refreshes_with_or_without_rfid() {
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
        assert_eq!(changes(0).run_usage.len(), 1);
        assert_eq!(changes(1).run_usage.len(), 1);
        let conn = db.connection();
        for mutation in [
            "UPDATE printer_live_usage_session_spools SET plate_added_mg=2509",
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.file_usage_settled',0)",
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.conflict',1)",
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.plan.plate',1)",
        ] {
            conn.execute_batch("SAVEPOINT incomplete").unwrap();
            conn.execute_batch(mutation).unwrap();
            assert!(changes(1).run_usage.is_empty(), "{mutation}");
            conn.execute_batch("ROLLBACK TO incomplete; RELEASE incomplete").unwrap();
        }
        // Older settlements can have a plan, yet use whole recorded grams.
        conn.execute_batch(
            "SAVEPOINT observed;
             UPDATE printer_live_usage_sessions SET plate_usage_source='plate_with_observed_weight',
                plate_evidence_json=json_set(plate_evidence_json,'$.file_usage_settled',0);",
        )
        .unwrap();
        assert!(changes(1).run_usage.is_empty());
        let mut whole = receipt.clone();
        whole["grams"] = json!(3);
        for measured in [false, true] {
            if measured {
                conn.execute_batch("UPDATE printer_live_usage_sessions SET plate_usage_source='observed_weight',
                    plate_estimated_mg=NULL; UPDATE printer_live_usage_session_spools SET plate_added_mg=NULL;").unwrap();
                whole["estimated"] = json!(false);
            }
            for plate in [1, 2] {
                conn.execute(
                    "UPDATE project_library SET preferences=?1",
                    [serde_json::to_string(&prefs(plate, &whole)).unwrap()],
                )
                .unwrap();
                let priced = changes(1).run_usage;
                assert_eq!(priced.contains_key("job"), plate == 2);
                if plate == 2 {
                    assert!((priced["job"].1.cost.as_ref().unwrap()["NOK"] - 0.6).abs() < 1e-9);
                }
            }
        }
        conn.execute_batch("ROLLBACK TO observed; RELEASE observed")
            .unwrap();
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
                false,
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
