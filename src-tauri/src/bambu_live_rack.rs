//! Coordinates on a direct-connected AMS. Local tray IDs may exceed three.
//! Keep the firmware unit intact all the way to the Host's slot matcher.
use super::{as_i64, decode_bambu_tray_coordinate, integrated_ams, BambuLiveObservedStateRow};
use serde_json::Value;

type Position = (Option<i64>, Option<i64>);

// A missing update carries no evidence. A source change with no identifiable
// feeder must clear the previous highlight, including between PrintTools.
pub(super) fn active_position(
    print: &Value,
    previous: Option<&BambuLiveObservedStateRow>,
) -> Option<Position> {
    let legacy = as_i64(print.pointer("/ams/tray_now"));
    let extruder = print.pointer("/device/extruder");
    if legacy.is_none() && extruder.is_none() {
        return None;
    }
    let mut units = print
        .pointer("/ams/ams")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(position, unit)| super::reported_unit_id(unit, position))
        .chain(
            previous
                .into_iter()
                .flat_map(|state| state.trays.iter().filter_map(|tray| tray.ams_index)),
        );
    let first = units.next();
    let mut mixed = false;
    let mut rack = first.and_then(integrated_ams::for_unit);
    for id in units {
        mixed |= Some(id) != first;
        rack = rack.or_else(|| integrated_ams::for_unit(id));
    }

    // Bambu Studio DevExtruderSystem: state bits 4..7 select the extruder.
    // The two bytes of snow are the AMS ID and local slot, not a tray bit offset.
    if let Some(extruder) = extruder {
        let index = as_i64(extruder.get("state")).map(|state| (state >> 4) & 15);
        let entries = extruder.get("info").and_then(Value::as_array);
        let active = index.or_else(|| {
            entries
                .filter(|e| e.len() == 1)
                .and_then(|e| as_i64(e[0].get("id")))
        });
        if active == Some(15) && rack.is_some() {
            return Some((None, None));
        }
        if let (Some(source), Some(entries)) = (active, entries)
            && let Some(entry) = entries.iter().find(|e| as_i64(e.get("id")) == Some(source))
            && let Some(value) = as_i64(entry.get("snow")).filter(|n| (0..=0xffff).contains(n))
        {
            let unit = value >> 8;
            let slot = value & 255;
            if let Some(bound) = integrated_ams::for_unit(unit) {
                if rack.is_some_and(|r| r.unit_id != unit) || slot >= bound.slots {
                    return Some((None, None));
                }
                if as_i64(entry.get("info")).is_some_and(|bits| bits & 2 == 0) {
                    return Some((None, Some(255)));
                }
                return Some((Some(unit), Some(slot)));
            }
            if rack.is_some() {
                // A virtual input or another AMS isn't one of the integrated positions.
                return Some((None, (slot == 255).then_some(255)));
            }
        }
    }

    let raw = legacy?;
    let Some(rack) = rack else {
        return Some(decode_bambu_tray_coordinate(raw));
    };
    if (rack.tray_base..rack.tray_base + rack.slots).contains(&raw) {
        return Some((Some(rack.unit_id), Some(raw - rack.tray_base)));
    }
    if (0..rack.slots).contains(&raw) && !mixed {
        return Some((Some(rack.unit_id), Some(raw)));
    }
    Some((None, (raw == 255).then_some(255)))
}
