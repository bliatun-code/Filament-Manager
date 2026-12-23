//! Direct-connected AMS racks report the tool's location (id) separately
//! from the address it returns to (addr_id) and its filament source (snow).
use super::{
    as_f64, as_i64, blank_profile::no_identity, integrated_ams, reported_unit_id, rfid_read,
    BambuLiveObservedStateRow,
};
use crate::backend::database_printer_models::{BambuLivePrintTool, PrintToolStatus};
use serde_json::{Map, Value};

fn rack_id(print: &Value, state: &BambuLiveObservedStateRow) -> Option<i64> {
    let mut units = print
        .pointer("/ams/ams")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(index, unit)| reported_unit_id(unit, index))
        .chain(state.trays.iter().filter_map(|tray| tray.ams_index))
        .chain(state.print_tools.iter().map(|tool| tool.ams_index))
        .chain(
            print
                .pointer("/device/nozzle/info")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|item| as_i64(item.get("snow")).map(|n| n >> 8)),
        )
        .filter(|id| integrated_ams::for_unit(*id).is_some());
    let first = units.next()?;
    units.all(|unit| unit == first).then_some(first)
}

fn measurement(entry: &Value, key: &str, previous: Option<f64>) -> Option<f64> {
    if entry.get(key).is_none() {
        return previous;
    }
    as_f64(entry.get(key)).filter(|v| v.is_finite() && *v >= 0.0)
}

pub(super) fn update(state: &mut BambuLiveObservedStateRow, print: &Value) {
    let nozzle = &print["device"]["nozzle"];
    let connections = print.pointer("/ams/csl").and_then(Value::as_array);
    if nozzle.is_null() && connections.is_none() {
        return;
    }
    let Some(unit) = rack_id(print, state) else {
        return;
    };
    let slots = integrated_ams::slot_count(unit);
    let exist = as_i64(nozzle.get("exist"));
    let connected = as_i64(nozzle.get("hc"));
    let mut addresses = 0i64;
    let mut positions = 0i64;
    let mut sources = 0i64;
    let mut note_source = |raw: i64| {
        if raw >> 8 == unit && (raw & 255) < slots {
            sources |= 1 << (raw & 255);
        }
    };
    for source in connections
        .into_iter()
        .flatten()
        .filter_map(|n| as_i64(Some(n)))
    {
        note_source(source);
    }
    let entries = nozzle.get("info").and_then(Value::as_array);
    let mut complete = entries.is_some_and(|rows| !rows.is_empty());
    let tools = &mut state.print_tools;
    for entry in entries.into_iter().flatten() {
        if let Some(raw) = as_i64(entry.get("snow")) {
            note_source(raw);
        }
        let Some(slot) = as_i64(entry.get("addr_id")).filter(|a| (0..slots).contains(a)) else {
            complete = false;
            continue;
        };
        let old = tools
            .iter()
            .find(|t| t.ams_index == unit && t.tray_index == slot);
        let Some(id) = as_i64(entry.get("id")) else {
            complete = false;
            continue;
        };
        let status = match id {
            0..=15 => PrintToolStatus::Mounted,
            _ if id == 16 + slot => PrintToolStatus::Docked,
            _ => {
                complete = false;
                continue;
            }
        };
        if positions & (1 << id) != 0
            || addresses & (1 << slot) != 0
            || exist.is_some_and(|mask| mask & (1 << id) == 0)
        {
            complete = false;
            continue;
        }
        positions |= 1 << id;
        addresses |= 1 << slot;
        let tool = BambuLivePrintTool {
            ams_index: unit,
            tray_index: slot,
            status,
            diameter_mm: measurement(entry, "diameter", old.and_then(|t| t.diameter_mm))
                .filter(|v| (0.1..=2.0).contains(v)),
            wear: measurement(entry, "wear", old.and_then(|t| t.wear)),
        };
        // A sparse move to the carriage can precede the previous tool's return.
        tools.retain(|t| {
            t.ams_index != unit
                || (t.tray_index != slot
                    && !(status == PrintToolStatus::Mounted
                        && t.status == PrintToolStatus::Mounted))
        });
        tools.push(tool);
    }
    // An omitted entry in a delta is not evidence that a tool was removed.
    // Only a complete, consistent inventory can establish missing addresses.
    complete &= exist == Some(positions) && connected == Some(addresses);
    for slot in 0..slots {
        if addresses & (1 << slot) != 0 {
            continue;
        }
        let has_source = sources & (1 << slot) != 0;
        let positive = has_source
            || connected.is_some_and(|mask| mask & (1 << slot) != 0)
            || exist.is_some_and(|mask| mask & (1 << (16 + slot)) != 0);
        tools.retain(|tool| {
            tool.ams_index != unit
                || tool.tray_index != slot
                || (!complete && !(positive && tool.status == PrintToolStatus::Missing))
        });
        if complete && !has_source {
            tools.push(BambuLivePrintTool {
                ams_index: unit,
                tray_index: slot,
                status: PrintToolStatus::Missing,
                diameter_mm: None,
                wear: None,
            });
        }
    }
    tools.sort_by_key(|tool| (tool.ams_index, tool.tray_index));
}

fn unconfigured(row: &Value) -> bool {
    [
        "tray_type",
        "tray_info_idx",
        "tray_sub_brands",
        "tag_uid",
        "tray_uuid",
        "chip_id",
        "tray_id_name",
    ]
    .iter()
    .all(|key| no_identity(row.get(key)))
        && as_f64(row.get("remain_g")).is_none_or(|n| n <= 0.0)
        && ["nozzle_temp_min", "nozzle_temp_max"]
            .iter()
            .all(|key| as_f64(row.get(key)).is_none_or(|n| n == 0.0))
}

// A P3C without a tool reports transparent black, negative weights and an
// empty profile even when every bit in the packed presence mask is set.
pub(super) fn placeholder(row: &Value) -> bool {
    row.get("tray_color").and_then(Value::as_str) == Some("00000000")
        && row.get("tray_type").and_then(Value::as_str) == Some("")
        && as_i64(row.get("tray_weight")) == Some(-1)
        && as_i64(row.get("remain")) == Some(-1)
        && as_i64(row.get("state")).is_none_or(|n| n == 27)
        && as_i64(row.get("ctype")).is_none_or(|n| n == 0)
        && unconfigured(row)
}

pub(super) fn record_placeholder(
    fields: &mut Map<String, Value>,
    unit: i64,
    slot: i64,
    report: Option<&Value>,
    presence: Option<bool>,
) -> bool {
    if integrated_ams::for_unit(unit).is_none() {
        return false;
    }
    let key = format!("ams_{unit}_tray_{slot}_placeholder");
    if presence != Some(false) && report.is_some_and(placeholder) {
        fields.insert(key, Value::Bool(true));
        return true;
    }
    if !fields.get(&key).is_some_and(|value| value == true) {
        return false;
    }
    if presence == Some(false)
        || report.is_some_and(|row| {
            !unconfigured(row)
                || as_i64(row.get("tray_weight")).is_some_and(|v| v > 0)
                || as_i64(row.get("remain")).is_some_and(|v| v >= 0)
                || as_i64(row.get("state")).is_some_and(|v| v != 27)
                || as_i64(row.get("ctype")).is_some_and(|v| v != 0)
                || row.get("tray_color").is_some_and(|v| v != "00000000")
        })
    {
        fields.insert(key, Value::Null);
        return false;
    }
    true
}

// Apply the display correction after merging the physical observations.
// Never manufacture an unload, RFID departure, refill or inventory write.
pub(super) fn project_empty_slots(state: &mut BambuLiveObservedStateRow) {
    let Some(fields) = state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.get("_bfm_observed_fields"))
    else {
        return;
    };
    for tray in &mut state.trays {
        let Some(unit) = tray
            .ams_index
            .and_then(integrated_ams::for_unit)
            .map(|r| r.unit_id)
        else {
            continue;
        };
        let slot = tray.tray_index;
        if fields[format!("ams_{unit}_tray_{slot}_placeholder")] != true
            || tray.physical_rfids().next().is_some()
            || tray.chip_id.is_some()
            || tray.tray_info_idx.is_some()
            || tray.tray_id_name.is_some()
            || tray.filament_type.is_some()
            || tray.filament_name.is_some()
            || tray
                .color_hex
                .as_deref()
                .is_some_and(|color| color != "#000000")
            || tray.tray_weight_g.is_some()
            || tray.remaining_percent.is_some()
            || tray.remaining_grams.is_some()
        {
            continue;
        }
        tray.color_hex = None;
        if (state.active_ams_index, state.active_tray_index) != (Some(unit), Some(slot))
            && !rfid_read::busy(&fields["rfid_read_busy"], unit, slot)
            && state.print_tools.iter().any(|t| {
                t.ams_index == unit && t.tray_index == slot && t.status == PrintToolStatus::Missing
            })
        {
            tray.loaded = false;
            tray.empty_observation_count = Some(0);
        }
    }
}
