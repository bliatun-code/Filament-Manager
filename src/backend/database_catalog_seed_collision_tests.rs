use super::apply_seed_catalog;
use crate::backend::database_catalog_inputs::MasterCatalogUpdateInput;
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_result::InventoryError;
use rusqlite::{types::Value, Connection};

const ORIGINAL_ID: &str = "seed_f799fad7fe851002d6";

fn renamed_seed(name: &str) -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    assert_eq!(standard_id(db.connection()), ORIGINAL_ID);
    db.connection()
        .execute(
            "INSERT INTO filament_spools (id, master_id, status, remaining_g)
             VALUES ('roll', ?1, 'IN_STOCK', 826)",
            [ORIGINAL_ID],
        )
        .unwrap();
    db.connection()
        .execute(
            "INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name, vendor)
             VALUES ('wish', ?1, 'PETG', 'PETG', 'Black', 'eSUN')",
            [ORIGINAL_ID],
        )
        .unwrap();
    db.update_master_catalog_entry(MasterCatalogUpdateInput {
        master_id: ORIGINAL_ID,
        material: "PETG",
        filament_name: name,
        color_name: "Black",
        hex_color: None,
        product_url: None,
        vendor: None,
        default_weight: None,
    })
    .unwrap();
    db
}

fn standard_id(conn: &Connection) -> String {
    conn.query_row(
        "SELECT id FROM filament_master_list
         WHERE material = 'PETG' AND filament_name = 'PETG' AND color_name = 'Black'
           AND vendor = 'eSUN' AND hex_color = '#272729' AND default_weight = 1000
           AND catalog_source = 'seeded' AND catalog_user_edited = 0",
        [],
        |row| row.get(0),
    )
    .expect("one standard eSUN PETG Black row")
}

fn linked_rows(conn: &Connection) -> Vec<Value> {
    conn.query_row(
        "SELECT m.*, s.*, w.* FROM filament_master_list m
         JOIN filament_spools s ON s.master_id = m.id
         JOIN wishlist_items w ON w.master_id = m.id
         WHERE m.id = ?1 AND m.catalog_source = 'seeded' AND m.catalog_user_edited = 1
           AND s.id = 'roll' AND s.remaining_g = 826 AND w.id = 'wish'",
        [ORIGINAL_ID],
        |row| {
            (0..row.as_ref().column_count())
                .map(|i| row.get(i))
                .collect()
        },
    )
    .expect("edited master, spool and wishlist are still linked")
}

#[test]
fn renamed_seed_keeps_all_linked_data_and_gets_a_stable_replacement() {
    let db = renamed_seed("Basic");
    let conn = db.connection();
    let before = linked_rows(conn);
    let first = apply_seed_catalog(conn).unwrap();
    assert_eq!(first.inserted_count, 1);
    let replacement = standard_id(conn);
    assert_ne!(replacement, ORIGINAL_ID);
    assert_eq!(linked_rows(conn), before);

    let second = apply_seed_catalog(conn).unwrap();
    assert_eq!(second.inserted_count, 0);
    assert_eq!(standard_id(conn), replacement);
    assert_eq!(linked_rows(conn), before);
}

#[test]
fn manually_repaired_seed_is_reused_and_still_receives_catalog_updates() {
    let db = renamed_seed("Basic");
    let conn = db.connection();
    let before = linked_rows(conn);
    conn.execute_batch(
        "INSERT INTO filament_master_list
            (id, material, filament_name, color_name, hex_color, default_weight, vendor, catalog_source)
         VALUES ('repair', 'PETG', 'PETG', 'Black', '#272729', 1000, 'eSUN', 'seeded')",
    )
    .unwrap();
    db.apply_schema().unwrap();
    assert_eq!(standard_id(conn), "repair");
    assert_eq!(linked_rows(conn), before);

    conn.execute_batch(
        "UPDATE filament_master_list SET hex_color = '#000000', default_weight = 500
         WHERE id = 'repair'",
    )
    .unwrap();
    db.apply_schema().unwrap();
    assert_eq!(standard_id(conn), "repair");
    assert_eq!(linked_rows(conn), before);
}

#[test]
fn case_only_user_edit_survives_without_a_second_bundled_row() {
    let db = renamed_seed("petg");
    let conn = db.connection();
    let before = linked_rows(conn);
    for _ in 0..2 {
        db.apply_schema().unwrap();
        let rows: Vec<(String, String)> = conn
            .prepare(
                "SELECT id, filament_name FROM filament_master_list
                 WHERE vendor = 'eSUN' AND material = 'PETG' AND color_name = 'Black'
                   AND lower(filament_name) = 'petg'",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(rows, [(ORIGINAL_ID.to_string(), "petg".to_string())]);
        assert_eq!(linked_rows(conn), before);
    }
}

#[test]
fn renaming_the_replacement_again_keeps_both_occupied_ids() {
    let db = renamed_seed("Basic");
    let conn = db.connection();
    let before = linked_rows(conn);
    db.apply_schema().unwrap();
    let previous = standard_id(conn);
    conn.execute(
        "UPDATE filament_master_list SET filament_name = 'Custom', catalog_user_edited = 1
         WHERE id = ?1",
        [&previous],
    )
    .unwrap();

    db.apply_schema().unwrap();
    let replacement = standard_id(conn);
    assert_ne!(replacement, ORIGINAL_ID);
    assert_ne!(replacement, previous);
    db.apply_schema().unwrap();
    assert_eq!(standard_id(conn), replacement);
    let name: String = conn
        .query_row(
            "SELECT filament_name FROM filament_master_list WHERE id = ?1",
            [previous],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(name, "Custom");
    assert_eq!(linked_rows(conn), before);
}

#[test]
fn exact_key_match_preserves_edited_swatch_and_catalog_metadata() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    let conn = db.connection();
    // The legacy single color would normally be expanded into a gradient at startup.
    let edited = conn
        .execute(
            "UPDATE filament_master_list SET catalog_user_edited = 1, hex_color = '#EC984C',
                 catalog_seed_version = 'previous', updated_at = '2001-01-01 00:00:00'
             WHERE filament_name = 'PLA Silk Multi-Color' AND color_name = 'Dawn Radiance (13912)'",
            [],
        )
        .unwrap();
    assert_eq!(edited, 1);
    db.apply_schema().unwrap();
    db.apply_schema().unwrap();
    let row: (String, String, String) = conn
        .query_row(
            "SELECT hex_color, catalog_seed_version, updated_at FROM filament_master_list
             WHERE filament_name = 'PLA Silk Multi-Color' AND color_name = 'Dawn Radiance (13912)'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        row,
        (
            "#EC984C".into(),
            "previous".into(),
            "2001-01-01 00:00:00".into()
        )
    );
}

#[test]
fn unrelated_uniqueness_failure_is_reported_and_rolls_back_the_seed() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("../database/schema.sql"))
        .unwrap();
    conn.execute(
        "INSERT INTO filament_master_list
            (id, material, filament_name, color_name, vendor, catalog_source, catalog_user_edited)
         VALUES (?1, 'PETG', 'Basic', 'Black', 'eSUN', 'seeded', 1)",
        [ORIGINAL_ID],
    )
    .unwrap();
    // Only the replacement hits this constraint, after earlier entries were inserted.
    conn.execute_batch(
        "CREATE UNIQUE INDEX reject_replacement ON filament_master_list(vendor)
         WHERE material = 'PETG' AND filament_name IN ('Basic', 'PETG') AND color_name = 'Black'",
    )
    .unwrap();
    let error = apply_seed_catalog(&conn).unwrap_err();
    assert!(
        matches!(error, InventoryError::Db(message) if message.contains("UNIQUE constraint failed: filament_master_list.vendor"))
    );
    let count: i64 = conn
        .query_row("SELECT count(*) FROM filament_master_list", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
}
