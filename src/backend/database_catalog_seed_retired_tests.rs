use super::{apply_seed_catalog, SeedCatalog, SEED_CATALOG_JSON};
use crate::backend::database_core::FilamentDatabase;
use rusqlite::{params, types::Value, Connection};

fn library() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db
}

/// Adds every retired row the way an earlier version bundled it.
fn add_retired_rows(conn: &Connection) -> usize {
    let seed: SeedCatalog = serde_json::from_str(SEED_CATALOG_JSON).unwrap();
    for (index, entry) in seed.retired.iter().enumerate() {
        conn.execute(
            "INSERT INTO filament_master_list
                (id, material, filament_name, color_name, vendor, catalog_source)
             VALUES (?1, ?2, ?3, ?4, ?5, 'seeded')",
            params![
                format!("old_{index}"),
                entry.material,
                entry.filament_name,
                entry.color_name,
                entry.vendor
            ],
        )
        .unwrap();
    }
    seed.retired.len()
}

fn id_of(conn: &Connection, material: &str, name: &str, color: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT id FROM filament_master_list
         WHERE material = ?1 AND filament_name = ?2 AND color_name = ?3",
        [material, name, color],
        |row| row.get(0),
    )
    .optional()
    .unwrap()
}

fn rows(conn: &Connection, sql: &str) -> Vec<Vec<Value>> {
    let mut statement = conn.prepare(sql).unwrap();
    let columns = statement.column_count();
    let rows = statement
        .query_map([], |row| (0..columns).map(|i| row.get(i)).collect())
        .unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

const OLD_ROWS: &str = "SELECT * FROM filament_master_list WHERE id LIKE 'old_%' ORDER BY id";
const ALL_ROWS: &str = "SELECT * FROM filament_master_list ORDER BY id";

#[test]
fn unused_retired_rows_leave_an_existing_library_and_nothing_else_changes() {
    let db = library();
    let conn = db.connection();
    let before = rows(conn, ALL_ROWS);
    assert_eq!(add_retired_rows(conn), 100);

    db.apply_schema().unwrap();
    assert_eq!(rows(conn, ALL_ROWS), before);
}

#[test]
fn retired_rows_in_use_keep_their_identity_and_every_link() {
    let db = library();
    let conn = db.connection();
    add_retired_rows(conn);
    let roll_row = id_of(conn, "UNKNOWN", "PEBA-85A", "Black").unwrap();
    let removed_roll_row = id_of(conn, "PLA", "ABS", "White").unwrap();
    let purchase_row = id_of(conn, "PLA", "ABS", "Black").unwrap();
    conn.execute(
        "INSERT INTO filament_spools (id, master_id, status, remaining_g, deleted_at)
         VALUES ('roll', ?1, 'IN_STOCK', 640, NULL),
                ('trashed', ?2, 'IN_STOCK', 100, '2026-01-01 00:00:00')",
        [&roll_row, &removed_roll_row],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name, vendor)
         VALUES ('wish', ?1, 'PLA', 'ABS', 'Black', 'eSUN')",
        [&purchase_row],
    )
    .unwrap();
    let mut used = [roll_row, removed_roll_row, purchase_row];
    used.sort();
    let sql = format!(
        "SELECT id, material, filament_name, color_name, updated_at FROM filament_master_list
         WHERE id IN ('{}') ORDER BY id",
        used.join("','")
    );
    let links = "SELECT id, master_id, updated_at FROM filament_spools
                 UNION ALL SELECT id, master_id, updated_at FROM wishlist_items ORDER BY id";
    let before = (rows(conn, &sql), rows(conn, links));

    db.apply_schema().unwrap();
    db.apply_schema().unwrap();
    assert_eq!((rows(conn, &sql), rows(conn, links)), before);
    assert_eq!(rows(conn, OLD_ROWS).len(), 3);

    conn.execute("DELETE FROM wishlist_items WHERE id = 'wish'", [])
        .unwrap();
    db.apply_schema().unwrap();
    assert_eq!(rows(conn, OLD_ROWS).len(), 2);
}

#[test]
fn rows_the_user_edited_or_created_and_other_vendors_are_left_alone() {
    let db = library();
    let conn = db.connection();
    add_retired_rows(conn);
    for (change, name) in [
        ("catalog_user_edited = 1", "eBOX Lite"),
        ("catalog_source = 'manual'", "eBOX Pro"),
        ("vendor = 'Generic'", "PEEK-Industrial"),
    ] {
        let changed = conn
            .execute(
                &format!("UPDATE filament_master_list SET {change} WHERE filament_name = ?1"),
                [name],
            )
            .unwrap();
        assert_eq!(changed, 1, "{name}");
    }
    let sql = "SELECT * FROM filament_master_list
               WHERE filament_name IN ('eBOX Lite', 'eBOX Pro', 'PEEK-Industrial') ORDER BY id";
    let before = rows(conn, sql);

    db.apply_schema().unwrap();
    assert_eq!(rows(conn, sql), before);
    assert_eq!(rows(conn, OLD_ROWS).len(), 3);
}

#[test]
fn looked_up_packs_go_even_when_filling_in_colors_marked_them_as_edited() {
    let db = library();
    let conn = db.connection();
    let seed: SeedCatalog = serde_json::from_str(SEED_CATALOG_JSON).unwrap();
    let packs: Vec<_> = seed
        .retired
        .iter()
        .filter(|entry| entry.product_url.is_some())
        .collect();
    assert_eq!(packs.len(), 12);
    for (index, entry) in packs.iter().enumerate() {
        conn.execute(
            "INSERT INTO filament_master_list
                (id, material, filament_name, color_name, hex_color, product_url,
                 default_weight, vendor, catalog_source, catalog_user_edited)
             VALUES (?1, ?2, ?3, ?4, '#123456', ?5, ?6, 'eSUN', 'manual', 1)",
            params![
                format!("old_{index}"),
                entry.material,
                entry.filament_name,
                entry.color_name,
                entry.product_url,
                entry.default_weight
            ],
        )
        .unwrap();
    }
    conn.execute_batch(
        "UPDATE filament_master_list SET default_weight = 1000 WHERE id = 'old_0';
         UPDATE filament_master_list SET product_url = 'https://shop.example/asa' WHERE id = 'old_1';
         UPDATE filament_master_list SET product_url = NULL WHERE id = 'old_2';
         INSERT INTO filament_spools (id, master_id, status, remaining_g)
         VALUES ('roll', 'old_3', 'IN_STOCK', 640);
         INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name, vendor)
         SELECT 'wish', id, material, filament_name, color_name, vendor
         FROM filament_master_list WHERE id = 'old_4';",
    )
    .unwrap();
    let kept = "SELECT * FROM filament_master_list
                WHERE id IN ('old_0', 'old_1', 'old_2', 'old_3', 'old_4') ORDER BY id";
    let before = rows(conn, kept);

    db.apply_schema().unwrap();
    assert_eq!(rows(conn, OLD_ROWS), before);
}

#[test]
fn rows_an_older_version_looked_up_itself_are_also_retired() {
    let db = library();
    let conn = db.connection();
    add_retired_rows(conn);
    conn.execute(
        "UPDATE filament_master_list SET catalog_source = CASE
            WHEN material = 'UNKNOWN' THEN 'unknown' ELSE 'scraped' END
         WHERE id LIKE 'old_%'",
        [],
    )
    .unwrap();

    apply_seed_catalog(conn).unwrap();
    assert!(rows(conn, OLD_ROWS).is_empty());
}

#[test]
fn real_filaments_among_the_retired_rows_are_bundled_with_the_right_material() {
    let db = library();
    let conn = db.connection();
    for (material, name, color) in [
        ("ABS", "ABS", "Clear"),
        ("ABS", "ABS", "Purple"),
        ("ASA", "ASA", "Black"),
        ("PA12", "PA12-CF", "Black"),
        ("PET", "PET", "Solid Red"),
        ("PET", "PET", "Transparent Green"),
        ("PLA", "e4D-1", "Natural"),
    ] {
        assert!(
            id_of(conn, material, name, color).is_some(),
            "{name} {color}"
        );
    }
}

#[test]
fn packs_of_several_rolls_are_not_offered_as_one_roll() {
    let db = library();
    let packs = rows(
        db.connection(),
        "SELECT id FROM filament_master_list
         WHERE vendor = 'eSUN'
           AND (default_weight IN (2000, 4000) OR color_name LIKE '%rolls')",
    );
    assert!(packs.is_empty(), "{packs:?}");
    for color in ["Black", "Cold White", "Fire Engine Red", "Grey", "Blue"] {
        for name in ["PLA+", "PLA-Basic"] {
            assert!(
                id_of(db.connection(), "PLA", name, color).is_some(),
                "{name} {color}"
            );
        }
    }
}
