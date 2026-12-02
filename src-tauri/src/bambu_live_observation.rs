use crate::backend::filament_database::{BambuLiveObservedStateRow, BambuLiveObservedTrayRow};
use crate::backend::printer_slot_live_mapping::decode_bambu_tray_coordinate;
use crate::bambu_thermal::{is_below_extrusion_temp, is_print_capable_temp};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use time::{format_description::well_known::Rfc3339, Duration as TimeDuration, OffsetDateTime};

pub(crate) const MQTT_TIMEOUT_SECS: u64 = 8;
pub(crate) const MQTT_BURST_SETTLE_MS: u64 = 1_200;

const LIVE_USAGE_AUTO_COMPLETE_PROGRESS_PERCENT: i64 = 99;
const LIVE_USAGE_AUTO_COMPLETE_MAX_REMAINING_MINUTES: i64 = 10;
const LIVE_USAGE_CARRIED_COMPLETE_PROGRESS_PERCENT: i64 = 98;
const LIVE_USAGE_CARRIED_COMPLETE_MAX_REMAINING_MINUTES: i64 = 1;
const LIVE_USAGE_CARRIED_LOST_JOB_COMPLETE_PROGRESS_PERCENT: i64 = 90;
const LIVE_USAGE_CARRIED_LOST_JOB_COMPLETE_MAX_REMAINING_MINUTES: i64 = 10;
const LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS: i64 = 3 * 60;

#[cfg(test)]
#[path = "bambu_live_observation_delta_tests.rs"]
mod delta_tests;

pub(crate) fn default_offline_state() -> BambuLiveObservedStateRow {
    BambuLiveObservedStateRow {
        online: false,
        last_seen_at: None,
        mqtt_connected: false,
        progress_percent: None,
        remaining_minutes: None,
        prepare_percent: None,
        print_stage: None,
        print_error_code: None,
        job_state_code: None,
        gcode_state: None,
        print_type: None,
        subtask_id: None,
        subtask_name: None,
        active_ams_index: None,
        active_tray_index: None,
        nozzle_temp_c: None,
        bed_temp_c: None,
        ams_humidity_index: None,
        ams_temperature_c: None,
        ams_reading_bits: None,
        ams_exist_bits: None,
        ams_read_done_bits: None,
        ams_bambu_bits: None,
        ams_status_code: None,
        ams_status_main: None,
        ams_status_sub: None,
        raw_status_note: None,
        raw_payload_json: None,
        trays: Vec::new(),
    }
}

pub(crate) fn merge_idle_observation(
    previous: Option<&BambuLiveObservedStateRow>,
    mut next: BambuLiveObservedStateRow,
) -> BambuLiveObservedStateRow {
    let Some(previous) = previous else {
        return next;
    };

    let drop_carried_job_identity = should_drop_carried_job_identity(previous, &next);
    let drop_carried_job_progress = should_drop_carried_job_progress(previous, &next);
    // MQTT tray deltas already used the persisted trays as their baseline. Re-merging
    // them would restore a previous RFID after a remove/insert in the same burst.
    if next.trays.is_empty() || next.raw_payload_json.is_none() {
        next.trays = merge_tray_snapshots(&previous.trays, &next.trays);
    }

    next.last_seen_at = next.last_seen_at.or_else(|| previous.last_seen_at.clone());
    if !drop_carried_job_progress {
        next.progress_percent = next.progress_percent.or(previous.progress_percent);
        next.remaining_minutes = next.remaining_minutes.or(previous.remaining_minutes);
        next.prepare_percent = next.prepare_percent.or(previous.prepare_percent);
        next.print_stage = next.print_stage.or(previous.print_stage);
        next.print_error_code = next.print_error_code.or(previous.print_error_code);
        next.job_state_code = next.job_state_code.or(previous.job_state_code);
        next.gcode_state = next.gcode_state.or_else(|| previous.gcode_state.clone());
        next.print_type = next.print_type.or_else(|| previous.print_type.clone());
    }
    if !drop_carried_job_identity {
        next.subtask_id = next.subtask_id.or_else(|| previous.subtask_id.clone());
        next.subtask_name = next.subtask_name.or_else(|| previous.subtask_name.clone());
        if next.active_tray_index.is_none() {
            next.active_ams_index = previous.active_ams_index;
            next.active_tray_index = previous.active_tray_index;
        }
    }
    next.nozzle_temp_c = next.nozzle_temp_c.or(previous.nozzle_temp_c);
    next.bed_temp_c = next.bed_temp_c.or(previous.bed_temp_c);
    next.ams_humidity_index = next.ams_humidity_index.or(previous.ams_humidity_index);
    next.ams_temperature_c = sanitize_ams_temperature_c(next.ams_temperature_c)
        .or_else(|| sanitize_ams_temperature_c(previous.ams_temperature_c));
    next.ams_reading_bits = next
        .ams_reading_bits
        .or_else(|| previous.ams_reading_bits.clone());
    next.ams_exist_bits = next
        .ams_exist_bits
        .or_else(|| previous.ams_exist_bits.clone());
    next.ams_read_done_bits = next
        .ams_read_done_bits
        .or_else(|| previous.ams_read_done_bits.clone());
    next.ams_bambu_bits = next
        .ams_bambu_bits
        .or_else(|| previous.ams_bambu_bits.clone());
    next.ams_status_code = next.ams_status_code.or(previous.ams_status_code);
    next.ams_status_main = next.ams_status_main.or(previous.ams_status_main);
    next.ams_status_sub = next.ams_status_sub.or(previous.ams_status_sub);
    if next.raw_payload_json.is_none() {
        next.raw_payload_json = previous.raw_payload_json.clone();
    } else if let Some(previous_fields) = previous
        .raw_payload_json
        .as_ref()
        .and_then(|payload| payload.get("_bfm_observed_fields"))
        .and_then(Value::as_object)
        && let Some(payload) = next
            .raw_payload_json
            .as_mut()
            .and_then(Value::as_object_mut)
    {
        let fields = payload
            .entry("_bfm_observed_fields")
            .or_insert_with(|| Value::Object(Map::new()));
        if let Some(fields) = fields.as_object_mut() {
            // Keep the actual observation time of carried values. An unrelated
            // heartbeat must neither forget that time nor make old data fresh.
            for (key, value) in previous_fields {
                fields.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
    }
    next
}

/// Filter the display copy only. The MQTT baseline and diagnostics retain the original report.
pub(crate) fn hide_finished_job_fields(
    observed: &mut BambuLiveObservedStateRow,
    finished_at: &str,
) {
    let Some(end) = parse_flexible_timestamp(Some(finished_at)) else {
        return;
    };
    let fields = observed
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.get("_bfm_observed_fields"));
    let belongs_to_finished_job = |key: &str| {
        // For legacy snapshots without a field clock, only discard what the snapshot itself dates.
        let at = fields
            .and_then(|fields| fields.get(key))
            .and_then(Value::as_str)
            .or(observed.last_seen_at.as_deref());
        parse_flexible_timestamp(at).is_some_and(|seen| seen <= end)
    };
    // A late 100% report must not turn a previously explicit stop into an active job.
    let terminal = matches!(
        normalized_gcode_state(observed.gcode_state.as_deref()).as_deref(),
        Some("FINISH" | "FINISHED" | "IDLE" | "FAILED" | "STOP" | "STOPPED" | "CANCELLED")
    );
    if !terminal && belongs_to_finished_job("gcode_state_at") {
        observed.gcode_state = None;
    }
    if belongs_to_finished_job("progress_percent_at") {
        observed.progress_percent = None;
    }
    if belongs_to_finished_job("remaining_minutes_at") {
        observed.remaining_minutes = None;
    }
    if belongs_to_finished_job("job_identity_at") {
        observed.subtask_id = None;
        observed.subtask_name = None;
    }
}

fn should_drop_carried_job_identity(
    previous: &BambuLiveObservedStateRow,
    next: &BambuLiveObservedStateRow,
) -> bool {
    previous.subtask_id.is_some()
        && previous_looks_near_complete(previous)
        && next_looks_like_new_print_without_identity(next)
}

fn should_drop_carried_job_progress(
    previous: &BambuLiveObservedStateRow,
    next: &BambuLiveObservedStateRow,
) -> bool {
    has_terminal_or_idle_print_state(next)
        || (has_terminal_or_idle_print_state(previous)
            && raw_payload_has_no_current_job_fields(next))
        || next_looks_like_cold_jobless_stop(previous, next)
}

fn next_looks_like_cold_jobless_stop(
    previous: &BambuLiveObservedStateRow,
    next: &BambuLiveObservedStateRow,
) -> bool {
    // Bed probing can hold a hot ABS bed while the nozzle rests around
    // 140 C. Below extrusion temperature is not evidence of a stopped job.
    let preparing_or_paused = matches!(
        normalized_carried_print_state(previous.gcode_state.as_deref()).as_deref(),
        Some("PREPARE" | "PREPARING" | "SLICING" | "PAUSE" | "PAUSED")
    );
    is_live_print_running(previous)
        && !preparing_or_paused
        && next
            .nozzle_temp_c
            .is_some_and(|temperature| temperature < 80.0)
        && raw_payload_has_no_current_job_fields(next)
}

fn has_terminal_or_idle_print_state(state: &BambuLiveObservedStateRow) -> bool {
    let gcode_state = normalized_carried_print_state(state.gcode_state.as_deref());
    matches!(
        gcode_state.as_deref(),
        Some("IDLE" | "FAILED" | "STOP" | "STOPPED" | "CANCELLED")
    ) || (matches!(gcode_state.as_deref(), Some("FINISH" | "FINISHED"))
        && is_credible_finished_print_state(state))
        || (state
            .print_type
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| value.eq_ignore_ascii_case("idle"))
            && !is_live_print_running(state))
}

fn previous_looks_near_complete(previous: &BambuLiveObservedStateRow) -> bool {
    matches!(
        normalized_carried_print_state(previous.gcode_state.as_deref()).as_deref(),
        Some("FINISH" | "FINISHED")
    ) || previous
        .progress_percent
        .is_some_and(|progress| progress >= 95)
        || previous
            .remaining_minutes
            .is_some_and(|minutes| (0..=2).contains(&minutes))
}

fn next_looks_like_new_print_without_identity(next: &BambuLiveObservedStateRow) -> bool {
    !raw_payload_has_explicit_job_identity(next)
        && (next.prepare_percent.is_some()
            || next.progress_percent.is_some_and(|progress| progress <= 10)
            || next.nozzle_temp_c.is_some_and(is_print_capable_temp)
            || matches!(
                normalized_carried_print_state(next.gcode_state.as_deref()).as_deref(),
                Some("PREPARE" | "PREPARING" | "RUNNING" | "SLICING")
            ))
}

fn normalized_carried_print_state(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_uppercase())
}

fn raw_payload_has_explicit_job_identity(state: &BambuLiveObservedStateRow) -> bool {
    if state
        .subtask_id
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
    {
        return true;
    }
    state
        .raw_payload_json
        .as_ref()
        .and_then(|payload| payload.pointer("/_bfm_last_message/has_job_identity"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn raw_payload_has_no_current_job_fields(state: &BambuLiveObservedStateRow) -> bool {
    let Some(job) = state
        .raw_payload_json
        .as_ref()
        .and_then(|payload| payload.get("_bfm_job"))
        .and_then(Value::as_object)
    else {
        return false;
    };

    [
        "active_tray_index",
        "gcode_state",
        "job_state_code",
        "print_type",
        "progress_percent",
        "prepare_percent",
        "print_stage",
        "print_error_code",
        "remaining_minutes",
        "session_key",
        "subtask_id",
        "subtask_name",
    ]
    .into_iter()
    .all(|key| job.get(key).is_none_or(Value::is_null))
}

pub(crate) fn merge_tray_snapshots(
    previous_trays: &[BambuLiveObservedTrayRow],
    next_trays: &[BambuLiveObservedTrayRow],
) -> Vec<BambuLiveObservedTrayRow> {
    if next_trays.is_empty() {
        return previous_trays.to_vec();
    }

    let previous_by_position: HashMap<(Option<i64>, i64), &BambuLiveObservedTrayRow> =
        previous_trays
            .iter()
            .map(|tray| ((tray.ams_index, tray.tray_index), tray))
            .collect();
    let previous_legacy_by_index: HashMap<i64, &BambuLiveObservedTrayRow> = previous_trays
        .iter()
        .filter(|tray| tray.ams_index.is_none())
        .map(|tray| (tray.tray_index, tray))
        .collect();

    next_trays
        .iter()
        .map(|next| {
            let previous = previous_by_position
                .get(&(next.ams_index, next.tray_index))
                .or_else(|| {
                    (next.ams_index == Some(0))
                        .then(|| previous_legacy_by_index.get(&next.tray_index))
                        .flatten()
                });
            let Some(previous) = previous else {
                return next.clone();
            };
            let carry_forward_observed_identity =
                !next.loaded && next.empty_observation_count == previous.empty_observation_count;
            let same_loaded_metadata = next.loaded
                && !substantive_tray_metadata_changed(
                    Some(previous),
                    next.filament_type.as_deref(),
                    next.filament_name.as_deref(),
                    next.color_hex.as_deref(),
                );
            let identity_replaced = observed_identity_changed(
                previous,
                next.tray_uuid.as_deref(),
                next.observed_rfid_tag.as_deref(),
            );
            let should_carry_previous_identity =
                !identity_replaced && (same_loaded_metadata || carry_forward_observed_identity);
            let can_carry_previous_weight = !identity_replaced && same_loaded_metadata;
            BambuLiveObservedTrayRow {
                ams_index: next.ams_index,
                tray_index: next.tray_index,
                loaded: next.loaded,
                filament_type: next
                    .filament_type
                    .clone()
                    .or_else(|| previous.filament_type.clone()),
                filament_name: next
                    .filament_name
                    .clone()
                    .or_else(|| previous.filament_name.clone()),
                color_hex: next
                    .color_hex
                    .clone()
                    .or_else(|| previous.color_hex.clone()),
                tray_weight_g: next.tray_weight_g.or_else(|| {
                    can_carry_previous_weight
                        .then_some(previous.tray_weight_g)
                        .flatten()
                }),
                remaining_percent: next.remaining_percent.or_else(|| {
                    can_carry_previous_weight
                        .then_some(previous.remaining_percent)
                        .flatten()
                }),
                remaining_grams: next.remaining_grams.or_else(|| {
                    can_carry_previous_weight
                        .then_some(previous.remaining_grams)
                        .flatten()
                }),
                last_weight_seen_at: next.last_weight_seen_at.clone().or_else(|| {
                    can_carry_previous_weight
                        .then(|| previous.last_weight_seen_at.clone())
                        .flatten()
                }),
                observed_rfid_tag: next.observed_rfid_tag.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.observed_rfid_tag.clone())
                        .flatten()
                }),
                tray_uuid: next.tray_uuid.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.tray_uuid.clone())
                        .flatten()
                }),
                chip_id: next.chip_id.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.chip_id.clone())
                        .flatten()
                }),
                tray_info_idx: next.tray_info_idx.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.tray_info_idx.clone())
                        .flatten()
                }),
                tray_id_name: next.tray_id_name.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.tray_id_name.clone())
                        .flatten()
                }),
                nozzle_temp_min_c: next.nozzle_temp_min_c.or(previous.nozzle_temp_min_c),
                nozzle_temp_max_c: next.nozzle_temp_max_c.or(previous.nozzle_temp_max_c),
                last_identity_seen_at: next.last_identity_seen_at.clone().or_else(|| {
                    should_carry_previous_identity
                        .then(|| previous.last_identity_seen_at.clone())
                        .flatten()
                }),
                last_empty_seen_at: next
                    .last_empty_seen_at
                    .clone()
                    .or_else(|| previous.last_empty_seen_at.clone()),
                empty_observation_count: next
                    .empty_observation_count
                    .or(previous.empty_observation_count),
                matched_inventory_spool_id: next.matched_inventory_spool_id.clone(),
                matched_inventory_mode: next.matched_inventory_mode.clone(),
                match_status: next.match_status.clone(),
                match_note: next.match_note.clone(),
            }
        })
        .collect()
}

pub(crate) fn is_live_print_running(state: &BambuLiveObservedStateRow) -> bool {
    if is_probable_completed_carried_print_state(state) {
        return false;
    }

    match normalized_gcode_state(state.gcode_state.as_deref()).as_deref() {
        Some("RUNNING" | "PAUSE" | "PAUSED" | "PREPARE" | "PREPARING" | "SLICING") => true,
        Some("FINISH" | "FINISHED") => {
            !is_credible_finished_print_state(state)
                && (state.progress_percent.is_some() || state.remaining_minutes.is_some())
        }
        Some("IDLE" | "FAILED" | "STOP" | "STOPPED" | "CANCELLED") => false,
        _ if state
            .print_type
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| value.eq_ignore_ascii_case("idle")) =>
        {
            false
        }
        _ => state.progress_percent.is_some() || state.remaining_minutes.is_some(),
    }
}

fn normalized_gcode_state(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_uppercase())
}

pub(crate) fn refill_job_key(
    state: &BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
) -> Option<String> {
    state
        .subtask_id
        .as_deref()
        .or_else(|| previous?.subtask_id.as_deref())
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != "0")
        .map(|id| format!("subtask:{id}"))
        .or_else(|| {
            state
                .subtask_name
                .as_deref()
                .or_else(|| previous?.subtask_name.as_deref())
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| format!("name:{name}"))
        })
}

/// Use the same print evidence when parsing a delta and reconciling a merged poll.
/// An explicit printer state takes precedence.
pub(crate) fn refill_print_is_running(
    state: &BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
) -> bool {
    let gcode = state
        .gcode_state
        .as_deref()
        .or_else(|| previous?.gcode_state.as_deref());
    if let Some(gcode) = normalized_gcode_state(gcode) {
        return matches!(gcode.as_str(), "RUNNING" | "PAUSE" | "PAUSED");
    }
    // A P1 may report a named, hot print with remaining minutes and no gcode_state.
    let recent = |field| {
        observed_recorded_field_is_recent(state, field, LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS)
    };
    let print_type = state
        .print_type
        .as_deref()
        .or_else(|| previous?.print_type.as_deref());
    let prepare = state.prepare_percent.or_else(|| previous?.prepare_percent);
    if print_type.is_some_and(|kind| kind.trim().eq_ignore_ascii_case("idle"))
        || (recent("prepare_percent_at")
            && prepare.is_some_and(|percent| (1..100).contains(&percent)))
        || refill_job_key(state, previous).is_none()
    {
        return false;
    }
    let nozzle = state.nozzle_temp_c.or_else(|| previous?.nozzle_temp_c);
    let progress = state
        .progress_percent
        .or_else(|| previous?.progress_percent);
    let remaining = state
        .remaining_minutes
        .or_else(|| previous?.remaining_minutes);
    recent("nozzle_temper_at")
        && nozzle.is_some_and(is_print_capable_temp)
        && ((recent("progress_percent_at")
            && progress.is_some_and(|percent| (1..100).contains(&percent)))
            || (recent("remaining_minutes_at") && remaining.is_some_and(|minutes| minutes > 0)))
}

#[cfg(test)]
pub(crate) fn merge_print_payload(state: &mut BambuLiveObservedStateRow, message: &Value) -> bool {
    merge_poll_payload(state, message, None)
}

pub(crate) fn merge_poll_payload(
    state: &mut BambuLiveObservedStateRow,
    message: &Value,
    previous: Option<&BambuLiveObservedStateRow>,
) -> bool {
    let print = message.get("print").unwrap_or(message);
    let job_state_signal = first_value_ref([
        print.pointer("/job/job_state"),
        message.pointer("/job/job_state"),
        print.get("job_state"),
        message.get("job_state"),
    ]);
    let ams_status_signal = first_value_ref([
        print.pointer("/ams/ams_status"),
        message.pointer("/ams/ams_status"),
        print.get("ams_status"),
        message.get("ams_status"),
    ]);
    let has_supported_live_fields = print.get("ams").is_some()
        || print.get("hms").is_some_and(Value::is_array)
        || print.get("mc_percent").is_some()
        || print.get("mc_remaining_time").is_some()
        || print.get("gcode_file_prepare_percent").is_some()
        || print.get("mc_print_stage").is_some()
        || print.get("print_error").is_some()
        || print.get("gcode_state").is_some()
        || print.get("print_type").is_some()
        || print.get("subtask_id").is_some()
        || print.get("subtask_name").is_some()
        || message.get("subtask_id").is_some()
        || message.get("subtask_name").is_some()
        || print.get("nozzle_temper").is_some()
        || print.get("bed_temper").is_some()
        || job_state_signal.is_some()
        || ams_status_signal.is_some()
        || print.pointer("/ams/tray_exist_bits").is_some();
    if !has_supported_live_fields {
        return false;
    }

    // Start with the recorded field times, never their old raw MQTT payload.
    // Each report then updates only the evidence it actually contains.
    if state.raw_payload_json.is_none()
        && let Some(previous) = previous
        && let Some(fields) = previous
            .raw_payload_json
            .as_ref()
            .and_then(|raw| raw.get("_bfm_observed_fields"))
            .and_then(Value::as_object)
    {
        let mut fields = fields.clone();
        let poll_gap = parse_flexible_timestamp(state.last_seen_at.as_deref())
            .zip(parse_flexible_timestamp(previous.last_seen_at.as_deref()))
            .map(|(now, last)| now - last);
        if !previous.online
            || !previous.mqtt_connected
            || !poll_gap.is_some_and(|gap| {
                (TimeDuration::ZERO..=TimeDuration::seconds(LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS))
                    .contains(&gap)
            })
        {
            // A feed or a whole print may have changed while we were offline.
            fields.insert("feeder".to_owned(), Value::Null);
            fields.insert("refill_hms_active".to_owned(), Value::Null);
            fields.insert("refill_hms_events".to_owned(), Value::Null);
        }
        state.raw_payload_json = Some(json!({"_bfm_observed_fields": fields}));
    }
    let prior_job_id = state
        .subtask_id
        .clone()
        .or_else(|| previous.and_then(|s| s.subtask_id.clone()));
    let prior_job_name = state
        .subtask_name
        .clone()
        .or_else(|| previous.and_then(|s| s.subtask_name.clone()));
    state.progress_percent = as_i64(print.get("mc_percent")).or(state.progress_percent);
    state.remaining_minutes = as_i64(print.get("mc_remaining_time")).or(state.remaining_minutes);
    state.prepare_percent =
        as_i64(print.get("gcode_file_prepare_percent")).or(state.prepare_percent);
    state.print_stage = as_i64(print.get("mc_print_stage")).or(state.print_stage);
    state.print_error_code = as_i64(print.get("print_error")).or(state.print_error_code);
    state.job_state_code = as_i64(job_state_signal).or(state.job_state_code);
    state.gcode_state =
        as_value_string(print.get("gcode_state")).or_else(|| state.gcode_state.clone());
    state.print_type = first_value_string([
        print.get("print_type"),
        message.get("print_type"),
        message.get("job_type"),
    ])
    .or_else(|| state.print_type.clone());
    state.subtask_id = first_value_string([
        print.get("subtask_id"),
        message.get("subtask_id"),
        message.get("project_id"),
        message.get("task_id"),
        message.get("job_id"),
    ])
    .or_else(|| state.subtask_id.clone());
    state.subtask_name =
        first_value_string([print.get("subtask_name"), message.get("subtask_name")])
            .or_else(|| state.subtask_name.clone());
    if let Some(raw_tray_now) = as_i64(print.pointer("/ams/tray_now")) {
        let (active_ams_index, active_tray_index) = decode_bambu_tray_coordinate(raw_tray_now);
        state.active_ams_index = active_ams_index;
        state.active_tray_index = active_tray_index;
    }
    state.nozzle_temp_c = as_f64(print.get("nozzle_temper")).or(state.nozzle_temp_c);
    state.bed_temp_c = as_f64(print.get("bed_temper")).or(state.bed_temp_c);
    state.ams_humidity_index =
        as_i64(print.pointer("/ams/ams/0/humidity")).or(state.ams_humidity_index);
    if let Some(ams_temperature_c) = as_f64(print.pointer("/ams/ams/0/temp")) {
        state.ams_temperature_c = sanitize_ams_temperature_c(Some(ams_temperature_c));
    }
    state.ams_reading_bits = as_string(print.pointer("/ams/tray_reading_bits"))
        .or_else(|| state.ams_reading_bits.clone());
    if let Some(mask) = as_string(print.pointer("/ams/tray_exist_bits"))
        && parse_ams_mask(Some(&mask)).is_some()
    {
        state.ams_exist_bits = Some(mask);
    }
    state.ams_read_done_bits = as_string(print.pointer("/ams/tray_read_done_bits"))
        .or_else(|| state.ams_read_done_bits.clone());
    state.ams_bambu_bits =
        as_string(print.pointer("/ams/tray_is_bbl_bits")).or_else(|| state.ams_bambu_bits.clone());
    if let Some(status_code) = as_i64(ams_status_signal) {
        state.ams_status_code = Some(status_code);
        if let Some((status_main, status_sub)) = split_ams_status_code(status_code) {
            state.ams_status_main = Some(status_main);
            state.ams_status_sub = Some(status_sub);
        }
    }

    merge_raw_payload_snapshot(state, print, message);
    let changed_job =
        substantive_value_changed(state.subtask_id.as_deref(), prior_job_id.as_deref())
            || substantive_value_changed(state.subtask_name.as_deref(), prior_job_name.as_deref())
            || (prior_job_id.is_none()
                && prior_job_name.is_none()
                && (state.subtask_id.is_some() || state.subtask_name.is_some()));
    let running = refill_print_is_running(state, previous);
    update_feeder_handover(state, running, changed_job, print);
    if let Some(ams) = print.get("ams") {
        merge_ams_trays(state, ams, previous);
    }
    true
}

fn update_feeder_handover(
    state: &mut BambuLiveObservedStateRow,
    running: bool,
    changed_job: bool,
    print: &Value,
) {
    let Some(fields) = state
        .raw_payload_json
        .as_mut()
        .and_then(|raw| raw.get_mut("_bfm_observed_fields"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    if !running || changed_job {
        fields.insert("refill_hms_events".to_owned(), Value::Null);
    }
    if let Some(active) = print.get("hms").and_then(refill_hms_sources) {
        // HMS is a list of active notifications. Reconnects and first snapshots
        // establish a baseline. Only subsequent rising edges identify new events.
        let previous = fields.insert("refill_hms_active".to_owned(), json!(active));
        if running
            && !changed_job
            && let Some(previous) = previous.as_ref().and_then(Value::as_array)
        {
            for source in active {
                if previous.iter().any(|value| value.as_i64() == Some(source)) {
                    continue;
                }
                fields.entry("refill_hms_events").or_insert(Value::Null)[source.to_string()] =
                    json!(state.last_seen_at);
            }
        }
    }
    let feeder = fields.entry("feeder").or_insert(Value::Null);
    if !running || changed_job {
        *feeder = Value::Null;
    }
    let Some(current) = as_i64(print.pointer("/ams/tray_now")) else {
        return;
    };
    if !running || current == 255 {
        return;
    }
    if !(0..=135).contains(&current) {
        // 254 is the external spool. Unrecognized coordinates also break the chain.
        *feeder = Value::Null;
        return;
    }
    let last = feeder.get("current").and_then(Value::as_i64);
    if last != Some(current) {
        *feeder = json!({"current": current, "from": last, "changed_at": state.last_seen_at});
    }
}

fn refill_hms_sources(hms: &Value) -> Option<Vec<i64>> {
    let mut sources = Vec::new();
    for item in hms.as_array()? {
        let attr = u32::try_from(item.get("attr")?.as_u64()?).ok()?;
        let code = u32::try_from(item.get("code")?.as_u64()?).ok()?;
        let unit = (attr >> 16) & 0xff;
        let part = (attr >> 8) & 0xff;
        // Bambu HMS 07uu-2s00-0003-0002 identifies a standard AMS source
        // that ran out and automatically switched to another roll.
        if code == 0x0003_0002 && attr >> 24 == 0x07 && unit < 8 && (0x20..=0x23).contains(&part) {
            sources.push(i64::from(4 * unit + part - 0x20));
        }
    }
    Some(sources)
}

pub(crate) fn observed_auto_refill_at(
    state: &BambuLiveObservedStateRow,
    raw_source: i64,
) -> Option<&str> {
    if !state.online || !state.mqtt_connected {
        return None;
    }
    state
        .raw_payload_json
        .as_ref()?
        .pointer("/_bfm_observed_fields/refill_hms_events")?
        .get(raw_source.to_string())?
        .as_str()
}

pub(crate) fn observed_internal_feeder(state: &BambuLiveObservedStateRow) -> Option<i64> {
    let feeder = state
        .raw_payload_json
        .as_ref()?
        .pointer("/_bfm_observed_fields/feeder")?;
    let current = feeder.get("current")?.as_i64()?;
    if !state.mqtt_connected
        || !state.online
        || decode_bambu_tray_coordinate(current)
            != (state.active_ams_index, state.active_tray_index)
    {
        return None;
    }
    Some(current)
}

pub(crate) fn observed_feeder_handover(
    state: &BambuLiveObservedStateRow,
) -> Option<(i64, i64, &str)> {
    let current = observed_internal_feeder(state)?;
    let feeder = state
        .raw_payload_json
        .as_ref()?
        .pointer("/_bfm_observed_fields/feeder")?;
    Some((
        feeder.get("from")?.as_i64()?,
        current,
        feeder.get("changed_at")?.as_str()?,
    ))
}

fn merge_ams_trays(
    state: &mut BambuLiveObservedStateRow,
    ams: &Value,
    previous: Option<&BambuLiveObservedStateRow>,
) {
    let global_mask = parse_ams_mask(ams.get("tray_exist_bits").and_then(Value::as_str));
    let mut unit_masks = HashMap::new();
    let mut reports = BTreeMap::new();
    for (position, unit) in ams
        .get("ams")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let unit_index = as_i64(unit.get("id")).unwrap_or(position as i64);
        if let Some(mask) = parse_ams_mask(unit.get("tray_exist_bits").and_then(Value::as_str)) {
            unit_masks.insert(unit_index, mask);
        }
        for tray in unit
            .get("tray")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(tray_index) = as_i64(tray.get("id")) {
                reports.insert((unit_index, tray_index), Some(tray));
            }
        }
    }
    if global_mask.is_none() && unit_masks.is_empty() && reports.is_empty() {
        return;
    }

    if state.trays.is_empty()
        && let Some(previous) = previous
    {
        state.trays.clone_from(&previous.trays);
    }
    let mut previous_trays: BTreeMap<_, _> = std::mem::take(&mut state.trays)
        .into_iter()
        .map(|tray| ((tray.ams_index.unwrap_or(0), tray.tray_index), tray))
        .collect();
    for position in previous_trays.keys() {
        reports.entry(*position).or_default();
    }

    let observed_at = state.last_seen_at.clone().unwrap_or_else(now_iso_string);
    let mut observed_fields = state
        .raw_payload_json
        .as_mut()
        .and_then(|raw| raw.get_mut("_bfm_observed_fields"))
        .and_then(Value::as_object_mut);
    if let Some(fields) = observed_fields.as_deref_mut()
        && (global_mask.is_some() || !unit_masks.is_empty())
    {
        let masks = fields
            .entry("unit_tray_exist_bits")
            .or_insert_with(|| json!({}));
        if let Some(masks) = masks.as_object_mut() {
            if global_mask.is_some() {
                // A newer packed mask supersedes local masks only for units it can address.
                masks.retain(|unit, _| {
                    unit.parse::<i64>()
                        .is_ok_and(|id| id >= i64::from(u128::BITS / 4))
                });
            }
            for (unit, mask) in &unit_masks {
                masks.insert(unit.to_string(), json!((mask & 0xf) as u8));
            }
        }
    }
    for ((unit, slot), report) in reports {
        let prior = previous_trays.remove(&(unit, slot));
        // Unit masks use local tray indexes. The top-level mask packs four
        // trays per standard AMS. A carried mask is never another reading.
        let presence = tray_presence(unit, slot, unit_masks.get(&unit).copied(), global_mask);
        if report.is_none() && presence.is_none() {
            if let Some(prior) = prior {
                state.trays.push(prior);
            }
            continue;
        }
        let tray = merge_tray_payload(
            prior.as_ref(),
            Some(unit),
            slot,
            report.unwrap_or(&Value::Null),
            &observed_at,
            presence,
        );
        if let Some(fields) = observed_fields.as_deref_mut() {
            for (field, reported) in [
                ("unloaded", !tray.loaded),
                ("absent", presence == Some(false)),
            ] {
                let key = tray_absence_time_key(&tray, field);
                if tray.loaded {
                    // Positive presence ends the interval even across polls.
                    fields.insert(key, Value::Null);
                } else if reported
                    && (prior.as_ref().is_some_and(|row| row.loaded)
                        || fields.get(&key).and_then(Value::as_str).is_none())
                {
                    // Repeated reports do not turn an old removal into a new runout.
                    fields.insert(key, Value::String(observed_at.clone()));
                }
            }
        }
        state.trays.push(tray);
    }
}

fn tray_presence(
    unit: i64,
    slot: i64,
    unit_mask: Option<u128>,
    global_mask: Option<u128>,
) -> Option<bool> {
    if !(0..4).contains(&slot) || unit < 0 {
        return None;
    }
    if let Some(mask) = unit_mask {
        return mask_slot_present(mask, slot);
    }
    let global_slot = unit.checked_mul(4)?.checked_add(slot)?;
    mask_slot_present(global_mask?, global_slot)
}

pub(crate) fn last_reported_tray_presence(
    observed: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<bool> {
    let unit = tray.ams_index.unwrap_or(0);
    let unit_mask = observed
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/_bfm_observed_fields/unit_tray_exist_bits"))
        .and_then(|masks| masks.get(unit.to_string()))
        .and_then(Value::as_u64)
        .map(u128::from);
    tray_presence(
        unit,
        tray.tray_index,
        unit_mask,
        parse_ams_mask(observed.ams_exist_bits.as_deref()),
    )
}

fn tray_absence_time_key(tray: &BambuLiveObservedTrayRow, field: &str) -> String {
    format!(
        "ams_{}_tray_{}_{field}_at",
        tray.ams_index.unwrap_or(0),
        tray.tray_index
    )
}

pub(crate) fn confirmed_tray_absence_at<'a>(
    observed: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<&'a str> {
    tray_absence_edge(observed, tray, "absent")
}

pub(crate) fn first_unloaded_at<'a>(
    observed: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<&'a str> {
    tray_absence_edge(observed, tray, "unloaded")
}

fn tray_absence_edge<'a>(
    observed: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
    field: &str,
) -> Option<&'a str> {
    if tray.loaded || !observed.mqtt_connected || !observed.online {
        return None;
    }
    observed
        .raw_payload_json
        .as_ref()?
        .get("_bfm_observed_fields")?
        .get(tray_absence_time_key(tray, field))?
        .as_str()
}

fn merge_raw_payload_snapshot(
    state: &mut BambuLiveObservedStateRow,
    print: &Value,
    message: &Value,
) {
    let job_state_signal = first_value_ref([
        print.pointer("/job/job_state"),
        message.pointer("/job/job_state"),
        print.get("job_state"),
        message.get("job_state"),
    ]);
    let ams_status_signal = first_value_ref([
        print.pointer("/ams/ams_status"),
        message.pointer("/ams/ams_status"),
        print.get("ams_status"),
        message.get("ams_status"),
    ]);
    let mut merged = state
        .raw_payload_json
        .take()
        .unwrap_or_else(|| Value::Object(Map::new()));
    merge_json_object(&mut merged, print);

    if let Some(object) = merged.as_object_mut() {
        object.insert(
            "_bfm_job".to_string(),
            json!({
                "gcode_state": state.gcode_state.as_deref(),
                "print_type": state.print_type.as_deref(),
                "subtask_id": state.subtask_id.as_deref(),
                "subtask_name": state.subtask_name.as_deref(),
                "session_key": state.subtask_id.as_ref().map(|subtask_id| format!("subtask:{subtask_id}")),
                "progress_percent": state.progress_percent,
                "remaining_minutes": state.remaining_minutes,
                "prepare_percent": state.prepare_percent,
                "print_stage": state.print_stage,
                "print_error_code": state.print_error_code,
                "job_state_code": state.job_state_code,
                "active_ams_index": state.active_ams_index,
                "active_tray_index": state.active_tray_index,
            }),
        );
        object.insert(
            "_bfm_ams_status".to_string(),
            json!({
                "ams_status_code": state.ams_status_code,
                "ams_status_main": state.ams_status_main,
                "ams_status_sub": state.ams_status_sub,
            }),
        );
        let mut observed_fields = object
            .get("_bfm_observed_fields")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        if let Some(fields) = observed_fields.as_object_mut() {
            record_observed_field_time(
                fields,
                "gcode_state_at",
                print.get("gcode_state"),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "progress_percent_at",
                print
                    .get("mc_percent")
                    .filter(|value| as_i64(Some(value)).is_some()),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "prepare_percent_at",
                print.get("gcode_file_prepare_percent"),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "print_stage_at",
                print.get("mc_print_stage"),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "job_state_at",
                job_state_signal,
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "remaining_minutes_at",
                print
                    .get("mc_remaining_time")
                    .filter(|value| as_i64(Some(value)).is_some()),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "nozzle_temper_at",
                print
                    .get("nozzle_temper")
                    .filter(|value| as_f64(Some(value)).is_some()),
                state.last_seen_at.as_deref(),
            );
            if as_f64(print.get("nozzle_temper")).is_some_and(is_print_capable_temp) {
                fields.insert(
                    "nozzle_print_capable_at".to_string(),
                    state
                        .last_seen_at
                        .as_deref()
                        .map(|value| Value::String(value.to_string()))
                        .unwrap_or(Value::Null),
                );
            }
            record_observed_field_time(
                fields,
                "active_tray_index_at",
                print
                    .pointer("/ams/tray_now")
                    .filter(|value| as_i64(Some(value)).is_some()),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "ams_exist_bits_at",
                print
                    .pointer("/ams/tray_exist_bits")
                    .filter(|value| parse_ams_mask(value.as_str()).is_some()),
                state.last_seen_at.as_deref(),
            );
            record_observed_field_time(
                fields,
                "ams_status_at",
                ams_status_signal,
                state.last_seen_at.as_deref(),
            );
            if print.get("subtask_id").is_some()
                || message.get("subtask_id").is_some()
                || message.get("project_id").is_some()
                || message.get("task_id").is_some()
                || message.get("job_id").is_some()
                || print.get("subtask_name").is_some()
                || message.get("subtask_name").is_some()
            {
                fields.insert(
                    "job_identity_at".to_string(),
                    state
                        .last_seen_at
                        .as_deref()
                        .map(|value| Value::String(value.to_string()))
                        .unwrap_or(Value::Null),
                );
            }
        }
        object.insert("_bfm_observed_fields".to_string(), observed_fields);
        object.insert(
            "_bfm_last_message".to_string(),
            json!({
                "sequence_id": first_value_string([print.get("sequence_id"), message.get("sequence_id")]),
                "command": first_value_string([print.get("command"), message.get("command")]),
                "msg": first_value_string([print.get("msg"), message.get("msg")]),
                "has_ams": print.get("ams").is_some(),
                "has_trays": print.pointer("/ams/ams/0/tray").is_some(),
                "has_job_identity": state.subtask_id.is_some(),
                "has_job_state": job_state_signal.is_some(),
                "has_ams_status": ams_status_signal.is_some(),
                "has_ams_exist_bits": print.pointer("/ams/tray_exist_bits").is_some(),
                "has_nozzle_temp": print.get("nozzle_temper").is_some(),
                "has_progress": print.get("mc_percent").is_some(),
                "has_remaining_time": print.get("mc_remaining_time").is_some(),
            }),
        );
    }
    state.raw_payload_json = Some(merged);
}

fn record_observed_field_time(
    fields: &mut Map<String, Value>,
    key: &str,
    signal: Option<&Value>,
    observed_at: Option<&str>,
) {
    if signal.is_some() {
        fields.insert(
            key.to_string(),
            observed_at
                .map(|value| Value::String(value.to_string()))
                .unwrap_or(Value::Null),
        );
    }
}

fn merge_json_object(target: &mut Value, source: &Value) {
    match (target, source) {
        (Value::Object(target), Value::Object(source)) => {
            for (key, source_value) in source {
                if key.starts_with("_bfm_") {
                    continue;
                }
                match target.get_mut(key) {
                    Some(target_value) => merge_json_object(target_value, source_value),
                    None => {
                        target.insert(key.clone(), source_value.clone());
                    }
                }
            }
        }
        (target, source) => {
            *target = source.clone();
        }
    }
}

pub(crate) fn annotate_capture_poll_metadata(
    state: &mut BambuLiveObservedStateRow,
    supported_message_count: i64,
    first_payload_at: Option<&str>,
    last_payload_at: Option<&str>,
    elapsed_ms: i64,
) {
    let Some(object) = state
        .raw_payload_json
        .as_mut()
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    let tray_count = state.trays.len();
    let loaded_tray_count = state.trays.iter().filter(|tray| tray.loaded).count();
    let tracked_weight_tray_count = state
        .trays
        .iter()
        .filter(|tray| tray.remaining_grams.is_some())
        .count();
    object.insert(
        "_bfm_capture".to_string(),
        json!({
            "schema": "bambu-live-capture-v2",
            "snapshot_kind": "merged_mqtt_poll",
            "poll_timeout_secs": MQTT_TIMEOUT_SECS,
            "burst_settle_ms": MQTT_BURST_SETTLE_MS,
            "poll_elapsed_ms": elapsed_ms,
            "supported_message_count": supported_message_count,
            "first_payload_at": first_payload_at,
            "last_payload_at": last_payload_at,
            "last_seen_at": state.last_seen_at.as_deref(),
            "merged_tray_count": tray_count,
            "loaded_tray_count": loaded_tray_count,
            "tracked_weight_tray_count": tracked_weight_tray_count,
            "note": "Supported MQTT publish payloads are merged into this diagnostic snapshot for capture/export.",
        }),
    );
}

pub(crate) fn merge_tray_payload(
    previous: Option<&BambuLiveObservedTrayRow>,
    ams_index: Option<i64>,
    tray_index: i64,
    tray: &Value,
    observed_at: &str,
    slot_present_from_exist_bits: Option<bool>,
) -> BambuLiveObservedTrayRow {
    let substantive_fields = tray
        .as_object()
        .map(has_substantive_tray_fields)
        .unwrap_or(false);
    let observed_rfid_tag = normalize_identity_text(as_string(tray.get("tag_uid")));
    let tray_uuid = normalize_identity_text(as_string(tray.get("tray_uuid")));
    let chip_id = normalize_identity_text(as_string(tray.pointer("/chip_id")));
    let tray_info_idx = normalize_identity_text(as_string(tray.get("tray_info_idx")));
    let tray_id_name = normalize_identity_text(as_string(tray.get("tray_id_name")));
    let nozzle_temp_min_c = normalize_nozzle_setting_temp(as_f64(tray.get("nozzle_temp_min")));
    let nozzle_temp_max_c = normalize_nozzle_setting_temp(as_f64(tray.get("nozzle_temp_max")));
    let filament_type = as_string(tray.get("tray_type"));
    let filament_name = as_string(tray.get("tray_sub_brands"));
    let color_hex = normalize_color(as_string(tray.get("tray_color")));
    let tray_weight_g = normalize_tray_weight(as_i64(tray.get("tray_weight")));
    let remaining_percent = normalize_remaining_percent(as_i64(tray.get("remain")));
    let has_rfid_identity_signal = tray_uuid.is_some() || observed_rfid_tag.is_some();
    let has_live_observation_signal = observed_rfid_tag.is_some()
        || tray_uuid.is_some()
        || chip_id.is_some()
        || tray_info_idx.is_some()
        || tray_id_name.is_some();
    let present_by_exist_bits = slot_present_from_exist_bits == Some(true);
    let empty_by_exist_bits = slot_present_from_exist_bits == Some(false);
    let empty_observation = empty_by_exist_bits
        || (!present_by_exist_bits && !substantive_fields && !has_live_observation_signal);
    let metadata_replacement_signal = previous.is_some()
        && substantive_tray_metadata_changed(
            previous,
            filament_type.as_deref(),
            filament_name.as_deref(),
            color_hex.as_deref(),
        );
    let identity_replacement_signal = previous.is_some_and(|previous| {
        observed_identity_changed(previous, tray_uuid.as_deref(), observed_rfid_tag.as_deref())
    });
    let should_reset_observed_identity =
        empty_observation || metadata_replacement_signal || identity_replacement_signal;
    let should_reset_weight = should_reset_observed_identity;
    let prior_tray_weight_g = (!should_reset_weight)
        .then(|| previous.and_then(|value| value.tray_weight_g))
        .flatten();
    let fresh_remaining_grams = remaining_percent
        .zip(tray_weight_g.or(prior_tray_weight_g))
        .and_then(|(percent, tray_weight_g)| percent_to_grams(percent, tray_weight_g));

    let previous_loaded = previous.map(|value| value.loaded).unwrap_or(false);
    let loaded = if empty_observation {
        false
    } else if present_by_exist_bits || substantive_fields || has_live_observation_signal {
        true
    } else {
        previous_loaded
    };

    BambuLiveObservedTrayRow {
        ams_index,
        tray_index,
        loaded,
        filament_type: if empty_by_exist_bits {
            None
        } else if empty_observation {
            filament_type
        } else {
            filament_type.or_else(|| previous.and_then(|value| value.filament_type.clone()))
        },
        filament_name: if empty_by_exist_bits {
            None
        } else if empty_observation {
            filament_name
        } else {
            filament_name.or_else(|| previous.and_then(|value| value.filament_name.clone()))
        },
        color_hex: if empty_by_exist_bits {
            None
        } else if empty_observation {
            color_hex
        } else {
            color_hex.or_else(|| previous.and_then(|value| value.color_hex.clone()))
        },
        tray_weight_g: if empty_by_exist_bits {
            None
        } else if should_reset_weight {
            tray_weight_g
        } else if empty_observation {
            None
        } else {
            tray_weight_g.or_else(|| previous.and_then(|value| value.tray_weight_g))
        },
        remaining_percent: if empty_by_exist_bits {
            None
        } else if should_reset_weight {
            remaining_percent
        } else {
            remaining_percent.or_else(|| previous.and_then(|value| value.remaining_percent))
        },
        remaining_grams: if empty_by_exist_bits {
            None
        } else if should_reset_weight {
            fresh_remaining_grams
        } else {
            fresh_remaining_grams.or_else(|| previous.and_then(|value| value.remaining_grams))
        },
        last_weight_seen_at: if empty_by_exist_bits {
            None
        } else if fresh_remaining_grams.is_some() {
            Some(observed_at.to_string())
        } else if should_reset_weight {
            None
        } else {
            previous.and_then(|value| value.last_weight_seen_at.clone())
        },
        observed_rfid_tag: if empty_by_exist_bits {
            None
        } else if should_reset_observed_identity {
            observed_rfid_tag
        } else {
            observed_rfid_tag.or_else(|| previous.and_then(|value| value.observed_rfid_tag.clone()))
        },
        tray_uuid: if empty_by_exist_bits {
            None
        } else if should_reset_observed_identity {
            tray_uuid
        } else {
            tray_uuid.or_else(|| previous.and_then(|value| value.tray_uuid.clone()))
        },
        chip_id: if empty_by_exist_bits {
            None
        } else if should_reset_observed_identity {
            chip_id
        } else {
            chip_id.or_else(|| previous.and_then(|value| value.chip_id.clone()))
        },
        tray_info_idx: if empty_by_exist_bits {
            None
        } else if should_reset_observed_identity {
            tray_info_idx
        } else {
            tray_info_idx.or_else(|| previous.and_then(|value| value.tray_info_idx.clone()))
        },
        tray_id_name: if empty_by_exist_bits {
            None
        } else if should_reset_observed_identity {
            tray_id_name
        } else {
            tray_id_name.or_else(|| previous.and_then(|value| value.tray_id_name.clone()))
        },
        nozzle_temp_min_c: if empty_by_exist_bits {
            None
        } else {
            nozzle_temp_min_c.or_else(|| previous.and_then(|value| value.nozzle_temp_min_c))
        },
        nozzle_temp_max_c: if empty_by_exist_bits {
            None
        } else {
            nozzle_temp_max_c.or_else(|| previous.and_then(|value| value.nozzle_temp_max_c))
        },
        last_identity_seen_at: if empty_by_exist_bits {
            None
        } else if has_rfid_identity_signal {
            Some(observed_at.to_string())
        } else if should_reset_observed_identity {
            None
        } else {
            previous.and_then(|value| value.last_identity_seen_at.clone())
        },
        last_empty_seen_at: if empty_observation {
            Some(observed_at.to_string())
        } else {
            previous.and_then(|value| value.last_empty_seen_at.clone())
        },
        empty_observation_count: if empty_observation {
            Some(
                previous
                    .and_then(|value| value.empty_observation_count)
                    .unwrap_or(0)
                    + 1,
            )
        } else if loaded {
            Some(0)
        } else {
            previous.and_then(|value| value.empty_observation_count)
        },
        matched_inventory_spool_id: if should_reset_observed_identity {
            None
        } else {
            previous.and_then(|value| value.matched_inventory_spool_id.clone())
        },
        matched_inventory_mode: if should_reset_observed_identity {
            None
        } else {
            previous.and_then(|value| value.matched_inventory_mode.clone())
        },
        match_status: if should_reset_observed_identity {
            None
        } else {
            previous.and_then(|value| value.match_status.clone())
        },
        match_note: if should_reset_observed_identity {
            None
        } else {
            previous.and_then(|value| value.match_note.clone())
        },
    }
}

fn substantive_tray_metadata_changed(
    previous: Option<&BambuLiveObservedTrayRow>,
    filament_type: Option<&str>,
    filament_name: Option<&str>,
    color_hex: Option<&str>,
) -> bool {
    let Some(previous) = previous else {
        return false;
    };
    substantive_value_changed(filament_type, previous.filament_type.as_deref())
        || substantive_value_changed(filament_name, previous.filament_name.as_deref())
        || substantive_value_changed(color_hex, previous.color_hex.as_deref())
}

fn observed_identity_changed(
    previous: &BambuLiveObservedTrayRow,
    tray_uuid: Option<&str>,
    observed_rfid_tag: Option<&str>,
) -> bool {
    let next_uuid = tray_uuid.map(str::trim).filter(|value| !value.is_empty());
    let previous_uuid = previous
        .tray_uuid
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let next_tag = observed_rfid_tag
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let previous_tag = previous
        .observed_rfid_tag
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(next_uuid) = next_uuid {
        return previous_uuid
            .or(previous_tag)
            .is_none_or(|previous_identity| !previous_identity.eq_ignore_ascii_case(next_uuid));
    }
    if let Some(next_tag) = next_tag {
        return previous_tag
            .or(previous_uuid)
            .is_none_or(|previous_identity| !previous_identity.eq_ignore_ascii_case(next_tag));
    }
    false
}

fn substantive_value_changed(next: Option<&str>, previous: Option<&str>) -> bool {
    let Some(next) = next.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let Some(previous) = previous.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    !next.eq_ignore_ascii_case(previous)
}

fn has_substantive_tray_fields(object: &Map<String, Value>) -> bool {
    object.iter().any(|(key, value)| {
        key != "id"
            && !matches!(value, Value::Null)
            && !matches!(value, Value::String(text) if text.trim().is_empty())
    })
}

fn normalize_identity_text(value: Option<String>) -> Option<String> {
    let value = value?;
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().all(|character| character == '0') {
        return None;
    }
    Some(trimmed.to_string())
}

fn normalize_remaining_percent(value: Option<i64>) -> Option<i64> {
    let value = value?;
    if !(0..=100).contains(&value) {
        return None;
    }
    Some(value)
}

fn normalize_tray_weight(value: Option<i64>) -> Option<i64> {
    let value = value?;
    if !(1..=100_000).contains(&value) {
        return None;
    }
    Some(value)
}

fn normalize_nozzle_setting_temp(value: Option<f64>) -> Option<f64> {
    let value = value?;
    if value <= 0.0 || value > 400.0 {
        return None;
    }
    Some(value)
}

fn percent_to_grams(value: i64, tray_weight_g: i64) -> Option<i64> {
    if !(0..=100).contains(&value) || !(1..=100_000).contains(&tray_weight_g) {
        return None;
    }
    tray_weight_g
        .checked_mul(value)?
        .checked_add(50)
        .map(|grams| grams / 100)
}

fn as_i64(value: Option<&Value>) -> Option<i64> {
    match value {
        Some(Value::Number(number)) => number.as_i64(),
        Some(Value::String(raw)) => raw.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn sanitize_ams_temperature_c(value: Option<f64>) -> Option<f64> {
    let value = value?;
    if !value.is_finite() {
        return None;
    }
    // Plain AMS units are not heated, while newer drying-capable AMS units still stay
    // far below nozzle/bed temperatures. Values above this are not trustworthy air temp.
    if (-20.0..=80.0).contains(&value) {
        Some(value)
    } else {
        None
    }
}

fn as_f64(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(raw)) => raw.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn as_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

fn as_value_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(Value::Number(number)) => Some(number.to_string()),
        _ => None,
    }
}

fn first_value_string<const N: usize>(values: [Option<&Value>; N]) -> Option<String> {
    values.into_iter().find_map(as_value_string)
}

fn first_value_ref<const N: usize>(values: [Option<&Value>; N]) -> Option<&Value> {
    values.into_iter().flatten().next()
}

fn split_ams_status_code(status_code: i64) -> Option<(i64, i64)> {
    if status_code < 0 {
        return None;
    }
    Some((status_code >> 8, status_code & 0xff))
}

fn normalize_color(value: Option<String>) -> Option<String> {
    let value = value?;
    let trimmed = value.trim().trim_start_matches('#');
    if trimmed.len() == 8 {
        Some(format!("#{}", &trimmed[..6]).to_uppercase())
    } else if trimmed.len() == 6 {
        Some(format!("#{trimmed}").to_uppercase())
    } else {
        Some(value)
    }
}

pub(crate) fn now_iso_string() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    chrono_like_utc(timestamp)
}

fn chrono_like_utc(timestamp: u64) -> String {
    let seconds = timestamp as i64;
    let days = seconds.div_euclid(86_400);
    let seconds_of_day = seconds.rem_euclid(86_400);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if month <= 2 { 1 } else { 0 };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
pub(crate) fn tray_exist_bits_slot_present(bits: Option<&str>, tray_index: i64) -> Option<bool> {
    mask_slot_present(parse_ams_mask(bits)?, tray_index)
}

pub(crate) fn parse_ams_mask(bits: Option<&str>) -> Option<u128> {
    let raw = bits?.trim();
    if raw.is_empty() {
        return None;
    }
    let normalized = raw
        .strip_prefix("0x")
        .or_else(|| raw.strip_prefix("0X"))
        .unwrap_or(raw);
    u128::from_str_radix(normalized, 16).ok()
}

fn mask_slot_present(mask: u128, tray_index: i64) -> Option<bool> {
    Some(mask.checked_shr(u32::try_from(tray_index).ok()?)? & 1 != 0)
}

pub(crate) fn observed_field_is_fresh(
    observed: &BambuLiveObservedStateRow,
    field_key: &str,
) -> bool {
    let Some(raw_payload) = observed.raw_payload_json.as_ref() else {
        // Unit tests and legacy persisted observations may not have per-field timestamps.
        return true;
    };
    let Some(observed_at) = parse_flexible_timestamp(observed.last_seen_at.as_deref()) else {
        return false;
    };
    let Some(field_seen_at) = raw_payload
        .pointer(&format!("/_bfm_observed_fields/{field_key}"))
        .and_then(Value::as_str)
        .and_then(|value| parse_flexible_timestamp(Some(value)))
    else {
        return false;
    };
    let age = observed_at - field_seen_at;
    age >= TimeDuration::ZERO && age <= TimeDuration::seconds(LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS)
}

pub(crate) fn observed_recorded_field_is_recent(
    observed: &BambuLiveObservedStateRow,
    field_key: &str,
    max_age_seconds: i64,
) -> bool {
    let Some(raw_payload) = observed.raw_payload_json.as_ref() else {
        return false;
    };
    let Some(observed_at) = parse_flexible_timestamp(observed.last_seen_at.as_deref()) else {
        return false;
    };
    let Some(field_seen_at) = raw_payload
        .pointer(&format!("/_bfm_observed_fields/{field_key}"))
        .and_then(Value::as_str)
        .and_then(|value| parse_flexible_timestamp(Some(value)))
    else {
        return false;
    };
    let age = observed_at - field_seen_at;
    age >= TimeDuration::ZERO && age <= TimeDuration::seconds(max_age_seconds)
}

pub(crate) fn is_probable_completed_carried_print_state(
    observed: &BambuLiveObservedStateRow,
) -> bool {
    if fresh_nozzle_can_extrude(observed) {
        return false;
    }
    has_carried_completion_progress(observed)
        && observed
            .raw_payload_json
            .as_ref()
            .is_some_and(raw_job_payload_has_no_current_fields)
}

fn fresh_nozzle_can_extrude(observed: &BambuLiveObservedStateRow) -> bool {
    observed
        .nozzle_temp_c
        .is_some_and(|temp| !is_below_extrusion_temp(temp))
        && observed_field_is_fresh(observed, "nozzle_temper_at")
}

pub(crate) fn is_credible_finished_print_state(observed: &BambuLiveObservedStateRow) -> bool {
    observed
        .progress_percent
        .is_none_or(|progress| progress >= LIVE_USAGE_AUTO_COMPLETE_PROGRESS_PERCENT)
        && observed.remaining_minutes.is_none_or(|minutes| {
            (0..=LIVE_USAGE_AUTO_COMPLETE_MAX_REMAINING_MINUTES).contains(&minutes)
        })
}

fn has_carried_completion_progress(observed: &BambuLiveObservedStateRow) -> bool {
    is_credible_finished_print_state(observed)
        || (observed
            .progress_percent
            .is_some_and(|progress| progress >= LIVE_USAGE_CARRIED_COMPLETE_PROGRESS_PERCENT)
            && observed.remaining_minutes.is_some_and(|minutes| {
                (0..=LIVE_USAGE_CARRIED_COMPLETE_MAX_REMAINING_MINUTES).contains(&minutes)
            }))
        || (observed.progress_percent.is_some_and(|progress| {
            progress >= LIVE_USAGE_CARRIED_LOST_JOB_COMPLETE_PROGRESS_PERCENT
        }) && observed.remaining_minutes.is_some_and(|minutes| {
            (0..=LIVE_USAGE_CARRIED_LOST_JOB_COMPLETE_MAX_REMAINING_MINUTES).contains(&minutes)
        }))
}

fn raw_job_payload_has_no_current_fields(payload: &Value) -> bool {
    let Some(job) = payload.get("_bfm_job").and_then(Value::as_object) else {
        return false;
    };
    [
        "active_tray_index",
        "gcode_state",
        "print_type",
        "progress_percent",
        "prepare_percent",
        "print_stage",
        "print_error_code",
        "remaining_minutes",
        "session_key",
        "subtask_id",
        "subtask_name",
    ]
    .into_iter()
    .all(|field| value_is_empty(job.get(field)))
}

fn value_is_empty(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::String(value)) => value.trim().is_empty(),
        _ => false,
    }
}

pub(crate) fn parse_flexible_timestamp(raw: Option<&str>) -> Option<OffsetDateTime> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    OffsetDateTime::parse(raw, &Rfc3339).ok().or_else(|| {
        let normalized = raw.replace(' ', "T");
        let with_timezone = if normalized.ends_with('Z')
            || normalized.contains('+')
            || normalized
                .rfind('-')
                .map(|index| index > 10)
                .unwrap_or(false)
        {
            normalized
        } else {
            format!("{normalized}Z")
        };
        OffsetDateTime::parse(&with_timezone, &Rfc3339).ok()
    })
}
