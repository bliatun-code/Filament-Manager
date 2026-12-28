use super::{fake_health, fake_host_state, spawn_fake_host_with, FakeHostResponse};
use crate::{
    backend::{
        database_stock_cards::{StockCardQuery, StockSort},
        filament_database::FilamentDatabase,
    },
    companion_models::{
        STOCK_CARDS_CAPABILITY, STOCK_CARD_FILTER_CAPABILITY, STOCK_CARD_SEARCH_CAPABILITY,
    },
    spool_picker_commands::stock_card_page_blocking,
};
use serde_json::json;

#[test]
fn stock_card_pages_distinguish_old_hosts_and_offline_and_reject_late_a_b_a_reads() {
    check_card_target(false, false, None);
}

#[test]
fn filtered_stock_cards_fall_back_on_search_only_hosts_and_reject_a_b_a() {
    check_card_target(true, false, None);
}

#[test]
fn stock_list_requires_list_capability_and_rejects_stale_target_generations() {
    check_card_target(true, true, None);
}

#[test]
fn sorted_stock_requires_sort_capability_instead_of_accepting_another_order() {
    check_card_target(true, true, Some(StockSort::Least));
}

fn check_card_target(filter: bool, list_rows: bool, sort: Option<StockSort>) {
    const POST: &str = "POST /api/v1/library/stock-cards ";
    let health = |modern| {
        let mut body: serde_json::Value = serde_json::from_str(&fake_health()).unwrap();
        body["capabilities"] = json!([STOCK_CARDS_CAPABILITY]);
        if filter {
            body["capabilities"] = json!([STOCK_CARDS_CAPABILITY, STOCK_CARD_SEARCH_CAPABILITY]);
        }
        if list_rows || modern {
            body["capabilities"] = json!([
                STOCK_CARDS_CAPABILITY,
                STOCK_CARD_SEARCH_CAPABILITY,
                STOCK_CARD_FILTER_CAPABILITY
            ]);
        }
        if list_rows && modern {
            body["capabilities"] = json!([crate::companion_models::STOCK_LIST_CAPABILITY]);
        }
        if sort.is_some() {
            body["capabilities"] = if modern {
                json!([crate::companion_models::STOCK_SORT_CAPABILITY])
            } else {
                json!([
                    STOCK_CARD_FILTER_CAPABILITY,
                    crate::companion_models::STOCK_LIST_CAPABILITY
                ])
            };
        }
        FakeHostResponse {
            expected_request_prefix: "GET /api/v1/health ",
            status: "200 OK",
            body: body.to_string(),
        }
    };
    let response = || FakeHostResponse {
        expected_request_prefix: POST,
        status: "200 OK",
        body: json!({"cards":[],"total":4,"visible":4,"borrowed":0,"groups":1,"revisions":[12,9]})
            .to_string(),
    };
    let (tx, rx) = std::sync::mpsc::channel::<std::path::PathBuf>();
    let mut posts = 0;
    let (url, server) = spawn_fake_host_with(
        vec![
            health(false),
            health(true),
            response(),
            health(true),
            response(),
        ],
        move |request| {
            if request.starts_with(POST) {
                assert!(request
                    .lines()
                    .any(|line| line.eq_ignore_ascii_case("accept-encoding: gzip")));
                posts += 1;
                if posts == 2 {
                    let db = FilamentDatabase::open(rx.recv().unwrap()).unwrap();
                    let original = db.get_library_sync_settings().unwrap();
                    let mut other = original.clone();
                    other.library_id = "other".into();
                    other.host_base_url = Some("http://other.local:4278".into());
                    db.save_library_sync_settings(&other).unwrap();
                    db.save_library_sync_settings(&original).unwrap();
                }
            }
        },
    );
    let (state, path) = fake_host_state(&url);
    let db = FilamentDatabase::open(&path).unwrap();
    let initial = db.get_library_sync_page_status().unwrap().target_generation;
    let query = || StockCardQuery {
        filters: filter.then(|| crate::backend::database_stock_cards::StockCardFilters {
            list_rows,
            sort,
            ..Default::default()
        }),
        member_of: None,
        locale: None,
        offset: 100,
        search: "hidden roll".into(),
    };
    let target = |generation| {
        serde_json::from_value(json!({
            "base_url":url,"expected_library_id":"library-test","target_generation":generation
        }))
        .unwrap()
    };
    let read = |generation| stock_card_page_blocking(&state, query(), target(generation));
    assert!(read(initial).unwrap().is_none()); // new Client needs its first complete offline copy
    let captured = db.save_library_sync_cached_spools(&[]).unwrap();
    assert!(read(initial).unwrap().is_none()); // older Host
    let page = read(initial).unwrap().unwrap();
    assert_eq!((page.total, page.revisions), (4, [12, 9]));
    assert_eq!(
        db.get_library_sync_settings()
            .unwrap()
            .cached_spools
            .unwrap()
            .captured_at,
        captured
    );
    tx.send(path.clone()).unwrap();
    assert!(read(initial)
        .unwrap_err()
        .contains("common.invalid_request"));
    server.join().unwrap();
    let current = db.get_library_sync_page_status().unwrap().target_generation;
    assert_ne!(current, initial);
    assert!(read(initial).is_err());
    db.save_library_sync_cached_spools(&[]).unwrap();
    assert!(read(current).is_err()); // disconnected
    drop(db);
    std::fs::remove_file(path).unwrap();
}
