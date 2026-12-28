use rusqlite::params;

use super::{CatalogColorReleaseResult, EditedCatalogColor, EditedCatalogColorRef};
use crate::backend::database_catalog_inputs::SourceCatalogEntryInput;
use crate::backend::database_core::FilamentDatabase;
use crate::backend::database_result::InventoryError;

const GUESS: &str = "#1F2937";
const SAVED: &str = "2026-08-27 22:28:39";

struct Stored {
    hex_color: Option<String>,
    product_url: Option<String>,
    default_weight: i64,
    source: String,
    user_edited: bool,
    updated_at: String,
}

fn database() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db
}

/// A row as the earlier color fill left it.
fn insert_marked(db: &FilamentDatabase, id: &str, vendor: &str, key: [&str; 3]) {
    db.connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, product_url, default_weight,
                vendor, catalog_source, catalog_user_edited, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, 'https://old.example/pla', 750, ?6, 'manual', 1, ?7)",
            params![id, key[0], key[1], key[2], GUESS, vendor, SAVED],
        )
        .unwrap();
}

/// Marks a bundled eSUN row that has a real color, and returns its ID.
fn mark_bundled(db: &FilamentDatabase) -> String {
    let id: String = db
        .connection()
        .query_row(
            "SELECT id FROM filament_master_list
             WHERE vendor = 'eSUN' AND hex_color LIKE '#______' AND hex_color != ?1
               AND product_url IS NOT NULL
             ORDER BY id LIMIT 1",
            [GUESS],
            |row| row.get(0),
        )
        .unwrap();
    db.connection()
        .execute(
            "UPDATE filament_master_list
             SET hex_color = ?2, product_url = 'https://old.example/pla', default_weight = 750,
                 catalog_source = 'manual', catalog_user_edited = 1, updated_at = ?3
             WHERE id = ?1",
            params![id, GUESS, SAVED],
        )
        .unwrap();
    id
}

fn stored(db: &FilamentDatabase, id: &str) -> Option<Stored> {
    db.connection()
        .query_row(
            "SELECT hex_color, product_url, default_weight, catalog_source, catalog_user_edited,
                    updated_at
             FROM filament_master_list WHERE id = ?1",
            [id],
            |row| {
                Ok(Stored {
                    hex_color: row.get(0)?,
                    product_url: row.get(1)?,
                    default_weight: row.get(2)?,
                    source: row.get(3)?,
                    user_edited: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            },
        )
        .ok()
}

fn listed(db: &FilamentDatabase) -> Vec<EditedCatalogColor> {
    db.list_edited_catalog_colors().unwrap().rows
}

fn reference(row: &EditedCatalogColor) -> EditedCatalogColorRef {
    EditedCatalogColorRef {
        master_id: row.master_id.clone(),
        saved_at: row.saved_at.clone(),
    }
}

fn find<'a>(rows: &'a [EditedCatalogColor], id: &str) -> &'a EditedCatalogColor {
    rows.iter().find(|row| row.master_id == id).unwrap()
}

#[test]
fn the_review_shows_what_the_release_then_does() {
    let db = database();
    let bundled = mark_bundled(&db);
    insert_marked(&db, "looked-up", "eSUN", ["PLA", "Review", "Black"]);
    let before = listed(&db);
    assert_eq!(before.len(), 2);
    let shown = find(&before, &bundled);
    assert_eq!(shown.saved_at, SAVED);
    assert_eq!(shown.current.hex_color.as_deref(), Some(GUESS));
    assert_eq!(shown.current.default_weight, 750);
    let expected = shown.released.clone().unwrap();
    assert_ne!(expected.hex_color, shown.current.hex_color);
    assert_ne!(expected.product_url, shown.current.product_url);
    let unchanged = find(&before, "looked-up");
    assert_eq!(unchanged.released.as_ref(), Some(&unchanged.current));
    // The review itself must not change anything.
    assert!(stored(&db, &bundled).unwrap().user_edited);
    assert_eq!(stored(&db, &bundled).unwrap().updated_at, SAVED);

    let result = db
        .release_edited_catalog_colors(&before.iter().map(reference).collect::<Vec<_>>())
        .unwrap();

    assert_eq!((result.released_count, result.skipped_count), (2, 0));
    let row = stored(&db, &bundled).unwrap();
    assert_eq!(row.hex_color, expected.hex_color);
    assert_eq!(row.product_url, expected.product_url);
    assert_eq!(row.default_weight, expected.default_weight);
    assert_eq!((row.source.as_str(), row.user_edited), ("seeded", false));
    let row = stored(&db, "looked-up").unwrap();
    assert_eq!(row.hex_color.as_deref(), Some(GUESS));
    assert_eq!(row.default_weight, 750);
    assert_eq!((row.source.as_str(), row.user_edited), ("unknown", false));
    assert!(listed(&db).is_empty());
}

#[test]
fn a_released_row_is_updated_by_the_next_lookup() {
    let db = database();
    for id in ["released", "kept"] {
        insert_marked(&db, id, "eSUN", ["PLA", "Review", id]);
    }
    let rows = listed(&db);
    db.release_edited_catalog_colors(&[reference(find(&rows, "released"))])
        .unwrap();

    let stats = db
        .import_source_vendor_catalog(
            "eSUN",
            "PLA",
            "2026-12-01 00:00:00",
            &["released", "kept"].map(|color_name| SourceCatalogEntryInput {
                material: "PLA",
                filament_name: "Review",
                color_name,
                hex_color: Some("#0A0B0C"),
                product_url: "https://new.example/pla",
                default_weight: 1000,
            }),
        )
        .unwrap();

    assert_eq!(
        (stats.updated_count, stats.skipped_user_edited_count),
        (1, 1)
    );
    let released = stored(&db, "released").unwrap();
    assert_eq!(released.hex_color.as_deref(), Some("#0A0B0C"));
    assert_eq!(released.default_weight, 1000);
    assert_eq!(released.source, "scraped");
    let kept = stored(&db, "kept").unwrap();
    assert_eq!(kept.hex_color.as_deref(), Some(GUESS));
    assert_eq!((kept.source.as_str(), kept.user_edited), ("manual", true));
    assert_eq!(kept.updated_at, SAVED);
}

#[test]
fn a_row_the_catalog_removes_is_shown_as_removed_unless_it_is_in_use() {
    let db = database();
    // Both were bundled by mistake once and are removed when nobody uses them.
    let retired = ["ASA", "ASA (Customizable)", "Black"];
    let used = ["PA12", "PA12-CF(Customizable)", "Black"];
    insert_marked(&db, "unused", "eSUN", retired);
    insert_marked(&db, "used", "eSUN", used);
    db.connection()
        .execute(
            "INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name)
             VALUES ('wish', 'used', ?1, ?2, ?3)",
            used,
        )
        .unwrap();

    let rows = listed(&db);
    assert_eq!(find(&rows, "unused").released, None);
    let in_use = find(&rows, "used");
    assert_eq!(in_use.released.as_ref(), Some(&in_use.current));

    db.release_edited_catalog_colors(&rows.iter().map(reference).collect::<Vec<_>>())
        .unwrap();
    assert!(stored(&db, "unused").is_none());
    assert_eq!(
        stored(&db, "used").unwrap().hex_color.as_deref(),
        Some(GUESS)
    );
}

/// A bundled eSUN row with another weight and color than the marked rows.
fn bundled_black(db: &FilamentDatabase) -> (String, [String; 2]) {
    db.connection()
        .query_row(
            "SELECT id, material, filament_name FROM filament_master_list
             WHERE vendor = 'eSUN' AND material = 'PETG' AND color_name = 'Black'
               AND is_discontinued = 0 AND default_weight != 750 AND hex_color != ?1
             ORDER BY id LIMIT 1",
            [GUESS],
            |row| Ok((row.get(0)?, [row.get(1)?, row.get(2)?])),
        )
        .unwrap()
}

fn buy(db: &FilamentDatabase, id: &str) {
    db.connection()
        .execute(
            "INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name)
             SELECT id, id, material, filament_name, color_name
             FROM filament_master_list WHERE id = ?1",
            [id],
        )
        .unwrap();
}

/// The row that a purchase of `id` belongs to now.
fn bought(db: &FilamentDatabase, id: &str) -> Stored {
    let master: String = db
        .connection()
        .query_row(
            "SELECT master_id FROM wishlist_items WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    stored(db, &master).unwrap()
}

fn assert_shown(shown: &EditedCatalogColor, now: &Stored, context: &str) {
    let shown = shown.released.as_ref().unwrap();
    assert_eq!(shown.hex_color, now.hex_color, "{context}");
    assert_eq!(shown.product_url, now.product_url, "{context}");
    assert_eq!(shown.default_weight, now.default_weight, "{context}");
}

#[test]
fn a_row_that_is_merged_shows_the_row_its_rolls_and_purchases_get() {
    let db = database();
    let (marked, [material, filament_name]) = bundled_black(&db);
    db.connection()
        .execute(
            "UPDATE filament_master_list
             SET hex_color = ?2, catalog_user_edited = 1, updated_at = ?3 WHERE id = ?1",
            [&marked, GUESS, SAVED],
        )
        .unwrap();
    // Seeded by an earlier version. The catalog keeps the row with the first ID.
    db.connection()
        .execute(
            "INSERT INTO filament_master_list (
                id, material, filament_name, color_name, hex_color, product_url, default_weight,
                vendor, catalog_source
             ) VALUES ('a-older', ?1, ?2, 'black', '#0A0B0C', 'https://old.example', 900, 'eSUN',
                       'seeded')",
            [&material, &filament_name],
        )
        .unwrap();
    assert_eq!(find(&listed(&db), &marked).released, None);
    buy(&db, &marked);

    let rows = listed(&db);
    db.release_edited_catalog_colors(&[reference(find(&rows, &marked))])
        .unwrap();

    assert!(stored(&db, &marked).is_none());
    let now = bought(&db, &marked);
    assert_eq!(now.hex_color.as_deref(), Some("#0A0B0C"));
    assert_shown(find(&rows, &marked), &now, "merged");
}

#[test]
fn a_row_ends_up_as_shown_whichever_other_rows_are_released() {
    // The same filament in three spellings. The catalog merges seeded spellings,
    // but not while the user has one of them marked as edited.
    let spellings = [("title", "Black"), ("upper", "BLACK"), ("lower", "black")];
    for chosen in 1..1_usize << spellings.len() {
        let db = database();
        let (bundled, [material, filament_name]) = bundled_black(&db);
        db.connection()
            .execute("DELETE FROM filament_master_list WHERE id = ?1", [bundled])
            .unwrap();
        for (id, color_name) in spellings {
            insert_marked(&db, id, "eSUN", [&material, &filament_name, color_name]);
            buy(&db, id);
        }
        db.connection()
            .execute_batch(
                "UPDATE filament_master_list SET catalog_source = 'seeded'
                 WHERE id IN ('title', 'upper', 'lower');",
            )
            .unwrap();

        let rows = listed(&db);
        let refs: Vec<_> = spellings
            .iter()
            .enumerate()
            .filter(|(index, _)| chosen & (1 << index) != 0)
            .map(|(_, (id, _))| reference(find(&rows, id)))
            .collect();
        db.release_edited_catalog_colors(&refs).unwrap();

        for row in &refs {
            let id = &row.master_id;
            let context = format!("{id} in release {chosen:03b}");
            assert_shown(find(&rows, id), &bought(&db, id), &context);
        }
    }
}

#[test]
fn only_rows_a_release_could_help_are_listed() {
    let db = database();
    insert_marked(&db, "other-brand", "Generic", ["PLA", "Review", "A"]);
    for (id, column, value) in [
        ("not-edited", "catalog_user_edited", "0"),
        ("no-color", "hex_color", ""),
        ("two-colors", "hex_color", "multi(#112233,#445566)"),
        ("listed", "vendor", "ESUN"),
    ] {
        insert_marked(&db, id, "eSUN", ["PLA", "Review", id]);
        db.connection()
            .execute(
                &format!("UPDATE filament_master_list SET {column} = ?2 WHERE id = ?1"),
                [id, value],
            )
            .unwrap();
    }
    let ids: Vec<_> = listed(&db).into_iter().map(|row| row.master_id).collect();
    assert_eq!(ids, ["listed"]);
}

#[test]
fn a_row_changed_after_the_review_is_left_alone() {
    let db = database();
    for id in ["changed", "deleted", "same"] {
        insert_marked(&db, id, "eSUN", ["PLA", "Review", id]);
    }
    let refs: Vec<_> = listed(&db).iter().map(reference).collect();
    db.connection()
        .execute_batch(
            "UPDATE filament_master_list
             SET default_weight = 500, updated_at = '2026-09-01 10:00:00' WHERE id = 'changed';
             DELETE FROM filament_master_list WHERE id = 'deleted';",
        )
        .unwrap();

    let result = db.release_edited_catalog_colors(&refs).unwrap();

    assert_eq!((result.released_count, result.skipped_count), (1, 2));
    let changed = stored(&db, "changed").unwrap();
    assert_eq!((changed.default_weight, changed.user_edited), (500, true));
    assert!(!stored(&db, "same").unwrap().user_edited);
    // Sending the same request again finds nothing left to release.
    let again = db.release_edited_catalog_colors(&refs).unwrap();
    assert_eq!((again.released_count, again.skipped_count), (0, 3));
}

#[test]
fn the_times_of_released_rows_are_kept_for_the_rows_that_are_left() {
    let db = database();
    for id in ["a", "b", "c", "left"] {
        insert_marked(&db, id, "eSUN", ["PLA", "Review", id]);
    }
    for (id, saved_at) in [("b", "2026-08-27 22:28:37"), ("c", "2026-08-27 22:28:35")] {
        db.connection()
            .execute(
                "UPDATE filament_master_list SET updated_at = ?2 WHERE id = ?1",
                [id, saved_at],
            )
            .unwrap();
    }
    let release = |id: &str, saved_at: &str| {
        db.release_edited_catalog_colors(&[EditedCatalogColorRef {
            master_id: id.to_string(),
            saved_at: saved_at.to_string(),
        }])
        .unwrap()
        .released_count
    };
    let times = || db.list_edited_catalog_colors().unwrap().released_times;
    assert!(times().is_empty());

    // Each batch of a long release adds to the times that are known.
    assert_eq!(release("a", SAVED), 1);
    assert_eq!(release("b", "2026-08-27 22:28:37"), 1);
    // A row that is left alone was not released, so its time does not count.
    assert_eq!(release("c", "2026-08-27 22:28:36"), 0);

    assert_eq!(times(), ["2026-08-27 22:28:37", SAVED]);
    let ids: Vec<_> = listed(&db).into_iter().map(|row| row.master_id).collect();
    assert_eq!(ids, ["c", "left"]);

    let restored = database();
    restored
        .import_full_backup_json(&db.export_full_backup_json().unwrap())
        .unwrap();
    assert_eq!(
        restored.list_edited_catalog_colors().unwrap(),
        db.list_edited_catalog_colors().unwrap()
    );
}

#[test]
fn an_unusable_release_changes_nothing() {
    let db = database();
    insert_marked(&db, "marked", "eSUN", ["PLA", "Review", "Black"]);
    let usable = reference(&listed(&db)[0]);
    for (master_id, saved_at) in [("", SAVED), ("marked", "")] {
        let unusable = EditedCatalogColorRef {
            master_id: master_id.to_string(),
            saved_at: saved_at.to_string(),
        };
        let error = db
            .release_edited_catalog_colors(&[usable.clone(), unusable])
            .unwrap_err();
        assert!(matches!(
            error,
            InventoryError::InvalidOperation {
                code: "common.invalid_request",
                ..
            }
        ));
        assert!(stored(&db, "marked").unwrap().user_edited);
    }
    assert_eq!(
        db.release_edited_catalog_colors(&[]).unwrap(),
        CatalogColorReleaseResult::default()
    );
}
