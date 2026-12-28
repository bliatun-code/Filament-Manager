//! Joins catalog rows of one vendor that only differ in upper and lower case,
//! such as `OAK` and `Oak`. A vendor lookup and the bundled catalog can spell the
//! same filament differently, and it then shows up twice when choosing a roll.

use std::cmp::Ordering;
use std::collections::HashMap;

use rusqlite::{params, Connection};

use super::database_catalog_seed::{is_shouting_ascii_label, seed_catalog_identity_key};
use super::database_result::InventoryResult;

#[derive(Clone, Debug)]
struct CatalogRow {
    id: String,
    vendor: String,
    material: String,
    filament_name: String,
    color_name: String,
    hex_color: Option<String>,
    product_url: Option<String>,
    default_weight: i64,
    is_discontinued: bool,
    source: String,
    user_edited: bool,
}

impl CatalogRow {
    fn key(&self) -> String {
        format!(
            "{}\u{1f}{}",
            self.vendor.trim().to_lowercase(),
            seed_catalog_identity_key(&self.material, &self.filament_name, &self.color_name)
        )
    }

    fn has_same_values(&self, other: &Self) -> bool {
        let text = |value: &Option<String>| value.as_deref().unwrap_or("").trim().to_owned();
        // Upper and lower case mean the same in a color, but not in a link.
        text(&self.hex_color).eq_ignore_ascii_case(&text(&other.hex_color))
            && text(&self.product_url) == text(&other.product_url)
            && self.default_weight == other.default_weight
            && self.is_discontinued == other.is_discontinued
    }

    /// The row that keeps its ID and spelling comes first. An edited row that
    /// came with the app was renamed on purpose. An edited row from elsewhere
    /// has the spelling of an old lookup, so the bundled one is better.
    fn compare_spelling(&self, other: &Self) -> Ordering {
        let rank = |row: &Self| {
            let bundled = row.source == "seeded";
            (
                !(row.user_edited && bundled),
                !bundled,
                row.is_discontinued,
                is_shouting_ascii_label(&row.color_name),
                row.product_url.as_deref().unwrap_or("").trim().is_empty(),
            )
        };
        rank(self)
            .cmp(&rank(other))
            .then_with(|| self.id.cmp(&other.id))
    }
}

/// Runs at startup. Rolls and purchases follow to the row that is kept, and the
/// user's own values always win. Two edited rows with different values stay
/// apart, because only the user knows which one is right.
pub(crate) fn merge_catalog_case_variants(conn: &Connection) -> InventoryResult<usize> {
    let mut groups: HashMap<String, Vec<CatalogRow>> = HashMap::new();
    for row in read_rows(conn)? {
        groups.entry(row.key()).or_default().push(row);
    }
    groups.retain(|_, rows| rows.len() > 1 && !has_conflicting_edits(rows));
    if groups.is_empty() {
        return Ok(0);
    }

    let transaction = conn.unchecked_transaction()?;
    let mut merged_count = 0;
    for rows in groups.values_mut() {
        rows.sort_by(CatalogRow::compare_spelling);
        let (keep, duplicates) = rows
            .split_first_mut()
            .expect("a group has at least two rows");
        for duplicate in duplicates.iter() {
            merge_into(&transaction, keep, duplicate)?;
            merged_count += 1;
        }
    }
    transaction.commit()?;
    Ok(merged_count)
}

fn has_conflicting_edits(rows: &[CatalogRow]) -> bool {
    let mut edited = rows.iter().filter(|row| row.user_edited);
    let Some(first) = edited.next() else {
        return false;
    };
    edited.any(|row| !row.has_same_values(first))
}

fn read_rows(conn: &Connection) -> InventoryResult<Vec<CatalogRow>> {
    let mut select = conn.prepare(
        "SELECT id, vendor, material, filament_name, color_name, hex_color, product_url,
                default_weight, is_discontinued != 0, catalog_source, catalog_user_edited != 0
         FROM filament_master_list",
    )?;
    let rows = select.query_map([], |row| {
        Ok(CatalogRow {
            id: row.get(0)?,
            vendor: row.get(1)?,
            material: row.get(2)?,
            filament_name: row.get(3)?,
            color_name: row.get(4)?,
            hex_color: row.get(5)?,
            product_url: row.get(6)?,
            default_weight: row.get(7)?,
            is_discontinued: row.get(8)?,
            source: row.get(9)?,
            user_edited: row.get(10)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn merge_into(
    conn: &Connection,
    keep: &mut CatalogRow,
    duplicate: &CatalogRow,
) -> InventoryResult<()> {
    if duplicate.user_edited && !keep.user_edited {
        // The saved time comes along, because the color review recognizes
        // colors that were filled in together by it.
        conn.execute(
            "UPDATE filament_master_list
             SET (hex_color, product_url, default_weight, is_discontinued, discontinued_at,
                  catalog_user_edited, updated_at) = (
                    SELECT hex_color, product_url, default_weight, is_discontinued,
                           discontinued_at, 1, updated_at
                    FROM filament_master_list WHERE id = ?2
                  )
             WHERE id = ?1",
            params![keep.id, duplicate.id],
        )?;
        // From here on the row holds the user's values. The next duplicate must
        // not fill in what the user cleared.
        keep.user_edited = true;
    } else if !keep.user_edited {
        conn.execute(
            "UPDATE filament_master_list
             SET hex_color = COALESCE(NULLIF(trim(hex_color), ''), ?2),
                 product_url = COALESCE(NULLIF(trim(product_url), ''), ?3)
             WHERE id = ?1",
            params![keep.id, duplicate.hex_color, duplicate.product_url],
        )?;
    }
    conn.execute(
        "UPDATE filament_master_list
         SET last_seen_at = NULLIF(max(
               COALESCE(last_seen_at, ''),
               COALESCE((SELECT last_seen_at FROM filament_master_list WHERE id = ?2), '')
             ), '')
         WHERE id = ?1",
        params![keep.id, duplicate.id],
    )?;
    conn.execute(
        "UPDATE filament_spools SET master_id = ?1, updated_at = datetime('now')
         WHERE master_id = ?2",
        params![keep.id, duplicate.id],
    )?;
    conn.execute(
        "UPDATE wishlist_items
         SET master_id = ?1, material = ?2, filament_name = ?3, color_name = ?4,
             updated_at = datetime('now')
         WHERE master_id = ?5",
        params![
            keep.id,
            keep.material,
            keep.filament_name,
            keep.color_name,
            duplicate.id
        ],
    )?;
    conn.execute(
        "DELETE FROM filament_master_list WHERE id = ?1",
        params![duplicate.id],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "database_catalog_case_merge_tests.rs"]
mod tests;
