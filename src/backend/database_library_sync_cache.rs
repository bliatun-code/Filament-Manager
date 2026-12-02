use rusqlite::Connection;
use std::collections::BTreeMap;

use super::database_library_sync_models::{
    LibrarySyncCachedFilamentConsumptionListRow, LibrarySyncCachedLoanListRow,
    LibrarySyncCachedLocationListRow, LibrarySyncCachedPrinterOverviewRow,
    LibrarySyncCachedSnapshotRow, LibrarySyncCachedWishlistListRow,
};
use super::database_loan_models::SpoolLoanDetailsRow;
use super::database_location_models::InventoryLocationRow;
use super::database_printer_models::PrinterOverviewRow;
use super::database_result::{InventoryError, InventoryResult};
use super::database_settings::get_setting;
use super::database_settings::set_setting;
use super::database_spool_models::SpoolWithMasterRow;
use super::database_time::sqlite_now;
use super::database_wishlist_models::WishlistItemRow;
use super::statistics::FilamentConsumptionRow;

pub(crate) const DASHBOARD_SNAPSHOT_KEY: &str = "library_sync_cached_dashboard_snapshot_json";
pub(crate) const SNAPSHOT_CAPTURED_AT_KEY: &str = "library_sync_snapshot_captured_at";
pub(crate) const CACHED_ACTIVE_LOANS_KEY: &str = "library_sync_cached_active_loans_json";

pub(crate) const LOAN_REQUEST: &str = "library_sync_loan_request";
pub(crate) const SAVED_ACTIVE_LOANS_REQUEST: &str = "library_sync_saved_active_loans_request";
pub(crate) const SAVED_LOAN_HISTORY_REQUEST: &str = "library_sync_saved_loan_history_request";

pub(crate) const SUMMARY_REQUEST: &str = "library_sync_summary_request";
pub(crate) const SAVED_SUMMARY_REQUEST: &str = "library_sync_saved_summary_request";
pub(crate) const SAVED_DASHBOARD_REQUEST: &str = "library_sync_saved_dashboard_request";
pub(crate) const SUMMARY_KEY: &str = "library_sync_cached_snapshot_json";

pub(crate) const PRINTER_REQUEST: &str = "library_sync_printer_request";
pub(crate) const SAVED_PRINTER_REQUEST: &str = "library_sync_saved_printer_request";

pub(crate) fn begin_cache_request(conn: &Connection, key: &str) -> InventoryResult<i64> {
    Ok(conn.query_row(
        "INSERT INTO settings(key,value) VALUES (?1,1)
         ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1
         RETURNING CAST(value AS INTEGER)",
        [key],
        |row| row.get(0),
    )?)
}

// Advance only on a successful response. A later request that failed or is
// still pending must not prevent this one from refreshing the offline copy.
fn advance_saved_request(conn: &Connection, key: &str, request: i64) -> InventoryResult<bool> {
    Ok(conn.execute(
        "INSERT INTO settings(key,value) VALUES (?1,?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER) < ?2",
        rusqlite::params![key, request],
    )? == 1)
}

pub(crate) fn save_library_sync_cached_snapshot(
    conn: &Connection,
    mut snapshot: LibrarySyncCachedSnapshotRow,
    dashboard: bool,
    request: i64,
) -> InventoryResult<LibrarySyncCachedSnapshotRow> {
    let tx = conn.unchecked_transaction()?;
    let encode = |snapshot: &LibrarySyncCachedSnapshotRow| {
        serde_json::to_string(snapshot).map_err(|error| InventoryError::Db(error.to_string()))
    };
    snapshot.client_request = Some(request);
    let publish_summary = advance_saved_request(&tx, SAVED_SUMMARY_REQUEST, request)?;
    let publish_dashboard =
        dashboard && advance_saved_request(&tx, SAVED_DASHBOARD_REQUEST, request)?;
    if publish_dashboard {
        if snapshot.dashboard_stock.is_some() {
            set_setting(&tx, DASHBOARD_SNAPSHOT_KEY, &encode(&snapshot)?)?;
        } else {
            super::database_settings::delete_setting(&tx, DASHBOARD_SNAPSHOT_KEY)?;
        }
    }
    if publish_summary {
        let stock = snapshot.dashboard_stock.take();
        set_setting(&tx, SUMMARY_KEY, &encode(&snapshot)?)?;
        set_setting(&tx, SNAPSHOT_CAPTURED_AT_KEY, &snapshot.captured_at)?;
        snapshot.dashboard_stock = stock;
    }
    let use_response = if dashboard && snapshot.dashboard_stock.is_some() {
        publish_dashboard
    } else {
        publish_summary
    };
    if !use_response {
        // Only a superseded reply needs the saved payload. Legacy Hosts have
        // no dedicated Dashboard projection, so return the ordinary summary.
        let compact = if dashboard {
            get_setting(&tx, DASHBOARD_SNAPSHOT_KEY)?
        } else {
            None
        };
        let saved = match compact {
            Some(compact) => compact,
            None => get_setting(&tx, SUMMARY_KEY)?.ok_or(InventoryError::NotFound)?,
        };
        snapshot =
            serde_json::from_str(&saved).map_err(|error| InventoryError::Db(error.to_string()))?;
    }
    tx.commit()?;
    Ok(snapshot)
}

pub(crate) fn save_library_sync_cached_spools(
    conn: &Connection,
    rows: &[SpoolWithMasterRow],
) -> InventoryResult<String> {
    #[derive(serde::Serialize)]
    struct SpoolList<'a> {
        captured_at: &'a str,
        rows: &'a [SpoolWithMasterRow],
    }
    let captured_at = sqlite_now(conn)?;
    let payload = SpoolList {
        captured_at: &captured_at,
        rows,
    };
    let serialized =
        serde_json::to_string(&payload).map_err(|error| InventoryError::Db(error.to_string()))?;
    let tx = conn.unchecked_transaction()?;
    set_setting(&tx, "library_sync_cached_spools_json", &serialized)?;
    // Once these changes are removed, older in-flight lists can no longer be
    // reconciled. Publish that boundary atomically with the full snapshot.
    tx.execute(
        "INSERT OR REPLACE INTO settings(key, value) SELECT ?1, value FROM settings WHERE key = ?2",
        [COMPACTED_LOAN_SPOOL_EPOCH, LOAN_SPOOL_EPOCH],
    )?;
    clear_cached_loan_spool_changes(&tx)?;
    tx.commit()?;
    Ok(captured_at)
}

// Store only the changed Host row on acknowledgement. Materialize these changes
// when Inventory actually reads its complete snapshot, retaining its capture time.
pub(crate) const LOAN_SPOOL_EPOCH: &str = "library_sync_loan_spool_epoch";
pub(crate) const COMPACTED_LOAN_SPOOL_EPOCH: &str = "library_sync_compacted_loan_spool_epoch";
pub(crate) const LOAN_SPOOL_PREFIX: &str = "library_sync_cached_loan_spool:";

pub(crate) fn clear_cached_loan_spool_changes(conn: &Connection) -> InventoryResult<()> {
    conn.execute(
        "DELETE FROM settings WHERE key GLOB ?1",
        [format!("{LOAN_SPOOL_PREFIX}*")],
    )?;
    Ok(())
}

pub(crate) fn save_cached_loan_spool_change(
    conn: &Connection,
    id: &str,
    row: Option<&SpoolWithMasterRow>,
    counts: Option<&super::database_loan_workspace::LoanWorkspaceCounts>,
) -> InventoryResult<()> {
    let value = serde_json::to_string(&row).map_err(|e| InventoryError::Db(e.to_string()))?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO settings(key,value) VALUES (?1,1)
        ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
        [LOAN_SPOOL_EPOCH],
    )?;
    tx.execute("INSERT OR REPLACE INTO settings (key,value)
        SELECT ?1,json_object('epoch',CAST(value AS INTEGER),'spool',json(?2)) FROM settings WHERE key=?3",
        rusqlite::params![format!("{LOAN_SPOOL_PREFIX}{id}"), value, LOAN_SPOOL_EPOCH])?;
    if let Some(counts) = counts {
        let json = serde_json::to_string(counts).map_err(|e| InventoryError::Db(e.to_string()))?;
        set_setting(&tx, super::database_loan_workspace::CACHED_COUNTS, &json)?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn cached_loan_spool_epoch(conn: &Connection) -> InventoryResult<i64> {
    loan_spool_epoch(conn, LOAN_SPOOL_EPOCH)
}

pub(crate) fn can_apply_cached_loan_spool_changes(
    conn: &Connection,
    since: i64,
) -> InventoryResult<bool> {
    Ok(since >= loan_spool_epoch(conn, COMPACTED_LOAN_SPOOL_EPOCH)?)
}

fn loan_spool_epoch(conn: &Connection, key: &str) -> InventoryResult<i64> {
    Ok(conn.query_row(
        "SELECT coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key=?1),0)",
        [key],
        |row| row.get(0),
    )?)
}

pub(crate) fn apply_cached_loan_spool_changes(
    conn: &Connection,
    spools: &mut Vec<SpoolWithMasterRow>,
    since: i64,
) -> InventoryResult<()> {
    let mut stmt = conn.prepare("SELECT key,value -> '$.spool' FROM settings WHERE key GLOB ?1 AND value ->> '$.epoch' > ?2")?;
    let mut rows = stmt.query(rusqlite::params![format!("{LOAN_SPOOL_PREFIX}*"), since])?;
    let mut changes = BTreeMap::<String, Option<SpoolWithMasterRow>>::new();
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        let value: String = row.get(1)?;
        changes.insert(
            key[LOAN_SPOOL_PREFIX.len()..].to_owned(),
            serde_json::from_str(&value).map_err(|e| InventoryError::Db(e.to_string()))?,
        );
    }
    if !changes.is_empty() {
        spools.retain_mut(|row| match changes.remove(&row.spool.id) {
            Some(Some(updated)) => {
                *row = updated;
                true
            }
            Some(None) => false,
            None => true,
        });
        spools.extend(changes.into_values().flatten());
    }
    Ok(())
}

pub(crate) fn save_library_sync_cached_locations(
    conn: &Connection,
    rows: &[InventoryLocationRow],
) -> InventoryResult<LibrarySyncCachedLocationListRow> {
    let payload = LibrarySyncCachedLocationListRow {
        captured_at: sqlite_now(conn)?,
        rows: rows.to_vec(),
    };
    let serialized =
        serde_json::to_string(&payload).map_err(|error| InventoryError::Db(error.to_string()))?;
    set_setting(conn, "library_sync_cached_locations_json", &serialized)?;
    Ok(payload)
}

pub(crate) fn get_library_sync_cached_locations(
    conn: &Connection,
) -> InventoryResult<Option<LibrarySyncCachedLocationListRow>> {
    get_setting(conn, "library_sync_cached_locations_json")?
        .map(|payload| {
            serde_json::from_str(&payload).map_err(|error| InventoryError::Db(error.to_string()))
        })
        .transpose()
}

pub(crate) fn save_library_sync_cached_printers(
    conn: &Connection,
    rows: Vec<PrinterOverviewRow>,
    request: i64,
) -> InventoryResult<Vec<PrinterOverviewRow>> {
    const KEY: &str = "library_sync_cached_printers_json";
    let tx = conn.unchecked_transaction()?;
    let payload: LibrarySyncCachedPrinterOverviewRow =
        if advance_saved_request(&tx, SAVED_PRINTER_REQUEST, request)? {
            let payload = LibrarySyncCachedPrinterOverviewRow {
                captured_at: sqlite_now(&tx)?,
                rows,
            };
            let serialized = serde_json::to_string(&payload)
                .map_err(|error| InventoryError::Db(error.to_string()))?;
            set_setting(&tx, KEY, &serialized)?;
            payload
        } else {
            let saved = get_setting(&tx, KEY)?.ok_or(InventoryError::NotFound)?;
            serde_json::from_str(&saved).map_err(|error| InventoryError::Db(error.to_string()))?
        };
    tx.commit()?;
    Ok(payload.rows)
}

pub(crate) fn finish_loan_request(
    conn: &Connection,
    rows: Vec<SpoolLoanDetailsRow>,
    active_only: bool,
    request: Option<i64>,
) -> InventoryResult<LibrarySyncCachedLoanListRow> {
    let snapshot = LibrarySyncCachedLoanListRow {
        captured_at: sqlite_now(conn)?,
        rows,
    };
    // A custom history window belongs to its caller, not the shared offline list.
    let Some(request) = request else {
        return Ok(snapshot);
    };
    let (key, saved_request) = if active_only {
        (CACHED_ACTIVE_LOANS_KEY, SAVED_ACTIVE_LOANS_REQUEST)
    } else {
        ("library_sync_cached_loans_json", SAVED_LOAN_HISTORY_REQUEST)
    };
    let tx = conn.unchecked_transaction()?;
    let published = if advance_saved_request(&tx, saved_request, request)? {
        let serialized =
            serde_json::to_string(&snapshot).map_err(|e| InventoryError::Db(e.to_string()))?;
        set_setting(&tx, key, &serialized)?;
        snapshot
    } else {
        let saved = get_setting(&tx, key)?.ok_or(InventoryError::NotFound)?;
        serde_json::from_str(&saved).map_err(|e| InventoryError::Db(e.to_string()))?
    };
    tx.commit()?;
    Ok(published)
}

pub(crate) fn save_library_sync_cached_consumption(
    conn: &Connection,
    rows: &[FilamentConsumptionRow],
) -> InventoryResult<()> {
    let payload = LibrarySyncCachedFilamentConsumptionListRow {
        captured_at: sqlite_now(conn)?,
        rows: rows.to_vec(),
    };
    let serialized =
        serde_json::to_string(&payload).map_err(|error| InventoryError::Db(error.to_string()))?;
    set_setting(conn, "library_sync_cached_consumption_json", &serialized)
}

pub(crate) fn save_library_sync_cached_wishlist(
    conn: &Connection,
    rows: &[WishlistItemRow],
) -> InventoryResult<()> {
    let payload = LibrarySyncCachedWishlistListRow {
        total: None,
        captured_at: sqlite_now(conn)?,
        rows: rows.to_vec(),
    };
    let serialized =
        serde_json::to_string(&payload).map_err(|error| InventoryError::Db(error.to_string()))?;
    set_setting(conn, "library_sync_cached_wishlist_json", &serialized)
}
