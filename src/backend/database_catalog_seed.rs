use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

use super::database_catalog_schema::ensure_catalog_seed_columns;
use super::database_result::{InventoryError, InventoryResult};
use super::filament_master_models::CatalogSeedStats;

const SEED_CATALOG_JSON: &str = include_str!("../data/seed_filament_catalog.json");

#[derive(Debug, Deserialize)]
struct SeedCatalog {
    version: String,
    entries: Vec<SeedCatalogEntry>,
    retired: Vec<RetiredSeedEntry>,
}

/// A row that earlier versions bundled by mistake.
#[derive(Debug, Deserialize)]
struct RetiredSeedEntry {
    vendor: String,
    material: String,
    filament_name: String,
    color_name: String,
    /// Set for a row that version 0.60.0 and earlier could mark as edited by
    /// filling in its color.
    /// It is still the looked-up row while both of these are unchanged.
    product_url: Option<String>,
    default_weight: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct SeedCatalogEntry {
    id: String,
    vendor: String,
    material: String,
    filament_name: String,
    color_name: String,
    hex_color: Option<String>,
    product_url: Option<String>,
    default_weight: i64,
    is_discontinued: bool,
}

// A rename changes the catalog key, but the original ID still belongs to the
// edited row and its references. Allocate a replacement only for a missing key.
fn available_seed_id(conn: &Connection, seed_id: &str) -> rusqlite::Result<String> {
    let mut occupied = conn.prepare_cached("SELECT 1 FROM filament_master_list WHERE id = ?1")?;
    let mut id = seed_id.to_owned();
    let mut suffix = 0_u64;
    while occupied.exists([&id])? {
        suffix += 1;
        id = format!("{seed_id}_{suffix}");
    }
    Ok(id)
}

fn read_seed_catalog() -> InventoryResult<SeedCatalog> {
    serde_json::from_str(SEED_CATALOG_JSON)
        .map_err(|error| InventoryError::Db(format!("invalid seed catalog: {error}")))
}

/// Identity keys of the vendor's retired rows, which a lookup must not add again.
pub(crate) fn retired_seed_keys(vendor: &str) -> InventoryResult<HashSet<String>> {
    Ok(read_seed_catalog()?
        .retired
        .iter()
        .filter(|entry| entry.vendor.eq_ignore_ascii_case(vendor))
        .map(|entry| {
            seed_catalog_identity_key(&entry.material, &entry.filament_name, &entry.color_name)
        })
        .collect())
}

pub(crate) fn apply_seed_catalog(conn: &Connection) -> InventoryResult<CatalogSeedStats> {
    ensure_catalog_seed_columns(conn)?;
    let seed = read_seed_catalog()?;

    let mut stats = CatalogSeedStats {
        scanned_count: seed.entries.len() as i64,
        inserted_count: 0,
        updated_count: 0,
        skipped_invalid_count: 0,
    };
    let tx = conn.unchecked_transaction()?;
    let other_spellings = rows_by_vendor_and_key(&tx)?;

    for entry in &seed.entries {
        let material = entry.material.trim();
        let filament_name = entry.filament_name.trim();
        let color_name = normalize_seed_color_name(entry.color_name.trim());
        let vendor = entry.vendor.trim();
        if entry.id.trim().is_empty()
            || material.is_empty()
            || filament_name.is_empty()
            || color_name.is_empty()
            || vendor.is_empty()
        {
            stats.skipped_invalid_count += 1;
            continue;
        }
        let color_name = color_name.as_str();

        let existing_id: Option<String> = tx
            .prepare_cached(
                "SELECT id
                 FROM filament_master_list
                 WHERE material = ?1 AND filament_name = ?2 AND color_name = ?3
                 LIMIT 1",
            )?
            .query_row(params![material, filament_name, color_name], |row| {
                row.get(0)
            })
            .optional()?;

        let existing_id = match existing_id {
            Some(id) => Some(id),
            None => {
                let key = seed_catalog_identity_key(material, filament_name, color_name);
                match other_spellings.get(&(vendor.to_lowercase(), key)) {
                    // The user's spelling stays, without a second row beside it.
                    Some(other) if other.user_edited => continue,
                    Some(other) => {
                        take_bundled_spelling(
                            &tx,
                            &other.id,
                            [material, filament_name, color_name],
                        )?;
                        Some(other.id.clone())
                    }
                    None => None,
                }
            }
        };

        let inserting = existing_id.is_none();
        let id = match existing_id {
            Some(id) => id,
            None => available_seed_id(&tx, entry.id.trim())?,
        };

        let mut upsert = tx.prepare_cached(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, product_url,
                default_weight, vendor, is_discontinued, discontinued_at,
                catalog_source, catalog_seed_version, catalog_user_edited, last_seen_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                       CASE WHEN ?9 != 0 THEN datetime('now') ELSE NULL END,
                       'seeded', ?10, 0, NULL)
             ON CONFLICT(material, filament_name, color_name) DO UPDATE SET
                hex_color = COALESCE(excluded.hex_color, filament_master_list.hex_color),
                product_url = COALESCE(excluded.product_url, filament_master_list.product_url),
                default_weight = excluded.default_weight,
                vendor = excluded.vendor,
                is_discontinued = excluded.is_discontinued,
                discontinued_at = CASE
                    WHEN excluded.is_discontinued != 0
                         THEN COALESCE(filament_master_list.discontinued_at, excluded.discontinued_at)
                    ELSE NULL
                END,
                catalog_source = CASE
                    WHEN filament_master_list.catalog_source IN ('unknown', 'scraped', 'seeded')
                         THEN 'seeded'
                    ELSE filament_master_list.catalog_source
                END,
                catalog_seed_version = excluded.catalog_seed_version,
                updated_at = CASE
                    WHEN COALESCE(filament_master_list.hex_color, '') != COALESCE(excluded.hex_color, '')
                      OR COALESCE(filament_master_list.product_url, '') != COALESCE(excluded.product_url, '')
                      OR filament_master_list.default_weight != excluded.default_weight
                      OR filament_master_list.vendor != excluded.vendor
                      OR filament_master_list.is_discontinued != excluded.is_discontinued
                      OR filament_master_list.discontinued_at IS NOT CASE
                          WHEN excluded.is_discontinued != 0
                              THEN COALESCE(filament_master_list.discontinued_at, excluded.discontinued_at)
                          ELSE NULL
                      END
                      OR COALESCE(filament_master_list.catalog_seed_version, '') != excluded.catalog_seed_version
                      OR filament_master_list.catalog_source IN ('unknown', 'scraped')
                    THEN datetime('now')
                    ELSE filament_master_list.updated_at
                END
             WHERE filament_master_list.catalog_user_edited = 0",
        )?;
        let changed = upsert.execute(params![
            id,
            material,
            filament_name,
            color_name,
            entry
                .hex_color
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty()),
            entry
                .product_url
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty()),
            entry.default_weight.max(1),
            vendor,
            if entry.is_discontinued { 1 } else { 0 },
            seed.version.as_str(),
        ])? as i64;
        if inserting {
            stats.inserted_count += changed;
        } else {
            stats.updated_count += changed;
        }
    }

    remove_unused_retired_rows(&tx, &seed.retired)?;
    dedupe_seeded_catalog_case_variants(&tx)?;
    tx.commit()?;
    Ok(stats)
}

struct OtherSpelling {
    id: String,
    user_edited: bool,
}

/// Rows by vendor and identity key, both in lower case. An edited row comes
/// before an unedited one with the same key.
fn rows_by_vendor_and_key(
    conn: &Connection,
) -> InventoryResult<HashMap<(String, String), OtherSpelling>> {
    let mut select = conn.prepare(
        "SELECT vendor, material, filament_name, color_name, id, catalog_user_edited != 0
         FROM filament_master_list
         ORDER BY catalog_user_edited != 0, id",
    )?;
    let rows = select.query_map([], |row| {
        let text = |index| row.get::<_, String>(index);
        Ok((
            (
                text(0)?.trim().to_lowercase(),
                seed_catalog_identity_key(&text(1)?, &text(2)?, &text(3)?),
            ),
            OtherSpelling {
                id: text(4)?,
                user_edited: row.get(5)?,
            },
        ))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn take_bundled_spelling(conn: &Connection, id: &str, names: [&str; 3]) -> InventoryResult<()> {
    let [material, filament_name, color_name] = names;
    for table in [
        "UPDATE filament_master_list
         SET material = ?2, filament_name = ?3, color_name = ?4, updated_at = datetime('now')
         WHERE id = ?1",
        "UPDATE wishlist_items
         SET material = ?2, filament_name = ?3, color_name = ?4, updated_at = datetime('now')
         WHERE master_id = ?1",
    ] {
        conn.prepare_cached(table)?
            .execute(params![id, material, filament_name, color_name])?;
    }
    Ok(())
}

/// A retired row stays when a roll or a purchase uses it, or when the user has
/// edited or created it. The sources are those the seed above also manages.
/// A row with a known product page and weight goes even when marked as edited,
/// because filling in missing colors set that mark in version 0.60.0 and earlier.
fn remove_unused_retired_rows(
    conn: &Connection,
    retired: &[RetiredSeedEntry],
) -> InventoryResult<i64> {
    let mut remove = conn.prepare(
        "DELETE FROM filament_master_list
         WHERE material = ?1 AND filament_name = ?2 AND color_name = ?3
           AND vendor = ?4 COLLATE NOCASE
           AND (
             (catalog_source IN ('unknown', 'scraped', 'seeded') AND catalog_user_edited = 0)
             OR (product_url = ?5 AND default_weight = ?6)
           )
           AND NOT EXISTS (
             SELECT 1 FROM filament_spools WHERE master_id = filament_master_list.id
           )
           AND NOT EXISTS (
             SELECT 1 FROM wishlist_items WHERE master_id = filament_master_list.id
           )",
    )?;
    let mut removed_count = 0;
    for entry in retired {
        removed_count += remove.execute(params![
            entry.material,
            entry.filament_name,
            entry.color_name,
            entry.vendor,
            entry.product_url,
            entry.default_weight
        ])? as i64;
    }
    Ok(removed_count)
}

#[derive(Debug, Clone)]
struct SeededCatalogRow {
    id: String,
    material: String,
    filament_name: String,
    color_name: String,
    product_url: Option<String>,
    is_discontinued: bool,
}

fn normalize_seed_color_name(value: &str) -> String {
    let trimmed = value.trim();
    if is_shouting_ascii_label(trimmed) {
        title_case_ascii_label(trimmed)
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn is_shouting_ascii_label(value: &str) -> bool {
    let mut has_letter = false;
    for ch in value.chars().filter(|ch| ch.is_ascii_alphabetic()) {
        has_letter = true;
        if !ch.is_ascii_uppercase() {
            return false;
        }
    }
    has_letter
}

fn title_case_ascii_label(value: &str) -> String {
    let mut next_upper = true;
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphabetic() {
                let normalized = if next_upper {
                    ch.to_ascii_uppercase()
                } else {
                    ch.to_ascii_lowercase()
                };
                next_upper = false;
                normalized
            } else {
                next_upper =
                    ch.is_ascii_whitespace() || matches!(ch, '-' | '/' | '_' | '(' | '[' | '{');
                ch
            }
        })
        .collect()
}

pub(crate) fn seed_catalog_identity_key(
    material: &str,
    filament_name: &str,
    color_name: &str,
) -> String {
    [
        material.trim().to_lowercase(),
        filament_name.trim().to_lowercase(),
        color_name.trim().to_lowercase(),
    ]
    .join("\u{1f}")
}

fn preferred_seeded_catalog_row<'a>(
    left: &'a SeededCatalogRow,
    right: &'a SeededCatalogRow,
) -> &'a SeededCatalogRow {
    let left_rank = seed_catalog_preference_rank(left);
    let right_rank = seed_catalog_preference_rank(right);
    if right_rank < left_rank {
        right
    } else {
        left
    }
}

fn seed_catalog_preference_rank(row: &SeededCatalogRow) -> (i32, i32, i32, &str) {
    (
        if row.is_discontinued { 1 } else { 0 },
        if is_shouting_ascii_label(&row.color_name) {
            1
        } else {
            0
        },
        if row.product_url.as_deref().unwrap_or("").trim().is_empty() {
            1
        } else {
            0
        },
        row.id.as_str(),
    )
}

fn dedupe_seeded_catalog_case_variants(conn: &Connection) -> InventoryResult<i64> {
    let mut statement = conn.prepare(
        "SELECT id, material, filament_name, color_name, product_url, is_discontinued
         FROM filament_master_list
         WHERE catalog_source = 'seeded' AND catalog_user_edited = 0
         ORDER BY material, filament_name, color_name, id",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(SeededCatalogRow {
                id: row.get(0)?,
                material: row.get(1)?,
                filament_name: row.get(2)?,
                color_name: row.get(3)?,
                product_url: row.get(4)?,
                is_discontinued: row.get::<_, i64>(5)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut groups: HashMap<String, Vec<SeededCatalogRow>> = HashMap::new();
    for row in rows {
        groups
            .entry(seed_catalog_identity_key(
                &row.material,
                &row.filament_name,
                &row.color_name,
            ))
            .or_default()
            .push(row);
    }

    let mut removed_count = 0;
    for group in groups.values() {
        if group.len() < 2 {
            continue;
        }

        let keep = group
            .iter()
            .reduce(preferred_seeded_catalog_row)
            .expect("duplicate seed catalog groups are non-empty");

        for duplicate in group.iter().filter(|row| row.id != keep.id) {
            conn.execute(
                "UPDATE filament_spools
                 SET master_id = ?1,
                     updated_at = datetime('now')
                 WHERE master_id = ?2",
                params![keep.id, duplicate.id],
            )?;
            conn.execute(
                "UPDATE wishlist_items
                 SET master_id = ?1,
                     material = ?2,
                     filament_name = ?3,
                     color_name = ?4,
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
                "DELETE FROM filament_master_list
                 WHERE id = ?1
                   AND catalog_source = 'seeded'",
                params![duplicate.id],
            )?;
            removed_count += 1;
        }
    }

    Ok(removed_count)
}

#[cfg(test)]
#[path = "database_catalog_seed_collision_tests.rs"]
mod collision_tests;

#[cfg(test)]
#[path = "database_catalog_seed_retired_tests.rs"]
mod retired_tests;

#[cfg(test)]
mod tests {
    use super::{
        apply_seed_catalog, dedupe_seeded_catalog_case_variants, normalize_seed_color_name,
        preferred_seeded_catalog_row, SeededCatalogRow,
    };
    use rusqlite::{params, Connection};

    #[test]
    fn reapplying_unchanged_discontinued_seed_preserves_historical_timestamps() {
        let conn = Connection::open_in_memory().expect("open test database");
        conn.execute_batch(include_str!("../database/schema.sql"))
            .expect("create seed schema");
        apply_seed_catalog(&conn).expect("apply initial catalog seed");
        let id: String = conn
            .query_row(
                "SELECT id FROM filament_master_list WHERE is_discontinued = 1 LIMIT 1",
                [],
                |row| row.get(0),
            )
            .expect("find discontinued seed entry");
        conn.execute(
            "UPDATE filament_master_list
             SET discontinued_at = '2001-01-01 00:00:00', updated_at = '2001-01-02 00:00:00'
             WHERE id = ?1",
            params![id],
        )
        .expect("retain historical catalog timestamps");

        apply_seed_catalog(&conn).expect("reapply unchanged catalog seed");

        let timestamps: (String, String) = conn
            .query_row(
                "SELECT discontinued_at, updated_at FROM filament_master_list WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read unchanged timestamps");
        assert_eq!(
            timestamps,
            (
                "2001-01-01 00:00:00".to_string(),
                "2001-01-02 00:00:00".to_string()
            )
        );
    }

    #[test]
    fn applying_seed_updates_discontinued_and_reactivated_entries() {
        let conn = Connection::open_in_memory().expect("open test database");
        conn.execute_batch(include_str!("../database/schema.sql"))
            .expect("create seed schema");
        apply_seed_catalog(&conn).expect("apply initial catalog seed");
        let id_for_status = |status| {
            conn.query_row(
                "SELECT id FROM filament_master_list WHERE is_discontinued = ?1 LIMIT 1",
                params![status],
                |row| row.get::<_, String>(0),
            )
            .expect("find seed entry with requested lifecycle")
        };
        let discontinued_id = id_for_status(1);
        let active_id = id_for_status(0);
        conn.execute(
            "UPDATE filament_master_list SET is_discontinued = 0, discontinued_at = NULL,
                updated_at = '2001-01-01 00:00:00' WHERE id = ?1",
            params![discontinued_id],
        )
        .expect("model newly discontinued seed entry");
        conn.execute(
            "UPDATE filament_master_list SET is_discontinued = 1,
                discontinued_at = '2001-01-01 00:00:00', updated_at = '2001-01-01 00:00:00'
             WHERE id = ?1",
            params![active_id],
        )
        .expect("model newly reactivated seed entry");

        apply_seed_catalog(&conn).expect("apply lifecycle changes from seed");

        for (id, expected_status) in [(discontinued_id, 1), (active_id, 0)] {
            let (status, discontinued_at, updated_at): (i64, Option<String>, String) = conn
                .query_row(
                    "SELECT is_discontinued, discontinued_at, updated_at
                     FROM filament_master_list WHERE id = ?1",
                    params![id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .expect("read changed seed lifecycle");
            assert_eq!(status, expected_status);
            assert_ne!(updated_at, "2001-01-01 00:00:00");
            assert_eq!(
                discontinued_at,
                if expected_status == 1 {
                    Some(updated_at)
                } else {
                    None
                }
            );
        }
    }

    #[test]
    fn seed_color_normalization_title_cases_shouting_labels_only() {
        assert_eq!(normalize_seed_color_name("BLACK"), "Black");
        assert_eq!(normalize_seed_color_name("COLD WHITE"), "Cold White");
        assert_eq!(normalize_seed_color_name("Dark blue"), "Dark blue");
        assert_eq!(normalize_seed_color_name("PLA Silk"), "PLA Silk");
    }

    #[test]
    fn seeded_catalog_preference_favors_active_human_cased_rows() {
        let old = SeededCatalogRow {
            id: "old".to_string(),
            material: "PLA".to_string(),
            filament_name: "PLA+".to_string(),
            color_name: "BLACK".to_string(),
            product_url: Some("https://www.esun3d.com/pla-pro-product/".to_string()),
            is_discontinued: true,
        };
        let current = SeededCatalogRow {
            id: "current".to_string(),
            material: "PLA".to_string(),
            filament_name: "PLA+".to_string(),
            color_name: "Black".to_string(),
            product_url: Some("https://esun3dstore.com/products/pla-pro".to_string()),
            is_discontinued: false,
        };

        assert_eq!(preferred_seeded_catalog_row(&old, &current).id, "current");
    }

    #[test]
    fn dedupe_seeded_catalog_case_variants_moves_references_to_best_row() {
        let conn = Connection::open_in_memory().expect("open test database");
        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            CREATE TABLE filament_master_list (
              id TEXT PRIMARY KEY,
              material TEXT NOT NULL,
              filament_name TEXT NOT NULL,
              color_name TEXT NOT NULL,
              hex_color TEXT,
              product_url TEXT,
              default_weight INTEGER NOT NULL DEFAULT 1000,
              vendor TEXT NOT NULL DEFAULT 'Bambu',
              is_discontinued INTEGER NOT NULL DEFAULT 0,
              discontinued_at TEXT,
              catalog_source TEXT NOT NULL DEFAULT 'unknown',
              catalog_seed_version TEXT,
              catalog_user_edited INTEGER NOT NULL DEFAULT 0,
              last_seen_at TEXT,
              created_at TEXT NOT NULL DEFAULT (datetime('now')),
              updated_at TEXT NOT NULL DEFAULT (datetime('now')),
              UNIQUE(material, filament_name, color_name)
            );
            CREATE TABLE filament_spools (
              id TEXT PRIMARY KEY,
              master_id TEXT NOT NULL REFERENCES filament_master_list(id),
              updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE TABLE wishlist_items (
              id TEXT PRIMARY KEY,
              master_id TEXT REFERENCES filament_master_list(id),
              material TEXT NOT NULL,
              filament_name TEXT NOT NULL,
              color_name TEXT NOT NULL,
              vendor TEXT NOT NULL DEFAULT 'Manual',
              updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            ",
        )
        .expect("create seed dedupe schema");

        conn.execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, product_url, vendor,
                is_discontinued, catalog_source
             ) VALUES (?1, 'PLA', 'PLA+', ?2, ?3, 'eSUN', ?4, 'seeded')",
            params![
                "old_upper",
                "BLACK",
                "https://www.esun3d.com/pla-pro-product/",
                1
            ],
        )
        .expect("insert duplicate uppercase seed row");
        conn.execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, product_url, vendor,
                is_discontinued, catalog_source
             ) VALUES (?1, 'PLA', 'PLA+', ?2, ?3, 'eSUN', ?4, 'seeded')",
            params![
                "current_title",
                "Black",
                "https://esun3dstore.com/products/pla-pro",
                0
            ],
        )
        .expect("insert preferred title seed row");
        conn.execute(
            "INSERT INTO filament_spools (id, master_id) VALUES ('spool_1', 'old_upper')",
            [],
        )
        .expect("insert spool reference");
        conn.execute(
            "INSERT INTO wishlist_items (
                id, master_id, material, filament_name, color_name, vendor
             ) VALUES ('wish_1', 'old_upper', 'PLA', 'PLA+', 'BLACK', 'eSUN')",
            [],
        )
        .expect("insert wishlist reference");

        let removed = dedupe_seeded_catalog_case_variants(&conn).expect("dedupe seeded catalog");
        assert_eq!(removed, 1);

        let master_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM filament_master_list", [], |row| {
                row.get(0)
            })
            .expect("count master rows");
        assert_eq!(master_count, 1);

        let spool_master: String = conn
            .query_row("SELECT master_id FROM filament_spools", [], |row| {
                row.get(0)
            })
            .expect("read spool master");
        assert_eq!(spool_master, "current_title");

        let wishlist: (String, String) = conn
            .query_row(
                "SELECT master_id, color_name FROM wishlist_items",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read wishlist master");
        assert_eq!(wishlist, ("current_title".to_string(), "Black".to_string()));
    }
}
