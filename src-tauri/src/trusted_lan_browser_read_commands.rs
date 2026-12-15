use crate::backend::filament_database::TrustedLanPairedBrowserRow;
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
}

/// Self-reported display metadata, scoped to a successfully paired device.
/// It confers no permissions and disappears on Host restart.
#[derive(Clone, Default)]
pub(crate) struct ReportedBuilds(Arc<Mutex<BTreeMap<String, DesktopBuild>>>);

impl ReportedBuilds {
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
pub(crate) fn list_trusted_lan_paired_browsers(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<BrowserDetails>, String> {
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
}

#[cfg(test)]
mod tests {
    use super::*;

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
        cache.note("client", &HeaderMap::new());
        assert!(cache.0.lock().unwrap().is_empty());
    }
}
