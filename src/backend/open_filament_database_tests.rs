use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{brand_catalog, parse, CatalogBrandSummary, Source, MAX_RESPONSE_BYTES};
use crate::backend::database_result::InventoryError;

fn code(error: InventoryError) -> &'static str {
    match error {
        InventoryError::InvalidOperation { code, .. } => code,
        other => panic!("expected a coded error, got {other:?}"),
    }
}

/// Serves the given paths and reports each request. Other paths get 404.
fn serve(responses: Vec<(&'static str, &'static str, String)>) -> (Source, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let source = Source::new(&format!("http://{}", listener.local_addr().unwrap()));
    let responses: HashMap<_, _> = responses
        .into_iter()
        .map(|(path, status, body)| (path, (status, body)))
        .collect();
    let (requests, received) = mpsc::channel();
    // The thread ends with the test process.
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.expect("accept");
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).expect("request line");
            let path = line.split(' ').nth(1).unwrap_or_default().to_string();
            while reader.read_line(&mut line).expect("header") > 2 {}
            let (status, body) = responses
                .get(path.as_str())
                .cloned()
                .unwrap_or(("404 Not Found", String::new()));
            let _ = requests.send(path);
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (source, received)
}

fn variant(id: &str, name: &str) -> Value {
    json!({"id": id, "filament_id": "pla", "name": name, "color_hex": "#a1b2c3", "discontinued": false})
}

fn size(variant_id: &str, weight: i64, diameter: f64) -> Value {
    json!({"variant_id": variant_id, "filament_weight": weight, "diameter": diameter,
           "empty_spool_weight": 140, "discontinued": false})
}

fn brand_file(variants: Vec<Value>, sizes: Vec<Value>) -> Value {
    json!({
        "version": "2026.12.26",
        "generated_at": "2026-12-26T22:16:41Z",
        "brand": {"id": "b", "name": "Test  Brand", "slug": "test_brand", "origin": "NO"},
        "materials": [],
        "filaments": [
            {"id": "pla", "name": "PLA Basic", "material": "PLA", "discontinued": false},
            {"id": "old", "name": "PLA Old", "material": "PLA", "discontinued": true}
        ],
        "variants": variants,
        "sizes": sizes,
        "purchase_links": []
    })
}

fn catalog(variants: Vec<Value>, sizes: Vec<Value>) -> super::BrandCatalog {
    let file = serde_json::from_value(brand_file(variants, sizes)).expect("brand file");
    brand_catalog("test_brand", file).expect("brand catalog")
}

#[test]
fn brand_list_hides_empty_and_separately_maintained_brands() {
    let index = json!({"version": "2026.12.26", "count": 5, "brands": [
        {"name": "Spectrum", "slug": "spectrum", "material_count": 3},
        {"name": "Bambu Lab", "slug": "bambu_lab", "material_count": 9},
        {"name": "eSUN 3D", "slug": "esun_3d", "material_count": 9},
        {"name": "igus", "slug": "igus", "material_count": 0},
        {"name": "add-north", "slug": "add_north", "material_count": 2},
        {"name": "Odd path", "slug": "../odd", "material_count": 2}
    ]});
    let (source, requests) = serve(vec![(
        "/api/v1/brands/index.json",
        "200 OK",
        index.to_string(),
    )]);

    let brands = source.brands().expect("brands");
    let expected = [("add_north", "add-north"), ("spectrum", "Spectrum")].map(|(slug, name)| {
        CatalogBrandSummary {
            slug: slug.to_string(),
            name: name.to_string(),
        }
    });
    assert_eq!(*brands, expected);

    source.brands().expect("cached brands");
    assert_eq!(requests.try_iter().count(), 1);
}

#[test]
fn a_brand_is_fetched_once_for_the_preview_and_the_insert() {
    let body = brand_file(vec![variant("v", "Red")], vec![size("v", 1000, 1.75)]).to_string();
    let (source, requests) = serve(vec![("/json/brands/test_brand.json", "200 OK", body)]);

    let brand = source.brand("test_brand").expect("brand");
    assert_eq!(brand.name, "Test Brand");
    assert_eq!(brand.version, "2026.12.26");
    source.brand("test_brand").expect("cached brand");
    assert_eq!(requests.try_iter().count(), 1);

    // Another brand must not be answered from the cached one.
    assert_eq!(
        code(source.brand("other").unwrap_err()),
        "catalog.brands.changed"
    );
}

#[test]
fn bambu_esun_and_unsafe_slugs_are_refused_without_a_request() {
    let (source, requests) = serve(Vec::new());
    for slug in [
        "bambu_lab",
        "esun_3d",
        "esun",
        "",
        "../x",
        "a/b",
        "A",
        "a?b",
    ] {
        let error = source.brand(slug).expect_err(slug);
        assert_eq!(code(error), "common.invalid_request", "{slug}");
    }
    assert_eq!(requests.try_iter().count(), 0);
}

#[test]
fn failures_are_reported_and_not_cached() {
    let (source, requests) = serve(vec![
        ("/api/v1/brands/index.json", "503 Busy", String::new()),
        ("/json/brands/html.json", "200 OK", "<html>".to_string()),
        ("/json/brands/moved.json", "302 Found", String::new()),
        // The file is about another brand than the one asked for.
        (
            "/json/brands/wrong.json",
            "200 OK",
            brand_file(Vec::new(), Vec::new()).to_string(),
        ),
    ]);
    for _ in 0..2 {
        assert_eq!(
            code(source.brands().unwrap_err()),
            "catalog.brands.unavailable"
        );
    }
    assert_eq!(requests.try_iter().count(), 2);
    for slug in ["html", "moved", "wrong"] {
        assert_eq!(
            code(source.brand(slug).unwrap_err()),
            "catalog.brands.unavailable",
            "{slug}"
        );
    }
}

#[test]
fn responses_are_limited_in_size_and_time() {
    let deadline = Instant::now() + Duration::from_secs(60);
    let too_large = io::repeat(b' ').take(MAX_RESPONSE_BYTES as u64 + 1);
    let error = parse::<Value>(too_large, deadline).unwrap_err();
    assert!(error.to_string().contains("more data than expected"));

    let error = parse::<Value>(io::repeat(b' '), Instant::now()).unwrap_err();
    assert!(error.to_string().contains("took too long"));
}

#[test]
fn discontinued_and_wide_filament_is_left_out() {
    let mut old_series = variant("old-series", "Blue");
    old_series["filament_id"] = json!("old");
    let mut old_color = variant("old-color", "Green");
    old_color["discontinued"] = json!(true);
    let mut old_size = size("old-size", 1000, 1.75);
    old_size["discontinued"] = json!(true);

    let brand = catalog(
        vec![
            variant("kept", "Red"),
            old_series,
            old_color,
            variant("old-size", "Yellow"),
            variant("wide", "Black"),
        ],
        vec![
            size("kept", 1000, 1.75),
            size("old-series", 1000, 1.75),
            size("old-color", 1000, 1.75),
            old_size,
            size("wide", 1000, 2.85),
        ],
    );
    let names: Vec<_> = brand.colors.iter().map(|color| &color.color_name).collect();
    assert_eq!(names, ["Red"]);
    assert_eq!(brand.left_out_count, 4);
}

#[test]
fn weight_is_the_roll_closest_to_one_kilogram() {
    let cases = [
        (vec![5000, 1000, 250], 1000),
        (vec![250, 750, 2000], 750),
        (vec![1100, 2500], 1100),
        (vec![1500, 500], 500),
        (vec![3000], 3000),
    ];
    for (weights, expected) in cases {
        let sizes = weights
            .iter()
            .map(|weight| size("v", *weight, 1.75))
            // The wide roll must not decide the weight.
            .chain([size("v", 1000, 2.85)])
            .collect();
        let brand = catalog(vec![variant("v", "Red")], sizes);
        assert_eq!(brand.colors[0].default_weight, expected, "{weights:?}");
    }
}

#[test]
fn swatches_keep_every_color_of_the_filament() {
    let swatch = |changes: Value| {
        let mut variant = variant("v", "Red");
        for (key, value) in changes.as_object().unwrap() {
            variant[key] = value.clone();
        }
        let brand = catalog(vec![variant], vec![size("v", 1000, 1.75)]);
        brand.colors[0].hex_color.clone()
    };
    let two = json!(["#111111", "#abcdef", "#111111"]);
    assert_eq!(swatch(json!({})).as_deref(), Some("#A1B2C3"));
    assert_eq!(
        swatch(json!({"color_hexes": two, "traits": {"coextruded": true}})).as_deref(),
        Some("multi(#111111,#ABCDEF)")
    );
    assert_eq!(
        swatch(json!({"color_hexes": two, "traits": {"gradual_color_change": true}})).as_deref(),
        Some("gradient(#111111,#ABCDEF)")
    );
    assert_eq!(
        swatch(json!({"color_hexes": ["#111111"]})).as_deref(),
        Some("#A1B2C3")
    );
    assert_eq!(swatch(json!({"color_hex": "url(x)"})), None);
    assert_eq!(swatch(json!({"color_hex": null})), None);
}
