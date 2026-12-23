//! A classic AMS reports climate on the unit. A direct-connected rack may
//! report one ambient zone and separate two-slot drying zones instead.
use super::{
    as_f64, as_i64, integrated_ams, reported_unit_id, sanitize_ams_temperature_c,
    BambuLiveObservedStateRow,
};
use crate::backend::database_printer_models::BambuLiveAmsZone;
use serde_json::Value;

fn merge_zone(
    zones: &mut Vec<BambuLiveAmsZone>,
    unit: i64,
    zone_id: Option<i64>,
    row: &Value,
    slots: Option<Vec<i64>>,
) {
    let prior = zones
        .iter_mut()
        .find(|z| z.ams_index == unit && z.zone_id == zone_id);
    if slots.is_none() && prior.is_none() {
        return;
    }
    let zone = match prior {
        Some(zone) => zone,
        None => {
            zones.push(BambuLiveAmsZone {
                ams_index: unit,
                zone_id,
                slots: Vec::new(),
                temperature_c: None,
                humidity_index: None,
                humidity_percent: None,
            });
            zones.last_mut().unwrap()
        }
    };
    if let Some(slots) = slots {
        zone.slots = slots;
    }
    if row.get("temp").is_some() {
        zone.temperature_c = sanitize_ams_temperature_c(as_f64(row.get("temp")));
    }
    if row.get("humidity").is_some() {
        zone.humidity_index = as_i64(row.get("humidity")).filter(|n| (1..=5).contains(n));
    }
    if row.get("humidity_raw").is_some() {
        zone.humidity_percent = as_i64(row.get("humidity_raw")).filter(|n| (0..=100).contains(n));
    }
}

pub(super) fn update(state: &mut BambuLiveObservedStateRow, print: &Value) {
    let zones = &mut state.ams_zones;
    for (index, unit) in print
        .pointer("/ams/ams")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let Some(id) = reported_unit_id(unit, index) else {
            continue;
        };
        let count = integrated_ams::slot_count(id);
        if ["humidity", "humidity_raw", "temp"]
            .iter()
            .any(|key| unit.get(key).is_some())
        {
            merge_zone(zones, id, None, unit, Some((0..count).collect()));
        }
        let Some(rows) = unit.get("zone_info").and_then(Value::as_array) else {
            continue;
        };
        for (position, row) in rows.iter().take(count as usize).enumerate() {
            let zone_id = match row.get("zone_id") {
                None => position as i64,
                value => match as_i64(value).filter(|n| (0..=255).contains(n)) {
                    Some(id) => id,
                    None => continue,
                },
            };
            let slots = match row.get("zone_slots") {
                Some(Value::Array(list)) => {
                    let mut slots: Vec<_> = list
                        .iter()
                        .filter_map(|n| as_i64(Some(n)))
                        .filter(|n| (0..count).contains(n))
                        .collect();
                    slots.sort_unstable();
                    slots.dedup();
                    if slots.is_empty() {
                        continue;
                    }
                    Some(slots)
                }
                None => None,
                _ => continue,
            };
            merge_zone(zones, id, Some(zone_id), row, slots);
        }
    }
    // A two-slot heater can be much hotter than the surrounding AMS.
    zones.sort_by_key(|z| (z.ams_index, z.slots.len() == 2, z.zone_id));
    summarize(state);
}

pub(super) fn summarize(state: &mut BambuLiveObservedStateRow) {
    let Some(primary) = state.ams_zones.first() else {
        return;
    };
    // Only a unit-wide reading may be supplemented by its ambient zone.
    // Never combine the temperature of one zone with humidity from another.
    let ambient = state.ams_zones.iter().find(|z| {
        primary.zone_id.is_none()
            && z.ams_index == primary.ams_index
            && z.zone_id.is_some()
            && z.slots.len() != 2
    });
    state.ams_temperature_c = primary.temperature_c.or_else(|| ambient?.temperature_c);
    state.ams_humidity_index = primary.humidity_index.or_else(|| ambient?.humidity_index);
    state.ams_humidity_percent = primary
        .humidity_percent
        .or_else(|| ambient?.humidity_percent);
}
