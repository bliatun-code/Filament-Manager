//! An explicit reading bit followed by its return to zero is observable on the P1S.
//! A persistent read-done bit alone provides no evidence of a new physical scan.
use super::parse_flexible_timestamp;
use crate::backend::filament_database::{BambuLiveObservedStateRow, BambuLiveObservedTrayRow};
use crate::backend::integrated_ams;
use crate::bambu_live_matching::live_tray_identity_text;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use time::Duration;

const PRE_READ_GAP: Duration = Duration::seconds(15);

fn key(tray: &BambuLiveObservedTrayRow) -> String {
    format!("{}:{}", tray.ams_index.unwrap_or(0), tray.tray_index)
}

// Track busy bits even before a unit reports a tray or RFID. Learning an identity in the
// middle of the first scan must not turn the next busy report into a new start edge.
pub(super) fn update_busy(
    fields: &mut Map<String, Value>,
    global: Option<u128>,
    units: &HashMap<i64, u128>,
) -> Value {
    let previous = fields.get("rfid_read_busy").cloned().unwrap_or(Value::Null);
    if global.is_none() && units.is_empty() {
        return previous;
    }
    let mut busy = previous.as_object().cloned().unwrap_or_default();
    if let Some(mut mask) = global {
        busy.retain(|unit, _| {
            unit.parse::<i64>()
                .is_ok_and(|id| id >= i64::from(u128::BITS / 4))
        });
        for rack in integrated_ams::racks() {
            let local = integrated_ams::local_mask(rack.unit_id, mask >> rack.tray_base);
            // Each packed bit can only represent one physical position.
            mask &= !(u128::from(local) << rack.tray_base);
            if local == 0 {
                busy.remove(&rack.unit_id.to_string());
            } else {
                busy.insert(rack.unit_id.to_string(), json!(local));
            }
        }
        let mut unit = 0;
        while mask != 0 {
            if mask & 15 != 0 {
                busy.insert(unit.to_string(), json!((mask & 15) as u8));
            }
            unit += 1;
            mask >>= 4;
        }
    }
    for (unit, mask) in units {
        let mask = integrated_ams::local_mask(*unit, *mask);
        if mask == 0 {
            busy.remove(&unit.to_string());
        } else {
            busy.insert(unit.to_string(), json!(mask));
        }
    }
    fields.insert("rfid_read_busy".into(), Value::Object(busy));
    previous
}

pub(super) fn busy(masks: &Value, unit: i64, slot: i64) -> bool {
    (0..integrated_ams::slot_count(unit)).contains(&slot)
        && masks
            .get(unit.to_string())
            .and_then(Value::as_u64)
            .is_some_and(|mask| mask & (1 << slot) != 0)
}

pub(super) fn record(
    fields: &mut Map<String, Value>,
    previous: Option<&BambuLiveObservedTrayRow>,
    tray: &BambuLiveObservedTrayRow,
    at: &str,
    reading: Option<bool>,
    presence: Option<bool>,
) {
    let key = key(tray);
    let rfid = live_tray_identity_text(tray);
    let prior_rfid = previous.and_then(live_tray_identity_text);
    // The P1S can clear the tray several seconds before it raises the reader's busy bit.
    // Retain the old identity separately: the physical tray itself remains empty.
    if rfid.is_none()
        && let Some(prior) = previous.filter(|old| old.loaded)
        && let Some(id) = prior_rfid
        && recent(
            prior.last_identity_seen_at.as_deref(),
            at,
            Duration::minutes(3),
        )
        && recent(
            prior.last_weight_seen_at.as_deref(),
            at,
            Duration::minutes(3),
        )
    {
        let gaps = slot_map(fields, "rfid_read_departures");
        gaps[&key] = json!({"at":at, "rfid":id, "await_reader":true});
    }
    let gap = fields
        .get_mut("rfid_read_departures")
        .and_then(Value::as_object_mut)
        .and_then(|gaps| {
            // A separate physical removal report remains authoritative for ordinary runout
            // processing. A tray report from the idle reader itself can precede its start edge.
            if presence == Some(false)
                && reading.is_none()
                && let Some(gap) = gaps.get_mut(&key)
            {
                gap["await_reader"] = Value::Bool(false);
            }
            let valid = gaps
                .get(&key)
                .is_some_and(|d| recent(d["at"].as_str(), at, PRE_READ_GAP));
            if !valid || rfid.is_some() || reading == Some(true) {
                return gaps.remove(&key).filter(|_| valid && reading == Some(true));
            }
            None
        });
    if reading == Some(true) {
        // Only a new positively observed edge is passed here. A previous finished or
        // interrupted cycle cannot supply a missing anchor for this scan.
        let scans = slot_map(fields, "rfid_read_cycles");
        if let Some(id) = gap.as_ref().and_then(|d| d["rfid"].as_str()).or(prior_rfid)
            && rfid.is_none_or(|current| current.eq_ignore_ascii_case(id))
        {
            scans[&key] = json!({"started_at":at, "rfid":id});
            if gap.is_some() && rfid.is_none() {
                scans[&key]["awaiting_return"] = Value::Bool(true);
            }
        } else if let Some(scans) = scans.as_object_mut() {
            scans.remove(&key);
        }
        return;
    }
    let Some(scans) = fields
        .get_mut("rfid_read_cycles")
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    let Some(scan) = scans.get_mut(&key) else {
        return;
    };
    let same = scan["rfid"]
        .as_str()
        .zip(rfid)
        .is_none_or(|(a, b)| a.eq_ignore_ascii_case(b));
    if (presence == Some(false) && scan["awaiting_return"] != true) || !same {
        scans.remove(&key);
        return;
    }
    if rfid.is_some()
        && let Some(scan) = scan.as_object_mut()
    {
        scan.remove("awaiting_return");
    }
    // A transient unknown tray while the reader is busy retains the original anchor.
    if scan["finished_at"].is_null() && reading == Some(false) {
        scan["finished_at"] = json!(at);
    }
    if scan["finished_at"].is_string()
        && scan["result_at"].is_null()
        && rfid.is_some()
        && let Some(weight) = weight_since(tray, scan["started_at"].as_str(), at)
    {
        scan["result_at"] = json!(weight);
    }
}

fn slot_map<'a>(fields: &'a mut Map<String, Value>, key: &str) -> &'a mut Value {
    let slots = fields.entry(key).or_insert(Value::Null);
    if !slots.is_object() {
        *slots = json!({});
    }
    slots
}

fn recent(then: Option<&str>, now: &str, limit: Duration) -> bool {
    parse_flexible_timestamp(then)
        .zip(parse_flexible_timestamp(Some(now)))
        .is_some_and(|(then, now)| (Duration::ZERO..=limit).contains(&(now - then)))
}

fn weight_since<'a>(
    tray: &'a BambuLiveObservedTrayRow,
    start: Option<&str>,
    at: &str,
) -> Option<&'a str> {
    let start = parse_flexible_timestamp(start)?;
    let now = parse_flexible_timestamp(Some(at))?;
    let weight = tray.last_weight_seen_at.as_deref()?;
    let weight_at = parse_flexible_timestamp(Some(weight))?;
    let tag_at = parse_flexible_timestamp(tray.last_identity_seen_at.as_deref())?;
    ((Duration::ZERO..=Duration::minutes(3)).contains(&(now - start))
        && (start..=now).contains(&weight_at)
        && (start..=now).contains(&tag_at))
    .then_some(weight)
}

pub(crate) enum TrayWeightRead<'a> {
    Ordinary,
    Pending,
    Completed(&'a str, &'a str),
}

pub(crate) fn reading_physical_rfid(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    if let Some(busy_slots) = state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/_bfm_observed_fields/rfid_read_busy"))
    {
        return busy(busy_slots, tray.ams_index.unwrap_or(0), tray.tray_index);
    }
    let index = integrated_ams::packed_slot(tray.ams_index.unwrap_or(0), tray.tray_index);
    match (state.ams_reading_bits.as_deref(), index) {
        (Some(bits), Some(index)) if !bits.trim().is_empty() => {
            super::tray_exist_bits_slot_present(Some(bits), index).unwrap_or(true)
        }
        _ => false,
    }
}

pub(crate) fn tray_weight_read<'a>(
    state: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> TrayWeightRead<'a> {
    let Some(fields) = state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.get("_bfm_observed_fields"))
    else {
        return TrayWeightRead::Ordinary;
    };
    if fields
        .get("rfid_read_busy")
        .is_some_and(|masks| busy(masks, tray.ams_index.unwrap_or(0), tray.tray_index))
    {
        return TrayWeightRead::Pending;
    }
    if !tray.loaded
        && let Some(now) = state.last_seen_at.as_deref()
        && fields
            .get("rfid_read_departures")
            .and_then(|d| d.get(key(tray)))
            .is_some_and(|d| {
                d["await_reader"] == true && recent(d["at"].as_str(), now, PRE_READ_GAP)
            })
    {
        return TrayWeightRead::Pending;
    }
    let Some(scan) = fields
        .get("rfid_read_cycles")
        .and_then(|scans| scans.get(key(tray)))
    else {
        return TrayWeightRead::Ordinary;
    };
    let Some(start) = scan["started_at"].as_str() else {
        return TrayWeightRead::Ordinary;
    };
    let duration = parse_flexible_timestamp(state.last_seen_at.as_deref())
        .zip(parse_flexible_timestamp(Some(start)))
        .map(|(now, began)| now - began);
    if !duration.is_some_and(|d| (Duration::ZERO..=Duration::minutes(3)).contains(&d)) {
        return TrayWeightRead::Ordinary;
    }
    match (scan["finished_at"].as_str(), scan["result_at"].as_str()) {
        (Some(end), Some(weight)) if Some(weight) == tray.last_weight_seen_at.as_deref() => {
            TrayWeightRead::Completed(start, end)
        }
        (_, Some(_)) => TrayWeightRead::Ordinary,
        _ => TrayWeightRead::Pending,
    }
}
