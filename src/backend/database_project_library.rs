//! One authoritative revision for a project, its journal, photos and source.
//! A partial patch never needs to transfer the original file.
use super::{
    database_core::FilamentDatabase,
    database_plate_usage::{ProjectSlice, SavedUsage},
    database_result::{InventoryError, InventoryResult},
    project_files,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProjectRequest {
    Changes { after: i64 },
    Original { id: String, revision: i64 },
    Save { entries: Vec<ProjectPatch> },
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TrashAction {
    Move,
    Restore,
    Purge,
}

#[derive(Serialize, Deserialize)]
pub struct TrashEntry {
    pub title: String,
    pub filename: String,
    pub at: i64,
    pub photos: i64,
    pub original: bool,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct ProjectPatch {
    pub id: String,
    pub expected: i64,
    pub model: Option<String>,
    pub preferences: Option<BTreeMap<String, String>>,
    pub album: Option<String>,
    pub original: Option<String>,
    pub remove: bool,
    // Older Hosts reject the unknown field rather than performing an irreversible delete.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trash: Option<TrashAction>,
    pub ignore: Vec<String>,
    /// Prepared by the authority after parsing the export. Never deserialize
    /// a ready-made plan or a client timestamp from a desktop request.
    #[serde(skip)]
    pub usage_slice: Option<ProjectSlice>,
}

#[derive(Serialize, Deserialize, Default)]
pub struct ProjectResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_usage: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub usage_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_usage: Option<SavedUsage>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub run_usage: BTreeMap<String, (String, super::database_project_runs::ProjectRun)>,
    /// Only explicitly checked links can invalidate a previously derived price.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub run_cost_missing: Vec<String>,
    #[serde(default)]
    pub trash_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub printer_names: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub run_printers: BTreeMap<String, String>,
    pub rows: Vec<ProjectRow>,
    pub more: bool,
    pub revisions: BTreeMap<String, i64>,
    pub original: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct ProjectRow {
    pub id: String,
    pub revision: i64,
    pub model: Option<String>,
    pub preferences: Option<String>,
    pub album: Option<String>,
    pub has_original: bool,
    pub deleted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trash: Option<TrashEntry>,
}

fn invalid() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "common.invalid_request",
        message: "Invalid project data".into(),
    }
}

fn conflict() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "project.conflict",
        message: "Project revision changed".into(),
    }
}

pub(crate) fn digest(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl ProjectPatch {
    pub(crate) fn validate(&self) -> InventoryResult<()> {
        let shared = self.id == "shared";
        if self.trash.is_some()
            && (shared
                || self.remove
                || self.model.is_some()
                || self.album.is_some()
                || self.preferences.is_some()
                || self.original.is_some()
                || (self.trash != Some(TrashAction::Move) && !self.ignore.is_empty()))
        {
            return Err(invalid());
        }
        if (!shared && !digest(&self.id))
            || self.expected < 0
            || (shared
                && (self.model.is_some()
                    || self.album.is_some()
                    || self.original.is_some()
                    || self.remove))
            || (self.remove
                && (self.model.is_some()
                    || self.album.is_some()
                    || self.preferences.is_some()
                    || self.original.is_some()))
            || self.ignore.len() > 10000
            || self
                .ignore
                .iter()
                .any(|s| s.is_empty() || s.len() > 512 || s.chars().any(char::is_control))
        {
            return Err(invalid());
        }
        if let Some(slice) = &self.usage_slice
            && (shared
                || self.trash.is_some()
                || self.remove
                || !slice.valid()
                || (self.model.is_none() && self.preferences.is_none()))
        {
            return Err(invalid());
        }
        if let Some(raw) = &self.model {
            let model: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
            if model.pointer("/project/digest").and_then(Value::as_str) != Some(&self.id)
                || !model
                    .pointer("/project/plates")
                    .is_some_and(Value::is_array)
                || !model
                    .pointer("/project/filename")
                    .is_some_and(Value::is_string)
                || !model["saved"].is_number()
                || !model["archived"].is_boolean()
            {
                return Err(invalid());
            }
        }
        if let Some(raw) = &self.album {
            let album: Value = serde_json::from_str(raw).map_err(|_| invalid())?;
            if album["digest"].as_str() != Some(&self.id)
                || !album["revision"].is_u64()
                || !album["images"]
                    .as_array()
                    .is_some_and(|a| a.iter().all(Value::is_string))
            {
                return Err(invalid());
            }
        }
        if let Some(prefs) = &self.preferences {
            for (key, value) in prefs {
                let allowed = if shared {
                    matches!(key.as_str(), "projects" | "amsTrash") || key.starts_with("revision:")
                } else {
                    key.starts_with(&format!("plates:{}:", self.id))
                };
                if !allowed
                    || key.len() > 4096
                    || value.len() > 65536
                    || serde_json::from_str::<Value>(value).is_err()
                {
                    return Err(invalid());
                }
            }
        }
        Ok(())
    }
}

// A removed model holds its document until explicit purge. Only small labels
// cross the wire while in Trash, including for older Clients. A purged item
// keeps just the revision tombstone to prevent stale re-import.
fn rows_sql(filter: &str) -> String {
    format!(
        "SELECT id,revision,model,preferences,album,{},deleted,
         CASE WHEN deleted=1 THEN coalesce(json_array_length(album,'$.images'),0) ELSE 0 END
         FROM project_library {filter}",
        project_files::REFERENCE_SQL
    )
}

fn read_project(
    conn: &rusqlite::Connection,
    row: &rusqlite::Row<'_>,
) -> InventoryResult<ProjectRow> {
    let id: String = row.get(0)?;
    let deleted: bool = row.get(6)?;
    let original = row
        .get::<_, Option<String>>(5)?
        .is_some_and(|stored| project_files::is_available(conn, &stored));
    let trash = if deleted && !matches!(row.get_ref(2)?, rusqlite::types::ValueRef::Null) {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Label {
            filename: String,
            history_name: Option<String>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Stored {
            project: Label,
            trashed_at: i64,
        }
        let model: Stored =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| invalid())?;
        if !(1..=8_640_000_000_000_000).contains(&model.trashed_at) {
            return Err(invalid());
        }
        let title = row
            .get::<_, Option<String>>(3)?
            .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(&s).ok())
            .and_then(|prefs| {
                serde_json::from_str::<Value>(prefs.get(&format!("plates:{id}:name"))?).ok()
            })
            .and_then(|v| v.pointer("/value/name")?.as_str().map(str::to_owned))
            .filter(|s| !s.trim().is_empty())
            .or(model.project.history_name)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| model.project.filename.clone());
        Some(TrashEntry {
            title,
            filename: model.project.filename,
            at: model.trashed_at,
            photos: row.get(7)?,
            original,
        })
    } else {
        None
    };
    Ok(ProjectRow {
        id,
        revision: row.get(1)?,
        model: if deleted { None } else { row.get(2)? },
        preferences: if deleted { None } else { row.get(3)? },
        album: if deleted { None } else { row.get(4)? },
        has_original: !deleted && original,
        deleted,
        trash,
    })
}

fn change_trash(
    conn: &rusqlite::Connection,
    id: &str,
    revision: i64,
    action: TrashAction,
) -> InventoryResult<ProjectRow> {
    let sql = match action {
        TrashAction::Move => {
            "UPDATE project_library SET revision=?1,deleted=1,
            model=json_set(model,'$.trashedAt',unixepoch()*1000)
            WHERE id=?2 AND deleted=0 AND model IS NOT NULL"
        }
        TrashAction::Restore => {
            "UPDATE project_library SET revision=?1,deleted=0,
            model=json_remove(model,'$.trashedAt')
            WHERE id=?2 AND deleted=1 AND model IS NOT NULL"
        }
        TrashAction::Purge => {
            "UPDATE project_library SET revision=?1,model=NULL,preferences=NULL,
            album=NULL,original=NULL,usage_slice=NULL WHERE id=?2 AND deleted=1 AND model IS NOT NULL"
        }
    };
    if conn.execute(sql, params![revision, id])? != 1 {
        return Err(conflict());
    }
    let mut stmt = conn.prepare(&rows_sql("WHERE id=?"))?;
    let mut rows = stmt.query([id])?;
    read_project(conn, rows.next()?.ok_or_else(conflict)?)
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct LibraryCounts {
    pub projects: i64,
    pub photos: i64,
    pub originals: i64,
    pub plates: i64,
    pub printers: i64,
}

impl FilamentDatabase {
    pub fn library_counts(&self) -> InventoryResult<LibraryCounts> {
        let conn = self.connection();
        let mut originals = 0;
        let mut stored = conn.prepare(&format!(
            "SELECT {} FROM project_library WHERE deleted=0 AND original IS NOT NULL",
            project_files::REFERENCE_SQL
        ))?;
        for stored in stored.query_map([], |row| row.get::<_, String>(0))? {
            originals += i64::from(project_files::is_available(conn, &stored?));
        }
        Ok(conn.query_row(
            "SELECT count(model) + coalesce(sum(CASE WHEN id='shared' THEN
                json_array_length(json_extract(preferences,'$.projects'),'$.value') END),0),
                coalesce(sum(json_array_length(album,'$.images')),0),
                (SELECT count(*) FROM project_plate_archive), (SELECT count(*) FROM printers)
             FROM project_library WHERE deleted=0",
            [],
            |r| {
                Ok(LibraryCounts {
                    projects: r.get(0)?,
                    photos: r.get(1)?,
                    originals,
                    plates: r.get(2)?,
                    printers: r.get(3)?,
                })
            },
        )?)
    }

    pub fn project_library(&self, request: &ProjectRequest) -> InventoryResult<ProjectResponse> {
        let mut reply = ProjectResponse {
            trash_supported: true,
            usage_supported: true,
            ..Default::default()
        };
        let conn = self.connection();
        match request {
            ProjectRequest::Changes { after } => {
                if *after < 0 {
                    return Err(invalid());
                }
                let mut statement =
                    conn.prepare(&rows_sql("WHERE revision>?1 ORDER BY revision LIMIT 257"))?;
                let mut cursor = statement.query([after])?;
                let mut size = 0;
                while let Some(row) = cursor.next()? {
                    if size >= 4 * 1024 * 1024 || reply.rows.len() == 256 {
                        reply.more = true;
                        break;
                    }
                    let item = read_project(conn, row)?;
                    size += [&item.model, &item.preferences, &item.album]
                        .into_iter()
                        .flatten()
                        .map(String::len)
                        .sum::<usize>();
                    reply.rows.push(item);
                }
                super::database_project_printers::include_printers(self, &mut reply, *after)?;
            }
            ProjectRequest::Original { id, revision } => {
                let stored: Option<String> = conn.query_row(
                    "SELECT original FROM project_library WHERE id=? AND revision=? AND deleted=0",
                    params![id, revision],
                    |row| row.get(0),
                ).optional()?.ok_or_else(conflict)?;
                if let Some(stored) = stored {
                    reply.original = project_files::load(conn, &stored)?;
                }
            }
            ProjectRequest::Save { entries } => {
                if entries.is_empty() || entries.len() > 256 {
                    return Err(invalid());
                }
                if entries.len() > 1 && entries.iter().any(|p| p.trash.is_some()) {
                    return Err(invalid());
                }
                for item in entries {
                    item.validate()?
                }
                // Written before the transaction, so other writes do not wait for a
                // large file. Startup tidies up a file whose save was refused.
                let originals = entries
                    .iter()
                    .map(|patch| {
                        patch
                            .original
                            .as_deref()
                            .map(|original| project_files::store(conn, original))
                            .transpose()
                    })
                    .collect::<InventoryResult<Vec<_>>>()?;
                self.with_write_transaction(|_| {
                    let mut rev: i64 = conn.query_row(
                        "SELECT coalesce(max(revision),0) FROM project_library",
                        [],
                        |row| row.get(0),
                    )?;
                    for (patch, original) in entries.iter().zip(&originals) {
                        let id = &patch.id;
                        let (previous, deleted, retained) = conn.query_row(
                            "SELECT revision,deleted,model IS NOT NULL FROM project_library WHERE id=?",
                            [id],
                            |row| Ok((row.get::<_,i64>(0)?,row.get::<_,bool>(1)?,row.get::<_,bool>(2)?)),
                        ).optional()?.unwrap_or((0,true,false));
                        let action=patch.trash.or(patch.remove.then_some(TrashAction::Move));
                        if previous != patch.expected || reply.revisions.contains_key(id)
                            || (action.is_none() && deleted && id != "shared" && (retained || patch.model.is_none()))
                        {
                            return Err(conflict());
                        }
                        rev += 1;
                        if let Some(action)=action {
                            reply.rows.push(change_trash(conn,id,rev,action)?);
                            if action == TrashAction::Restore {
                                super::database_project_printers::include_printers(self, &mut reply, 0)?;
                            }
                        } else {
                            let preferences = patch.preferences.as_ref()
                                .map(serde_json::to_string).transpose().map_err(|_| invalid())?;
                            let slice = patch.usage_slice.as_ref()
                                .map(serde_json::to_string).transpose().map_err(|_| invalid())?;
                            // SQLite checks the proposed INSERT before ON CONFLICT. An
                            // attachment relies on the model already in the current row.
                            let sql = if previous == 0 {
                                "INSERT INTO project_library(id,revision,model,preferences,album,original,usage_slice)
                                 VALUES(?1,?2,?3,?4,?5,?6,?7)"
                            } else {
                                "UPDATE project_library SET revision=?2,deleted=0,
                                 model=coalesce(?3,model),preferences=coalesce(?4,preferences),
                                 album=coalesce(?5,album),original=coalesce(?6,original),
                                 usage_slice=coalesce(?7,usage_slice) WHERE id=?1"
                            };
                            conn.execute(
                                sql,
                                params![id, rev, patch.model, preferences, patch.album, original, slice],
                            )?;
                            // Older clients can replace a slice or model without a receipt.
                            // Never revive the previous receipt when that happens.
                            if (patch.model.is_some() || patch.preferences.is_some()) && id != "shared"
                                && self.current_project_slice(id)?.is_none() {
                                if patch.usage_slice.is_some() { return Err(invalid()); }
                                conn.execute("UPDATE project_library SET usage_slice=NULL WHERE id=?1 AND usage_slice IS NOT NULL", [id])?;
                            }
                        }
                        reply.revisions.insert(id.clone(), rev);
                        for run in &patch.ignore {
                            rev += 1;
                            conn.execute(
                                "INSERT OR IGNORE INTO project_library(id,revision) VALUES(?,?)",
                                params![format!("ignore:{run}"), rev],
                            )?;
                        }
                    }
                    Ok(())
                })?;
            }
        }
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn model(letter: &str) -> ProjectPatch {
        let id = letter.repeat(64);
        let model = serde_json::json!({"project":{"digest":id,"filename":"snow.3mf","plates":[]},"saved":1,"archived":false});
        ProjectPatch {
            id,
            model: Some(model.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn project_trash_survives_backup_and_guards_every_revision() {
        use crate::backend::database_backup_import::PreparedFullBackup;
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.get_library_sync_library_id().unwrap();
        let mut snow = model("a");
        let id = snow.id.clone();
        snow.preferences = Some(BTreeMap::from([(
            format!("plates:{id}:name"),
            r#"{"version":1,"value":{"name":"Snowman"}}"#.into(),
        )]));
        snow.album = Some(
            serde_json::json!({"digest":id,"revision":1,"images":["photo"],"cover":0}).to_string(),
        );
        let save = |db: &FilamentDatabase, patch| {
            db.project_library(&ProjectRequest::Save {
                entries: vec![patch],
            })
        };
        let change = |expected, trash| ProjectPatch {
            id: id.clone(),
            expected,
            trash: Some(trash),
            ..Default::default()
        };
        let action = |db: &FilamentDatabase, expected, trash| save(db, change(expected, trash));
        save(&db, snow).unwrap();
        assert!(action(&db, 1, TrashAction::Purge).is_err());
        let receipt = action(&db, 1, TrashAction::Move).unwrap();
        assert!(receipt.trash_supported);
        let row = &receipt.rows[0];
        assert!(
            row.deleted && row.model.is_none() && row.preferences.is_none() && row.album.is_none()
        );
        assert_eq!(row.trash.as_ref().unwrap().title, "Snowman");
        assert_eq!(row.trash.as_ref().unwrap().photos, 1);
        assert_eq!(db.library_counts().unwrap().projects, 0);
        let mut import = model("a");
        import.expected = 2;
        assert!(save(&db, import).is_err());
        let backup = db.export_full_backup_json().unwrap();
        let other = FilamentDatabase::open(":memory:").unwrap();
        other.apply_schema().unwrap();
        other.import_full_backup_json(&backup).unwrap();
        let active = action(&other, 2, TrashAction::Restore).unwrap();
        assert!(active.rows[0].album.as_ref().unwrap().contains("photo"));
        assert!(active.rows[0]
            .preferences
            .as_ref()
            .unwrap()
            .contains("Snowman"));
        assert!(!active.rows[0].model.as_ref().unwrap().contains("trashedAt"));
        assert!(action(&other, 2, TrashAction::Purge).is_err());
        let active_backup =
            PreparedFullBackup::from_json(&other.export_full_backup_json().unwrap()).unwrap();
        assert!(active_backup.recover_project(&db, Some(&id)).is_err());
        assert_eq!(other.library_counts().unwrap().projects, 1);
        action(&other, 3, TrashAction::Move).unwrap();
        assert!(action(&other, 2, TrashAction::Restore).is_err());
        let purge = action(&other, 4, TrashAction::Purge).unwrap();
        assert!(purge.rows[0].deleted && purge.rows[0].trash.is_none());
        assert!(action(&other, 5, TrashAction::Restore).is_err());
        assert!(save(&other, model("a")).is_err());
        let exported = other.export_full_backup_json().unwrap();
        assert!(!exported.contains("Snowman"));
        assert!(PreparedFullBackup::from_json(&backup)
            .unwrap()
            .recover_project(&other, None)
            .unwrap()
            .is_empty());
        active_backup.recover_project(&other, Some(&id)).unwrap();
    }

    #[test]
    fn library_changes_are_atomic_and_tombstones_survive_reimport() {
        let db = FilamentDatabase::open(std::path::Path::new(":memory:")).unwrap();
        db.apply_schema().unwrap();
        let save = |entries| db.project_library(&ProjectRequest::Save { entries });
        let list = |after| {
            db.project_library(&ProjectRequest::Changes { after })
                .unwrap()
                .rows
        };
        let mut snow = model("a");
        let id = snow.id.clone();
        snow.original = Some("{}".into());
        snow.album =
            Some(serde_json::json!({"digest":id,"revision":1,"images":["photo"]}).to_string());
        save(vec![snow]).unwrap();
        assert!(save(vec![model("b"), model("a")]).is_err());
        assert_eq!(list(0).len(), 1);
        save(vec![ProjectPatch {
            id: id.clone(),
            expected: 1,
            preferences: Some(BTreeMap::from([(
                format!("plates:{id}:favorite"),
                "true".into(),
            )])),
            ..Default::default()
        }])
        .unwrap();
        assert!(list(1)[0].album.is_some() && list(1)[0].has_original);
        assert!(db
            .project_library(&ProjectRequest::Original {
                id: id.clone(),
                revision: 1
            })
            .is_err());
        assert_eq!(
            db.project_library(&ProjectRequest::Original {
                id: id.clone(),
                revision: 2
            })
            .unwrap()
            .original
            .as_deref(),
            Some("{}")
        );
        save(vec![ProjectPatch {
            id,
            expected: 2,
            remove: true,
            ignore: vec!["run".into()],
            ..Default::default()
        }])
        .unwrap();
        assert!(save(vec![model("a")]).is_err());
        let deleted = list(2);
        assert!(
            deleted[0].deleted
                && !deleted[0].has_original
                && deleted[0].model.is_none()
                && deleted[0].album.is_none()
        );
        assert_eq!(deleted[1].id, "ignore:run");
    }
}
