use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::database_backup_projects::{decode_picture, FORMAT, PROJECT_TABLES};
use super::database_result::{InventoryError, InventoryResult};
use super::database_schema::{table_columns, CURRENT_SCHEMA_VERSION};
use super::database_tables::{
    full_backup_table_is_entirely_local, is_required_full_backup_table, portable_backup_row,
    FULL_BACKUP_TABLES,
};
use super::database_values::json_value_to_sql;
use super::project_files;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupValidationStats {
    pub format: String,
    pub project_counts: Option<super::database_backup_projects::ProjectCounts>,
    pub expected_tables: i64,
    pub present_tables: i64,
    pub total_rows: i64,
    pub missing_tables: Vec<String>,
    pub extra_tables: Vec<String>,
}

pub(crate) struct ParsedFullBackup {
    pub project_sha256: Option<String>,
    pub format: String,
    pub schema_version: Option<i64>,
    pub tables: BTreeMap<String, Vec<Map<String, Value>>>,
}

pub(crate) fn parse_full_backup_content(content: &str) -> InventoryResult<ParsedFullBackup> {
    let normalized = content.trim_start_matches('\u{feff}').trim();
    if normalized.is_empty() {
        return Err(InventoryError::InvalidOperation {
            code: "document.file_empty",
            message: "Backup content is empty".to_string(),
        });
    }
    parse_full_backup_value(super::database_import::parse_json_document(normalized)?)
}

pub(crate) fn parse_full_backup_value(value: Value) -> InventoryResult<ParsedFullBackup> {
    parse_full_backup_value_inner(value).map_err(|error| match error {
        InventoryError::Db(message) => InventoryError::InvalidOperation {
            code: "document.backup_invalid",
            message,
        },
        other => other,
    })
}

fn parse_full_backup_value_inner(mut parsed: Value) -> InventoryResult<ParsedFullBackup> {
    let root = parsed
        .as_object_mut()
        .ok_or_else(|| InventoryError::Db("Backup root must be a JSON object".to_string()))?;
    let format = root
        .get("format")
        .and_then(Value::as_str)
        .ok_or_else(|| InventoryError::Db("Backup format field is missing".to_string()))?;
    if !matches!(format, "filament-manager-backup-v1" | FORMAT) {
        return Err(InventoryError::InvalidOperation {
            code: "document.backup_unsupported",
            message: format!("Unsupported backup format: {format}"),
        });
    }

    let format = format.to_string();
    let schema_version = optional_schema_version(root)?;
    validate_optional_app_version(root)?;

    let Some(Value::Object(raw_tables)) = root.remove("tables") else {
        return Err(InventoryError::Db(
            "Backup tables object is missing".to_string(),
        ));
    };
    let mut tables = BTreeMap::new();
    for (table_name, raw_rows) in raw_tables {
        let Value::Array(rows) = raw_rows else {
            return Err(InventoryError::Db(format!(
                "Backup table `{table_name}` must be an array"
            )));
        };
        let mut table_rows = Vec::with_capacity(rows.len());
        for row in rows {
            let Value::Object(object) = row else {
                return Err(InventoryError::Db(format!(
                    "Backup row for `{table_name}` must be a JSON object"
                )));
            };
            table_rows.push(object);
        }
        tables.insert(table_name, table_rows);
    }

    let project_sha256 = if format == FORMAT {
        Some(
            root.get("project_sha256")
                .and_then(Value::as_str)
                .filter(|s| s.len() == 64)
                .ok_or_else(|| InventoryError::Db("Missing project checksum".into()))?
                .to_owned(),
        )
    } else {
        None
    };
    Ok(ParsedFullBackup {
        project_sha256,
        format,
        schema_version,
        tables,
    })
}

fn optional_schema_version(root: &Map<String, Value>) -> InventoryResult<Option<i64>> {
    let Some(value) = root.get("schema_version") else {
        return Ok(None);
    };
    let version = value.as_i64().ok_or_else(|| {
        InventoryError::Db("Backup schema_version must be an integer".to_string())
    })?;
    if version < 0 {
        return Err(InventoryError::Db(
            "Backup schema_version cannot be negative".to_string(),
        ));
    }
    Ok(Some(version))
}

fn validate_optional_app_version(root: &Map<String, Value>) -> InventoryResult<()> {
    let Some(value) = root.get("app_version") else {
        return Ok(());
    };
    if value.is_string() {
        return Ok(());
    }
    Err(InventoryError::Db(
        "Backup app_version must be a string".to_string(),
    ))
}

pub(crate) fn backup_stats(parsed: &ParsedFullBackup) -> BackupValidationStats {
    BackupValidationStats {
        format: parsed.format.clone(),
        project_counts: None,
        expected_tables: FULL_BACKUP_TABLES.len() as i64,
        present_tables: parsed.tables.len() as i64,
        total_rows: parsed.tables.values().map(|rows| rows.len() as i64).sum(),
        missing_tables: FULL_BACKUP_TABLES
            .iter()
            .filter(|table| !parsed.tables.contains_key(**table))
            .map(|table| table.to_string())
            .collect(),
        extra_tables: parsed
            .tables
            .keys()
            .filter(|table| !FULL_BACKUP_TABLES.contains(&table.as_str()))
            .cloned()
            .collect(),
    }
}

pub(crate) fn ensure_full_backup_purchase_metadata_types_are_valid(
    parsed: &ParsedFullBackup,
) -> InventoryResult<()> {
    let Some(rows) = parsed.tables.get("filament_spools") else {
        return Ok(());
    };
    for (row_index, row) in rows.iter().enumerate() {
        let _ = backup_optional_price(row, "purchase_price", row_index)?;
        for field in [
            "purchase_currency",
            "purchase_date",
            "batch_code",
            "supplier_reference",
        ] {
            let _ = backup_optional_text(row, field, row_index)?;
        }
        let _ = backup_optional_batch_lock(row, row_index)?;
        if let Some(source) = backup_optional_text(row, "purchase_price_source", row_index)?
            && !matches!(source.as_str(), "MANUAL" | "STANDARD_BATCH")
        {
            return Err(invalid_backup_purchase_field(
                row_index,
                "purchase_price_source",
                "must be `MANUAL`, `STANDARD_BATCH`, or null",
            ));
        }
    }
    Ok(())
}

fn backup_optional_batch_lock(
    row: &Map<String, Value>,
    row_index: usize,
) -> InventoryResult<Option<bool>> {
    match row.get("purchase_price_batch_locked") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(Value::Number(value))
            if value.as_i64().is_some_and(|value| matches!(value, 0 | 1)) =>
        {
            Ok(Some(value.as_i64() == Some(1)))
        }
        Some(_) => Err(invalid_backup_purchase_field(
            row_index,
            "purchase_price_batch_locked",
            "must be 0, 1, a boolean, or null",
        )),
    }
}

fn backup_optional_price(
    row: &Map<String, Value>,
    field: &str,
    row_index: usize,
) -> InventoryResult<Option<f64>> {
    match row.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(value)) => value.as_f64().map(Some).ok_or_else(|| {
            invalid_backup_purchase_field(row_index, field, "must be a finite number or null")
        }),
        Some(_) => Err(invalid_backup_purchase_field(
            row_index,
            field,
            "must be a number or null",
        )),
    }
}

fn backup_optional_text(
    row: &Map<String, Value>,
    field: &str,
    row_index: usize,
) -> InventoryResult<Option<String>> {
    match row.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(invalid_backup_purchase_field(
            row_index,
            field,
            "must be a string or null",
        )),
    }
}

fn invalid_backup_purchase_field(
    row_index: usize,
    field: &str,
    expectation: &str,
) -> InventoryError {
    InventoryError::Db(format!(
        "Backup row {} for `filament_spools` field `{field}` {expectation}",
        row_index + 1
    ))
}

pub(crate) fn insert_portable_full_backup_rows(
    conn: &rusqlite::Connection,
    parsed: &ParsedFullBackup,
) -> InventoryResult<()> {
    for table in FULL_BACKUP_TABLES {
        if full_backup_table_is_entirely_local(table) {
            continue;
        }
        let Some(rows) = parsed.tables.get(table) else {
            continue;
        };
        let allowed_columns = table_columns(conn, table)?;

        for (row_index, row) in rows.iter().enumerate() {
            if !row.keys().any(|column| allowed_columns.contains(column)) {
                return Err(unrecognized_backup_row_error(table, row_index));
            }

            // SQLite accepts NULL in ordinary TEXT PRIMARY KEY columns. Every
            // portable row needs an identity that the application can address.
            if PROJECT_TABLES.contains(&table) {
                // Pre-v16 v2 archives omit exactly this nullable field. Keep
                // every other project column mandatory, including on old files.
                let legacy_slice = table == "project_library"
                    && parsed.schema_version.is_some_and(|v| v < 16)
                    && !row.contains_key("usage_slice");
                if row.len() + usize::from(legacy_slice) != allowed_columns.len()
                    || !row.keys().all(|key| allowed_columns.contains(key))
                {
                    return Err(super::database_backup_projects::invalid());
                }
                insert_portable_backup_row(conn, table, row_index, row, &allowed_columns)?;
                continue;
            }
            let identity = match table {
                "settings" => "key",
                "bambu_live_slot_feeders" => "slot_id",
                _ => "id",
            };
            if !row
                .get(identity)
                .and_then(Value::as_str)
                .is_some_and(|id| !id.trim().is_empty())
            {
                return Err(InventoryError::InvalidOperation {
                    code: "document.backup_invalid",
                    message: format!(
                        "Backup row {} for `{table}` requires a nonempty text `{identity}`",
                        row_index + 1
                    ),
                });
            }
            let Some(row) = portable_backup_row(table, row.clone()) else {
                continue;
            };
            insert_portable_backup_row(conn, table, row_index, &row, &allowed_columns)?;
        }
    }
    Ok(())
}

fn insert_portable_backup_row(
    conn: &rusqlite::Connection,
    table: &str,
    row_index: usize,
    row: &Map<String, Value>,
    allowed_columns: &HashSet<String>,
) -> InventoryResult<()> {
    let columns: Vec<String> = row
        .keys()
        .filter(|column| allowed_columns.contains(*column))
        .cloned()
        .collect();
    if columns.is_empty() {
        return Err(unrecognized_backup_row_error(table, row_index));
    }

    let placeholders = vec!["?"; columns.len()].join(", ");
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({})",
        columns.join(", "),
        placeholders
    );
    let values: Vec<rusqlite::types::Value> = columns
        .iter()
        .map(|column| {
            let value = row.get(column).unwrap_or(&Value::Null);
            if table == "project_plate_archive" && column == "picture" {
                return decode_picture(value);
            }
            if table == "project_library"
                && column == "original"
                && let Some(original) = value.as_str()
            {
                return project_files::store(conn, original).map(rusqlite::types::Value::Text);
            }
            Ok(json_value_to_sql(value))
        })
        .collect::<InventoryResult<_>>()?;
    conn.prepare_cached(&sql)?
        .execute(rusqlite::params_from_iter(values.iter()))?;
    Ok(())
}

fn unrecognized_backup_row_error(table: &str, row_index: usize) -> InventoryError {
    InventoryError::Db(format!(
        "Backup row {} for `{table}` contains no recognized importable columns",
        row_index + 1
    ))
}

pub(crate) fn ensure_full_backup_is_safe_to_import(
    parsed: &ParsedFullBackup,
) -> InventoryResult<()> {
    if let Some(schema_version) = parsed.schema_version
        && schema_version > CURRENT_SCHEMA_VERSION
    {
        return Err(InventoryError::InvalidOperation { code: "document.backup_unsupported", message: format!("Backup schema version {schema_version} is newer than the supported schema version {CURRENT_SCHEMA_VERSION}") });
    }

    let missing_required_tables: Vec<&str> = FULL_BACKUP_TABLES
        .iter()
        .copied()
        .filter(|table| {
            if PROJECT_TABLES.contains(table) {
                parsed.format == FORMAT
                    || PROJECT_TABLES
                        .iter()
                        .any(|name| parsed.tables.contains_key(*name))
            } else {
                is_required_full_backup_table(table, parsed.schema_version)
            }
        })
        .filter(|table| !parsed.tables.contains_key(*table))
        .collect();

    if missing_required_tables.is_empty() {
        return Ok(());
    }

    Err(InventoryError::InvalidOperation {
        code: "document.backup_invalid",
        message: format!(
            "Backup is incomplete and cannot be imported safely. Missing required tables: {}",
            missing_required_tables.join(", ")
        ),
    })
}

#[cfg(test)]
mod document_error_tests {
    use super::*;

    #[test]
    fn backup_validation_distinguishes_file_format_from_unsupported_version() {
        for (content, expected) in [
            ("", "document.file_empty"),
            ("{", "document.json_invalid"),
            (r#"{"note":"not a backup"}"#, "document.backup_invalid"),
            (
                r#"{"format":"filament-manager-backup-v999","tables":{}}"#,
                "document.backup_unsupported",
            ),
        ] {
            let error = parse_full_backup_content(content)
                .err()
                .expect("reject invalid file");
            assert!(
                matches!(error, InventoryError::InvalidOperation { code, .. } if code == expected)
            );
        }
        for (version, expected) in [
            (0, "document.backup_invalid"),
            (CURRENT_SCHEMA_VERSION + 1, "document.backup_unsupported"),
        ] {
            let parsed = parse_full_backup_content(&format!(r#"{{"format":"filament-manager-backup-v1","schema_version":{version},"tables":{{}}}}"#)).unwrap();
            let error = ensure_full_backup_is_safe_to_import(&parsed).unwrap_err();
            assert!(
                matches!(error, InventoryError::InvalidOperation { code, .. } if code == expected)
            );
        }
    }
}
