use rusqlite::params;

use super::{CatalogBrandPreview, CATALOG_LIST_MAX_ROWS};
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_result::InventoryError;
use crate::backend::open_filament_database::{BrandCatalog, BrandColor};

fn database() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").expect("open");
    db.apply_schema().expect("schema");
    db.connection()
        .execute("DELETE FROM filament_master_list", [])
        .expect("start with an empty catalog");
    db
}

fn insert(db: &FilamentDatabase, id: &str, vendor: &str, row: [&str; 3]) {
    let [material, filament_name, color_name] = row;
    db.connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, default_weight, vendor,
                catalog_source, catalog_user_edited, is_discontinued, discontinued_at, last_seen_at
             ) VALUES (?1, ?2, ?3, ?4, '#010203', 700, ?5, 'manual', 1, 1,
                       '2026-01-01 00:00:00', '2026-01-01 00:00:00')",
            params![id, material, filament_name, color_name, vendor],
        )
        .expect("insert row");
}

fn color(material: &str, series: &str, color_name: &str) -> BrandColor {
    BrandColor {
        material: material.to_string(),
        series: series.to_string(),
        color_name: color_name.to_string(),
        hex_color: Some("#AABBCC".to_string()),
        default_weight: 750,
    }
}

fn brand(name: &str, colors: Vec<BrandColor>) -> BrandCatalog {
    BrandCatalog {
        slug: "test".to_string(),
        name: name.to_string(),
        version: "1".to_string(),
        colors,
        left_out_count: 2,
    }
}

/// Every stored value of every row, so an unwanted change cannot hide.
fn rows(db: &FilamentDatabase) -> Vec<String> {
    let mut statement = db
        .connection()
        .prepare("SELECT * FROM filament_master_list ORDER BY id")
        .unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| {
            (0..columns)
                .map(|index| Ok(format!("{:?}", row.get_ref(index)?)))
                .collect::<rusqlite::Result<Vec<_>>>()
                .map(|values| values.join("|"))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn shown(preview: &CatalogBrandPreview) -> Vec<String> {
    preview
        .series
        .iter()
        .flat_map(|series| {
            series.colors.iter().map(move |color| {
                format!(
                    "{} | {} | {}",
                    series.material, series.filament_name, color.color_name
                )
            })
        })
        .collect()
}

fn code(error: InventoryError) -> &'static str {
    match error {
        InventoryError::InvalidOperation { code, .. } => code,
        other => panic!("expected a coded error, got {other:?}"),
    }
}

#[test]
fn preview_groups_new_colors_and_changes_nothing() {
    let db = database();
    insert(&db, "other", "Other", ["PLA", "PLA Basic", "Black"]);
    let before = rows(&db);
    let brand = brand(
        "Spectrum",
        vec![
            color("PLA", "PLA Basic", "White"),
            color("PETG", "PETG", "Red"),
            color("PLA", "PLA Basic", "Black"),
        ],
    );

    let preview = db.preview_catalog_brand(&brand).expect("preview");
    assert_eq!(
        shown(&preview),
        [
            "PETG | Spectrum PETG | Red",
            "PLA | Spectrum PLA Basic | Black",
            "PLA | Spectrum PLA Basic | White",
        ]
    );
    assert_eq!(preview.series.len(), 2);
    assert_eq!(preview.name, "Spectrum");
    assert_eq!((preview.new_count, preview.existing_count), (3, 0));
    assert_eq!(preview.left_out_count, 2);
    assert!(!preview.exceeds_catalog_limit);
    assert_eq!(rows(&db), before);
}

#[test]
fn insert_adds_what_the_preview_showed_and_leaves_existing_rows_alone() {
    let db = database();
    insert(&db, "same-name", "Other", ["PLA", "PLA Basic", "Black"]);
    insert(&db, "same-brand", "Spectrum", ["PLA", "PLA Basic", "Red"]);
    let before = rows(&db);
    let brand = brand(
        "Spectrum",
        vec![
            color("PLA", "PLA Basic", "Red"),
            color("PLA", "PLA Basic", "Black"),
        ],
    );

    let result = db.add_catalog_brand(&brand, "1").expect("add");
    assert_eq!((result.name.as_str(), result.added_count), ("Spectrum", 1));
    let after = rows(&db);
    assert_eq!(after.len(), 3);
    assert!(before.iter().all(|row| after.contains(row)));

    let added: (String, String, String, i64, String, i64, i64) = db
        .connection()
        .query_row(
            "SELECT vendor, filament_name, hex_color, default_weight, catalog_source,
                    catalog_user_edited, is_discontinued
             FROM filament_master_list WHERE id NOT IN ('same-name', 'same-brand')",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .expect("added row");
    assert_eq!(
        added,
        (
            "Spectrum".to_string(),
            "Spectrum PLA Basic".to_string(),
            "#AABBCC".to_string(),
            750,
            "scraped".to_string(),
            0,
            0
        )
    );

    // Adding the brand again finds nothing new.
    assert_eq!(db.add_catalog_brand(&brand, "1").unwrap().added_count, 0);
    assert_eq!(rows(&db), after);
}

#[test]
fn existing_colors_are_found_under_other_spellings() {
    let db = database();
    let stored = [
        ["PETG", "PETG", "Transparent Blue"],
        ["PLA", "PrimaSelect PLA", "Light Gray"],
        ["PLA", "Prima Select PLA-CF", "black"],
    ];
    for (index, row) in stored.into_iter().enumerate() {
        insert(&db, &index.to_string(), "Prima Select", row);
    }
    let brand = brand(
        "PrimaSelect",
        vec![
            color("PETG", "PETG", "Transparent Blue"),
            color("PLA", "PLA", "Light Grey"),
            color("PLA", "PrimaSelect PLA CF", "Black"),
            // The plus names another product.
            color("PLA", "PLA+", "Light Grey"),
        ],
    );
    let preview = db.preview_catalog_brand(&brand).expect("preview");
    assert_eq!(preview.existing_count, 3);
    assert_eq!(preview.name, "Prima Select");
    assert_eq!(shown(&preview), ["PLA | Prima Select PLA+ | Light Grey"]);
}

#[test]
fn series_name_includes_the_brand_only_once() {
    let db = database();
    let brand = brand(
        "123-3D",
        vec![
            color("PLA", "123-3D Filament PLA", "Red"),
            color("PLA", "123-3Dx PLA", "Red"),
            color("PLA", "PLA", "Red"),
        ],
    );
    let preview = db.preview_catalog_brand(&brand).expect("preview");
    assert_eq!(
        shown(&preview),
        [
            "PLA | 123-3D 123-3Dx PLA | Red",
            "PLA | 123-3D Filament PLA | Red",
            "PLA | 123-3D PLA | Red",
        ]
    );
}

#[test]
fn a_name_used_by_another_brand_is_counted_as_existing() {
    let db = database();
    insert(&db, "row", "Generic", ["PLA", "spectrum PLA", "RED"]);
    let brand = brand("Spectrum", vec![color("PLA", "PLA", "Red")]);
    let preview = db.preview_catalog_brand(&brand).expect("preview");
    assert_eq!((preview.new_count, preview.existing_count), (0, 1));
    assert_eq!(db.add_catalog_brand(&brand, "1").unwrap().added_count, 0);
}

#[test]
fn another_version_than_the_one_shown_is_refused() {
    let db = database();
    let brand = brand("Spectrum", vec![color("PLA", "PLA", "Red")]);
    let error = db.add_catalog_brand(&brand, "0").unwrap_err();
    assert_eq!(code(error), "catalog.brands.changed");
    assert!(rows(&db).is_empty());
}

#[test]
fn a_brand_that_would_hide_other_rows_is_refused_as_a_whole() {
    let db = database();
    db.connection()
        .execute(
            "WITH RECURSIVE number(value) AS (
                SELECT 1 UNION ALL SELECT value + 1 FROM number WHERE value < ?1
             )
             INSERT INTO filament_master_list (id, material, filament_name, color_name, vendor)
             SELECT value, 'PLA', 'PLA', value, 'Other' FROM number",
            [CATALOG_LIST_MAX_ROWS - 1],
        )
        .expect("fill the catalog");

    let two = brand(
        "Spectrum",
        vec![color("PLA", "PLA", "Red"), color("PLA", "PLA", "Blue")],
    );
    assert!(
        db.preview_catalog_brand(&two)
            .unwrap()
            .exceeds_catalog_limit
    );
    let error = db.add_catalog_brand(&two, "1").unwrap_err();
    assert_eq!(code(error), "catalog.brands.catalog_full");
    assert_eq!(rows(&db).len() as i64, CATALOG_LIST_MAX_ROWS - 1);

    let one = brand("Spectrum", vec![color("PLA", "PLA", "Red")]);
    assert!(
        !db.preview_catalog_brand(&one)
            .unwrap()
            .exceeds_catalog_limit
    );
    assert_eq!(db.add_catalog_brand(&one, "1").unwrap().added_count, 1);
    assert_eq!(rows(&db).len() as i64, CATALOG_LIST_MAX_ROWS);
}
