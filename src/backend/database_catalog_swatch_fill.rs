//! Fills in missing catalog colors that the app guessed.
//!
//! A guess is not an edit. The row keeps its source and stays open to later
//! catalog updates, which replace the guess once the real color is known.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::database_core::FilamentDatabase;
use super::database_result::{InventoryError, InventoryResult};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogSwatchFill {
    pub master_id: String,
    pub hex_color: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogSwatchFillResult {
    pub filled_count: usize,
    /// Rows that have a color by now, or no longer exist.
    pub skipped_count: usize,
}

impl FilamentDatabase {
    pub fn fill_missing_catalog_swatches(
        &self,
        fills: &[CatalogSwatchFill],
    ) -> InventoryResult<CatalogSwatchFillResult> {
        if fills
            .iter()
            .any(|fill| fill.master_id.is_empty() || !is_guessed_color(&fill.hex_color))
        {
            return Err(InventoryError::InvalidOperation {
                code: "common.invalid_request",
                message: "Each missing color needs a catalog row and a #RRGGBB value.".to_string(),
            });
        }
        self.with_inventory_transaction(|conn| fill_missing(conn, fills))
    }
}

fn fill_missing(
    conn: &Connection,
    fills: &[CatalogSwatchFill],
) -> InventoryResult<CatalogSwatchFillResult> {
    let mut current = conn.prepare("SELECT hex_color FROM filament_master_list WHERE id = ?1")?;
    // `last_seen_at` stays, because it decides whether a vendor still sells the row.
    let mut fill_color = conn.prepare(
        "UPDATE filament_master_list
         SET hex_color = ?1, updated_at = datetime('now')
         WHERE id = ?2",
    )?;
    let mut result = CatalogSwatchFillResult::default();
    for fill in fills {
        let color: Option<Option<String>> = current
            .query_row([&fill.master_id], |row| row.get(0))
            .optional()?;
        let missing = color.is_some_and(|color| !color.is_some_and(|color| is_swatch(&color)));
        if missing {
            fill_color.execute(params![fill.hex_color, fill.master_id])?;
            result.filled_count += 1;
        } else {
            result.skipped_count += 1;
        }
    }
    Ok(result)
}

fn is_guessed_color(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && is_hex_color(value)
}

/// Accepts what `isValidSwatchColor` in the UI accepts, so both agree on which
/// rows are missing a color.
fn is_swatch(value: &str) -> bool {
    let value = value.trim().to_ascii_lowercase();
    if is_hex_color(&value) {
        return true;
    }
    let list = value
        .strip_prefix("multi(")
        .or_else(|| value.strip_prefix("gradient("))
        .and_then(|rest| rest.strip_suffix(')'))
        .unwrap_or(&value);
    let mut colors = list
        .split([',', ';'])
        .map(str::trim)
        .filter(|color| !color.is_empty())
        .peekable();
    let first_is_hex = colors.next().is_some_and(is_hex_color);
    first_is_hex && colors.peek().is_some() && colors.all(is_hex_color)
}

fn is_hex_color(value: &str) -> bool {
    let digits = value.strip_prefix('#').unwrap_or(value);
    matches!(digits.len(), 3 | 6) && digits.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(test)]
#[path = "database_catalog_swatch_fill_tests.rs"]
mod tests;
