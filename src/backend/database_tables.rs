use serde_json::{Map, Value};

pub const FULL_BACKUP_TABLES: [&str; 28] = [
    "filament_master_list",
    "filament_spools",
    "spool_history_events",
    "spool_loans",
    "inventory_locations",
    "printers",
    "ams_units",
    "ams_slots",
    "bambu_live_slot_feeders",
    "project_library",
    "project_capture_settings",
    "project_plate_archive",
    "print_jobs",
    "printer_live_events",
    "printer_live_usage_sessions",
    "printer_live_usage_session_spools",
    "scales",
    "weight_readings",
    "scan_events",
    "label_templates",
    "label_print_jobs",
    "purchase_recommendations",
    "wishlist_items",
    "alerts",
    "settings",
    "trusted_lan_pairings",
    "trusted_lan_paired_browsers",
    "sync_queue",
];

/// Tables added after `filament-manager-backup-v1` was first released.
///
/// The v1 format did not include an explicit schema version, so an otherwise
/// complete v1 backup created by an older release cannot be distinguished by
/// metadata alone. Keep these additions optional when checking the minimum
/// safe table set, while still reporting them as missing in validation stats.
pub(crate) const LEGACY_OPTIONAL_FULL_BACKUP_TABLES: [&str; 4] = [
    "bambu_live_slot_feeders",
    "printer_live_events",
    "printer_live_usage_sessions",
    "printer_live_usage_session_spools",
];

pub(crate) fn is_required_full_backup_table(table: &str, schema_version: Option<i64>) -> bool {
    match (schema_version, table) {
        (None, _) => !LEGACY_OPTIONAL_FULL_BACKUP_TABLES.contains(&table),
        (Some(version), "bambu_live_slot_feeders") => version >= 10,
        (Some(_), _) => true,
    }
}

pub const RESET_APP_STATE_TABLES: [&str; 31] = [
    "catalog_refresh_jobs",
    "printer_trust_versions",
    "catalog_spool_batches",
    "wishlist_receipt_requests",
    "trusted_lan_pairings",
    "trusted_lan_paired_browsers",
    "label_print_jobs",
    "weight_readings",
    "scan_events",
    "spool_history_events",
    "spool_loans",
    "project_library",
    "project_capture_settings",
    "project_plate_archive",
    "print_jobs",
    "printer_live_events",
    "printer_live_usage_session_spools",
    "printer_live_usage_sessions",
    "bambu_live_slot_feeders",
    "bambu_estimated_slot_assignments",
    "ams_slots",
    "ams_units",
    "filament_spools",
    "inventory_locations",
    "wishlist_items",
    "alerts",
    "sync_queue",
    "scales",
    "purchase_recommendations",
    "settings",
    "printers",
];

pub(crate) fn portable_backup_row(
    table: &str,
    mut row: Map<String, Value>,
) -> Option<Map<String, Value>> {
    match table {
        table if full_backup_table_is_entirely_local(table) => return None,
        "settings"
            if !row
                .get("key")
                .and_then(Value::as_str)
                .is_some_and(is_portable_backup_setting_key) =>
        {
            return None
        }
        // Keep confirmed slot assignments across a restore. A transient feed
        // observation from the original host is unsuitable for a new handover.
        "bambu_live_slot_feeders" if row.get("held_at").and_then(Value::as_str).is_none() => {
            return None;
        }
        "printers" => {
            // These legacy columns contain device-local connection material and
            // must never travel with a portable library backup.
            row.retain(|column, _| is_portable_backup_column(table, column));
        }
        _ => {}
    }
    Some(row)
}

pub(crate) fn is_portable_backup_column(table: &str, column: &str) -> bool {
    table != "printers" || !matches!(column, "ip_address" | "access_token")
}

pub(crate) fn full_backup_table_is_entirely_local(table: &str) -> bool {
    matches!(
        table,
        "trusted_lan_pairings" | "trusted_lan_paired_browsers" | "sync_queue"
    )
}

pub(crate) fn is_portable_backup_setting_key(key: &str) -> bool {
    matches!(
        key.trim(),
        "active_printer_id"
            | "catalog_color_released_times_json"
            | "default_purchase_currency"
            | "filament_price_standards_json"
            | "library_sync_library_id"
            | "low_stock_policy_json"
            | "theme_mode"
            | "trusted_lan_port"
    )
}
