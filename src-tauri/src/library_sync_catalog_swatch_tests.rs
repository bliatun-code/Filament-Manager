use super::*;
use crate::library_sync_catalog_brand_commands::tests::{code, Client, HEALTH};
use crate::library_sync_printer_write_commands::update_library_sync_host_master_catalog_entry_blocking;

const FILL: &str = "POST /api/v1/catalog/missing-swatches HTTP/1.1";
const REVIEW: &str = "GET /api/v1/catalog/edited-colors HTTP/1.1";
const RELEASE: &str = "POST /api/v1/catalog/edited-colors/release HTTP/1.1";
const UPDATE: &str = "POST /api/v1/catalog/masters/master-1/details HTTP/1.1";

fn fill(client: &Client) -> Result<CatalogSwatchFillResult, String> {
    let fills = vec![CatalogSwatchFill {
        master_id: "master-1".to_string(),
        hex_color: "#1F2937".to_string(),
    }];
    fill_missing_library_sync_host_catalog_swatches_blocking(&client.state, &client.target, fills)
}

fn review(client: &Client) -> Result<EditedCatalogColors, String> {
    list_library_sync_host_edited_catalog_colors_blocking(&client.state, &client.target)
}

fn release(client: &Client) -> Result<CatalogColorReleaseResult, String> {
    let rows = vec![EditedCatalogColorRef {
        master_id: "master-1".to_string(),
        saved_at: "2026-08-27 22:28:39".to_string(),
    }];
    release_library_sync_host_edited_catalog_colors_blocking(&client.state, &client.target, rows)
}

fn update(client: &Client) -> Result<(), String> {
    let input = serde_json::from_value(serde_json::json!({
        "base_url": client.target.base_url,
        "expected_library_id": client.target.expected_library_id,
        "expected_target_generation": client.target.expected_target_generation,
        "master_id": "master-1", "material": "PLA", "filament_name": "Basic",
        "color_name": "Black", "hex_color": "#010203",
    }))
    .unwrap();
    update_library_sync_host_master_catalog_entry_blocking(&client.state, input)
}

fn lost_answers() -> [Option<(&'static str, String)>; 3] {
    [
        None,
        Some(("500 Internal Server Error", String::new())),
        Some(("200 OK", "not JSON".to_string())),
    ]
}

#[test]
fn an_older_host_gets_no_guessed_colors() {
    let client = Client::new(&["catalog-brands-v1"], None);
    assert_eq!(code(fill(&client)), "catalog.swatches.host_unsupported");
    assert_eq!(client.request_lines(), [HEALTH]);
}

#[test]
fn an_older_host_is_not_asked_for_a_review_or_a_release() {
    let client = Client::new(&[CATALOG_SWATCH_FILL_CAPABILITY], None);
    assert_eq!(code(review(&client)), "catalog.swatches.host_unsupported");
    assert_eq!(client.request_lines(), [HEALTH]);
    let client = Client::new(&[CATALOG_SWATCH_FILL_CAPABILITY], None);
    assert_eq!(code(release(&client)), "catalog.swatches.host_unsupported");
    assert_eq!(client.request_lines(), [HEALTH]);
}

#[test]
fn the_review_comes_from_the_host() {
    let answer = r##"{"rows":[{"master_id":"master-1","material":"PLA","filament_name":"Basic",
        "color_name":"Black","saved_at":"2026-08-27 22:28:39",
        "current":{"vendor":"eSUN","hex_color":"#1F2937","product_url":null,
            "default_weight":750,"is_discontinued":false},
        "released":null}],"released_times":["2026-08-27 22:28:38"]}"##;
    let client = Client::new(
        &[CATALOG_COLOR_REVIEW_CAPABILITY],
        Some(("200 OK", answer.to_string())),
    );
    let EditedCatalogColors {
        rows,
        released_times,
    } = review(&client).unwrap();
    assert_eq!(released_times, ["2026-08-27 22:28:38"]);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].current.default_weight, 750);
    assert_eq!(rows[0].released, None);
    assert_eq!(client.request_lines(), [HEALTH, REVIEW]);
}

#[test]
fn a_release_names_the_rows_as_they_were_shown() {
    let answer = r#"{"released_count":1,"skipped_count":0}"#;
    let client = Client::new(
        &[CATALOG_COLOR_REVIEW_CAPABILITY],
        Some(("200 OK", answer.to_string())),
    );
    let result = release(&client).unwrap();
    assert_eq!((result.released_count, result.skipped_count), (1, 0));
    let requests: Vec<_> = client.requests.try_iter().collect();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].0, RELEASE);
    assert_eq!(
        requests[1].1,
        r#"{"rows":[{"master_id":"master-1","saved_at":"2026-08-27 22:28:39"}]}"#
    );
}

#[test]
fn an_older_host_still_saves_a_color_the_user_chose() {
    let client = Client::new(&["catalog-brands-v1"], Some(("200 OK", "{}".to_string())));
    update(&client).unwrap();
    assert_eq!(client.request_lines(), [HEALTH, UPDATE]);
}

#[test]
fn a_fill_for_an_earlier_target_is_not_sent() {
    let mut client = Client::new(&[CATALOG_SWATCH_FILL_CAPABILITY], None);
    client.target.expected_target_generation += 1;
    assert_eq!(code(fill(&client)), "common.invalid_request");
    client.target.expected_target_generation -= 1;
    client.target.expected_library_id = " ".to_string();
    assert_eq!(code(fill(&client)), "common.invalid_request");
    assert!(client.request_lines().is_empty());
}

#[test]
fn the_host_receives_only_the_row_and_its_color() {
    let answer = r#"{"filled_count":0,"skipped_count":1}"#;
    let client = Client::new(
        &[CATALOG_SWATCH_FILL_CAPABILITY],
        Some(("200 OK", answer.to_string())),
    );
    let result = fill(&client).unwrap();
    assert_eq!((result.filled_count, result.skipped_count), (0, 1));
    let requests: Vec<_> = client.requests.try_iter().collect();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].0, FILL);
    assert_eq!(
        requests[1].1,
        r##"{"fills":[{"master_id":"master-1","hex_color":"#1F2937"}]}"##
    );
}

#[test]
fn a_lost_answer_is_uncertain_and_not_sent_again() {
    for answer in lost_answers() {
        let client = Client::new(&[CATALOG_SWATCH_FILL_CAPABILITY], answer.clone());
        assert_eq!(code(fill(&client)), "catalog.update.unconfirmed");
        assert_eq!(client.request_lines(), [HEALTH, FILL]);

        let client = Client::new(&[CATALOG_COLOR_REVIEW_CAPABILITY], answer.clone());
        assert_eq!(code(release(&client)), "catalog.update.unconfirmed");
        assert_eq!(client.request_lines(), [HEALTH, RELEASE]);

        let client = Client::new(&[], answer);
        assert_eq!(code(update(&client)), "catalog.update.unconfirmed");
        assert_eq!(client.request_lines(), [HEALTH, UPDATE]);
    }
}

#[test]
fn a_refusal_from_the_host_keeps_its_reason() {
    let answer = r#"{"code":"common.invalid_request","safe_detail":null,"diagnostic_id":null}"#;
    let client = Client::new(
        &[CATALOG_SWATCH_FILL_CAPABILITY],
        Some(("400 Bad Request", answer.to_string())),
    );
    assert_eq!(code(fill(&client)), "common.invalid_request");
    assert_eq!(code(update(&client)), "common.invalid_request");
}
