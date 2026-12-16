use serde::Deserialize;
use std::time::Duration;

#[derive(Deserialize)]
pub(crate) struct CompanionHealthCheckResponse {
    pub(crate) ok: bool,
    #[serde(default)]
    pub(crate) app_version: Option<String>,
    #[serde(default)]
    pub(crate) build_number: Option<String>,
    #[serde(default)]
    pub(crate) build_kind: Option<crate::desktop_build::BuildKind>,
    pub(crate) api_version: String,
    #[serde(default)]
    pub(crate) capabilities: Vec<String>,
    pub(crate) auth_mode: String,
    pub(crate) access_mode: Option<String>,
    pub(crate) library_id: Option<String>,
    pub(crate) device_name: Option<String>,
    pub(crate) sync_mode: Option<String>,
}

pub(crate) fn verify_companion_health_url(
    base_url: &str,
    expected_auth_mode: &str,
    companion_label: &str,
) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(400))
        .build()
        .map_err(|error| format!("Failed to prepare {companion_label} health check: {error}"))?;

    let health_url = format!("{}/api/v1/health", base_url.trim_end_matches('/'));
    let response = client
        .get(&health_url)
        .send()
        .map_err(|error| format!("{companion_label} health check failed: {error}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "{companion_label} health check returned {}.",
            response.status()
        ));
    }

    let response_text = response.text().map_err(|error| {
        format!("{companion_label} health check body could not be read: {error}")
    })?;
    let payload =
        serde_json::from_str::<CompanionHealthCheckResponse>(&response_text).map_err(|error| {
            format!("{companion_label} health check returned invalid JSON: {error}")
        })?;

    if !payload.ok {
        return Err(format!(
            "{companion_label} health check reported not ready."
        ));
    }
    if payload.api_version.trim() != "v1" {
        return Err(format!(
            "{companion_label} health check returned unexpected API version {}.",
            payload.api_version
        ));
    }
    if payload.auth_mode.trim() != expected_auth_mode {
        return Err(format!(
            "{companion_label} health check returned unexpected auth mode {}.",
            payload.auth_mode
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::CompanionHealthCheckResponse;
    use crate::desktop_build::BuildKind;
    use serde_json::json;

    #[test]
    fn legacy_health_without_capabilities_remains_parseable() {
        let parsed: CompanionHealthCheckResponse = serde_json::from_str(
            r#"{"ok":true,"api_version":"v1","auth_mode":"pairing","access_mode":"trusted-lan","library_id":"library-1","device_name":"Old Host","sync_mode":"HOST"}"#,
        )
        .expect("legacy health payload");

        assert!(parsed.capabilities.is_empty());
        assert_eq!(parsed.app_version, None);
        assert_eq!(parsed.build_kind, None);
    }

    #[test]
    fn optional_build_kind_cannot_break_host_validation() {
        for (label, expected) in [
            (json!("test"), Some(BuildKind::Test)),
            (json!("release"), Some(BuildKind::Release)),
            (json!("preview"), Some(BuildKind::Unknown)),
            (json!(42), Some(BuildKind::Unknown)),
            (json!({"release":true}), Some(BuildKind::Unknown)),
            (json!(null), None),
        ] {
            let parsed: CompanionHealthCheckResponse = serde_json::from_value(json!({
                "ok":true, "api_version":"v1", "auth_mode":"pairing", "access_mode":"trusted-lan",
                "library_id":"library-1", "device_name":"Host", "sync_mode":"HOST", "build_kind":label
            })).unwrap();
            assert_eq!(parsed.build_kind, expected);
        }
    }

    #[test]
    fn host_app_version_is_distinct_from_the_health_api_version() {
        let parsed: CompanionHealthCheckResponse = serde_json::from_str(
            r#"{"ok":true,"app_version":"0.32.1","api_version":"v1","auth_mode":"pairing","access_mode":"trusted-lan","library_id":"library-1","device_name":"Host","sync_mode":"HOST"}"#,
        )
        .expect("versioned health payload");
        assert_eq!(parsed.api_version, "v1");
        assert_eq!(parsed.app_version.as_deref(), Some("0.32.1"));
    }
}
