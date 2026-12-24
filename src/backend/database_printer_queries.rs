use std::cell::OnceCell;

use rusqlite::{params, Connection, OptionalExtension};

use super::database_low_stock_policy::load_low_stock_policy;
use super::database_printer_models::{
    PrinterAmsSlotRow, PrinterAssignedSpoolDetails, PrinterOverviewRow, PrinterRow, PrinterUsageRow,
};
use super::database_result::InventoryResult;
use super::low_stock_policy::LowStockPolicy;
use super::spool_defaults::SPOOL_OWNERSHIP_SELECT_SQL_SP;
use super::statistics::{mass_from_columns, rounded_grams, LIVE_JOB_MASS};

pub(crate) fn list_printers(conn: &Connection) -> InventoryResult<Vec<PrinterRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, model, name, created_at, updated_at
         FROM printers
         ORDER BY created_at ASC, name ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(PrinterRow {
            id: row.get(0)?,
            model: row.get(1)?,
            name: row.get(2)?,
            created_at: row.get(3)?,
            updated_at: row.get(4)?,
        })
    })?;
    let mut results = Vec::new();
    for row in rows {
        results.push(row?);
    }
    Ok(results)
}

pub(crate) fn printer_exists(conn: &Connection, printer_id: &str) -> InventoryResult<bool> {
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1
             FROM printers
             WHERE id = ?1
             LIMIT 1",
            params![printer_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

pub(crate) fn list_printer_overview(conn: &Connection) -> InventoryResult<Vec<PrinterOverviewRow>> {
    let printers = list_printers(conn)?;
    let mut output = Vec::with_capacity(printers.len());

    let policy = OnceCell::new();
    for printer in printers {
        output.push(build_printer_overview(conn, printer, &policy)?);
    }

    Ok(output)
}

pub(crate) fn get_printer_overview(
    conn: &Connection,
    printer_id: &str,
) -> InventoryResult<Option<PrinterOverviewRow>> {
    let printer = conn
        .query_row(
            "SELECT id, model, name, created_at, updated_at
             FROM printers
             WHERE id = ?1
             LIMIT 1",
            params![printer_id],
            |row| {
                Ok(PrinterRow {
                    id: row.get(0)?,
                    model: row.get(1)?,
                    name: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .optional()?;
    printer
        .map(|printer| build_printer_overview(conn, printer, &OnceCell::new()))
        .transpose()
}

fn build_printer_overview(
    conn: &Connection,
    printer: PrinterRow,
    policy: &OnceCell<rusqlite::Result<LowStockPolicy>>,
) -> InventoryResult<PrinterOverviewRow> {
    let manual_usage = conn.query_row(
        "SELECT
                COUNT(*) AS total_jobs,
                COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful_jobs,
                COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed_jobs,
                COALESCE(SUM(material_used_g), 0) AS total_used_g,
                MAX(datetime(ended_at)) AS last_job_at
             FROM print_jobs
             WHERE printer_id = ?1",
        params![&printer.id],
        |row| {
            Ok(PrinterUsageRow {
                total_jobs: row.get(0)?,
                successful_jobs: row.get(1)?,
                failed_jobs: row.get(2)?,
                total_used_g: row.get(3)?,
                last_job_at: row.get(4)?,
            })
        },
    )?;
    let live_usage = conn.query_row(
        &format!(
            "WITH {LIVE_JOB_MASS} SELECT
                COUNT(*) AS total_jobs,
                COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful_jobs,
                COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed_jobs,
                COALESCE(SUM(COALESCE(file_mg / 1000, total_used_g)), 0) AS whole_g,
                COALESCE(SUM(file_mg % 1000), 0) AS fraction_mg,
                MAX(datetime(COALESCE(finished_at, last_seen_at))) AS last_job_at
             FROM live_jobs u
             WHERE u.printer_id = ?1
               AND (u.plate_usage_source IS NOT NULL OR EXISTS (
                   SELECT 1
                   FROM printer_live_usage_session_spools us
                   WHERE us.session_id = u.id
                     AND us.used_g > 0
               ))"
        ),
        params![&printer.id],
        |row| {
            Ok(PrinterUsageRow {
                total_jobs: row.get(0)?,
                successful_jobs: row.get(1)?,
                failed_jobs: row.get(2)?,
                total_used_g: rounded_grams(mass_from_columns(row, 3)?),
                last_job_at: row.get(5)?,
            })
        },
    )?;
    let usage = PrinterUsageRow {
        total_jobs: manual_usage.total_jobs + live_usage.total_jobs,
        successful_jobs: manual_usage.successful_jobs + live_usage.successful_jobs,
        failed_jobs: manual_usage.failed_jobs + live_usage.failed_jobs,
        total_used_g: manual_usage.total_used_g + live_usage.total_used_g,
        last_job_at: [manual_usage.last_job_at, live_usage.last_job_at]
            .into_iter()
            .flatten()
            .max(),
    };

    let mut stmt = conn.prepare(&format!(
        "SELECT
                s.id, s.ams_id, s.slot_index, s.spool_id,
                sp.status,
                CASE
                    WHEN sp.id IS NULL THEN NULL
                    ELSE {SPOOL_OWNERSHIP_SELECT_SQL_SP}
                END AS spool_ownership_type,
                NULLIF(sp.owner_name, '') AS spool_owner_name,
                sp.remaining_g,
                sp.rfid_tag,
                m.material, m.filament_name, m.color_name, m.hex_color,
                s.rfid_override_tray_uuid, s.rfid_override_color_hex,
                s.live_cache_cleared_at,
                m.id, m.vendor, m.default_weight, sp.initial_weight_g, sp.spool_tare_weight_g,
                estimated.slot_id IS NOT NULL
             FROM ams_slots s
             JOIN ams_units u ON u.id = s.ams_id
             LEFT JOIN filament_spools sp ON sp.id = s.spool_id AND sp.deleted_at IS NULL
             LEFT JOIN bambu_estimated_slot_assignments estimated
                ON estimated.slot_id = s.id AND estimated.spool_id = sp.id
             LEFT JOIN filament_master_list m ON m.id = sp.master_id
             WHERE u.printer_id = ?1
             ORDER BY
                CASE WHEN u.id LIKE '%_ext' THEN 1 ELSE 0 END ASC,
                CASE WHEN u.id LIKE '%_ams_%' THEN 0 ELSE 1 END ASC,
                CASE
                    WHEN u.id LIKE '%_ams_%'
                    THEN CAST(substr(u.id, instr(u.id, '_ams_') + 5) AS INTEGER)
                    ELSE NULL
                END ASC,
                u.id COLLATE NOCASE ASC,
                s.slot_index ASC,
                s.id COLLATE NOCASE ASC",
    ))?;
    let rows = stmt.query_map(params![&printer.id], |row| {
        let material: Option<String> = row.get(9)?;
        let master_id: Option<String> = row.get(16)?;
        let assigned_spool_details = match (master_id, material.as_deref()) {
            (Some(master_id), Some(material)) => {
                // Keep the overview readable if the optional inventory policy is damaged.
                // The desktop then uses its existing full-inventory/error path.
                match policy.get_or_init(|| load_low_stock_policy(conn)) {
                    Ok(policy) => Some(PrinterAssignedSpoolDetails {
                        master_id,
                        vendor: row.get(17)?,
                        default_weight: row.get(18)?,
                        initial_weight_g: row.get(19)?,
                        spool_tare_weight_g: row.get(20)?,
                        low_stock_threshold_g: policy.threshold_for_material(material),
                    }),
                    Err(_) => None,
                }
            }
            _ => None,
        };
        Ok(PrinterAmsSlotRow {
            assigned_spool_details,
            slot_id: row.get(0)?,
            ams_id: row.get(1)?,
            slot_index: row.get(2)?,
            spool_id: row.get(3)?,
            spool_status: row.get(4)?,
            spool_ownership_type: row.get(5)?,
            spool_owner_name: row.get(6)?,
            spool_remaining_g: row.get(7)?,
            spool_rfid_tag: row.get(8)?,
            spool_material: material,
            spool_filament_name: row.get(10)?,
            spool_color_name: row.get(11)?,
            spool_hex_color: row.get(12)?,
            rfid_override_tray_uuid: row.get(13)?,
            rfid_override_color_hex: row.get(14)?,
            live_cache_cleared_at: row.get(15)?,
            live_loaded: None,
            live_observed_rfid_tag: None,
            live_tray_uuid: None,
            live_chip_id: None,
            live_tray_info_idx: None,
            live_tray_id_name: None,
            live_nozzle_temp_min_c: None,
            live_nozzle_temp_max_c: None,
            live_filament_type: None,
            live_filament_name: None,
            live_color_hex: None,
            live_tray_weight_g: None,
            live_remaining_percent: None,
            live_remaining_grams: None,
            live_weight_seen_at: None,
            live_weight_is_direct: false,
            live_weight_review_samples: None,
            live_can_unload_without_weighing: None,
            live_can_correct_estimated_assignment: row.get(21)?,
            live_last_metadata_seen_at: None,
            live_last_identity_seen_at: None,
            live_match_status: None,
            live_match_note: None,
            live_candidate_spool_ids: Vec::new(),
            live_matched_inventory_spool_id: None,
            live_matched_inventory_mode: None,
            live_is_active: None,
            live_progress_percent: None,
            live_remaining_minutes: None,
            live_nozzle_temp_c: None,
            live_bed_temp_c: None,
            live_ams_humidity_index: None,
            live_ams_humidity_percent: None,
            live_print_tool: None,
            live_ams_temperature_c: None,
            live_printer_last_seen_at: None,
            live_mqtt_connected: None,
            live_ams_exist_bits: None,
            live_ams_read_done_bits: None,
            live_ams_bambu_bits: None,
        })
    })?;
    let mut slots = Vec::new();
    for row in rows {
        slots.push(row?);
    }

    Ok(PrinterOverviewRow {
        printer,
        usage,
        slots,
        active_job: None,
    })
}
