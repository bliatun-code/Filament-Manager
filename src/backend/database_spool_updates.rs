use rusqlite::{params, Connection};

use super::database_result::{require_rows, InventoryResult};
use super::database_text::normalize_optional_text;
use super::purchase_receipt_metadata::PurchaseReceiptMetadata;

pub(crate) fn update_spool_status(
    conn: &Connection,
    spool_id: &str,
    status: &str,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET status = ?1, updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![status, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_weight(
    conn: &Connection,
    spool_id: &str,
    current_weight_g: Option<i64>,
    remaining_g: Option<i64>,
) -> InventoryResult<()> {
    super::database_plate_usage::ams_discrepancy::clear(conn, spool_id)?;
    set_spool_weight(conn, spool_id, current_weight_g, remaining_g, Some(0))
}

/// A new scale reading can confirm the displayed grams while superseding pending estimates.
pub(crate) fn confirm_unchanged_spool_weight(
    conn: &Connection,
    spool_id: &str,
) -> InventoryResult<bool> {
    super::database_plate_usage::ams_discrepancy::clear(conn, spool_id)?;
    Ok(conn.execute(
        "UPDATE filament_spools SET plate_rounding_remainder_mg = 0
         WHERE id = ?1 AND plate_rounding_remainder_mg <> 0 AND deleted_at IS NULL",
        [spool_id],
    )? > 0)
}

/// An absolute reading starts a new balance. An integer usage debit can retain the fractional part.
pub(crate) fn set_spool_weight(
    conn: &Connection,
    spool_id: &str,
    current_weight_g: Option<i64>,
    remaining_g: Option<i64>,
    plate_remainder_mg: Option<i64>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET current_weight_g = ?1, remaining_g = ?2,
             plate_rounding_remainder_mg = COALESCE(?4, plate_rounding_remainder_mg),
             updated_at = datetime('now')
         WHERE id = ?3 AND deleted_at IS NULL",
        params![current_weight_g, remaining_g, spool_id, plate_remainder_mg],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_tare_weight(
    conn: &Connection,
    spool_id: &str,
    spool_tare_weight_g: Option<i64>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET spool_tare_weight_g = ?1, updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![spool_tare_weight_g, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_rfid_tag(
    conn: &Connection,
    spool_id: &str,
    rfid_tag: Option<&str>,
    rfid_observed_at: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET rfid_tag = ?1, rfid_observed_at = ?2, updated_at = datetime('now')
         WHERE id = ?3 AND deleted_at IS NULL",
        params![
            normalize_optional_text(rfid_tag),
            normalize_optional_text(rfid_observed_at),
            spool_id
        ],
    )?;
    require_rows(affected)?;
    super::database_plate_usage::link_registered_spool(conn, spool_id, rfid_tag)
}

pub(crate) fn set_spool_location(
    conn: &Connection,
    spool_id: &str,
    location_id: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET location_id = ?1, updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![location_id, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_details(
    conn: &Connection,
    spool_id: &str,
    qr_code: Option<&str>,
    status: &str,
    location_id: Option<&str>,
    home_location_id: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET qr_code = ?1,
             status = ?2,
             location_id = ?3,
             home_location_id = ?4,
             updated_at = datetime('now')
         WHERE id = ?5 AND deleted_at IS NULL",
        params![qr_code, status, location_id, home_location_id, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_purchase_metadata(
    conn: &Connection,
    spool_id: &str,
    metadata: &PurchaseReceiptMetadata,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET purchase_price_source = CASE
                 WHEN purchase_price IS NOT ?1
                 THEN CASE WHEN ?1 IS NULL THEN NULL ELSE 'MANUAL' END
                 ELSE purchase_price_source
             END,
             purchase_price = ?1,
             purchase_currency = ?2,
             purchase_date = ?3,
             batch_code = ?4,
             supplier_reference = ?5,
             updated_at = datetime('now')
         WHERE id = ?6 AND deleted_at IS NULL",
        params![
            metadata.purchase_price,
            metadata.purchase_currency,
            metadata.purchase_date,
            metadata.batch_code,
            metadata.supplier_reference,
            spool_id
        ],
    )?;
    require_rows(affected)
}

pub(crate) fn set_spool_purchase_price_batch_locked(
    conn: &Connection,
    spool_id: &str,
    locked: bool,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET purchase_price_batch_locked = ?1,
             updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![locked, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn set_spool_purchase_price_source(
    conn: &Connection,
    spool_id: &str,
    source: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET purchase_price_source = ?1,
             updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![source, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn set_spool_home_location(
    conn: &Connection,
    spool_id: &str,
    home_location_id: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET home_location_id = ?1, updated_at = datetime('now')
         WHERE id = ?2 AND deleted_at IS NULL",
        params![home_location_id, spool_id],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_ownership_metadata(
    conn: &Connection,
    spool_id: &str,
    owner_name: Option<&str>,
    owner_contact: Option<&str>,
    ownership_note: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET owner_name = ?1,
             owner_contact = ?2,
             ownership_note = ?3,
             updated_at = datetime('now')
         WHERE id = ?4
           AND deleted_at IS NULL",
        params![
            normalize_optional_text(owner_name),
            normalize_optional_text(owner_contact),
            normalize_optional_text(ownership_note),
            spool_id
        ],
    )?;
    require_rows(affected)
}

pub(crate) fn update_spool_ownership(
    conn: &Connection,
    spool_id: &str,
    ownership_type: &str,
    owner_name: Option<&str>,
    owner_contact: Option<&str>,
    ownership_note: Option<&str>,
) -> InventoryResult<()> {
    let affected = conn.execute(
        "UPDATE filament_spools
         SET ownership_type = ?1,
             owner_name = ?2,
             owner_contact = ?3,
             ownership_note = ?4,
             updated_at = datetime('now')
         WHERE id = ?5
           AND deleted_at IS NULL",
        params![
            ownership_type,
            normalize_optional_text(owner_name),
            normalize_optional_text(owner_contact),
            normalize_optional_text(ownership_note),
            spool_id
        ],
    )?;
    require_rows(affected)
}
