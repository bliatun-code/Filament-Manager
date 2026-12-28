use rusqlite::{params, types::Value};

use super::{is_swatch, CatalogSwatchFill, CatalogSwatchFillResult};
use crate::backend::database_catalog_inputs::{MasterCatalogUpdateInput, SourceCatalogEntryInput};
use crate::backend::database_catalog_seed::apply_seed_catalog;
use crate::backend::database_catalog_source::SourceCatalogImportStats;
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_result::InventoryError;
use crate::backend::database_revision::read_library_domain_revisions;

const GUESS: &str = "#1F2937";

fn database() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db
}

fn fill(id: &str) -> CatalogSwatchFill {
    CatalogSwatchFill {
        master_id: id.to_string(),
        hex_color: GUESS.to_string(),
    }
}

/// A row from an earlier vendor lookup, last changed long ago.
fn insert_looked_up(db: &FilamentDatabase, id: &str, hex_color: Option<&str>) {
    db.connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, product_url, default_weight,
                vendor, catalog_source, last_seen_at, is_discontinued, discontinued_at, updated_at
             ) VALUES (?1, 'PLA', 'Test series', ?1, ?2, 'https://old.example/pla', 750, 'eSUN',
                       'scraped', '2026-01-01 00:00:00', 1, '2026-01-02 00:00:00',
                       '2026-01-03 00:00:00')",
            params![id, hex_color],
        )
        .unwrap();
}

/// Every stored value except the color and the time of the last change.
fn other_values(db: &FilamentDatabase, id: &str) -> Vec<(String, Value)> {
    let mut statement = db
        .connection()
        .prepare("SELECT * FROM filament_master_list WHERE id = ?1")
        .unwrap();
    let columns: Vec<String> = statement.column_names().map(str::to_string).collect();
    statement
        .query_row([id], |row| {
            columns
                .iter()
                .enumerate()
                .filter(|(_, name)| !matches!(name.as_str(), "hex_color" | "updated_at"))
                .map(|(index, name)| Ok((name.clone(), row.get(index)?)))
                .collect()
        })
        .unwrap()
}

fn color(db: &FilamentDatabase, id: &str) -> Option<String> {
    db.connection()
        .query_row(
            "SELECT hex_color FROM filament_master_list WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap()
}

fn text(db: &FilamentDatabase, id: &str, column: &str) -> String {
    db.connection()
        .query_row(
            &format!("SELECT CAST({column} AS TEXT) FROM filament_master_list WHERE id = ?1"),
            [id],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn only_the_missing_color_changes() {
    let db = database();
    insert_looked_up(&db, "empty", None);
    insert_looked_up(&db, "unusable", Some("unknown"));
    let before = [other_values(&db, "empty"), other_values(&db, "unusable")];
    let catalog_revision = || {
        read_library_domain_revisions(db.connection())
            .unwrap()
            .catalog
    };
    let revision = catalog_revision();

    let result = db
        .fill_missing_catalog_swatches(&[fill("empty"), fill("unusable")])
        .unwrap();

    assert_eq!((result.filled_count, result.skipped_count), (2, 0));
    for (id, before) in ["empty", "unusable"].into_iter().zip(before) {
        assert_eq!(color(&db, id).as_deref(), Some(GUESS));
        assert_eq!(other_values(&db, id), before);
        assert_ne!(text(&db, id, "updated_at"), "2026-01-03 00:00:00");
    }
    assert!(catalog_revision() > revision, "Clients must see the change");
}

#[test]
fn a_color_that_arrived_in_the_meantime_is_kept() {
    let db = database();
    insert_looked_up(&db, "single", Some("#ABCDEF"));
    insert_looked_up(&db, "gradient", Some("gradient(#112233,#445566)"));
    insert_looked_up(&db, "empty", Some(" "));

    let result = db
        .fill_missing_catalog_swatches(&[
            fill("single"),
            fill("gradient"),
            fill("deleted"),
            fill("empty"),
        ])
        .unwrap();

    assert_eq!((result.filled_count, result.skipped_count), (1, 3));
    assert_eq!(color(&db, "single").as_deref(), Some("#ABCDEF"));
    assert_eq!(
        color(&db, "gradient").as_deref(),
        Some("gradient(#112233,#445566)")
    );
    assert_eq!(text(&db, "single", "updated_at"), "2026-01-03 00:00:00");
    assert_eq!(color(&db, "empty").as_deref(), Some(GUESS));
    let again = db.fill_missing_catalog_swatches(&[fill("empty")]).unwrap();
    assert_eq!((again.filled_count, again.skipped_count), (0, 1));
}

#[test]
fn an_unusable_request_changes_nothing() {
    let db = database();
    insert_looked_up(&db, "empty", None);
    for (master_id, hex_color) in [
        ("", GUESS),
        ("empty", ""),
        ("empty", "black"),
        ("empty", "1F2937"),
        ("empty", "#FFF"),
        ("empty", "#12345é"),
        ("empty", "multi(#112233,#445566)"),
    ] {
        let unusable = CatalogSwatchFill {
            master_id: master_id.to_string(),
            hex_color: hex_color.to_string(),
        };
        let error = db
            .fill_missing_catalog_swatches(&[fill("empty"), unusable])
            .unwrap_err();
        assert!(
            matches!(
                error,
                InventoryError::InvalidOperation {
                    code: "common.invalid_request",
                    ..
                }
            ),
            "{hex_color}: {error}"
        );
        assert_eq!(color(&db, "empty"), None);
    }
    assert_eq!(
        db.fill_missing_catalog_swatches(&[]).unwrap(),
        CatalogSwatchFillResult::default()
    );
}

#[test]
fn a_row_the_user_edited_stays_edited() {
    let db = database();
    insert_looked_up(&db, "edited", None);
    update(&db, "edited", None);
    assert_eq!(text(&db, "edited", "catalog_user_edited"), "1");
    let before = other_values(&db, "edited");

    db.fill_missing_catalog_swatches(&[fill("edited")]).unwrap();

    assert_eq!(color(&db, "edited").as_deref(), Some(GUESS));
    assert_eq!(other_values(&db, "edited"), before);
}

#[test]
fn a_later_bundled_catalog_replaces_the_guess() {
    let db = database();
    let (id, bundled): (String, String) = db
        .connection()
        .query_row(
            "SELECT id, hex_color FROM filament_master_list
             WHERE catalog_source = 'seeded' AND hex_color IS NOT NULL AND hex_color != ?1
             ORDER BY id LIMIT 1",
            [GUESS],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    // An earlier version bundled the row without its color.
    db.connection()
        .execute(
            "UPDATE filament_master_list SET hex_color = NULL WHERE id = ?1",
            [&id],
        )
        .unwrap();
    let before = other_values(&db, &id);
    db.fill_missing_catalog_swatches(&[fill(&id)]).unwrap();
    assert_eq!(color(&db, &id).as_deref(), Some(GUESS));

    apply_seed_catalog(db.connection()).unwrap();

    assert_eq!(color(&db, &id), Some(bundled));
    assert_eq!(other_values(&db, &id), before);
}

fn look_up(db: &FilamentDatabase, id: &str) -> SourceCatalogImportStats {
    db.import_source_vendor_catalog(
        "eSUN",
        "PLA",
        "2026-06-01 00:00:00",
        &[SourceCatalogEntryInput {
            material: "PLA",
            filament_name: "Test series",
            color_name: id,
            hex_color: Some("#0A0B0C"),
            product_url: "https://new.example/pla",
            default_weight: 1000,
        }],
    )
    .unwrap()
}

#[test]
fn a_later_vendor_lookup_replaces_the_guess() {
    let db = database();
    insert_looked_up(&db, "guessed", None);
    db.fill_missing_catalog_swatches(&[fill("guessed")])
        .unwrap();

    let stats = look_up(&db, "guessed");

    assert_eq!(
        (stats.updated_count, stats.skipped_user_edited_count),
        (1, 0)
    );
    assert_eq!(color(&db, "guessed").as_deref(), Some("#0A0B0C"));
    for (column, expected) in [
        ("product_url", "https://new.example/pla"),
        ("default_weight", "1000"),
        ("catalog_source", "scraped"),
        ("is_discontinued", "0"),
    ] {
        assert_eq!(text(&db, "guessed", column), expected, "{column}");
    }
}

fn update(db: &FilamentDatabase, id: &str, hex_color: Option<&str>) {
    db.update_master_catalog_entry(MasterCatalogUpdateInput {
        master_id: id,
        material: "PLA",
        filament_name: "Test series",
        color_name: id,
        hex_color,
        product_url: None,
        vendor: None,
        default_weight: None,
    })
    .unwrap();
}

#[test]
fn a_color_the_user_chose_survives_a_later_lookup() {
    let db = database();
    insert_looked_up(&db, "chosen", None);
    update(&db, "chosen", Some(GUESS));

    let stats = look_up(&db, "chosen");

    assert_eq!(
        (stats.updated_count, stats.skipped_user_edited_count),
        (0, 1)
    );
    assert_eq!(color(&db, "chosen").as_deref(), Some(GUESS));
    assert_eq!(text(&db, "chosen", "catalog_source"), "manual");
}

#[test]
fn colors_are_recognized_like_in_the_ui() {
    for usable in [
        "#abc",
        "ABC",
        " #A1B2C3 ",
        "a1b2c3",
        "multi(#112233,#445566)",
        "Gradient( #123 ; 445566 )",
        "#112233,#445566",
        "#112233;#445566;",
    ] {
        assert!(is_swatch(usable), "{usable}");
    }
    for unusable in [
        "",
        " ",
        "#",
        "unknown",
        "#12",
        "#1234",
        "#11223344",
        "##112233",
        "#GG0000",
        "multi()",
        "multi(#112233)",
        "multi(#112233,red)",
        "multi(#112233,#445566",
        "stripes(#112233,#445566)",
        "#112233,",
    ] {
        assert!(!is_swatch(unusable), "{unusable}");
    }
}
