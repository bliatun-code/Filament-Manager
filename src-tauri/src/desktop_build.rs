//! Small, display-only subset of the compiled desktop identity. Never expose
//! custom distribution strings to peers or use them for protocol decisions.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", from = "serde_json::Value")]
pub(crate) enum BuildKind {
    Release,
    Test,
    Local,
    Unknown,
}

// Treat malformed display metadata like an unknown label. Older and newer
// peers can still complete the independent pairing and capability checks.
impl From<serde_json::Value> for BuildKind {
    fn from(value: serde_json::Value) -> Self {
        Self::from_label(value.as_str())
    }
}

impl BuildKind {
    fn from_channel(channel: &str) -> Self {
        match channel {
            "github-release" => Self::Release,
            "ci-artifact" => Self::Test,
            "development" => Self::Local,
            _ => Self::Unknown,
        }
    }

    pub(crate) fn current() -> Self {
        Self::from_channel(env!("FILAMENT_MANAGER_DISTRIBUTION_CHANNEL"))
    }

    pub(crate) fn from_label(label: Option<&str>) -> Self {
        [Self::Release, Self::Test, Self::Local]
            .into_iter()
            .find(|kind| Some(kind.as_header()) == label)
            .unwrap_or(Self::Unknown)
    }

    pub(crate) fn as_header(self) -> &'static str {
        match self {
            Self::Release => "release",
            Self::Test => "test",
            Self::Local => "local",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Serialize)]
pub(crate) struct DesktopBuildInfo {
    pub(crate) build_number: &'static str,
    pub(crate) build_kind: BuildKind,
}

#[tauri::command]
pub(crate) fn get_app_build_info() -> DesktopBuildInfo {
    DesktopBuildInfo {
        build_number: env!("FILAMENT_MANAGER_BUILD_NUMBER"),
        build_kind: BuildKind::current(),
    }
}

/// Pairing and session renewal report the same identity. Keep the original
/// version/number header compatible with older Hosts.
pub(crate) fn client_headers() -> reqwest::header::HeaderMap {
    use reqwest::header::{HeaderMap, HeaderValue};
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-fm-desktop",
        HeaderValue::from_static(concat!(
            env!("CARGO_PKG_VERSION"),
            "/",
            env!("FILAMENT_MANAGER_BUILD_NUMBER")
        )),
    );
    headers.insert(
        "x-fm-build-kind",
        HeaderValue::from_static(BuildKind::current().as_header()),
    );
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_build_labels_cross_the_desktop_boundary() {
        for (channel, label) in [
            ("github-release", "release"),
            ("ci-artifact", "test"),
            ("development", "local"),
            ("custom-private-channel", "unknown"),
        ] {
            let kind = BuildKind::from_channel(channel);
            assert_eq!(kind.as_header(), label);
            assert_eq!(serde_json::to_value(kind).unwrap(), label);
            assert_eq!(BuildKind::from_label(Some(label)), kind);
        }
        let reported = serde_json::to_value(get_app_build_info()).unwrap();
        assert_eq!(
            reported["build_number"],
            env!("FILAMENT_MANAGER_BUILD_NUMBER")
        );
        assert_eq!(reported["build_kind"], BuildKind::current().as_header());
    }
}
