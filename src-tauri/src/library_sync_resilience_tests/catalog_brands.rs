use super::*;
use crate::library_sync_catalog_brand_commands::{
    add_library_sync_host_catalog_brand_blocking as add,
    preview_library_sync_host_catalog_brand_blocking as preview, HostCatalogBrandTarget,
};

fn catalog_rows(path: &Path) -> i64 {
    FilamentDatabase::open(path)
        .unwrap()
        .connection()
        .query_row("SELECT COUNT(*) FROM filament_master_list", [], |row| {
            row.get(0)
        })
        .unwrap()
}

// The Host refuses these before it contacts the brand source, so the paired
// connection is exercised without the internet.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_paired_client_reaches_the_brand_routes_and_gets_the_reason_for_a_refusal() {
    let _guard = RESILIENCE_PROCESS_TEST_LOCK.lock().await;
    let host_path = temp_db_path("brand-host");
    let client_path = temp_db_path("brand-client");
    let _files = TestDatabases::new(vec![host_path.clone(), client_path.clone()]);
    seed_host(&host_path);
    let host = HostProcess::start(&host_path, 0, 1).await;
    let base_url = format!("http://127.0.0.1:{}", host.port());
    configure_client(&client_path, &base_url);
    let client = app_state(
        &client_path,
        TrustedLanCompanionRuntime::new(host.port()).with_qa_mode(true),
    );
    let generation = pair_client_with_host(&client, &client_path, &base_url).await;
    let before = (catalog_rows(&host_path), catalog_rows(&client_path));

    run_blocking(move || {
        let target = HostCatalogBrandTarget {
            base_url,
            expected_library_id: HOST_LIBRARY_ID.into(),
            expected_target_generation: generation,
        };
        for slug in ["bambu_lab", "esun_3d", "../brands"] {
            let refused = preview(&client, &target, slug).unwrap_err();
            assert!(refused.contains("common.invalid_request"), "{refused}");
            let refused = add(&client, &target, slug, "1".into()).unwrap_err();
            assert!(refused.contains("common.invalid_request"), "{refused}");
        }
        Ok(())
    })
    .await;

    assert_eq!(
        (catalog_rows(&host_path), catalog_rows(&client_path)),
        before
    );
    host.stop().await;
}
