use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterRow {
    pub id: String,
    pub model: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterUsageRow {
    pub total_jobs: i64,
    pub successful_jobs: i64,
    pub failed_jobs: i64,
    pub total_used_g: i64,
    pub last_job_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterAssignedSpoolDetails {
    pub master_id: String,
    pub vendor: String,
    pub default_weight: i64,
    pub initial_weight_g: Option<i64>,
    pub spool_tare_weight_g: Option<i64>,
    pub low_stock_threshold_g: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterAmsSlotRow {
    pub slot_id: String,
    pub ams_id: String,
    pub slot_index: i64,
    pub spool_id: Option<String>,
    /// Absent on older Hosts, and when an assignment cannot be resolved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assigned_spool_details: Option<PrinterAssignedSpoolDetails>,
    pub spool_status: Option<String>,
    pub spool_ownership_type: Option<String>,
    pub spool_owner_name: Option<String>,
    pub spool_remaining_g: Option<i64>,
    pub spool_rfid_tag: Option<String>,
    pub spool_material: Option<String>,
    pub spool_filament_name: Option<String>,
    pub spool_color_name: Option<String>,
    pub spool_hex_color: Option<String>,
    pub rfid_override_tray_uuid: Option<String>,
    pub rfid_override_color_hex: Option<String>,
    pub live_cache_cleared_at: Option<String>,
    pub live_loaded: Option<bool>,
    pub live_observed_rfid_tag: Option<String>,
    pub live_tray_uuid: Option<String>,
    pub live_chip_id: Option<String>,
    pub live_tray_info_idx: Option<String>,
    pub live_tray_id_name: Option<String>,
    pub live_nozzle_temp_min_c: Option<f64>,
    pub live_nozzle_temp_max_c: Option<f64>,
    pub live_filament_type: Option<String>,
    pub live_filament_name: Option<String>,
    pub live_color_hex: Option<String>,
    pub live_tray_weight_g: Option<i64>,
    pub live_remaining_percent: Option<i64>,
    pub live_remaining_grams: Option<i64>,
    pub live_weight_seen_at: Option<String>,
    /// The current weight came from the rack's own gram reading, not a percentage.
    #[serde(default)]
    pub live_weight_is_direct: bool,
    #[serde(default)]
    pub live_weight_review_samples: Option<i64>,
    #[serde(default)]
    pub live_can_unload_without_weighing: Option<bool>,
    /// The current assignment is a Host estimate that a person can correct without a scale.
    #[serde(default)]
    pub live_can_correct_estimated_assignment: bool,
    pub live_last_identity_seen_at: Option<String>,
    /// Timestamp of the last report that supplied both this tray’s material and palette color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_last_metadata_seen_at: Option<String>,
    pub live_match_status: Option<String>,
    pub live_match_note: Option<String>,
    /// Available physical rolls, in order of the local Host's matching evidence.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub live_candidate_spool_ids: Vec<String>,
    pub live_matched_inventory_spool_id: Option<String>,
    pub live_matched_inventory_mode: Option<String>,
    pub live_is_active: Option<bool>,
    pub live_progress_percent: Option<i64>,
    pub live_remaining_minutes: Option<i64>,
    pub live_nozzle_temp_c: Option<f64>,
    pub live_bed_temp_c: Option<f64>,
    pub live_ams_humidity_index: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_ams_humidity_percent: Option<i64>,
    pub live_ams_temperature_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_print_tool: Option<BambuLivePrintTool>,
    pub live_printer_last_seen_at: Option<String>,
    pub live_mqtt_connected: Option<bool>,
    pub live_ams_exist_bits: Option<String>,
    pub live_ams_read_done_bits: Option<String>,
    pub live_ams_bambu_bits: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterActiveJobRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_weight_g: Option<f64>,
    pub last_seen_at: String,
    pub name: Option<String>,
    pub gcode_file: Option<String>,
    pub plate_index: Option<i64>,
    pub current_layer: Option<i64>,
    pub total_layers: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrinterOverviewRow {
    pub printer: PrinterRow,
    pub usage: PrinterUsageRow,
    pub slots: Vec<PrinterAmsSlotRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_job: Option<PrinterActiveJobRow>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BambuLiveObservedTrayRow {
    #[serde(default)]
    pub ams_index: Option<i64>,
    pub tray_index: i64,
    pub loaded: bool,
    pub filament_type: Option<String>,
    pub filament_name: Option<String>,
    pub color_hex: Option<String>,
    pub tray_weight_g: Option<i64>,
    pub remaining_percent: Option<i64>,
    pub remaining_grams: Option<i64>,
    #[serde(default)]
    pub last_weight_seen_at: Option<String>,
    pub observed_rfid_tag: Option<String>,
    pub tray_uuid: Option<String>,
    pub chip_id: Option<String>,
    pub tray_info_idx: Option<String>,
    pub tray_id_name: Option<String>,
    #[serde(default)]
    pub nozzle_temp_min_c: Option<f64>,
    #[serde(default)]
    pub nozzle_temp_max_c: Option<f64>,
    pub last_identity_seen_at: Option<String>,
    /// Timestamp of the last report that supplied both this tray’s material and palette color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_metadata_seen_at: Option<String>,
    pub last_empty_seen_at: Option<String>,
    pub empty_observation_count: Option<i64>,
    /// Slicer settings associated with this physical tray for the current job.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_filament: Option<BambuLiveFileFilament>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidate_spool_ids: Vec<String>,
    pub matched_inventory_spool_id: Option<String>,
    pub matched_inventory_mode: Option<String>,
    pub match_status: Option<String>,
    pub match_note: Option<String>,
}

impl BambuLiveObservedTrayRow {
    pub fn observation_time_key(&self, field: &str) -> String {
        format!(
            "ams_{}_tray_{}_{field}_at",
            self.ams_index.unwrap_or(0),
            self.tray_index
        )
    }

    /// Only the MQTT parser marks a direct reading, on the same clock as the
    /// weight. A new identity, a different slot or a later percentage cannot reuse it.
    pub fn has_direct_weight(&self, state: &BambuLiveObservedStateRow) -> bool {
        let Some(rack) = self.ams_index.and_then(super::integrated_ams::for_unit) else {
            return false;
        };
        (0..rack.slots).contains(&self.tray_index)
            && self.last_weight_seen_at.as_deref().is_some_and(|at| {
                state
                    .raw_payload_json
                    .as_ref()
                    .and_then(|raw| raw.get("_bfm_observed_fields"))
                    .and_then(|fields| fields.get(self.observation_time_key("direct_grams")))
                    .and_then(Value::as_str)
                    == Some(at)
            })
    }

    pub(super) fn validated_remaining_grams(
        &self,
        state: &BambuLiveObservedStateRow,
    ) -> Option<i64> {
        let capacity = self.tray_weight_g.filter(|g| (1..=100_000).contains(g))?;
        if self.has_direct_weight(state) {
            return self.remaining_grams.filter(|g| (1..=capacity).contains(g));
        }
        if !super::integrated_ams::can_derive_weight(self.ams_index, capacity) {
            return None;
        }
        let percent = self.remaining_percent.filter(|p| (0..=100).contains(p))?;
        let grams = (percent * capacity + 50) / 100;
        self.remaining_grams.filter(|value| *value == grams)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BambuLiveFileFilament {
    pub profile: Option<String>,
    pub vendor: Option<String>,
    pub material: Option<String>,
    pub color_hex: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct BambuLiveJobDetails {
    pub gcode_file: Option<String>,
    /// Display-only projection for paired clients that do not receive the archive metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_weight_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print_plate: Option<super::bambu_print_plate::BambuPrintPlate>,
    pub plate_index: Option<i64>,
    pub current_layer: Option<i64>,
    pub total_layers: Option<i64>,
    pub gcode_start_time: Option<i64>,
    pub project_id: Option<String>,
    pub profile_id: Option<String>,
    pub task_id: Option<String>,
    pub subtask_id: Option<String>,
    pub model_id: Option<String>,
    pub job_id: Option<String>,
    pub tray_mapping: Option<BambuLiveJobTrayMapping>,
    pub observed_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct BambuLiveJobTrayMapping {
    pub source: BambuLiveJobMappingSource,
    pub observed_at: Option<String>,
    /// Entries are ordered by the slicer's one-based filament ID.
    pub slots: Vec<BambuLiveJobTray>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BambuLiveJobMappingSource {
    AmsMapping,
    Mapping,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct BambuLiveJobTray {
    pub kind: BambuLiveJobTrayKind,
    pub raw: Option<i64>,
    pub ams_index: Option<i64>,
    pub tray_index: Option<i64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BambuLiveJobTrayKind {
    Ams,
    External,
    Unused,
    Unknown,
}

/// Local firmware coordinates, independent of the order of the AMS reports.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BambuLiveAmsZone {
    pub ams_index: i64,
    /// None denotes readings reported directly on the AMS unit.
    pub zone_id: Option<i64>,
    pub slots: Vec<i64>,
    pub temperature_c: Option<f64>,
    pub humidity_index: Option<i64>,
    pub humidity_percent: Option<i64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrintToolStatus {
    Docked,
    Mounted,
    Missing,
}

/// No serial number, firmware identity or raw nozzle data is sent to viewers.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BambuLivePrintTool {
    pub ams_index: i64,
    pub tray_index: i64,
    pub status: PrintToolStatus,
    pub diameter_mm: Option<f64>,
    /// Printer-reported wear value. The firmware does not specify a percentage.
    pub wear: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BambuLiveObservedStateRow {
    pub online: bool,
    pub last_seen_at: Option<String>,
    pub mqtt_connected: bool,
    pub progress_percent: Option<i64>,
    pub remaining_minutes: Option<i64>,
    pub prepare_percent: Option<i64>,
    pub print_stage: Option<i64>,
    pub print_error_code: Option<i64>,
    pub job_state_code: Option<i64>,
    pub gcode_state: Option<String>,
    pub print_type: Option<String>,
    pub subtask_id: Option<String>,
    pub subtask_name: Option<String>,
    /// Last lifecycle or progress report for the display copy, independent of thermal heartbeats.
    #[serde(default)]
    pub job_activity_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_details: Option<BambuLiveJobDetails>,
    /// A poll containing only descriptive job details cannot authorize inventory changes.
    #[serde(skip)]
    pub job_details_only: bool,
    /// Slots that supplied an actual positive RFID in this unsaved wire batch.
    #[serde(skip)]
    pub fresh_rfid_trays: std::collections::BTreeSet<(i64, i64)>,
    /// Slots that supplied a complete blank untagged profile in this unsaved wire batch.
    #[serde(skip)]
    pub fresh_blank_profile_trays: std::collections::BTreeMap<(i64, i64), String>,
    #[serde(default)]
    pub active_ams_index: Option<i64>,
    pub active_tray_index: Option<i64>,
    pub nozzle_temp_c: Option<f64>,
    pub bed_temp_c: Option<f64>,
    pub ams_humidity_index: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ams_humidity_percent: Option<i64>,
    pub ams_temperature_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ams_zones: Vec<BambuLiveAmsZone>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub print_tools: Vec<BambuLivePrintTool>,
    pub ams_reading_bits: Option<String>,
    pub ams_exist_bits: Option<String>,
    pub ams_read_done_bits: Option<String>,
    pub ams_bambu_bits: Option<String>,
    pub ams_status_code: Option<i64>,
    pub ams_status_main: Option<i64>,
    pub ams_status_sub: Option<i64>,
    pub raw_status_note: Option<String>,
    pub raw_payload_json: Option<Value>,
    pub trays: Vec<BambuLiveObservedTrayRow>,
}

impl BambuLiveObservedStateRow {
    // A partial MQTT update can carry forward a previous Host's estimate.
    // For example, a 250 g sample with 24% reported could have 60 g cached.
    pub fn discard_unverified_rack_weights(&mut self) {
        for index in 0..self.trays.len() {
            let tray = &self.trays[index];
            if let Some(capacity) = tray.tray_weight_g
                && !super::integrated_ams::can_derive_weight(tray.ams_index, capacity)
                && tray.validated_remaining_grams(self).is_none()
            {
                self.trays[index].remaining_grams = None;
                self.trays[index].last_weight_seen_at = None;
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct BambuLiveIntegrationRow {
    pub enabled: bool,
    #[serde(default)]
    pub media_enabled: bool,
    pub host: Option<String>,
    /// Legacy plaintext storage used only by the one-time OS credential-store
    /// migration. New writes must keep this field empty.
    #[serde(default, skip_serializing)]
    pub access_code: Option<String>,
    #[serde(default)]
    pub access_code_configured: bool,
    /// Selects one immutable platform credential. Replacements and delete/re-add
    /// flows receive a fresh random binding before this pointer changes, so an
    /// in-flight poll can never load a later access code through an old snapshot.
    #[serde(default)]
    pub access_code_binding_id: Option<String>,
    /// Superseded bindings awaiting idempotent platform-store cleanup.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub access_code_stale_binding_ids: Vec<String>,
    pub printer_serial: Option<String>,
    pub last_error: Option<String>,
    #[serde(default)]
    pub tls_identity: Option<BambuLiveTlsIdentityRow>,
    pub observed_state: Option<BambuLiveObservedStateRow>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct BambuLiveTlsIdentityRow {
    #[serde(default)]
    pub trusted_spki_sha256: Option<String>,
    #[serde(default)]
    pub trusted_certificate_sha256: Option<String>,
    #[serde(default)]
    pub trusted_at: Option<String>,
    pub observed_spki_sha256: String,
    pub observed_certificate_sha256: String,
    pub observed_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BambuLiveIntegrationEntryRow {
    pub printer_id: String,
    pub config: BambuLiveIntegrationRow,
}
