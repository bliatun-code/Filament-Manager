use crate::backend::filament_database::TrustedLanPairedBrowserRow;
use crate::desktop_build::BuildKind;
use crate::local_blocking_executor::run_local_blocking;
use crate::state::AppState;
use crate::with_db;
use axum::http::HeaderMap;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};

#[derive(Clone, Serialize, Debug, PartialEq)]
struct DesktopBuild {
    app_version: String,
    build_number: String,
    build_kind: BuildKind,
}

/// Self-reported display metadata, scoped to a successfully paired device.
/// It confers no permissions and disappears on Host restart.
#[derive(Clone, Default)]
pub(crate) struct ReportedBuilds(Arc<Mutex<BTreeMap<String, DesktopBuild>>>);

impl ReportedBuilds {
    /// Only used to filter the local device picker. Backup privileges require
    /// an explicit, persisted grant bound to the authenticated pairing ID.
    pub(crate) fn reported(&self, id: &str) -> bool {
        self.0.lock().is_ok_and(|values| values.contains_key(id))
    }

    pub(crate) fn note(&self, id: &str, headers: &HeaderMap) {
        let Some((version, number)) = headers
            .get("x-fm-desktop")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split_once('/'))
        else {
            if let Ok(mut values) = self.0.lock() {
                values.remove(id);
            }
            return;
        };
        if version.len() > 32
            || !version.bytes().all(|c| c.is_ascii_digit() || c == b'.')
            || semver::Version::parse(version).is_err()
            || !(1..=16).contains(&number.len())
            || !number.bytes().all(|c| c.is_ascii_digit())
        {
            return;
        }
        if let Ok(mut values) = self.0.lock() {
            if values.len() >= 512 && !values.contains_key(id) {
                values.pop_first();
            }
            values.insert(
                id.to_string(),
                DesktopBuild {
                    app_version: version.to_string(),
                    build_number: number.to_string(),
                    build_kind: BuildKind::from_label(
                        headers.get("x-fm-build-kind").and_then(|v| v.to_str().ok()),
                    ),
                },
            );
        }
    }
}

#[derive(Serialize)]
pub(crate) struct BrowserDetails {
    #[serde(flatten)]
    browser: TrustedLanPairedBrowserRow,
    #[serde(skip_serializing_if = "Option::is_none")]
    desktop: Option<DesktopBuild>,
}

#[tauri::command]
pub(crate) async fn list_trusted_lan_paired_browsers(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<BrowserDetails>, String> {
    let state = state.inner().clone();
    run_local_blocking(move || {
        let rows = with_db(&state, |db| db.list_trusted_lan_paired_browsers())?;
        let builds = state.companion.trusted_lan.client_builds.0.lock().ok();
        Ok(rows
            .into_iter()
            .map(|browser| {
                let desktop = builds
                    .as_ref()
                    .filter(|_| browser.revoked_at.is_none())
                    .and_then(|values| values.get(&browser.id))
                    .cloned();
                BrowserDetails { browser, desktop }
            })
            .collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_identity_survives_the_pairing_and_renewal_headers() {
        let cache = ReportedBuilds::default();
        cache.note("client", &crate::desktop_build::client_headers());
        let builds = cache.0.lock().unwrap();
        let client = &builds["client"];
        assert_eq!(client.app_version, env!("CARGO_PKG_VERSION"));
        assert_eq!(client.build_number, env!("FILAMENT_MANAGER_BUILD_NUMBER"));
        assert_eq!(client.build_kind, BuildKind::current());
    }

    #[test]
    fn client_builds_are_display_only_bounded_metadata() {
        let cache = ReportedBuilds::default();
        let mut headers = HeaderMap::new();
        for invalid in [
            "v1/1",
            "0.40.0/abc",
            "0.40.0/12345678901234567",
            "0.40.0-rc/1",
        ] {
            headers.insert("x-fm-desktop", invalid.parse().unwrap());
            cache.note("client", &headers);
            assert!(cache.0.lock().unwrap().is_empty());
        }
        headers.insert("x-fm-desktop", "0.40.0/2026121501".parse().unwrap());
        cache.note("client", &headers);
        assert_eq!(cache.0.lock().unwrap()["client"].build_number, "2026121501");
        assert_eq!(
            cache.0.lock().unwrap()["client"].build_kind,
            BuildKind::Unknown
        );
        for (header, expected) in [
            ("test", BuildKind::Test),
            ("release", BuildKind::Release),
            ("local", BuildKind::Local),
            ("unrecognized", BuildKind::Unknown),
        ] {
            headers.insert("x-fm-build-kind", header.parse().unwrap());
            cache.note("client", &headers);
            assert_eq!(cache.0.lock().unwrap()["client"].build_kind, expected);
        }
        cache.note("client", &HeaderMap::new());
        assert!(cache.0.lock().unwrap().is_empty());
    }
}
