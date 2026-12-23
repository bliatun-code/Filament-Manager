//! A P1S reports an unconfigured AMS profile as transparent white. A presence bit
//! is independent: the operator can clear a profile while the roll is still loaded.
use super::{explicit_empty_rfid_aliases, identity_is_recent, reading_physical_rfid, rfid_read};
use crate::backend::filament_database::{BambuLiveObservedStateRow, BambuLiveObservedTrayRow};
use serde_json::{json, Map, Value};

const INTERVALS: &str = "blank_profiles";

pub(super) fn no_identity(value: Option<&Value>) -> bool {
    value.is_none_or(|v| {
        v.is_null()
            || v.as_str()
                .is_some_and(|s| s.trim().bytes().all(|c| c == b'0'))
    })
}

fn transparent_white(row: &Value) -> bool {
    row.get("tray_color")
        .and_then(Value::as_str)
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("FFFFFF00"))
}

pub(super) fn reported(row: &Value) -> bool {
    ["tray_type", "tray_info_idx", "tray_sub_brands"]
        .iter()
        .all(|key| {
            row.get(key)
                .and_then(Value::as_str)
                .is_some_and(|s| s.trim().is_empty())
        })
        && transparent_white(row)
        && explicit_empty_rfid_aliases(row)
        && ["chip_id", "tray_id_name"]
            .iter()
            .all(|k| no_identity(row.get(k)))
}

fn slot_key(tray: &BambuLiveObservedTrayRow) -> String {
    format!("{}:{}", tray.ams_index.unwrap_or(0), tray.tray_index)
}

fn interval<'a>(
    fields: &'a Map<String, Value>,
    tray: &BambuLiveObservedTrayRow,
) -> Option<&'a str> {
    fields.get(INTERVALS)?.get(slot_key(tray))?.as_str()
}

pub(super) fn interval_active(
    fields: &Map<String, Value>,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    interval(fields, tray).is_some()
}

fn configured_in_report(row: &Value) -> bool {
    [
        "tray_type",
        "tray_info_idx",
        "tray_sub_brands",
        "tray_id_name",
        "tray_uuid",
        "tag_uid",
        "chip_id",
    ]
    .iter()
    .any(|key| !no_identity(row.get(key)))
        || (row
            .get("tray_color")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
            && !transparent_white(row))
}

pub(super) fn record(
    fields: &mut Map<String, Value>,
    tray: &BambuLiveObservedTrayRow,
    row: &Value,
    at: &str,
) -> bool {
    if reported(row) {
        if fields
            .get("rfid_read_busy")
            .is_some_and(|m| rfid_read::busy(m, tray.ams_index.unwrap_or(0), tray.tray_index))
        {
            return false;
        }
        let intervals = fields.entry(INTERVALS).or_insert_with(|| json!({}));
        if let Some(intervals) = intervals.as_object_mut() {
            // Subsequent pushes of the same blank profile cannot supersede a
            // newer manual inventory assignment, even after a reconnect.
            intervals.entry(slot_key(tray)).or_insert_with(|| json!(at));
        }
        return true;
    }
    if configured_in_report(row)
        && let Some(intervals) = fields.get_mut(INTERVALS).and_then(Value::as_object_mut)
    {
        intervals.remove(&slot_key(tray));
    }
    false
}

fn blank_since<'a>(
    state: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<&'a str> {
    if tray.physical_rfids().next().is_some() || reading_physical_rfid(state, tray) {
        return None;
    }
    let fields = state
        .raw_payload_json
        .as_ref()?
        .get("_bfm_observed_fields")?
        .as_object()?;
    interval(fields, tray)
}

pub(crate) fn has_blank_profile(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    blank_since(state, tray).is_some()
}

pub(crate) fn current_blank_profile_at<'a>(
    state: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<(&'a str, &'a str)> {
    if !state.online || !state.mqtt_connected {
        return None;
    }
    let confirmed = state
        .fresh_blank_profile_trays
        .get(&(tray.ams_index?, tray.tray_index))?
        .as_str();
    let since = blank_since(state, tray)?;
    identity_is_recent(Some(confirmed), 10).then_some((since, confirmed))
}

/// A new subscription may carry the first time of an ongoing blank interval,
/// never the authority to act. The first original full blank row supplies that.
pub(crate) fn carry_blank_profile_intervals(
    previous: &BambuLiveObservedStateRow,
    next: &mut BambuLiveObservedStateRow,
) {
    if let Some(intervals) = previous
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/_bfm_observed_fields/blank_profiles"))
        .filter(|v| v.as_object().is_some_and(|m| !m.is_empty()))
    {
        next.raw_payload_json = Some(json!({"_bfm_observed_fields":{(INTERVALS):intervals}}));
    }
}
