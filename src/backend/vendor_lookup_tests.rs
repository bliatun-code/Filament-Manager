use super::{
    build_esun_scoped_snapshot, build_esun_source_discovery, fetch_esun_graphql_catalog_under_gate,
    fetch_text_under_gate, has_cloudflare_challenge, infer_material, is_anti_bot_response,
    is_esun_test_product, normalize_esun_swatch_value, parse_esun_graphql_catalog_response,
    read_esun_response_body, validate_esun_graphql_http_response,
    validate_single_esun_material_filter, with_esun_registry_fallback, EsunGraphqlHttpError,
    EsunGraphqlRequestGate, ESUN_DISCOVERY_QUERY, ESUN_GRAPHQL_MAX_REQUESTS_PER_OPERATION,
    ESUN_MAGENTO_GRAPHQL_URL, ESUN_MAX_RESPONSE_BYTES, ESUN_SCOPED_CATALOG_QUERY, ESUN_USER_AGENT,
};
use reqwest::blocking::Client;
use reqwest::Url;
use std::io::{self, BufRead, BufReader, Cursor, Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::{Duration, Instant};

const COMPLETE_MAGENTO_FIXTURE: &str = r##"
{
  "data": {
    "categoryList": [
      {
        "url_key": "filaments",
        "products": {
          "total_count": 4,
          "page_info": {
            "current_page": 1,
            "total_pages": 1,
            "page_size": 200
          },
          "items": [
            {
              "__typename": "ConfigurableProduct",
              "uid": "pla-uid",
              "sku": "PLA-HS",
              "name": "eSUN ePLA+HS Filament",
              "url_key": "epla-hs-product",
              "url_suffix": "",
              "image": { "url": "https://www.esun3d.com/media/pla.jpg" },
              "configurable_options": [
                {
                  "attribute_code": "color",
                  "label": "Color",
                  "values": [
                    { "label": "White", "swatch_data": { "value": "#ffffff" } },
                    { "label": "Black", "swatch_data": { "value": "#000000" } }
                  ]
                }
              ]
            },
            {
              "__typename": "SimpleProduct",
              "uid": "petg-uid",
              "sku": "PETG-HS",
              "name": "eSUN ePETG+HS Filament",
              "url_key": "epetg-hs-product",
              "url_suffix": null,
              "image": { "url": "https://www.esun3d.com/media/petg.jpg" },
              "configurable_options": []
            },
            {
              "__typename": "SimpleProduct",
              "uid": "pa12-uid",
              "sku": "PA12-CF",
              "name": "eSUN ePA12-CF Filament",
              "url_key": "epa12-cf-product",
              "url_suffix": "",
              "configurable_options": []
            },
            {
              "__typename": "SimpleProduct",
              "uid": "resin-uid",
              "sku": "RESIN-ABS",
              "name": "eSUN eResin ABS Pro",
              "url_key": "eresin-abs-product",
              "url_suffix": "",
              "configurable_options": []
            }
          ]
        }
      }
    ]
  }
}
"##;

#[test]
fn esun_graphql_operations_are_one_bounded_request_against_official_category() {
    assert_eq!(ESUN_GRAPHQL_MAX_REQUESTS_PER_OPERATION, 1);
    assert_eq!(ESUN_MAGENTO_GRAPHQL_URL, "https://www.esun3d.com/graphql");
    assert_eq!(
        ESUN_USER_AGENT,
        format!(
            "BambuFilamentManager/{} (+local catalog maintenance)",
            crate::backend::app_metadata::APP_VERSION
        )
    );
    assert!(!ESUN_USER_AGENT.contains("Mozilla"));
    for query in [ESUN_DISCOVERY_QUERY, ESUN_SCOPED_CATALOG_QUERY] {
        assert!(query.contains("categoryList"));
        assert!(query.contains("url_key: { eq: \"filaments\" }"));
        assert!(query.contains("pageSize: $pageSize"));
        assert!(query.contains("currentPage: 1"));
        assert!(query.contains("__typename"));
    }
}

#[test]
fn discovery_uses_complete_listing_without_fetching_details_or_resin() {
    let products =
        parse_esun_graphql_catalog_response(COMPLETE_MAGENTO_FIXTURE).expect("valid fixture");
    let discovery = build_esun_source_discovery(&products).expect("discovery");

    assert_eq!(discovery.products_discovered, 4);
    assert_eq!(discovery.detail_fetches, 0);
    assert_eq!(
        discovery.discovered_materials,
        vec!["PLA".to_string(), "PETG".to_string(), "PA12".to_string()]
    );
    assert!(discovery.output.contains("one bounded request"));
}

#[test]
fn scoped_refresh_filters_one_exact_material_and_reads_magento_swatches() {
    let products =
        parse_esun_graphql_catalog_response(COMPLETE_MAGENTO_FIXTURE).expect("valid fixture");
    let snapshot = build_esun_scoped_snapshot(products, "PLA").expect("PLA snapshot");

    assert_eq!(snapshot.handles_found, 1);
    assert_eq!(snapshot.products_processed, 1);
    assert_eq!(snapshot.detail_fetches, 0);
    assert_eq!(snapshot.entries.len(), 2);
    assert!(snapshot.entries.iter().all(|entry| entry.material == "PLA"));
    assert_eq!(snapshot.entries[0].color_name, "White");
    assert_eq!(snapshot.entries[0].hex_color.as_deref(), Some("#FFFFFF"));
    assert_eq!(
        snapshot.entries[0].product_url,
        "https://www.esun3d.com/epla-hs-product"
    );
}

#[test]
fn refresh_and_discovery_ignore_the_test_copies_esun_has_published() {
    let mut products =
        parse_esun_graphql_catalog_response(COMPLETE_MAGENTO_FIXTURE).expect("valid fixture");
    for product in &mut products {
        if infer_material(&product.name) == "PETG" {
            product.name = "eSUN PLA-Matte---test-test 1.75mm 3D Filament".to_string();
        }
    }

    let discovery = build_esun_source_discovery(&products).expect("discovery");
    assert_eq!(discovery.discovered_materials, ["PLA", "PA12"]);
    let snapshot = build_esun_scoped_snapshot(products, "PLA").expect("PLA snapshot");
    assert_eq!(snapshot.handles_found, 1);
    assert!(snapshot
        .entries
        .iter()
        .all(|entry| !entry.filament_name.contains("test")));

    for name in ["eSUN PLA-Matte Latest Filament", "eSUN PETG+HS Filament"] {
        assert!(!is_esun_test_product(name), "{name}");
    }
}

#[test]
fn scoped_refresh_requires_exactly_one_supported_material_before_network_work() {
    assert!(validate_single_esun_material_filter(&[]).is_err());
    assert!(
        validate_single_esun_material_filter(&["PLA".to_string(), "PETG".to_string()]).is_err()
    );
    assert!(validate_single_esun_material_filter(&["PAHT".to_string()]).is_err());
    assert_eq!(
        validate_single_esun_material_filter(&["PEEK".to_string()]).expect("supported"),
        "PEEK"
    );
}

#[test]
fn graphql_parser_fails_closed_on_partial_or_empty_catalogs() {
    let partial = r#"
      {"data":{"categoryList":[{"url_key":"filaments","products":{
        "total_count":2,
        "page_info":{"current_page":1,"total_pages":1,"page_size":200},
        "items":[{"uid":"one","sku":"ONE","name":"ePLA Filament","url_key":"epla-product","url_suffix":""}]
      }}]}}
    "#;
    let empty = r#"
      {"data":{"categoryList":[{"url_key":"filaments","products":{
        "total_count":0,
        "page_info":{"current_page":1,"total_pages":0,"page_size":200},
        "items":[]
      }}]}}
    "#;

    assert!(parse_esun_graphql_catalog_response(partial)
        .expect_err("partial must fail")
        .contains("partial catalog"));
    assert!(parse_esun_graphql_catalog_response(empty)
        .expect_err("empty must fail")
        .contains("zero filament products"));
}

#[test]
fn scoped_refresh_rejects_configurable_products_without_color_options() {
    let response = r#"
      {"data":{"categoryList":[{"url_key":"filaments","products":{
        "total_count":1,
        "page_info":{"current_page":1,"total_pages":1,"page_size":200},
        "items":[{
          "__typename":"ConfigurableProduct",
          "uid":"pla-one",
          "sku":"PLA-ONE",
          "name":"eSUN ePLA Filament",
          "url_key":"epla-one",
          "url_suffix":"",
          "configurable_options":[]
        }]
      }}]}}
    "#;
    let products = parse_esun_graphql_catalog_response(response).expect("complete listing");

    let error = build_esun_scoped_snapshot(products, "PLA")
        .expect_err("missing configurable colors must fail closed");
    assert!(error.contains("omitted the color options"));
}

#[test]
fn graphql_parser_rejects_duplicate_product_identities_and_urls() {
    let duplicate = r#"
      {"data":{"categoryList":[{"url_key":"filaments","products":{
        "total_count":2,
        "page_info":{"current_page":1,"total_pages":1,"page_size":200},
        "items":[
          {"__typename":"SimpleProduct","uid":"same","sku":"ONE","name":"ePLA Filament","url_key":"epla","url_suffix":""},
          {"__typename":"SimpleProduct","uid":"same","sku":"TWO","name":"ePETG Filament","url_key":"epetg","url_suffix":""}
        ]
      }}]}}
    "#;

    assert!(parse_esun_graphql_catalog_response(duplicate)
        .expect_err("duplicate identity must fail")
        .contains("duplicate product identities"));
}

#[test]
fn graphql_parser_fails_closed_on_reported_errors() {
    let response = r#"{
      "errors":[{"message":"The request was rejected"}],
      "data":null
    }"#;

    let error = parse_esun_graphql_catalog_response(response).expect_err("errors must fail");
    assert!(error.contains("The request was rejected"));
    assert!(error.contains("local catalog data stays unchanged"));
}

#[test]
fn http_validation_treats_html_challenges_and_rate_limits_as_blocking() {
    assert!(matches!(
        validate_esun_graphql_http_response(
            200,
            "text/html; charset=utf-8",
            false,
            "<!doctype html><title>Just a moment</title>"
        ),
        Err(EsunGraphqlHttpError::Blocked(_))
    ));
    assert!(matches!(
        validate_esun_graphql_http_response(429, "application/json", false, "{}"),
        Err(EsunGraphqlHttpError::Blocked(_))
    ));
    assert!(matches!(
        validate_esun_graphql_http_response(503, "application/json", false, "{}"),
        Err(EsunGraphqlHttpError::Failed(_))
    ));
    assert!(validate_esun_graphql_http_response(200, "application/json", false, "{}").is_ok());
    assert!(is_anti_bot_response(
        200,
        "<html><title>access denied</title></html>"
    ));
    assert!(is_anti_bot_response(
        200,
        "<html>verify you are human</html>"
    ));
    assert!(is_anti_bot_response(403, ""));
}

#[test]
fn ordinary_html_errors_do_not_trigger_an_access_cooldown() {
    // A Cloudflare footer also appears on ordinary error pages; it is not a challenge.
    let not_found =
        "<!doctype html><html><title>404 Not Found</title><footer>Cloudflare</footer></html>";
    let error = validate_esun_graphql_http_response(404, "text/html", false, not_found)
        .expect_err("a missing endpoint must fail");
    assert!(matches!(error, EsunGraphqlHttpError::Failed(_)));
    let message = error.into_message();
    assert!(message.contains("HTTP 404 (Not Found)"));
    assert!(message.contains("does not start an access cooldown"));
    assert!(!is_anti_bot_response(404, &not_found.to_ascii_lowercase()));

    for status in [400, 405, 500, 502] {
        assert!(matches!(
            validate_esun_graphql_http_response(
                status,
                "text/html",
                false,
                "<html>Server error</html>"
            ),
            Err(EsunGraphqlHttpError::Failed(_))
        ));
    }
}

#[test]
fn successful_html_is_a_format_error_unless_it_contains_a_challenge() {
    for content_type in ["text/html", "application/json"] {
        assert!(matches!(
            validate_esun_graphql_http_response(
                200,
                content_type,
                false,
                "<!doctype html><html>eSUN store</html>"
            ),
            Err(EsunGraphqlHttpError::Failed(_))
        ));
    }
    for status in [200, 404] {
        for body in [
            "<html><title>Just a moment</title></html>",
            "<script src=\"/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1\"></script>",
        ] {
            assert!(matches!(
                validate_esun_graphql_http_response(status, "text/html", false, body),
                Err(EsunGraphqlHttpError::Blocked(_))
            ));
        }
    }
}

#[test]
fn cloudflare_challenge_header_distinguishes_access_restriction_from_missing_endpoint() {
    let mut headers = reqwest::header::HeaderMap::new();
    assert!(!has_cloudflare_challenge(&headers));
    headers.insert(
        "cf-mitigated",
        reqwest::header::HeaderValue::from_static("challenge"),
    );
    let challenge = has_cloudflare_challenge(&headers);
    assert!(challenge);
    let error = validate_esun_graphql_http_response(404, "text/html", challenge, "<html></html>")
        .expect_err("a challenge may also return HTTP 404");
    assert!(matches!(error, EsunGraphqlHttpError::Blocked(_)));
    assert!(error.into_message().contains("Cloudflare challenged"));

    let json = r#"{"text":"<title>Just a moment</title> Verify you are human"}"#;
    assert!(validate_esun_graphql_http_response(200, "application/json", false, json).is_ok());
    assert!(matches!(
        validate_esun_graphql_http_response(404, "application/json", false, json),
        Err(EsunGraphqlHttpError::Failed(_))
    ));

    let ordinary_page = r#"<html><title>Not Found</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>"#;
    assert!(matches!(
        validate_esun_graphql_http_response(404, "text/html", false, ordinary_page),
        Err(EsunGraphqlHttpError::Failed(_))
    ));
}

#[test]
fn esun_registry_is_only_used_when_the_primary_source_fails() {
    let direct = with_esun_registry_fallback(Ok("direct"), || panic!("primary source succeeded"));
    assert_eq!(direct.unwrap(), "direct");

    let fallback = with_esun_registry_fallback(Err("HTTP 403".to_string()), || Ok("supplemental"));
    assert_eq!(fallback.unwrap(), "supplemental");

    let failure = with_esun_registry_fallback::<()>(Err("HTTP 403".to_string()), || {
        Err("no verified PET entries".to_string())
    })
    .unwrap_err();
    assert!(failure.contains("Primary eSUN source: HTTP 403"));
    assert!(failure.contains("TigerTag registry: no verified PET entries"));
}

#[test]
fn material_inference_covers_all_official_families_longest_first() {
    let cases = [
        ("eSUN eTPU-95A Filament", "TPU"),
        ("eSUN TPE Filament", "TPE"),
        ("eSUN PVA Water Soluble Support for PLA", "PVA"),
        ("eSUN ePLA+HS Filament", "PLA"),
        ("eSUN ePETG+HS Filament", "PETG"),
        ("eSUN PET-CF Filament", "PET"),
        ("eSUN ePEEK Filament", "PEEK"),
        ("eSUN PEBA Filament", "PEBA"),
        ("eSUN PC-ABS Filament", "PC"),
        ("eSUN ePA12-CF Filament", "PA12"),
        ("eSUN ePA-CF Filament", "PA"),
        ("eSUN HIPS Filament", "HIPS"),
        ("eSUN eASA Filament", "ASA"),
        ("eSUN ABS+ Filament", "ABS"),
    ];

    for (title, expected) in cases {
        assert_eq!(infer_material(title), expected, "{title}");
    }
    assert_eq!(infer_material("eSUN eResin ABS Pro"), "UNKNOWN");
    assert_eq!(infer_material("eSUN PAHT-CF Filament"), "PA");
}

#[test]
fn normalize_esun_swatch_value_accepts_semicolon_multi_color_values() {
    assert_eq!(
        normalize_esun_swatch_value("#e68e5c;ec578e").as_deref(),
        Some("multi(#E68E5C,#EC578E)")
    );
}

#[test]
fn normalize_esun_color_name_repairs_known_magic_green_typos() {
    assert_eq!(
        super::normalize_esun_color_name_for_catalog("FUCHSIA GREEH", "PLA", "PLA-Silk Magic"),
        "FUCHSIA GREEN"
    );
    assert_eq!(
        super::normalize_esun_color_name_for_catalog("GRREN PURPLE", "PLA", "PLA-Silk Magic"),
        "GREEN PURPLE"
    );
}

#[test]
fn response_body_is_kept_up_to_the_size_limit_and_cut_after_it() {
    let deadline = Instant::now() + Duration::from_secs(60);

    let exact = vec![b'a'; ESUN_MAX_RESPONSE_BYTES];
    let body = read_esun_response_body(Cursor::new(exact), deadline).expect("exact limit");
    assert_eq!(body.text.len(), ESUN_MAX_RESPONSE_BYTES);
    assert!(!body.truncated);

    let too_large = io::repeat(b'a').take(ESUN_MAX_RESPONSE_BYTES as u64 + 1);
    let body = read_esun_response_body(too_large, deadline).expect("one byte too many");
    assert_eq!(body.text.len(), ESUN_MAX_RESPONSE_BYTES);
    assert!(body.truncated);
}

#[test]
fn response_body_with_invalid_utf8_stays_readable() {
    let deadline = Instant::now() + Duration::from_secs(60);
    let body = read_esun_response_body(Cursor::new(b"Gr\xfcn".to_vec()), deadline).unwrap();
    assert_eq!(body.text, "Gr\u{fffd}n");
    assert!(!body.truncated);
}

#[test]
fn response_body_that_trickles_in_stops_at_the_deadline() {
    struct Trickle;
    impl Read for Trickle {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            thread::sleep(Duration::from_millis(5));
            buffer[0] = b'a';
            Ok(1)
        }
    }

    // The byte cap only keeps this test finite if the deadline is ignored.
    let error = read_esun_response_body(
        Trickle.take(2_000),
        Instant::now() + Duration::from_millis(50),
    )
    .expect_err("a slow response must not run on");
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
}

/// Answers one request without declaring a length, then sends up to `padding`
/// more bytes. The thread returns whether the client hung up before the end.
fn respond_once(head: &str, body_start: &str, padding: usize) -> (Url, thread::JoinHandle<bool>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let start = format!("HTTP/1.1 {head}\r\nConnection: close\r\n\r\n{body_start}");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let timeout = Some(Duration::from_secs(20));
        stream.set_read_timeout(timeout).unwrap();
        stream.set_write_timeout(timeout).unwrap();

        let mut request = BufReader::new(stream.try_clone().unwrap());
        let mut length = 0;
        loop {
            let mut line = String::new();
            request.read_line(&mut line).expect("request header");
            if line.trim().is_empty() {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap();
            }
        }
        request
            .read_exact(&mut vec![0; length])
            .expect("request body");

        let chunk = vec![b' '; 64 * 1024];
        stream.write_all(start.as_bytes()).expect("response start");
        (0..padding / chunk.len()).any(|_| match stream.write_all(&chunk) {
            Ok(()) => false,
            Err(error) => {
                let stuck = [io::ErrorKind::TimedOut, io::ErrorKind::WouldBlock];
                assert!(!stuck.contains(&error.kind()), "the client never hung up");
                true
            }
        })
    });
    (url, server)
}

/// Far more than the system buffers. Windows has accepted 32 MiB before the
/// client hung up, and the server then saw no error.
const OVERSIZED_PADDING: usize = 256 * 1024 * 1024;

fn oversized_response(head: &str, body_start: &str) -> (Url, thread::JoinHandle<bool>) {
    respond_once(head, body_start, OVERSIZED_PADDING)
}

fn local_client() -> Client {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .build()
        .unwrap()
}

#[test]
fn responses_within_the_limit_are_returned_whole() {
    let mut gate = EsunGraphqlRequestGate::default();
    let page = "<html>eSUN PLA</html>";
    let (url, server) = respond_once("200 OK\r\nContent-Type: text/html", page, 0);
    let text = fetch_text_under_gate(&local_client(), &mut gate, &url);
    assert_eq!(text.as_deref(), Ok(page));
    assert!(!server.join().unwrap());

    let mut gate = EsunGraphqlRequestGate::default();
    let head = "200 OK\r\nContent-Type: application/json";
    let (url, server) = respond_once(head, COMPLETE_MAGENTO_FIXTURE, 0);
    let text = fetch_esun_graphql_catalog_under_gate(
        &local_client(),
        &mut gate,
        url.as_str(),
        ESUN_DISCOVERY_QUERY,
    );
    assert_eq!(text.as_deref(), Ok(COMPLETE_MAGENTO_FIXTURE));
    assert!(!server.join().unwrap());
}

#[test]
fn oversized_store_page_is_refused_without_a_cooldown() {
    let (url, server) = oversized_response("200 OK\r\nContent-Type: text/html", "<html>");
    let mut gate = EsunGraphqlRequestGate::default();
    let error = fetch_text_under_gate(&local_client(), &mut gate, &url).unwrap_err();

    assert!(error.contains("size limit"), "{error}");
    assert!(server.join().unwrap(), "the rest must stay unread");
    assert!(gate.last_request_finished.is_some());
    assert!(gate.blocked_until.is_none());
}

#[test]
fn oversized_catalog_response_is_refused_without_a_cooldown() {
    let head = "200 OK\r\nContent-Type: application/json";
    let (url, server) = oversized_response(head, "{\"data\":");
    let mut gate = EsunGraphqlRequestGate::default();
    let error = fetch_esun_graphql_catalog_under_gate(
        &local_client(),
        &mut gate,
        url.as_str(),
        ESUN_DISCOVERY_QUERY,
    )
    .unwrap_err();

    assert!(error.contains("size limit"), "{error}");
    assert!(error.contains("local catalog data stays unchanged"));
    assert!(server.join().unwrap(), "the rest must stay unread");
    assert!(gate.last_request_finished.is_some());
    assert!(gate.blocked_until.is_none());
}

#[test]
fn oversized_access_challenge_still_starts_the_cooldown() {
    let challenge_page = "<html><title>Just a moment...</title>";
    for (head, body_start) in [
        ("403 Forbidden\r\nContent-Type: text/html", "<html>"),
        ("200 OK\r\nContent-Type: text/html", challenge_page),
        (
            "200 OK\r\nContent-Type: text/html\r\ncf-mitigated: challenge",
            "<html>",
        ),
    ] {
        let (url, server) = oversized_response(head, body_start);
        let mut gate = EsunGraphqlRequestGate::default();
        let error = fetch_text_under_gate(&local_client(), &mut gate, &url).unwrap_err();
        assert!(error.contains("anti-bot"), "{head}: {error}");
        assert!(gate.blocked_until.is_some(), "{head}");
        assert!(server.join().unwrap(), "{head}");

        let (url, server) = oversized_response(head, body_start);
        let mut gate = EsunGraphqlRequestGate::default();
        fetch_esun_graphql_catalog_under_gate(
            &local_client(),
            &mut gate,
            url.as_str(),
            ESUN_DISCOVERY_QUERY,
        )
        .unwrap_err();
        assert!(gate.blocked_until.is_some(), "{head}");
        assert!(server.join().unwrap(), "{head}");
    }
}
