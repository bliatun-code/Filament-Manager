use super::super::database_core::FilamentDatabase;
use rusqlite::{params, Connection};

/// Not bundled, so the seed has no say in how it is spelled.
const NAME: &str = "Case merge test";

fn database() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db
}

struct New<'a> {
    id: &'a str,
    vendor: &'a str,
    color: &'a str,
    hex: Option<&'a str>,
    source: &'a str,
    edited: bool,
}

const OAK: New<'static> = New {
    id: "loud",
    vendor: "eSUN",
    color: "OAK",
    hex: Some("#AA8855"),
    source: "scraped",
    edited: false,
};

fn add(conn: &Connection, row: New<'_>) {
    conn.execute(
        "INSERT INTO filament_master_list (
            id, material, filament_name, color_name, hex_color, vendor, catalog_source,
            catalog_user_edited, updated_at
         ) VALUES (?1, 'PLA', ?2, ?3, ?4, ?5, ?6, ?7, '2026-01-02 03:04:05')",
        params![row.id, NAME, row.color, row.hex, row.vendor, row.source, row.edited],
    )
    .unwrap();
}

fn use_row(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO filament_spools (id, master_id, status, initial_weight_g)
         VALUES ('spool-' || ?1, ?1, 'IN_STOCK', 1000)",
        [id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO wishlist_items (id, master_id, material, filament_name, color_name)
         SELECT 'order-' || id, id, material, filament_name, color_name
         FROM filament_master_list WHERE id = ?1",
        [id],
    )
    .unwrap();
}

/// ID, spelling, color, and whether the row is edited.
fn rows(conn: &Connection) -> Vec<(String, String, Option<String>, bool)> {
    conn.prepare(
        "SELECT id, color_name, hex_color, catalog_user_edited != 0
         FROM filament_master_list WHERE filament_name = ?1 ORDER BY id",
    )
    .unwrap()
    .query_map([NAME], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    })
    .unwrap()
    .collect::<Result<_, _>>()
    .unwrap()
}

fn row(id: &str, color: &str, hex: &str, edited: bool) -> (String, String, Option<String>, bool) {
    (id.into(), color.into(), Some(hex.into()), edited)
}

#[test]
fn rolls_and_purchases_follow_to_the_row_that_is_kept() {
    let db = database();
    let conn = db.connection();
    add(conn, OAK);
    add(
        conn,
        New {
            id: "calm",
            color: "Oak",
            hex: None,
            ..OAK
        },
    );
    use_row(conn, "loud");

    db.apply_schema().unwrap();

    assert_eq!(rows(conn), [row("calm", "Oak", "#AA8855", false)]);
    let used: (String, String, String) = conn
        .query_row(
            "SELECT s.master_id, w.master_id, w.color_name
             FROM filament_spools s JOIN wishlist_items w ON w.id = 'order-loud'
             WHERE s.id = 'spool-loud'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(used, ("calm".into(), "calm".into(), "Oak".into()));
}

#[test]
fn the_users_values_win_and_keep_their_saved_time() {
    let db = database();
    let conn = db.connection();
    let edited = New {
        hex: Some("#123456"),
        source: "manual",
        edited: true,
        ..OAK
    };
    add(conn, edited);
    add(
        conn,
        New {
            id: "calm",
            color: "Oak",
            source: "seeded",
            ..OAK
        },
    );

    db.apply_schema().unwrap();

    assert_eq!(rows(conn), [row("calm", "Oak", "#123456", true)]);
    let saved_at: String = conn
        .query_row(
            "SELECT updated_at FROM filament_master_list WHERE id = 'calm'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(saved_at, "2026-01-02 03:04:05");
}

#[test]
fn a_value_the_user_cleared_is_not_filled_in_by_another_spelling() {
    let db = database();
    let conn = db.connection();
    let bundled = New {
        id: "calm",
        color: "Oak",
        source: "seeded",
        ..OAK
    };
    add(conn, bundled);
    let cleared = New {
        id: "edited",
        color: "oak",
        hex: None,
        source: "manual",
        edited: true,
        ..OAK
    };
    add(conn, cleared);
    // Sorts after the edited row, so it is joined when the edit has moved.
    add(conn, OAK);
    conn.execute(
        "UPDATE filament_master_list SET product_url = 'https://example.com/oak'
         WHERE id = 'loud'",
        [],
    )
    .unwrap();

    db.apply_schema().unwrap();

    assert_eq!(rows(conn), [("calm".into(), "Oak".into(), None, true)]);
    let product_url: Option<String> = conn
        .query_row(
            "SELECT product_url FROM filament_master_list WHERE id = 'calm'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(product_url, None);
}

#[test]
fn edits_that_disagree_and_other_vendors_stay_apart() {
    let db = database();
    let conn = db.connection();
    add(
        conn,
        New {
            edited: true,
            ..OAK
        },
    );
    add(
        conn,
        New {
            id: "calm",
            color: "Oak",
            hex: Some("#000000"),
            edited: true,
            ..OAK
        },
    );
    add(
        conn,
        New {
            id: "other",
            color: "oak",
            vendor: "Polymaker",
            ..OAK
        },
    );

    db.apply_schema().unwrap();

    assert_eq!(rows(conn).len(), 3);
}

#[test]
fn edited_links_that_only_differ_in_upper_and_lower_case_stay_apart() {
    let db = database();
    let conn = db.connection();
    for (id, color, link) in [
        ("loud", "OAK", "https://example.com/p/AbC"),
        ("calm", "Oak", "https://example.com/p/aBc"),
    ] {
        add(
            conn,
            New {
                id,
                color,
                edited: true,
                ..OAK
            },
        );
        conn.execute(
            "UPDATE filament_master_list SET product_url = ?2 WHERE id = ?1",
            [id, link],
        )
        .unwrap();
    }

    db.apply_schema().unwrap();

    assert_eq!(rows(conn).len(), 2);
}

#[test]
fn equal_edits_are_joined() {
    let db = database();
    let conn = db.connection();
    add(
        conn,
        New {
            edited: true,
            ..OAK
        },
    );
    add(
        conn,
        New {
            id: "calm",
            color: "Oak",
            hex: Some("#aa8855"),
            edited: true,
            ..OAK
        },
    );

    db.apply_schema().unwrap();

    assert_eq!(rows(conn), [row("calm", "Oak", "#aa8855", true)]);
}

#[test]
fn nothing_changes_at_the_next_start() {
    let db = database();
    let conn = db.connection();
    add(conn, OAK);
    add(
        conn,
        New {
            id: "calm",
            color: "Oak",
            ..OAK
        },
    );
    db.apply_schema().unwrap();
    let all = |conn: &Connection| -> Vec<(String, String, String)> {
        conn.prepare("SELECT id, color_name, updated_at FROM filament_master_list ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let before = all(conn);
    db.apply_schema().unwrap();
    assert_eq!(all(conn), before);
}

/// A bundled row, so the seed also has an opinion.
fn bundled(conn: &Connection) -> (String, String, String, String) {
    conn.query_row(
        "SELECT id, material, filament_name, color_name FROM filament_master_list
         WHERE vendor = 'eSUN' AND catalog_source = 'seeded' AND color_name = 'Black'
         ORDER BY id LIMIT 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .unwrap()
}

fn spellings(conn: &Connection, material: &str, name: &str) -> Vec<(String, String)> {
    conn.prepare(
        "SELECT id, color_name FROM filament_master_list
         WHERE material = ?1 AND filament_name = ?2 AND lower(color_name) = 'black' ORDER BY id",
    )
    .unwrap()
    .query_map([material, name], |row| Ok((row.get(0)?, row.get(1)?)))
    .unwrap()
    .collect::<Result<_, _>>()
    .unwrap()
}

#[test]
fn a_looked_up_row_takes_the_bundled_spelling_instead_of_getting_a_twin() {
    let db = database();
    let conn = db.connection();
    let (id, material, name, _) = bundled(conn);
    conn.execute(
        "UPDATE filament_master_list SET color_name = 'BLACK', catalog_source = 'scraped'
         WHERE id = ?1",
        [&id],
    )
    .unwrap();

    db.apply_schema().unwrap();

    assert_eq!(spellings(conn, &material, &name), [(id, "Black".into())]);
}

#[test]
fn a_spelling_the_user_chose_does_not_get_a_bundled_twin() {
    let db = database();
    let conn = db.connection();
    let (id, material, name, _) = bundled(conn);
    conn.execute(
        "UPDATE filament_master_list SET color_name = 'black', catalog_user_edited = 1
         WHERE id = ?1",
        [&id],
    )
    .unwrap();

    db.apply_schema().unwrap();
    db.apply_schema().unwrap();

    assert_eq!(spellings(conn, &material, &name), [(id, "black".into())]);
}
