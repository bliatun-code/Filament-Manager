use super::*;
use crate::backend::database_catalog_swatch_fill::CatalogSwatchFill;
use crate::backend::database_catalog_swatch_review::EditedCatalogColorRef;
use crate::library_sync_catalog_brand_commands::HostCatalogTarget;
use crate::library_sync_catalog_swatch_commands::{
    fill_missing_library_sync_host_catalog_swatches_blocking as fill,
    list_library_sync_host_edited_catalog_colors_blocking as review,
    release_library_sync_host_edited_catalog_colors_blocking as release,
};
use crate::library_sync_printer_write_commands::update_library_sync_host_master_catalog_entry_blocking as update;

type Row = (String, Option<String>, String, i64);

fn insert_rows(path: &Path) {
    for (id, hex_color) in [
        ("guessed", None),
        ("chosen", None),
        ("known", Some("#ABCDEF")),
    ] {
        FilamentDatabase::open(path)
            .unwrap()
            .connection()
            .execute(
                "INSERT INTO filament_master_list (
                    id, material, filament_name, color_name, hex_color, default_weight, vendor,
                    catalog_source
                 ) VALUES (?1, 'PLA', 'Swatch test', ?1, ?2, 1000, 'eSUN', 'scraped')",
                (id, hex_color),
            )
            .unwrap();
    }
}

fn rows(path: &Path) -> Vec<Row> {
    let db = FilamentDatabase::open(path).unwrap();
    let mut statement = db
        .connection()
        .prepare(
            "SELECT id, hex_color, catalog_source, catalog_user_edited FROM filament_master_list
             WHERE filament_name = 'Swatch test' ORDER BY id",
        )
        .unwrap();
    statement
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn row(id: &str, hex_color: Option<&str>, source: &str, user_edited: i64) -> Row {
    let hex_color = hex_color.map(str::to_string);
    (id.to_string(), hex_color, source.to_string(), user_edited)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_fills_and_releases_colors_only_on_the_host() {
    let _guard = RESILIENCE_PROCESS_TEST_LOCK.lock().await;
    let host_path = temp_db_path("swatch-host");
    let client_path = temp_db_path("swatch-client");
    let _files = TestDatabases::new(vec![host_path.clone(), client_path.clone()]);
    seed_host(&host_path);
    let host = HostProcess::start(&host_path, 0, 1).await;
    let base_url = format!("http://127.0.0.1:{}", host.port());
    configure_client(&client_path, &base_url);
    // The same IDs on the Client would reveal a write to the wrong library.
    insert_rows(&host_path);
    insert_rows(&client_path);
    let client_rows = rows(&client_path);
    let client = app_state(
        &client_path,
        TrustedLanCompanionRuntime::new(host.port()).with_qa_mode(true),
    );
    let generation = pair_client_with_host(&client, &client_path, &base_url).await;

    run_blocking(move || {
        let target = HostCatalogTarget {
            base_url: base_url.clone(),
            expected_library_id: HOST_LIBRARY_ID.into(),
            expected_target_generation: generation,
        };
        let guess = |id: &str| CatalogSwatchFill {
            master_id: id.into(),
            hex_color: "#1F2937".into(),
        };
        let result = fill(&client, &target, vec![guess("guessed"), guess("known")])?;
        assert_eq!((result.filled_count, result.skipped_count), (1, 1));
        let chosen = serde_json::json!({
            "base_url": base_url, "expected_library_id": HOST_LIBRARY_ID,
            "expected_target_generation": generation, "master_id": "chosen", "material": "PLA",
            "filament_name": "Swatch test", "color_name": "chosen", "hex_color": "#010203",
        });
        update(&client, serde_json::from_value(chosen).unwrap())?;

        // The user takes the edit back, and the Host's catalog may update the row.
        let edited = review(&client, &target)?.rows;
        assert_eq!(edited.len(), 1);
        assert_eq!(edited[0].master_id, "chosen");
        let shown = |saved_at: &str| {
            vec![EditedCatalogColorRef {
                master_id: "chosen".into(),
                saved_at: saved_at.into(),
            }]
        };
        let stale = release(&client, &target, shown("2026-01-01 00:00:00"))?;
        assert_eq!((stale.released_count, stale.skipped_count), (0, 1));
        let result = release(&client, &target, shown(&edited[0].saved_at))?;
        assert_eq!((result.released_count, result.skipped_count), (1, 0));
        assert!(review(&client, &target)?.rows.is_empty());
        Ok(())
    })
    .await;

    assert_eq!(
        rows(&host_path),
        [
            row("chosen", Some("#010203"), "unknown", 0),
            row("guessed", Some("#1F2937"), "scraped", 0),
            row("known", Some("#ABCDEF"), "scraped", 0),
        ]
    );
    assert_eq!(rows(&client_path), client_rows);
    host.stop().await;
}
