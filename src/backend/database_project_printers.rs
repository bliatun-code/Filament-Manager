//! Printer names change independently of project revisions. Resolve only the
//! runs in the returned projects, without sending the rest of the usage ledger.
use super::database_core::FilamentDatabase;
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

fn journal(key: &str, digest: &str) -> bool {
    let Some(suffix) = key
        .strip_prefix("plates:")
        .and_then(|v| v.strip_prefix(digest))
        .and_then(|v| v.strip_prefix(':'))
    else {
        return false;
    };
    let plate = if let Some(round) = suffix.strip_prefix("round:") {
        let Some((index, plate)) = round.split_once(':') else {
            return false;
        };
        if index.parse::<u32>().is_err() {
            return false;
        }
        plate
    } else {
        suffix
    };
    plate.parse::<u32>().is_ok()
}

fn legacy_runs(reply: &ProjectResponse, missing: &mut BTreeSet<String>) -> BTreeSet<String> {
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
            if !journal(&key, &row.id) {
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
                if event["stage"] == "completed"
                    && run["failed"] != true
                    && (run["grams"].is_null() || run["grams"].as_f64() == Some(0.0))
                    && let Some(id) = run["id"].as_str()
                {
                    missing.insert(id.to_owned());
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
    let runs = legacy_runs(reply, &mut missing);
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
