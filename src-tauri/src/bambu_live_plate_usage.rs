use super::{normalized_print_state, LivePrintUsageContext};
use crate::backend::database_observed_rfid::positive_rfid;
use crate::backend::database_plate_usage::{
    LiveFeederIdentity, LiveFeederRfid, LivePlateObservation,
};
use crate::backend::database_printer_models::BambuLiveJobTrayKind;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, BambuLiveObservedTrayRow, PrinterAmsSlotRow, PrinterOverviewRow,
};
use crate::backend::printer_slot_live_mapping::bambu_live_active_tray_matches_slot;
use crate::bambu_live_observation::{
    observed_field_is_fresh, parse_flexible_timestamp, physical_slot_changed_after,
    reading_physical_rfid,
};
use time::OffsetDateTime;

pub(super) fn progress(state: &BambuLiveObservedStateRow) -> Option<(i64, &str)> {
    let percent = state.progress_percent.filter(|p| (0..=100).contains(p))?;
    if !observed_field_is_fresh(state, "progress_percent_at") {
        return None;
    }
    let at = match &state.raw_payload_json {
        Some(raw) => raw
            .pointer("/_bfm_observed_fields/progress_percent_at")?
            .as_str()?,
        None => state.last_seen_at.as_deref()?,
    };
    Some((percent, at))
}

pub(super) fn terminal_time(state: &BambuLiveObservedStateRow) -> Option<&str> {
    let phase = normalized_print_state(state.gcode_state.as_deref());
    if !state.online
        || !state.mqtt_connected
        || !observed_field_is_fresh(state, "gcode_state_at")
        || !(matches!(phase.as_deref(), Some("FINISH" | "FINISHED"))
            || crate::bambu_live_observation::is_aborted_print_phase(phase.as_deref()))
    {
        return None;
    }
    match &state.raw_payload_json {
        Some(raw) => raw
            .pointer("/_bfm_observed_fields/gcode_state_at")?
            .as_str(),
        None => state.last_seen_at.as_deref(),
    }
}

fn fresh_tray_time(state: &BambuLiveObservedStateRow, at: &str) -> Option<OffsetDateTime> {
    let now = parse_flexible_timestamp(state.last_seen_at.as_deref())?;
    let seen = parse_flexible_timestamp(Some(at))?;
    (time::Duration::ZERO..=time::Duration::minutes(3))
        .contains(&(now - seen))
        .then_some(seen)
}

// Keep physical tag evidence independent of inventory matches and the configured
// roll. A tag read during warmup becomes usable only once feeding is confirmed.
fn feeder_rfid(
    state: &BambuLiveObservedStateRow,
    session_start: Option<OffsetDateTime>,
    duplicate_slot: bool,
) -> Option<LiveFeederRfid<'_>> {
    let start = session_start?;
    let unit = state.active_ams_index.unwrap_or(0);
    let index = state.active_tray_index?;
    crate::backend::integrated_ams::packed_slot(unit, index)?;
    let at_feeder = |tray: &BambuLiveObservedTrayRow| {
        tray.ams_index.unwrap_or(0) == unit && tray.tray_index == index
    };
    let tray = state.trays.iter().find(|t| at_feeder(t) && t.loaded)?;
    if tray.physical_rfids().next().is_none() {
        // A fresh explicit untagged feed contradicts a previously observed RFID
        // in this slot. An ordinary delta without RFID fields proves nothing.
        let (at, explicit) = crate::bambu_live_observation::current_tray_profile(state, tray)?;
        return (explicit && fresh_tray_time(state, at)? >= start).then_some(LiveFeederRfid {
            tray_uuid: None,
            tag_uid: None,
            observed_at: at,
            ambiguous: true,
        });
    }
    let observed_at = tray.last_identity_seen_at.as_deref()?;
    let seen = fresh_tray_time(state, observed_at)?;
    if seen < start
        || reading_physical_rfid(state, tray)
        || physical_slot_changed_after(state, tray, observed_at)
        || tray
            .last_empty_seen_at
            .as_deref()
            .is_some_and(|empty| parse_flexible_timestamp(Some(empty)).is_none_or(|at| at >= seen))
    {
        return None;
    }
    let ambiguous = duplicate_slot
        || tray.match_status.as_deref() == Some("ambiguous")
        || state.trays.iter().any(|other| {
            !std::ptr::eq(other, tray)
                && (at_feeder(other)
                    || (other.loaded
                        && tray
                            .physical_rfids()
                            .any(|id| other.matching_rfid(Some(id)).is_some())))
        });
    Some(LiveFeederRfid {
        tray_uuid: positive_rfid(tray.tray_uuid.as_deref()),
        tag_uid: positive_rfid(tray.observed_rfid_tag.as_deref()),
        observed_at,
        ambiguous,
    })
}

fn feeder_identity<'a>(
    state: &'a BambuLiveObservedStateRow,
    slot: &'a PrinterAmsSlotRow,
    tray: &'a BambuLiveObservedTrayRow,
) -> LiveFeederIdentity<'a> {
    use crate::bambu_live_matching::{configured_roll_conflicts, live_tray_identity_text};
    use crate::bambu_live_observation::physical_tray_metadata_seen_at;
    use LiveFeederIdentity::{ConfiguredOnly, Contradicted};
    if !tray.loaded {
        return ConfiguredOnly;
    }
    let fresh = |at: &str| fresh_tray_time(state, at).is_some();
    if live_tray_identity_text(tray).is_some() {
        let Some(at) = tray.last_identity_seen_at.as_deref().filter(|t| fresh(t)) else {
            return ConfiguredOnly;
        };
        let exact = tray
            .matched_inventory_spool_id
            .as_deref()
            .filter(|_| tray.matched_inventory_mode.as_deref() == Some("exact_rfid"));
        let Some(spool_id) = slot.spool_id.as_deref() else {
            return exact.map_or(ConfiguredOnly, LiveFeederIdentity::Identified);
        };
        let contradiction = || Contradicted {
            spool_id,
            observed_at: at,
            actual_spool_id: exact,
        };
        if let Some(id) = exact {
            return if id == spool_id {
                LiveFeederIdentity::Identified(id)
            } else {
                contradiction()
            };
        }
        // Only a registered inventory RFID can identify the actual feeder. In particular
        // an old Replace hint cannot reserve a physically unknown tag or override a collision.
        return contradiction();
    }
    let Some(at) = physical_tray_metadata_seen_at(state, tray).filter(|t| fresh(t)) else {
        return ConfiguredOnly;
    };
    let Some(spool_id) = slot.spool_id.as_deref() else {
        // The open slot may already have acquired this unique profile match in the same report.
        return tray
            .matched_inventory_spool_id
            .as_deref()
            .filter(|_| {
                tray.matched_inventory_mode.as_deref() == Some("ranked_metadata")
                    && crate::bambu_live::plate_lookup::active_plate_confirms_profile(state, tray)
            })
            .map_or(ConfiguredOnly, LiveFeederIdentity::Identified);
    };
    if configured_roll_conflicts(tray, slot) {
        Contradicted {
            spool_id,
            observed_at: at,
            actual_spool_id: None,
        }
    } else {
        use crate::bambu_live_matching::{live_color_matches_swatch, live_material_families_match};
        let chosen_palette = slot.rfid_override_tray_uuid.is_none()
            && live_color_matches_swatch(
                tray.color_hex.as_deref(),
                slot.rfid_override_color_hex.as_deref(),
            );
        let matching_palette = slot.spool_material.as_deref().is_some_and(|material| {
            live_material_families_match(tray.filament_type.as_deref(), material)
        }) && live_color_matches_swatch(
            tray.color_hex.as_deref(),
            slot.spool_hex_color.as_deref(),
        );
        if chosen_palette
            || matching_palette
            || tray.matched_inventory_spool_id.as_deref() == Some(spool_id)
        {
            LiveFeederIdentity::Identified(spool_id)
        } else {
            ConfiguredOnly
        }
    }
}

fn source_timestamp<'a>(state: &'a BambuLiveObservedStateRow, field: &str) -> Option<&'a str> {
    match &state.raw_payload_json {
        Some(raw) => raw.get("_bfm_observed_fields")?.pointer(field)?.as_str(),
        None => state.last_seen_at.as_deref(),
    }
}

fn file_only(state: &BambuLiveObservedStateRow) -> bool {
    state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/_bfm_capture/file_only"))
        .and_then(|flag| flag.as_bool())
        == Some(true)
}

fn observed_from_start(
    state: &BambuLiveObservedStateRow,
    session_start: Option<OffsetDateTime>,
) -> bool {
    if file_only(state)
        || state
            .raw_payload_json
            .as_ref()
            .and_then(|raw| raw.pointer("/_bfm_capture/snapshot_kind"))
            .and_then(|kind| kind.as_str())
            != Some("persistent_mqtt_subscription")
    {
        return false;
    }
    let warmup = parse_flexible_timestamp(source_timestamp(state, "/feeder_warmup_at"));
    let end = parse_flexible_timestamp(terminal_time(state));
    matches!((session_start, warmup, end), (Some(start), Some(warmup), Some(end)) if start <= warmup && warmup <= end)
}

pub(super) fn current_positive_layer_report(state: &BambuLiveObservedStateRow) -> bool {
    if file_only(state)
        || !state
            .job_details
            .as_ref()
            .and_then(|d| d.current_layer)
            .is_some_and(|n| n > 0)
    {
        return false;
    }
    let Some(at) = parse_flexible_timestamp(source_timestamp(state, "/job_details/current_layer"))
    else {
        return false;
    };
    let Some(last) = parse_flexible_timestamp(state.last_seen_at.as_deref()) else {
        return false;
    };
    let first = parse_flexible_timestamp(
        state
            .raw_payload_json
            .as_ref()
            .and_then(|raw| raw.pointer("/_bfm_capture/first_payload_at"))
            .and_then(|s| s.as_str()),
    )
    .unwrap_or(last);
    (first..=last).contains(&at)
}

fn confirmed_feeder_at<'a>(
    state: &'a BambuLiveObservedStateRow,
    context: &LivePrintUsageContext,
    session_start: Option<OffsetDateTime>,
) -> Option<&'a str> {
    // The nozzle may still hold the preceding job's filament throughout warmup.
    // A recent tray report from this execution can confirm an unchanged feeder
    // once a layer has printed. Both clocks must come from the printer.
    if file_only(state)
        || !state.online
        || !state.mqtt_connected
        || !matches!(
            normalized_print_state(state.gcode_state.as_deref()).as_deref(),
            Some("RUNNING" | "PAUSE" | "PAUSED")
        )
        || !observed_field_is_fresh(state, "active_tray_index_at")
        || state.ams_reading_bits.as_deref().is_some_and(|bits| {
            crate::bambu_live_observation::parse_ams_mask(Some(bits)) != Some(0)
        })
    {
        return None;
    }
    let production_field = match state.job_details.as_ref().and_then(|d| d.current_layer) {
        Some(layer)
            if layer > 0
                && (observed_field_is_fresh(state, "gcode_state_at")
                    || context.progress_percent_fresh
                    || context.remaining_minutes_fresh
                    || current_positive_layer_report(state)) =>
        {
            "/job_details/current_layer"
        }
        None if state
            .progress_percent
            .is_some_and(|p| (1..=100).contains(&p))
            && context.progress_percent_fresh =>
        {
            "/progress_percent_at"
        }
        _ => return None,
    };
    let seen = parse_flexible_timestamp(state.last_seen_at.as_deref())?;
    let execution_clock = |field: &str| {
        let raw = source_timestamp(state, field)?;
        let at = parse_flexible_timestamp(Some(raw))?;
        (session_start.is_none_or(|start| at >= start) && at <= seen).then_some((at, raw))
    };
    let tray = execution_clock("/active_tray_index_at")?;
    let production = execution_clock(production_field)?;
    Some(if tray.0 >= production.0 {
        tray.1
    } else {
        production.1
    })
}

pub(super) fn observation<'a>(
    state: &'a BambuLiveObservedStateRow,
    overview: &'a PrinterOverviewRow,
    context: &LivePrintUsageContext,
    session_start: Option<OffsetDateTime>,
) -> LivePlateObservation<'a> {
    let details = state.job_details.as_ref();
    let slots_for = |ams, tray| {
        overview.slots.iter().filter(move |s| {
            bambu_live_active_tray_matches_slot(&s.ams_id, s.slot_index, ams, tray)
        })
    };
    let running = matches!(
        normalized_print_state(state.gcode_state.as_deref()).as_deref(),
        Some("RUNNING" | "PAUSE" | "PAUSED")
    );
    let feeder_at = confirmed_feeder_at(state, context, session_start);
    let mut active_slots = slots_for(state.active_ams_index, state.active_tray_index);
    let feeder = feeder_at.and_then(|_| active_slots.next());
    let feeder_rfid =
        feeder_at.and_then(|_| feeder_rfid(state, session_start, active_slots.next().is_some()));
    let identity = feeder
        .and_then(|slot| {
            let tray = state.trays.iter().find(|t| {
                crate::backend::printer_slot_live_mapping::bambu_live_slot_matches_tray(
                    &slot.ams_id,
                    slot.slot_index,
                    t.ams_index,
                    t.tray_index,
                )
            })?;
            Some(feeder_identity(state, slot, tray))
        })
        .unwrap_or(LiveFeederIdentity::ConfiguredOnly);
    let mut mapped_slots = std::collections::BTreeMap::new();
    if let Some(mapping) = details.and_then(|d| d.tray_mapping.as_ref()) {
        for (index, entry) in mapping.slots.iter().enumerate() {
            let slot = match entry.kind {
                BambuLiveJobTrayKind::Ams => slots_for(entry.ams_index, entry.tray_index).next(),
                BambuLiveJobTrayKind::External => slots_for(None, Some(254)).next(),
                _ => None,
            };
            if let Some(slot) = slot {
                mapped_slots.insert(index as i64 + 1, slot.slot_id.clone());
            }
        }
    }
    LivePlateObservation {
        session_id: None,
        observed_from_start: observed_from_start(state, session_start),
        plate: details.and_then(|d| d.print_plate.as_ref()),
        reported_plate_index: details.and_then(|d| d.plate_index),
        current_layer: details.and_then(|d| d.current_layer),
        total_layers: details.and_then(|d| d.total_layers),
        mapping_reported: details.is_some_and(|d| d.tray_mapping.is_some()),
        mapped_slots,
        feeder_slot: feeder.map(|s| s.slot_id.as_str()),
        feeder_at,
        feeder_identity: identity,
        feeder_rfid,
        progress: running.then(|| progress(state)).flatten(),
        start_time: details.and_then(|d| d.gcode_start_time),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::bambu_print_plate::{BambuPrintPlate, BambuPrintPlateFilament};
    use crate::backend::filament_database::FilamentDatabase;
    use crate::bambu_live_observation::{default_offline_state, merge_poll_payload};
    use crate::bambu_live_sync::enrich_with_match_status;
    use serde_json::json;

    fn feeder_frame(
        at: &str,
        print: serde_json::Value,
        previous: Option<&BambuLiveObservedStateRow>,
    ) -> BambuLiveObservedStateRow {
        let mut frame = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some(at.to_owned()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut frame,
            &json!({"print":print}),
            previous
        ));
        crate::bambu_live_observation::merge_idle_observation(previous, frame)
    }

    fn accepts_feeder(frame: &BambuLiveObservedStateRow, start: &str) -> bool {
        let context = super::super::live_print_usage_context(frame).unwrap();
        confirmed_feeder_at(frame, &context, parse_flexible_timestamp(Some(start))).is_some()
    }

    fn tagged_feeder(at: &str, layer: i64) -> BambuLiveObservedStateRow {
        feeder_frame(
            at,
            json!({"gcode_state":"RUNNING","subtask_id":"10","layer_num":layer,
                "mc_percent":5,"mc_remaining_time":15,
                "ams":{"tray_now":"2","tray_reading_bits":"0","ams":[{"id":"0",
                    "tray":[{"id":"2","tray_type":"PLA","tray_color":"00EE00FF",
                        "tray_uuid":"uuid-AA","tag_uid":"uid-BB","chip_id":"not-a-tag"}]}]}}),
            None,
        )
    }

    fn feeder_overview() -> PrinterOverviewRow {
        serde_json::from_value(json!({
            "printer":{"id":"p","model":"P1S","name":"P","created_at":"","updated_at":""},
            "usage":{"total_jobs":0,"successful_jobs":0,"failed_jobs":0,"total_used_g":0},
            "slots":[{"slot_id":"s","ams_id":"p_ams_1","slot_index":3}]
        }))
        .unwrap()
    }

    fn tagged_observation<'a>(
        state: &'a BambuLiveObservedStateRow,
        overview: &'a PrinterOverviewRow,
        start: Option<&str>,
    ) -> LivePlateObservation<'a> {
        let context = super::super::live_print_usage_context(state).unwrap();
        observation(state, overview, &context, parse_flexible_timestamp(start))
    }

    #[test]
    fn feeder_rfid_records_both_physical_aliases_independently_of_slot_assignment() {
        let at = "2026-12-04T01:00:00Z";
        let mut frame = tagged_feeder(at, 1);
        let mut overview = feeder_overview();
        for known in [false, true] {
            let tray = frame.trays.iter_mut().find(|t| t.tray_index == 2).unwrap();
            if known {
                overview.slots[0].spool_id = Some("manual-roll".into());
                tray.matched_inventory_mode = Some("exact_rfid".into());
                tray.matched_inventory_spool_id = Some("physical-roll".into());
            }
            let reading = tagged_observation(&frame, &overview, Some(at));
            assert_eq!(reading.feeder_slot, Some("s"));
            let tag = reading.feeder_rfid.unwrap();
            assert_eq!(tag.tray_uuid, Some("uuid-AA"));
            assert_eq!(tag.tag_uid, Some("uid-BB"));
            assert_eq!(tag.observed_at, at);
            assert!(!tag.ambiguous);
        }
        let index = frame.trays.iter().position(|t| t.tray_index == 2).unwrap();
        frame.trays[index].tray_uuid = Some("0000".into());
        let uid = tagged_observation(&frame, &overview, Some(at))
            .feeder_rfid
            .unwrap();
        assert_eq!((uid.tray_uuid, uid.tag_uid), (None, Some("uid-BB")));
        frame.trays[index].observed_rfid_tag = Some("unknown".into());
        assert!(tagged_observation(&frame, &overview, Some(at))
            .feeder_rfid
            .is_none());
    }

    #[test]
    fn feeder_rfid_requires_current_session_and_production_without_an_intervening_change() {
        let start = "2026-12-04T01:00:00Z";
        let at = "2026-12-04T01:00:40Z";
        let overview = feeder_overview();
        let warm = tagged_feeder(start, 0);
        let captured = |state: &BambuLiveObservedStateRow| {
            tagged_observation(state, &overview, Some(start))
                .feeder_rfid
                .is_some()
        };
        assert!(!captured(&warm));
        let mut printing = feeder_frame(at, json!({"layer_num":1}), Some(&warm));
        let confirmed = tagged_observation(&printing, &overview, Some(start));
        assert_eq!(confirmed.feeder_rfid.unwrap().observed_at, start);
        assert_eq!(confirmed.feeder_at, Some(at));
        assert!(tagged_observation(&printing, &overview, None)
            .feeder_rfid
            .is_none());
        let index = printing
            .trays
            .iter()
            .position(|t| t.tray_index == 2)
            .unwrap();
        printing.trays[index].last_empty_seen_at = Some(at.into());
        assert!(!captured(&printing));
        printing.trays[index].last_empty_seen_at = None;
        let changed = printing.trays[index].observation_time_key("profile_change");
        printing.raw_payload_json.as_mut().unwrap()["_bfm_observed_fields"][changed] = json!(at);
        assert!(!captured(&printing));

        let mut current = tagged_feeder("2026-12-04T01:04:00Z", 2);
        let index = current
            .trays
            .iter()
            .position(|t| t.tray_index == 2)
            .unwrap();
        for clock in [None, Some(start), Some("2026-12-04T01:04:01Z")] {
            current.trays[index].last_identity_seen_at = clock.map(str::to_owned);
            assert!(!captured(&current));
        }
        current.trays[index].last_identity_seen_at = Some("2026-12-04T01:03:59Z".into());
        assert!(
            tagged_observation(&current, &overview, Some("2026-12-04T01:04:00Z"))
                .feeder_rfid
                .is_none()
        );
        assert!(captured(&current));
        current.ams_reading_bits = Some("4".into());
        assert!(!captured(&current));
    }

    #[test]
    fn feeder_rfid_flags_inventory_and_cross_alias_collisions_and_ignores_other_racks() {
        let at = "2026-12-04T01:00:00Z";
        let mut frame = tagged_feeder(at, 1);
        let mut overview = feeder_overview();
        let index = frame.trays.iter().position(|t| t.tray_index == 2).unwrap();
        let ambiguous = |state: &BambuLiveObservedStateRow, slots: &PrinterOverviewRow| {
            tagged_observation(state, slots, Some(at))
                .feeder_rfid
                .unwrap()
                .ambiguous
        };
        frame.trays[index].match_status = Some("ambiguous".into());
        assert!(ambiguous(&frame, &overview));
        frame.trays[index].match_status = Some("unknown_rfid".into());
        let mut other = frame.trays[index].clone();
        other.ams_index = Some(1);
        other.tray_uuid = Some("uid-bb".into());
        other.observed_rfid_tag = None;
        frame.trays.push(other);
        assert!(ambiguous(&frame, &overview));
        frame.trays.last_mut().unwrap().tray_uuid = Some("other".into());
        assert!(!ambiguous(&frame, &overview));
        overview.slots.push(overview.slots[0].clone());
        assert!(ambiguous(&frame, &overview));
        frame.trays[index].loaded = false;
        assert!(tagged_observation(&frame, &overview, Some(at))
            .feeder_rfid
            .is_none());
    }

    #[test]
    fn sole_feeder_requires_a_terminal_report_covering_the_current_session() {
        let start = "2026-12-04T01:00:00Z";
        let end = "2026-12-04T01:15:00Z";
        let mut frame = feeder_frame(end, json!({"gcode_state":"FAILED"}), None);
        let clock = parse_flexible_timestamp(Some(start));
        let raw = frame.raw_payload_json.as_mut().unwrap();
        raw["_bfm_observed_fields"]["feeder_warmup_at"] = json!(start);
        assert!(!observed_from_start(&frame, clock));
        frame.raw_payload_json.as_mut().unwrap()["_bfm_capture"] =
            json!({"snapshot_kind":"persistent_mqtt_subscription"});
        assert!(observed_from_start(&frame, clock));
        assert!(!observed_from_start(&frame, None));
        assert!(!observed_from_start(
            &frame,
            parse_flexible_timestamp(Some(end))
        ));
        frame.raw_payload_json.as_mut().unwrap()["_bfm_capture"]["file_only"] = json!(true);
        assert!(!observed_from_start(&frame, clock));
    }

    #[test]
    fn startup_tray_needs_printed_layers_or_progress_on_models_without_layers() {
        let at = "2026-12-04T01:00:00Z";
        for (layer, percent, expected) in [
            (Some(0), 0, false),
            (Some(0), 22, false),
            (Some(1), 0, true),
            (None, 0, false),
            (None, 15, true),
        ] {
            let mut print = json!({"gcode_state":"RUNNING","subtask_id":"10",
                "mc_percent":percent, "mc_remaining_time":15, "ams":{"tray_now":"2"}});
            if let Some(layer) = layer {
                print["layer_num"] = json!(layer);
            }
            let frame = feeder_frame(at, print, None);
            assert_eq!(
                accepts_feeder(&frame, at),
                expected,
                "layer={layer:?}, percent={percent}"
            );
        }
    }

    #[test]
    fn p3c_tool_detection_visits_all_five_colours_without_counting_them_as_printed() {
        use crate::backend::database_printer_models::PrintToolStatus::{Docked, Missing, Mounted};
        // The rack checks each tool before printing. The mounted tool changes
        // position to 0, but its home address and filament source stay fixed.
        let start = "2026-12-04T01:00:00Z";
        let mut prior = None;
        for (second, mounted) in [3, 4, 3, 2, 1, 0, 3].into_iter().enumerate() {
            let at = format!("2026-12-04T01:00:{second:02}Z");
            let tools: Vec<_> = (0..5)
                .map(|slot| {
                    let id = if slot == mounted { 0 } else { 16 + slot };
                    json!({"addr_id":slot,"id":id,"snow":8448+slot,"diameter":"0.4","wear":0})
                })
                .collect();
            let frame = feeder_frame(
                &at,
                json!({
                    "gcode_state":"RUNNING","subtask_id":"10","layer_num":0,"total_layer_num":240,
                    "mc_percent":0,"mapping":[8452,8451,8450,8449,8448],
                    "ams":{"ams":[{"id":"33"}],"tray_now":mounted,"csl":[8448+mounted]},
                    "device":{
                        "extruder":{"state":1,"info":[{"id":0,"snow":8448+mounted,"info":1547}]},
                        "nozzle":{"exist":(0x1f0000 ^ (1 << (16+mounted))) | 1,"hc":31,"info":tools}
                    }
                }),
                prior.as_ref(),
            );
            assert_eq!(frame.active_ams_index, Some(33));
            assert_eq!(frame.active_tray_index, Some(mounted));
            assert_eq!(frame.print_tools.len(), 7);
            for tool in &frame.print_tools {
                let expected = match tool.tray_index {
                    i if i == mounted => Mounted,
                    0..=4 => Docked,
                    _ => Missing,
                };
                assert_eq!(tool.status, expected);
            }
            assert!(!accepts_feeder(&frame, start));
            prior = Some(frame);
        }
        let first_layer = feeder_frame(
            "2026-12-04T01:00:08Z",
            json!({"layer_num":1}),
            prior.as_ref(),
        );
        assert!(accepts_feeder(&first_layer, start));
        assert_eq!(first_layer.active_tray_index, Some(3));
    }

    #[test]
    fn positive_layer_requires_a_recent_feeder_in_the_same_execution_and_subscription() {
        let start = "2026-12-04T01:00:00Z";
        let warmup = feeder_frame(
            start,
            json!({"gcode_state":"RUNNING","subtask_id":"10",
            "layer_num":0,"mc_percent":0,"ams":{"tray_now":"2"}}),
            None,
        );
        let online = feeder_frame(
            "2026-12-04T01:00:45Z",
            json!({"gcode_state":"RUNNING","subtask_id":"10","nozzle_temper":209}),
            Some(&warmup),
        );
        for (at, expected) in [
            ("2026-12-04T01:00:55Z", true),
            ("2026-12-04T01:03:00Z", true),
            ("2026-12-04T01:03:01Z", false),
        ] {
            let first_layer = feeder_frame(at, json!({"layer_num":1}), Some(&online));
            assert!(current_positive_layer_report(&first_layer), "at={at}");
            assert_eq!(accepts_feeder(&first_layer, start), expected, "at={at}");
            assert!(!accepts_feeder(&first_layer, "2026-12-04T01:00:01Z"));
        }
        let reconnected = feeder_frame(
            "2026-12-04T01:01:00Z",
            json!({"gcode_state":"RUNNING","subtask_id":"10","layer_num":2,"mc_percent":15}),
            None,
        );
        assert!(!accepts_feeder(&reconnected, start));
    }

    #[test]
    fn feeder_evidence_is_dated_when_both_the_slot_and_printing_were_observed() {
        let start = "2026-12-04T01:00:00Z";
        let warm = feeder_frame(
            start,
            json!({"gcode_state":"RUNNING","subtask_id":"10",
            "layer_num":0,"ams":{"tray_now":"2"}}),
            None,
        );
        let mut previous = warm;
        for (at, payload, expected_slot) in [
            ("2026-12-04T01:00:55Z", json!({"layer_num":1}), 2),
            ("2026-12-04T01:01:05Z", json!({"ams":{"tray_now":"1"}}), 1),
            ("2026-12-04T01:01:15Z", json!({"ams":{"tray_now":"2"}}), 2),
        ] {
            let next = feeder_frame(at, payload, Some(&previous));
            let context = super::super::live_print_usage_context(&next).unwrap();
            assert_eq!(next.active_tray_index, Some(expected_slot));
            assert_eq!(
                confirmed_feeder_at(&next, &context, parse_flexible_timestamp(Some(start))),
                Some(at)
            );
            previous = next;
        }
    }

    #[test]
    fn carried_layer_and_async_file_result_cannot_confirm_a_warmup_feeder_as_new_evidence() {
        let start = "2026-12-04T01:00:00Z";
        let first = feeder_frame(
            start,
            json!({"gcode_state":"RUNNING","subtask_id":"10",
            "layer_num":1,"ams":{"tray_now":"2"}}),
            None,
        );
        let mut metadata =
            feeder_frame("2026-12-04T01:00:05Z", json!({"layer_num":2}), Some(&first));
        let mut descriptive = feeder_frame(
            "2026-12-04T01:00:06Z",
            json!({"total_layer_num":100}),
            Some(&metadata),
        );
        assert!(!current_positive_layer_report(&descriptive));
        descriptive.raw_payload_json.as_mut().unwrap()["_bfm_capture"] =
            json!({"first_payload_at":"2026-12-04T01:00:05Z"});
        assert!(current_positive_layer_report(&descriptive));
        metadata.raw_payload_json.as_mut().unwrap()["_bfm_capture"] = json!({"file_only":true});
        assert!(!current_positive_layer_report(&metadata));
        assert!(!accepts_feeder(&metadata, start));
    }

    #[test]
    fn feeder_rfid_mqtt_to_retroactive_spool_registration() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        let mut state = tagged_feeder("2026-12-04T01:00:00Z", 1);
        state.job_details.as_mut().unwrap().print_plate = Some(BambuPrintPlate {
            file_name: "Test.3mf".into(),
            content_sha256: "digest".into(),
            plate_index: 1,
            prediction_seconds: None,
            weight_g: 2.51,
            objects: vec![],
            filaments: vec![BambuPrintPlateFilament {
                filament_id: 3,
                used_g: 2.51,
                used_m: None,
                material: None,
                profile_id: None,
                profile_name: None,
                vendor: None,
                color: None,
            }],
        });
        let running = enrich_with_match_status(&db, "p", state).unwrap();
        let terminal = feeder_frame(
            "2026-12-04T01:20:00Z",
            json!({"gcode_state":"FINISH","subtask_id":"10","mc_percent":100,"ams":{"tray_now":"255"}}),
            Some(&running),
        );
        enrich_with_match_status(&db, "p", terminal).unwrap();
        let job = || db.recent_project_runs("p").unwrap().pop().unwrap();
        assert_eq!(job().grams, Some(2.51));
        assert!(job().cost.is_none());
        db.connection().execute_batch(
            "INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor)
             VALUES ('master','PLA','Test','Test','Test');
             INSERT INTO filament_spools (id,master_id,status,initial_weight_g,current_weight_g,remaining_g,purchase_price,purchase_currency)
             VALUES ('later','master','IN_STOCK',1000,830,830,299,'NOK');"
        ).unwrap();
        db.update_spool_rfid_tag("later", Some("uid-BB"), None)
            .unwrap();
        assert_eq!(job().grams, Some(2.51));
        assert!((job().cost.unwrap()["NOK"] - 0.75049).abs() < 1e-9);
        assert_eq!(
            db.get_spool_by_id("later").unwrap().unwrap().remaining_g,
            Some(830)
        );
    }

    #[test]
    fn finishing_the_resliced_mqtt_job_only_repairs_history() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        db.set_project_capture(true).unwrap();
        db.connection().execute_batch(
            "INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor)
             VALUES('m','PLA','Basic','Mint','Test');
             INSERT INTO filament_spools(id,master_id,status,rfid_tag,initial_weight_g,current_weight_g,
                 remaining_g,plate_rounding_remainder_mg,created_at,purchase_price,purchase_currency)
             VALUES('roll','m','IN_STOCK','uuid-AA',1000,830,830,123,'2026-11-10',295,'NOK');
             INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,job_name,started_at,last_seen_at,
                 finished_at,status,success,plate_usage_source,plate_evidence_json)
             VALUES('previous','p','subtask:9','Toy','2026-12-03','2026-12-03','2026-12-03','FAILED',0,
                 'plate_progress',json_object('plan',json_object('sha256',lower(hex(zeroblob(32))),
                 'plate',1,'total_mg',2700,'filament_mg',json_object('1',2700))));"
        ).unwrap();
        db.assign_spool_to_ams_slot("p", "p_ams_1_slot_3", Some("roll"), None, None, false)
            .unwrap();
        let plate = |hash: &str, grams| BambuPrintPlate {
            file_name: "Toy.gcode.3mf".into(),
            content_sha256: hash.repeat(64),
            plate_index: 1,
            prediction_seconds: Some(60),
            weight_g: grams,
            objects: vec![],
            filaments: vec![BambuPrintPlateFilament {
                filament_id: 1,
                used_g: grams,
                used_m: None,
                material: Some("PLA".into()),
                profile_id: None,
                profile_name: None,
                vendor: None,
                color: None,
            }],
        };
        let start = "2026-12-04T01:00:00Z";
        let mut warmup = feeder_frame(
            start,
            json!({
                "gcode_state":"PREPARE","subtask_id":"10","subtask_name":"Toy","gcode_file":"Toy.gcode.3mf",
                "layer_num":0,"total_layer_num":8,"plate_idx":1,"mc_percent":0,"mapping":[2]
            }),
            None,
        );
        warmup.job_details.as_mut().unwrap().print_plate = Some(plate("0", 2.70));
        let warmup = enrich_with_match_status(&db, "p", warmup).unwrap();
        crate::bambu_live_persistence::log_state_changes(&db, "p", None, &warmup).unwrap();
        let file = plate("b", 2.51);
        db.archive_project_plate("p", &file, None).unwrap();
        db.connection()
            .execute_batch(
                "UPDATE printer_live_events SET created_at='2026-12-04 01:00:00';
             UPDATE project_plate_archive SET captured_at='2026-12-04 01:00:12'",
            )
            .unwrap();
        let mut running = feeder_frame(
            "2026-12-04T01:00:15Z",
            json!({
                "gcode_state":"RUNNING","subtask_id":"10","layer_num":7,"mc_percent":99,
                "mc_remaining_time":1,"nozzle_temper":215,"ams":{"tray_now":"2","tray_reading_bits":"0",
                    "ams":[{"id":"0","tray":[{"id":"2","tray_type":"PLA","tray_color":"00EE00FF",
                    "tray_uuid":"uuid-AA","tag_uid":"uid-BB"}]}]}
            }),
            Some(&warmup),
        );
        running.job_details.as_mut().unwrap().print_plate = Some(file.clone());
        let running = enrich_with_match_status(&db, "p", running).unwrap();
        let mut end = feeder_frame(
            "2026-12-04T01:01:00Z",
            json!({
                "gcode_state":"FINISH","subtask_id":"10","mc_percent":100,"layer_num":8,
                "mc_remaining_time":0,"ams":{"tray_now":"255"}
            }),
            Some(&running),
        );
        end.job_details.as_mut().unwrap().print_plate = Some(file);
        for _ in 0..2 {
            enrich_with_match_status(&db, "p", end.clone()).unwrap();
        }
        let jobs = db.recent_local_project_runs("p").unwrap();
        let recovered = jobs.iter().find(|job| job.success).unwrap();
        assert!(recovered.history_only);
        assert_eq!(recovered.plate_digest, Some("b".repeat(64)));
        assert_eq!(recovered.grams, Some(2.51));
        let balance:(i64,i64)=db.connection().query_row(
            "SELECT current_weight_g,plate_rounding_remainder_mg FROM filament_spools WHERE id='roll'",
            [], |r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(balance, (830, 123));
    }

    #[test]
    fn real_mqtt_stop_after_half_plate_allocates_once_from_observed_feeder() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        db.connection()
            .execute_batch(
                "INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor)
             VALUES ('master','PLA','Matte','Mint','Test');
             INSERT INTO filament_spools (id,master_id,status,current_weight_g,remaining_g)
             VALUES ('roll','master','IN_STOCK',626,626);",
            )
            .unwrap();
        db.assign_spool_to_ams_slot("p", "p_ams_1_slot_4", Some("roll"), None, None, false)
            .unwrap();
        let mut live = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some("2026-12-03T00:30:00Z".into()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut live,
            &json!({"print":{"gcode_state":"RUNNING","mc_percent":50,"subtask_id":"10","gcode_file":"test.3mf","plate_idx":1,"nozzle_temper":215,"ams":{"tray_now":"3"}}}),
            None
        ));
        live.job_details.as_mut().unwrap().print_plate = Some(BambuPrintPlate {
            file_name: "test.3mf".into(),
            content_sha256: "digest".into(),
            plate_index: 1,
            prediction_seconds: Some(1200),
            weight_g: 11.39,
            objects: vec![],
            filaments: vec![BambuPrintPlateFilament {
                filament_id: 1,
                used_g: 11.39,
                used_m: None,
                material: None,
                profile_id: None,
                profile_name: None,
                vendor: None,
                color: None,
            }],
        });
        let running = enrich_with_match_status(&db, "p", live).unwrap();
        let mut stopped = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some("2026-12-03T00:30:20Z".into()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut stopped,
            &json!({"print":{"gcode_state":"STOPPED","subtask_id":"10","mc_percent":0,"ams":{"tray_now":"255"}}}),
            Some(&running)
        ));
        // Neither the active feeder nor the file plan is required on the terminal packet.
        stopped.job_details = None;
        enrich_with_match_status(&db, "p", stopped.clone()).unwrap();
        enrich_with_match_status(&db, "p", stopped).unwrap();
        assert_eq!(
            db.get_spool_by_id("roll").unwrap().unwrap().remaining_g,
            Some(620)
        );
        let result:(i64,i64,String)=db.connection().query_row(
            "SELECT COUNT(*),plate_estimated_mg,plate_usage_source FROM printer_live_usage_sessions WHERE status='FAILED'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
        ).unwrap();
        assert_eq!(result, (1, 5695, "plate_progress".into()));
    }
    #[test]
    fn reported_rfid_blocks_a_retained_untagged_roll_even_if_its_override_matches() {
        for override_uuid in [None, Some("tag-aa")] {
            let db = FilamentDatabase::open(":memory:").unwrap();
            db.apply_schema().unwrap();
            db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
                .unwrap();
            db.connection().execute_batch(
                "INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor,hex_color)
                 VALUES ('mint','PLA','Matte','Mint','eSUN','#00EE00'),('blue','PLA','Blue','Blue','Bambu','#0000FF');
                 INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g,rfid_tag)
                 VALUES ('mint','mint','IN_STOCK',626,626,NULL),('blue','blue','IN_STOCK',500,500,'uuid-aa');",
            ).unwrap();
            let slot = "p_ams_1_slot_4";
            db.assign_spool_to_ams_slot(
                "p",
                slot,
                Some("mint"),
                override_uuid,
                override_uuid.map(|_| "#0000FF"),
                false,
            )
            .unwrap();
            let frame = |at: &str,
                         payload: serde_json::Value,
                         previous: Option<&BambuLiveObservedStateRow>| {
                let mut state = BambuLiveObservedStateRow {
                    online: true,
                    mqtt_connected: true,
                    last_seen_at: Some(at.to_string()),
                    ..default_offline_state()
                };
                assert!(merge_poll_payload(
                    &mut state,
                    &json!({"print":payload}),
                    previous
                ));
                state
            };
            let ams = |color, tag: bool| {
                json!({"tray_now":"3","tray_exist_bits":"f","tray_reading_bits":"0",
                "ams":[{"id":"0","tray":[{"id":"3","tray_type":"PLA","tray_color":color,
                "tray_uuid": if tag {"uuid-aa"} else {"0000"},"tag_uid":if tag {"tag-aa"} else {"0000"}}]}]})
            };
            let start = frame(
                "2026-12-03T01:00:00Z",
                json!({"gcode_state":"RUNNING","subtask_id":"23","mc_percent":10,"nozzle_temper":215,"ams":ams("00EE00FF",false)}),
                None,
            );
            let start = enrich_with_match_status(&db, "p", start).unwrap();
            let mut changed = frame(
                "2026-12-03T01:00:30Z",
                json!({"gcode_state":"RUNNING","subtask_id":"23","mc_percent":60,"nozzle_temper":215,"gcode_file":"test.3mf","ams":ams("0000FFFF",true)}),
                Some(&start),
            );
            changed.job_details.as_mut().unwrap().print_plate = Some(BambuPrintPlate {
                file_name: "test.3mf".into(),
                content_sha256: "test-digest".into(),
                plate_index: 1,
                prediction_seconds: None,
                weight_g: 11.39,
                objects: vec![],
                filaments: vec![BambuPrintPlateFilament {
                    filament_id: 1,
                    used_g: 11.39,
                    used_m: None,
                    material: None,
                    color: None,
                    vendor: None,
                    profile_name: None,
                    profile_id: None,
                }],
            });
            let changed = enrich_with_match_status(&db, "p", changed).unwrap();
            let slot_row = db
                .get_printer_overview("p")
                .unwrap()
                .unwrap()
                .slots
                .into_iter()
                .find(|s| s.slot_id == slot)
                .unwrap();
            assert_eq!(slot_row.spool_id.as_deref(), Some("mint"));
            assert_eq!(
                changed.trays[0].matched_inventory_spool_id.as_deref(),
                Some("blue")
            );
            let mut stale = changed.clone();
            stale.last_seen_at = Some("2026-12-03T02:00:00Z".into());
            assert!(matches!(
                feeder_identity(&stale, &slot_row, &stale.trays[0]),
                LiveFeederIdentity::ConfiguredOnly
            ));
            let done = frame(
                "2026-12-03T01:01:00Z",
                json!({"gcode_state":"FINISH","subtask_id":"23","mc_percent":100,"ams":{"tray_now":"255"}}),
                Some(&changed),
            );
            enrich_with_match_status(&db, "p", done.clone()).unwrap();
            enrich_with_match_status(&db, "p", done).unwrap();
            assert_eq!(
                db.get_spool_by_id("mint").unwrap().unwrap().remaining_g,
                Some(626)
            );
            assert_eq!(
                db.get_spool_by_id("blue").unwrap().unwrap().remaining_g,
                Some(500)
            );
            let booked:(i64,i64)=db.connection().query_row("SELECT COUNT(*),SUM(plate_estimated_mg) FROM printer_live_usage_sessions WHERE plate_usage_source IS NOT NULL",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
            assert_eq!(booked, (1, 11390));
        }
    }
}
