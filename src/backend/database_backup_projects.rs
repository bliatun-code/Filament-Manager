//! Project data is part of the same portable snapshot as inventory and printer history.
use super::bambu_print_plate::BambuPrintPlate;
use super::database_project_library::ProjectPatch;
use super::database_result::{InventoryError, InventoryResult};
use super::project_files;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{
    types::{Value as Sql, ValueRef},
    Connection,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const FORMAT: &str = "filament-manager-backup-v2";
pub const PROJECT_TABLES: [&str; 3] = [
    "project_library",
    "project_capture_settings",
    "project_plate_archive",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ProjectCounts {
    projects: i64,
    #[serde(default)]
    trashed: i64,
    photos: i64,
    originals: i64,
    plates: i64,
}

pub fn invalid() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "document.backup_invalid",
        message: "Invalid project archive or checksum".into(),
    }
}

pub fn has_data(conn: &Connection) -> InventoryResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM project_library) OR EXISTS(SELECT 1 FROM project_plate_archive)
     OR EXISTS(SELECT 1 FROM project_capture_settings WHERE enabled=1)", [], |r| r.get(0))?)
}

pub fn decode_picture(value: &Value) -> InventoryResult<Sql> {
    if value.is_null() {
        return Ok(Sql::Null);
    }
    let raw = value
        .as_str()
        .filter(|s| s.len() <= 2_796_204)
        .ok_or_else(invalid)?;
    Ok(Sql::Blob(STANDARD.decode(raw).map_err(|_| invalid())?))
}

// Hash the actual database values in deterministic order, independent of JSON
// formatting and row order. Verify against the isolated restore, including BLOBs.
fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(text, "{byte:02x}").expect("string");
    }
    text
}

pub fn checksum(conn: &Connection) -> InventoryResult<String> {
    let mut hash = Sha256::new();
    for query in [
        "SELECT id,revision,model,preferences,album,original,deleted FROM project_library ORDER BY id",
        "SELECT singleton,enabled FROM project_capture_settings ORDER BY singleton",
        "SELECT printer_id,digest,plate,metadata,picture,captured_at FROM project_plate_archive ORDER BY printer_id,digest,plate",
    ] {
        hash.update([255]);
        let mut stmt = conn.prepare(query)?;
        let columns = stmt.column_count();
        let original_column = stmt.column_names().position(|name| name == "original");
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            for i in 0..columns {
                let original;
                let mut value = row.get_ref(i)?;
                // The backup contains the file itself, not where it is kept.
                if original_column == Some(i)
                    && let ValueRef::Text(stored) = value
                {
                    let stored = std::str::from_utf8(stored).map_err(|_| invalid())?;
                    original = project_files::load(conn, stored)?;
                    value = original.as_deref().map_or(ValueRef::Null, ValueRef::from);
                }
                match value {
                    ValueRef::Null => hash.update([0]),
                    ValueRef::Integer(n) => { hash.update([1]); hash.update(n.to_le_bytes()); }
                    ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                        hash.update([2]);
                        hash.update((bytes.len() as u64).to_le_bytes());
                        hash.update(bytes);
                    }
                    _ => return Err(invalid()),
                }
            }
        }
    }
    // Older v2 snapshots have no verified slices. Preserve their exact
    // checksum when the nullable column is empty after importing into v16.
    let mut slices = conn.prepare(
        "SELECT id,usage_slice FROM project_library WHERE usage_slice IS NOT NULL ORDER BY id",
    )?;
    let mut rows = slices.query([])?;
    while let Some(row) = rows.next()? {
        hash.update([254]);
        for column in 0..2 {
            let value = row.get_ref(column)?.as_bytes().map_err(|_| invalid())?;
            hash.update((value.len() as u64).to_le_bytes());
            hash.update(value);
        }
    }
    Ok(hex(&hash.finalize()))
}

#[derive(Deserialize)]
struct Source<'a> {
    name: String,
    bytes: &'a str,
}

fn check_source(raw: &str, model: &str, id: &str) -> InventoryResult<()> {
    let file: Source = serde_json::from_str(raw).map_err(|_| invalid())?;
    let name = file.name.to_ascii_lowercase();
    if !name.ends_with(".3mf")
        || name.ends_with(".gcode.3mf")
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
        || file.bytes.len() > 89_478_488
    {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(file.bytes).map_err(|_| invalid())?;
    let data: Value = serde_json::from_str(model).map_err(|_| invalid())?;
    let expected = data["originalDigest"]
        .as_str()
        .or_else(|| data.pointer("/project/modelDigest").and_then(Value::as_str))
        .unwrap_or(id);
    if bytes.is_empty() || bytes.len() > 64 * 1024 * 1024 || hex(&Sha256::digest(bytes)) != expected
    {
        return Err(invalid());
    }
    Ok(())
}

pub fn validate(conn: &Connection) -> InventoryResult<ProjectCounts> {
    let mut counts = ProjectCounts::default();
    let mut stmt = conn.prepare(
        "SELECT id,model,preferences,album,original,deleted,usage_slice FROM project_library",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let deleted: bool = row.get(5)?;
        if let Some(run) = id.strip_prefix("ignore:") {
            if deleted
                || run.is_empty()
                || run.len() > 512
                || run.chars().any(char::is_control)
                || (1..=4).any(|i| !matches!(row.get_ref(i), Ok(ValueRef::Null)))
            {
                return Err(invalid());
            }
            continue;
        }
        let prefs: Option<String> = row.get(2)?;
        let retained = deleted && !matches!(row.get_ref(1)?, ValueRef::Null);
        let patch = ProjectPatch {
            id,
            model: row.get(1)?,
            album: row.get(3)?,
            original: row.get(4)?,
            remove: deleted && !retained,
            usage_slice: row
                .get::<_, Option<String>>(6)?
                .map(|raw| serde_json::from_str(&raw))
                .transpose()
                .map_err(|_| invalid())?,
            preferences: prefs
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|_| invalid())?,
            ..Default::default()
        };
        patch.validate().map_err(|_| invalid())?;
        if deleted && !retained {
            continue;
        }
        if patch.id == "shared" {
            if let Some(value) = patch.preferences.as_ref().and_then(|p| p.get("amsTrash")) {
                let trash: Value = serde_json::from_str(value).map_err(|_| invalid())?;
                counts.trashed += trash.as_array().ok_or_else(invalid)?.len() as i64;
            }
            if let Some(value) = patch.preferences.as_ref().and_then(|p| p.get("projects")) {
                let projects: Value = serde_json::from_str(value).map_err(|_| invalid())?;
                counts.projects += projects["value"].as_array().ok_or_else(invalid)?.len() as i64;
            }
            continue;
        }
        let model = patch.model.as_deref().ok_or_else(invalid)?;
        if retained {
            let data: Value = serde_json::from_str(model).map_err(|_| invalid())?;
            if !data["trashedAt"]
                .as_i64()
                .is_some_and(|t| (1..=8640000000000000).contains(&t))
            {
                return Err(invalid());
            }
            counts.trashed += 1;
        } else {
            counts.projects += 1;
        }
        if let Some(source) = patch.original {
            check_source(&source, model, &patch.id)?;
            counts.originals += 1;
        }
        if let Some(raw) = patch.album {
            let album: Value = serde_json::from_str(&raw).map_err(|_| invalid())?;
            let images = album["images"].as_array().ok_or_else(invalid)?;
            if !album["cover"].is_null()
                && !album["cover"]
                    .as_u64()
                    .is_some_and(|i| i < images.len() as u64)
            {
                return Err(invalid());
            }
            counts.photos += images.len() as i64;
        }
    }
    let mut stmt = conn.prepare("SELECT digest,plate,metadata FROM project_plate_archive")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let metadata: BambuPrintPlate =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| invalid())?;
        if metadata.content_sha256 != row.get::<_, String>(0)?
            || metadata.plate_index != row.get::<_, i64>(1)?
        {
            return Err(invalid());
        }
        counts.plates += 1;
    }
    Ok(counts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::database_core::FilamentDatabase;
    use serde_json::json;

    fn library() -> FilamentDatabase {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db
    }

    fn assert_legacy_conflict(db: &FilamentDatabase, backup: &str) {
        let before = checksum(db.connection()).unwrap();
        assert!(matches!(
            db.import_full_backup_json(backup),
            Err(InventoryError::InvalidOperation {
                code: "document.legacy_backup_project_conflict",
                ..
            })
        ));
        assert_eq!(checksum(db.connection()).unwrap(), before);
    }

    #[test]
    fn valid_v1_restore_checks_history_and_trash_even_with_no_visible_projects() {
        let db = library();
        let mut legacy: Value =
            serde_json::from_str(&db.export_full_backup_json().unwrap()).unwrap();
        for table in PROJECT_TABLES {
            legacy["tables"].as_object_mut().unwrap().remove(table);
        }
        legacy["format"] = json!("filament-manager-backup-v1");
        legacy.as_object_mut().unwrap().remove("project_sha256");
        let backup = legacy.to_string();
        db.import_full_backup_json(&backup).unwrap();

        db.set_project_capture(true).unwrap();
        assert_eq!(db.library_counts().unwrap().projects, 0);
        assert_legacy_conflict(&db, &backup);
        db.set_project_capture(false).unwrap();
        db.import_full_backup_json(&backup).unwrap();

        let id = "a".repeat(64);
        let model = json!({
            "project": {"digest": id, "plates": [], "filename": "Snow.3mf"},
            "saved": 1, "archived": false, "trashedAt": 2
        });
        db.connection()
            .execute(
                "INSERT INTO project_library (id,revision,model,deleted) VALUES(?1,1,?2,1)",
                rusqlite::params![id, model.to_string()],
            )
            .unwrap();
        assert_eq!(db.library_counts().unwrap().projects, 0);
        assert_legacy_conflict(&db, &backup);
    }

    #[test]
    fn full_backup_round_trip_preserves_project_snapshot_and_rejects_loss() {
        let source = library();
        source
            .upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        source.set_project_capture(true).unwrap();
        let id = hex(&Sha256::digest(b"design"));
        let plate = BambuPrintPlate {
            file_name: "Snow.3mf".into(),
            content_sha256: id.clone(),
            plate_index: 1,
            prediction_seconds: Some(31),
            weight_g: 4.2,
            objects: vec![],
            filaments: vec![],
        };
        let image = b"\x89PNG\r\n\x1a\n\x00\xff";
        source
            .archive_project_plate("p", &plate, Some(image))
            .unwrap();
        let db = source.connection();
        db.execute("INSERT INTO project_library(id,revision,model,preferences,album,original,deleted) VALUES(?1,1,?2,?3,?4,?5,0)", rusqlite::params![
            id, json!({"project":{"digest":id,"plates":[],"filename":"Snow.3mf"},"saved":1,"archived":false}).to_string(),
            json!({format!("plates:{id}:notes"):"[]"}).to_string(),
            json!({"digest":id,"revision":1,"images":["data:image/png;base64,AA=="],"cover":0}).to_string(),
            json!({"name":"Snow.3mf","bytes":STANDARD.encode(b"design")}).to_string()
        ]).unwrap();
        db.execute(
            "INSERT INTO project_library (id,revision,deleted) VALUES(?1,2,1),('ignore:run',3,0)",
            ["f".repeat(64)],
        )
        .unwrap();
        db.execute(
            "INSERT INTO project_library (id,revision,preferences) VALUES('shared',4,?1)",
            [json!({"projects":"{\"value\":[]}"}).to_string()],
        )
        .unwrap();
        source
            .set_setting("local_automatic_backup_v1", "private_folder")
            .unwrap();
        let library_id = source.get_library_sync_library_id().unwrap();
        // A real pre-v16 table had no usage_slice key, not even null.
        let mut legacy: Value =
            serde_json::from_str(&source.export_full_backup_json().unwrap()).unwrap();
        for row in legacy["tables"]["project_library"].as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("usage_slice");
        }
        let old = library();
        assert!(old.validate_full_backup_json(&legacy.to_string()).is_err());
        legacy["schema_version"] = json!(15);
        old.import_full_backup_json(&legacy.to_string()).unwrap();
        legacy["tables"]["project_library"][0]
            .as_object_mut()
            .unwrap()
            .remove("album");
        assert!(old.validate_full_backup_json(&legacy.to_string()).is_err());
        assert_eq!(checksum(old.connection()).unwrap(), checksum(db).unwrap());

        let hash = "b".repeat(64);
        let receipt = json!({"imported_at":123,"files":[{"layers":123,"plate":{
            "file_name":"Snow.gcode.3mf","content_sha256":hash,"plate_index":1,
            "weight_g":4.2,"objects":[],"filaments":[{"filament_id":1,"used_g":4.2}]
        }}]})
        .to_string();
        db.execute("UPDATE project_library SET usage_slice=?1,model=json_set(model,'$.project.slicedDigest',?2) WHERE id=?3",
            rusqlite::params![receipt,hash,id]).unwrap();
        let data = source.export_full_backup_json().unwrap();
        let mut altered: Value = serde_json::from_str(&data).unwrap();
        let row = altered["tables"]["project_library"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|row| row["id"] == id)
            .unwrap();
        row["usage_slice"] = json!(receipt.replace("123", "124"));
        assert!(library()
            .validate_full_backup_json(&altered.to_string())
            .is_err());
        assert!(!data.contains("private_folder"));
        let single = library();
        let prepared =
            crate::backend::database_backup_import::PreparedFullBackup::from_json(&data).unwrap();
        assert!(prepared.recover_project(&single, Some(&id)).is_err());
        single
            .set_setting("library_sync_library_id", &library_id)
            .unwrap();
        assert_eq!(
            prepared.recover_project(&single, None).unwrap()[&id],
            "Snow.3mf"
        );
        single
            .connection()
            .execute(
                "INSERT INTO project_library(id,revision,deleted) VALUES(?1,10,1)",
                [&id],
            )
            .unwrap();
        prepared.recover_project(&single, Some(&id)).unwrap();
        assert!(prepared.recover_project(&single, Some(&id)).is_err());
        assert_eq!(single.project_capture_enabled().unwrap(), None);
        assert_eq!(
            single.current_project_slice(&id).unwrap().unwrap().files[0].layers,
            123
        );
        assert_eq!(single.connection().query_row("SELECT revision FROM project_library WHERE album IS NOT NULL AND original IS NOT NULL",[],|r|r.get::<_,i64>(0)).unwrap(),11);
        let dest = library();
        let counts = dest
            .validate_full_backup_json(&data)
            .unwrap()
            .project_counts
            .unwrap();
        assert_eq!(
            (
                counts.projects,
                counts.photos,
                counts.originals,
                counts.plates
            ),
            (1, 1, 1, 1)
        );
        dest.import_full_backup_json(&data).unwrap();
        let hash = checksum(db).unwrap();
        assert_eq!(checksum(dest.connection()).unwrap(), hash);
        assert_eq!(dest.project_capture_enabled().unwrap(), Some(true));
        let mut backup: Value = serde_json::from_str(&data).unwrap();
        backup["tables"]["project_plate_archive"][0]["picture"] = json!("AQ==");
        assert!(dest.import_full_backup_json(&backup.to_string()).is_err());
        for table in PROJECT_TABLES {
            backup["tables"].as_object_mut().unwrap().remove(table);
        }
        assert!(dest.import_full_backup_json(&backup.to_string()).is_err());
        backup["format"] = json!("filament-manager-backup-v1");
        backup.as_object_mut().unwrap().remove("project_sha256");
        library()
            .import_full_backup_json(&backup.to_string())
            .unwrap();
        assert_legacy_conflict(&dest, &backup.to_string());
        assert_eq!(checksum(dest.connection()).unwrap(), hash);
    }
}
