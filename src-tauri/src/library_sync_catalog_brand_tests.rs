use super::*;
use crate::backend::filament_database::FilamentDatabase;
use crate::companion_session::random_hex_token;
use crate::credential_store::CredentialStore;
use crate::library_sync_runtime_auth::LibrarySyncRuntimeAuth;
use crate::state::{CompanionRuntimeState, TrustedLanCompanionRuntime, TRUSTED_LAN_DEFAULT_PORT};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::mpsc;

const LIBRARY_ID: &str = "synthetic-brand-host";
pub(crate) const HEALTH: &str = "GET /api/v1/health HTTP/1.1";
const ADD: &str = "POST /api/v1/catalog/brands/spectrum HTTP/1.1";

pub(crate) struct Client {
    directory: PathBuf,
    pub(crate) state: AppState,
    pub(crate) target: HostCatalogTarget,
    pub(crate) requests: mpsc::Receiver<(String, String)>,
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

impl Client {
    /// Pairs a Client with a Host that gives `answer` to everything except
    /// health. `None` closes the connection without an answer.
    pub(crate) fn new(
        capabilities: &'static [&'static str],
        answer: Option<(&'static str, String)>,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let (sender, requests) = mpsc::channel();
        // The thread ends with the test process.
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() <= 2 {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                }
                let mut payload = vec![0; length];
                reader.read_exact(&mut payload).unwrap();
                let request = request.trim().to_string();
                let answer = if request == HEALTH {
                    let health = serde_json::json!({"ok": true, "api_version": "v1",
                        "capabilities": capabilities, "auth_mode": "pairing-session",
                        "access_mode": "trusted-lan", "library_id": LIBRARY_ID,
                        "device_name": "Synthetic brand Host", "sync_mode": "HOST"});
                    Some(("200 OK", health.to_string()))
                } else {
                    answer.clone()
                };
                let _ = sender.send((request, String::from_utf8(payload).unwrap()));
                if let Some((status, body)) = answer {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            }
        });

        let directory =
            std::env::temp_dir().join(format!("catalog-brand-client-{}", random_hex_token(16)));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("client.db");
        let db = FilamentDatabase::open(&path).unwrap();
        db.apply_schema().unwrap();
        let mut settings = db.get_library_sync_settings().unwrap();
        settings.mode = "CLIENT".to_string();
        settings.library_id = LIBRARY_ID.to_string();
        settings.host_base_url = Some(base_url.clone());
        let generation = db
            .save_library_sync_settings(&settings)
            .unwrap()
            .target_generation;
        drop(db);
        let state = AppState {
            db_path: path.to_string_lossy().into_owned(),
            companion: CompanionRuntimeState::new(TrustedLanCompanionRuntime::new(
                TRUSTED_LAN_DEFAULT_PORT,
            )),
            credentials: CredentialStore::in_memory(),
            library_sync_auth: LibrarySyncRuntimeAuth::new(),
        };
        state
            .library_sync_auth
            .replace_authenticated(&base_url, "session", "csrf", "device")
            .unwrap();
        Self {
            directory,
            state,
            target: HostCatalogTarget {
                base_url,
                expected_library_id: LIBRARY_ID.to_string(),
                expected_target_generation: generation,
            },
            requests,
        }
    }

    fn list(&self) -> Result<Vec<CatalogBrandSummary>, String> {
        list_library_sync_host_catalog_brands_blocking(&self.state, &self.target)
    }

    fn preview(&self) -> Result<CatalogBrandPreview, String> {
        preview_library_sync_host_catalog_brand_blocking(&self.state, &self.target, "spectrum")
    }

    fn add(&self) -> Result<CatalogBrandAddResult, String> {
        add_library_sync_host_catalog_brand_blocking(
            &self.state,
            &self.target,
            "spectrum",
            "7".to_string(),
        )
    }

    pub(crate) fn request_lines(&self) -> Vec<String> {
        self.requests.try_iter().map(|(line, _)| line).collect()
    }
}

pub(crate) fn code<T: std::fmt::Debug>(result: Result<T, String>) -> String {
    let error: serde_json::Value = serde_json::from_str(&result.unwrap_err()).unwrap();
    error["code"].as_str().unwrap().to_string()
}

#[test]
fn an_older_host_is_never_asked_for_brands() {
    let client = Client::new(&["catalog-refresh-jobs-v1"], None);
    assert_eq!(code(client.list()), "catalog.brands.host_unsupported");
    assert_eq!(code(client.preview()), "catalog.brands.host_unsupported");
    assert_eq!(code(client.add()), "catalog.brands.host_unsupported");
    assert_eq!(client.request_lines(), [HEALTH; 3]);
}

#[test]
fn a_choice_made_for_an_earlier_target_is_not_sent() {
    let mut client = Client::new(&[CATALOG_BRANDS_CAPABILITY], None);
    client.target.expected_target_generation += 1;
    assert_eq!(code(client.list()), "common.invalid_request");
    assert_eq!(code(client.preview()), "common.invalid_request");
    assert_eq!(code(client.add()), "common.invalid_request");
    client.target.expected_target_generation -= 1;
    client.target.expected_library_id = " ".to_string();
    assert_eq!(code(client.add()), "common.invalid_request");
    assert!(client.request_lines().is_empty());
}

#[test]
fn brands_are_added_on_the_host_with_the_previewed_version() {
    let answer = r#"{"slug":"spectrum","name":"Spectrum","added_count":3}"#;
    let client = Client::new(
        &[CATALOG_BRANDS_CAPABILITY],
        Some(("200 OK", answer.to_string())),
    );
    assert_eq!(client.add().unwrap().added_count, 3);
    let requests: Vec<_> = client.requests.try_iter().collect();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1], (ADD.to_string(), r#"{"version":"7"}"#.into()));
}

#[test]
fn a_lost_answer_is_reported_as_uncertain_and_not_sent_again() {
    for answer in [
        None,
        Some(("500 Internal Server Error", String::new())),
        Some(("200 OK", "not JSON".to_string())),
    ] {
        let client = Client::new(&[CATALOG_BRANDS_CAPABILITY], answer);
        assert_eq!(code(client.add()), "catalog.brands.unconfirmed");
        assert_eq!(client.request_lines(), [HEALTH, ADD]);
    }
}

#[test]
fn a_refusal_from_the_host_keeps_its_reason() {
    let answer = r#"{"code":"catalog.brands.changed","safe_detail":null,"diagnostic_id":null}"#;
    let client = Client::new(
        &[CATALOG_BRANDS_CAPABILITY],
        Some(("400 Bad Request", answer.to_string())),
    );
    assert_eq!(code(client.add()), "catalog.brands.changed");
    assert_eq!(code(client.preview()), "catalog.brands.changed");
}
