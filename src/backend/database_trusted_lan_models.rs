use serde::{Deserialize, Serialize};
pub const TRUSTED_LAN_DEVICE_MAX_AGE_SECONDS: u64 = 365 * 24 * 60 * 60;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TrustedLanSettingsRow {
    pub enabled: bool,
    pub selected_interface_name: Option<String>,
    pub selected_interface_address: Option<String>,
    pub listen_port: u16,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TrustedLanPairedBrowserRow {
    pub id: String,
    pub display_name: Option<String>,
    pub paired_at: String,
    pub last_seen_at: Option<String>,
    pub last_origin: Option<String>,
    pub revoked_at: Option<String>,
    /// May look at everything, but not change anything.
    #[serde(default)]
    pub read_only: bool,
}
