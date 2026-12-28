//! Lets the user open catalog rows for updates again after an earlier version
//! marked them as edited.
//!
//! Filling in missing colors used to save each guess as a user edit. Such a row
//! cannot be told apart from one the user really edited, so nothing is released
//! without the user having seen what changes.

use std::collections::HashMap;

use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::database_catalog_seed::apply_seed_catalog;
use super::database_catalog_swatch_backfill::backfill_official_bambu_composite_swatches;
use super::database_core::{FilamentDatabase, SCHEMA_SQL};
use super::database_result::{InventoryError, InventoryResult};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogRowValues {
    pub vendor: String,
    pub hex_color: Option<String>,
    pub product_url: Option<String>,
    pub default_weight: i64,
    pub is_discontinued: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditedCatalogColor {
    pub master_id: String,
    pub material: String,
    pub filament_name: String,
    pub color_name: String,
    /// Sent back with the release, so a row that changed since is left alone.
    pub saved_at: String,
    pub current: CatalogRowValues,
    /// The values right after a release. `None` means the catalog removes the row.
    pub released: Option<CatalogRowValues>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditedCatalogColorRef {
    pub master_id: String,
    pub saved_at: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogColorReleaseResult {
    pub released_count: usize,
    /// Rows that changed after they were shown, or no longer exist.
    pub skipped_count: usize,
}

impl FilamentDatabase {
    /// Edited rows with a single color that a catalog update could replace. The
    /// UI, which made the guesses, picks out the colors it would have guessed.
    pub fn list_edited_catalog_colors(&self) -> InventoryResult<Vec<EditedCatalogColor>> {
        let mut rows = read_edited(&self.conn)?;
        if rows.is_empty() {
            return Ok(rows);
        }
        let mut released = released_values(&self.conn, &rows)?;
        let mut in_use = self.conn.prepare(
            "SELECT EXISTS (SELECT 1 FROM filament_spools WHERE master_id = ?1)
                 OR EXISTS (SELECT 1 FROM wishlist_items WHERE master_id = ?1)",
        )?;
        for row in &mut rows {
            row.released = match released.remove(&row.master_id) {
                Some(values) => Some(values),
                None if in_use.query_row([&row.master_id], |found| found.get(0))? => {
                    Some(row.current.clone())
                }
                None => None,
            };
        }
        // Without bundled values or a vendor lookup, a release would do nothing.
        rows.retain(|row| {
            row.released.as_ref() != Some(&row.current) || has_vendor_lookup(&row.current.vendor)
        });
        Ok(rows)
    }

    pub fn release_edited_catalog_colors(
        &self,
        rows: &[EditedCatalogColorRef],
    ) -> InventoryResult<CatalogColorReleaseResult> {
        if rows
            .iter()
            .any(|row| row.master_id.is_empty() || row.saved_at.is_empty())
        {
            return Err(InventoryError::InvalidOperation {
                code: "common.invalid_request",
                message: "Each row needs its ID and the time it was last saved.".to_string(),
            });
        }
        let result = self.with_inventory_transaction(|conn| release(conn, rows))?;
        if result.released_count > 0 {
            // The release is already saved. Should this fail, the next start
            // brings in the same bundled values.
            let _ = apply_bundled_catalog(&self.conn);
        }
        Ok(result)
    }
}

/// The source of a `manual` row is lost. `unknown` lets both the bundled catalog
/// and the vendor lookup take it over again.
const RELEASED_SOURCE: &str =
    "CASE WHEN catalog_source = 'manual' THEN 'unknown' ELSE catalog_source END";
const EDITED: &str = "catalog_user_edited != 0 AND hex_color LIKE '#______'";
const VALUE_COLUMNS: &str = "vendor, hex_color, product_url, default_weight, is_discontinued";

fn release(
    conn: &Connection,
    rows: &[EditedCatalogColorRef],
) -> InventoryResult<CatalogColorReleaseResult> {
    let mut open = conn.prepare(&format!(
        "UPDATE filament_master_list
         SET catalog_user_edited = 0,
             catalog_source = {RELEASED_SOURCE},
             updated_at = datetime('now')
         WHERE id = ?1 AND updated_at = ?2 AND {EDITED}"
    ))?;
    let mut result = CatalogColorReleaseResult::default();
    for row in rows {
        if open.execute(params![row.master_id, row.saved_at])? > 0 {
            result.released_count += 1;
        } else {
            result.skipped_count += 1;
        }
    }
    Ok(result)
}

/// The same catalog steps as at startup.
fn apply_bundled_catalog(conn: &Connection) -> InventoryResult<()> {
    apply_seed_catalog(conn)?;
    backfill_official_bambu_composite_swatches(conn)?;
    Ok(())
}

/// Releases the rows in a temporary copy, so the review shows what the catalog
/// really does with them.
fn released_values(
    conn: &Connection,
    rows: &[EditedCatalogColor],
) -> InventoryResult<HashMap<String, CatalogRowValues>> {
    let copy = Connection::open_in_memory()?;
    copy.execute_batch(SCHEMA_SQL)?;
    {
        let mut select = conn.prepare(&format!(
            "SELECT id, material, filament_name, color_name, {VALUE_COLUMNS}, {RELEASED_SOURCE}
             FROM filament_master_list WHERE {EDITED}"
        ))?;
        let mut insert = copy.prepare(&format!(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, {VALUE_COLUMNS}, catalog_source
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"
        ))?;
        let mut found = select.query([])?;
        while let Some(row) = found.next()? {
            let columns = (0..10)
                .map(|index| row.get::<_, Value>(index))
                .collect::<Result<Vec<_>, _>>()?;
            insert.execute(params_from_iter(columns))?;
        }
    }
    apply_bundled_catalog(&copy)?;
    let mut select = copy.prepare(&format!(
        "SELECT {VALUE_COLUMNS} FROM filament_master_list WHERE id = ?1"
    ))?;
    let mut released = HashMap::new();
    for row in rows {
        if let Some(values) = select
            .query_row([&row.master_id], |found| values(found, 0))
            .optional()?
        {
            released.insert(row.master_id.clone(), values);
        }
    }
    Ok(released)
}

fn values(row: &Row<'_>, first: usize) -> rusqlite::Result<CatalogRowValues> {
    Ok(CatalogRowValues {
        vendor: row.get(first)?,
        hex_color: row.get(first + 1)?,
        product_url: row.get(first + 2)?,
        default_weight: row.get(first + 3)?,
        is_discontinued: row.get(first + 4)?,
    })
}

fn read_edited(conn: &Connection) -> InventoryResult<Vec<EditedCatalogColor>> {
    let mut select = conn.prepare(&format!(
        "SELECT id, material, filament_name, color_name, updated_at, {VALUE_COLUMNS}
         FROM filament_master_list
         WHERE {EDITED}
         ORDER BY updated_at, id"
    ))?;
    let rows = select.query_map([], |row| {
        Ok(EditedCatalogColor {
            master_id: row.get(0)?,
            material: row.get(1)?,
            filament_name: row.get(2)?,
            color_name: row.get(3)?,
            saved_at: row.get(4)?,
            current: values(row, 5)?,
            released: None,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn has_vendor_lookup(vendor: &str) -> bool {
    ["Bambu", "eSUN"]
        .iter()
        .any(|known| vendor.trim().eq_ignore_ascii_case(known))
}

#[cfg(test)]
#[path = "database_catalog_swatch_review_tests.rs"]
mod tests;
