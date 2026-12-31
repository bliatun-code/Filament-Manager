#[path = "bambu_live_idle_profiles.rs"]
mod idle_profiles;
use crate::backend::database_printer_facade::{ObservedSlotEvidence, StudioSlotChange};
pub(crate) use idle_profiles::restore_idle_profiles;
use std::collections::BTreeMap;
#[path = "bambu_live_plate_usage.rs"]
mod plate_usage;
use crate::backend::database_plate_usage::{LiveAmsInventoryCorrection, LiveFeederIdentity};
use crate::backend::database_printer_usage_sessions::{
    LiveExecutionWitness, LiveUsageRecentCompletedSessionInput, LiveUsageSessionInput,
    LIVE_USAGE_PROVISIONAL_SESSION_KEY,
};
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase, PrinterOverviewRow,
};
use crate::backend::printer_slot_live_mapping::{
    bambu_live_active_tray_matches_slot, bambu_live_slot_matches_tray,
};
use crate::bambu_live_matching::{
    inventory_facts, live_color_matches_swatch, live_identity_text, live_tray_identity_text,
    ranked_metadata_winner, studio_slot_change, StudioEvidence, StudioProfiles,
};
use crate::bambu_live_observation::{
    identity_is_recent, is_credible_finished_print_state, is_live_print_running,
    is_probable_completed_carried_print_state, last_reported_tray_presence,
    observed_field_is_fresh, observed_recorded_field_is_recent, parse_flexible_timestamp,
    reading_physical_rfid, tray_weight_read, TrayWeightRead,
};
use crate::bambu_live_refill::{is_new_refill_slot_rfid, LiveRefill};
use crate::bambu_thermal::{
    is_below_extrusion_temp, is_print_capable_temp, nozzle_thermal_state_name,
};
use serde_json::json;

const LIVE_WEIGHT_MIN_SANE_DROP_G: i64 = 80;
const LIVE_WEIGHT_MAX_SANE_DROP_RATIO_DIVISOR: i64 = 10;
const LIVE_WEIGHT_MAX_CONTEXTUAL_JOB_DROP_G: i64 = 200;
const LIVE_WEIGHT_IGNORED_DEDUPE_WINDOW_SECS: i64 = 15 * 60;
const LIVE_WEIGHT_NEAR_FINISH_PROGRESS_PERCENT: i64 = 90;
const LIVE_WEIGHT_NEAR_FINISH_MAX_REMAINING_MINUTES: i64 = 10;
const LIVE_WEIGHT_RECENT_COMPLETED_TAIL_SYNC_SECS: i64 = 10 * 60;
const LIVE_USAGE_RECENT_PRINT_CAPABLE_NOZZLE_SECS: i64 = 2 * 60 * 60;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LiveWeightDecision {
    IgnoreUnchanged,
    AcceptBaseline,
    AcceptDecrease {
        used_grams: i64,
    },
    IgnoreIncrease {
        increase_grams: i64,
    },
    RejectDropOutlier {
        drop_grams: i64,
        max_sane_drop_grams: i64,
    },
}

pub(crate) fn sync_observed_usage(
    db: &FilamentDatabase,
    overview: &PrinterOverviewRow,
    observed: &BambuLiveObservedStateRow,
    idle_profiles: &BTreeMap<String, String>,
    studio: &StudioProfiles,
) -> Result<(), InventoryError> {
    let mut usage_context = live_print_usage_context(observed);
    let report_at = current_job_report_at(observed);
    // Legacy observations had no per-field clocks. Their usage context tests the reported job fields.
    let lifecycle_report = report_at.is_some() || observed.raw_payload_json.is_none();
    let recent_completed_context = match usage_context.as_ref() {
        Some(context) if context.should_use_recent_completed_session() => {
            live_usage_session_recently_completed_successfully(db, &overview.printer.id, context)?
        }
        _ => false,
    };
    let stale_recent_completed_context = usage_context.as_ref().is_some_and(|context| {
        context.finished_success.is_none()
            && context.is_near_finish_tail_signal()
            && recent_completed_context
    });
    let witness = execution_witness(observed, report_at);
    let mut tracked_session = None;
    let mut session_started_at = None;
    if let Some(context) = usage_context.as_mut() {
        let input = LiveUsageSessionInput {
            printer_id: &overview.printer.id,
            session_key: &context.session_key,
            job_name: context.job_name.as_deref(),
            print_type: context.print_type.as_deref(),
            observed_at: report_at.or(observed.last_seen_at.as_deref()),
        };
        let track = lifecycle_report
            && !stale_recent_completed_context
            && (context.should_track_running_usage_session()
                || (context.finished_success.is_none() && witness.at_start));
        let execution = if track {
            db.track_live_execution(input, witness)?
        } else {
            db.current_live_execution(input, witness)?
        };
        if let Some(execution) = execution {
            session_started_at = execution.started_at;
            tracked_session = Some(execution.id);
            context.session_key = execution.session_key;
        } else if track {
            usage_context = None;
        }
    }
    let slot_usage_context = match usage_context.as_ref() {
        Some(context) if context.finished_success.is_some() => {
            let active =
                db.live_usage_session_is_active(&overview.printer.id, &context.session_key)?;
            (active || recent_completed_context).then_some(context)
        }
        Some(context) if stale_recent_completed_context => Some(context),
        other => other,
    };
    let plate_observation = slot_usage_context
        .filter(|_| tracked_session.is_some())
        .map(|context| plate_usage::observation(observed, overview, context, session_started_at));
    let updates = auto_sync_live_slots(
        db,
        overview,
        observed,
        tracked_session.as_deref(),
        plate_observation.as_ref().and_then(|e| e.feeder_slot),
        idle_profiles,
        studio,
    )?;
    if let (Some(context), Some(mut evidence)) = (slot_usage_context, plate_observation) {
        if let Some(change) = &updates.active_studio_change
            && evidence.feeder_slot == Some(change.slot_id)
        {
            // Use the locked Studio decision from this report. The overview still has the old roll.
            if let Some(previous) = change.previous {
                evidence.feeder_identity = LiveFeederIdentity::Contradicted {
                    spool_id: previous,
                    observed_at: change.at,
                    actual_spool_id: change.assigned.as_deref(),
                };
            } else if let Some(spool) = &change.assigned {
                evidence.feeder_identity = LiveFeederIdentity::Identified(spool);
            }
        }
        evidence.session_id = tracked_session.as_deref();
        db.observe_live_plate_usage(&overview.printer.id, &context.session_key, evidence)?;
    }
    for sample in updates.weights {
        sync_live_weight(
            db,
            &overview.printer.id,
            sample,
            tracked_session.as_deref(),
            slot_usage_context,
        )?;
    }
    if let Some(context) = usage_context.as_ref()
        && lifecycle_report
        && let Some(success) = context.finished_success
        && (tracked_session.is_some()
            || db
                .last_closed_print_at_if_idle(&overview.printer.id)?
                .is_some())
    {
        let terminal_at = plate_usage::terminal_time(observed);
        let terminal =
            terminal_at.map(
                |_| crate::backend::database_plate_usage::LivePlateTerminal {
                    observation: plate_usage::observation(
                        observed,
                        overview,
                        context,
                        session_started_at,
                    ),
                    progress: plate_usage::progress(observed),
                    report: Some(observed),
                },
            );
        db.finish_live_usage_with_plate(
            &overview.printer.id,
            &context.session_key,
            terminal_at.or(report_at),
            success,
            terminal,
        )?;
    }
    Ok(())
}

fn execution_witness<'a>(
    state: &'a BambuLiveObservedStateRow,
    report_at: Option<&str>,
) -> LiveExecutionWitness<'a> {
    let details = state.job_details.as_ref();
    let clocks = state
        .raw_payload_json
        .as_ref()
        .and_then(|r| r.get("_bfm_observed_fields"));
    let warmup = clocks
        .and_then(|c| c.get("execution_warmup_at"))
        .and_then(|at| at.as_str());
    let file = details
        .and_then(|d| d.gcode_file.as_deref())
        .or_else(|| {
            state.subtask_name.as_deref().filter(|name| {
                let name = name.to_ascii_lowercase();
                name.ends_with(".3mf") || name.ends_with(".gcode")
            })
        })
        .or_else(|| {
            details?
                .print_plate
                .as_ref()
                .map(|plate| plate.file_name.as_str())
        });
    LiveExecutionWitness {
        start_time: details.and_then(|d| d.gcode_start_time),
        file_name: file,
        plate: details.and_then(|d| d.plate_index),
        total_layers: details.and_then(|d| d.total_layers),
        progress: plate_usage::progress(state),
        at_start: warmup.is_some() && warmup == report_at,
        terminal: report_at.is_some() && plate_usage::terminal_time(state) == report_at,
        paused: matches!(
            normalized_print_state(state.gcode_state.as_deref()).as_deref(),
            Some("PAUSE" | "PAUSED")
        ),
        boundary_at: clocks
            .and_then(|c| c.get("execution_boundary_at"))
            .and_then(|at| at.as_str())
            .filter(|boundary| {
                parse_flexible_timestamp(warmup)
                    .zip(parse_flexible_timestamp(Some(boundary)))
                    .is_some_and(|(start, boundary)| start > boundary)
            }),
    }
}

pub(crate) fn project_display_plate(
    db: &FilamentDatabase,
    printer: &str,
    observed: &mut BambuLiveObservedStateRow,
) -> Result<(), InventoryError> {
    // Keep the original MQTT snapshot, field clocks and session identity intact.
    if let Some(plate) = running_display_plate(db, printer, observed)? {
        let job = observed.job_details.get_or_insert_default();
        job.gcode_file = Some(plate.file);
        job.plate_index = Some(plate.plate);
        job.total_layers = job.total_layers.or(plate.layers);
        job.planned_weight_g = Some(plate.grams);
    } else if let Some(job) = observed.job_details.as_mut()
        && let Some(plate) = job.print_plate.as_ref()
        && job
            .gcode_file
            .as_deref()
            .and_then(crate::backend::bambu_print_plate::member_index)
            == Some(plate.plate_index)
    {
        job.gcode_file = Some(plate.file_name.clone());
    }
    Ok(())
}

/// A running printer can stop repeating the immutable fields after the first
/// full status. Only the same open run can fill gaps in a display snapshot.
pub(crate) fn running_display_plate(
    db: &FilamentDatabase,
    printer_id: &str,
    state: &BambuLiveObservedStateRow,
) -> Result<Option<crate::backend::database_printer_facade::RunningPrintPlate>, InventoryError> {
    if !state.online
        || !state.mqtt_connected
        || !matches!(
            state.gcode_state.as_deref(),
            Some("RUNNING" | "PAUSE" | "PAUSED")
        )
        || ![
            "progress_percent_at",
            "remaining_minutes_at",
            "gcode_state_at",
        ]
        .iter()
        .any(|key| observed_field_is_fresh(state, key))
        || state
            .job_details
            .as_ref()
            .is_some_and(|d| d.print_plate.is_some() || d.current_layer == Some(0))
        || state
            .progress_percent
            .is_none_or(|p| !(1..100).contains(&p))
    {
        return Ok(None);
    }
    let Some(context) = live_print_usage_context(state) else {
        return Ok(None);
    };
    let row = db.running_print_plate(
        LiveUsageSessionInput {
            printer_id,
            session_key: &context.session_key,
            job_name: context.job_name.as_deref(),
            print_type: context.print_type.as_deref(),
            observed_at: state.last_seen_at.as_deref(),
        },
        execution_witness(state, None),
    )?;
    Ok(row.filter(|p| {
        !state
            .job_details
            .as_ref()
            .and_then(|d| d.current_layer)
            .zip(p.layers)
            .is_some_and(|(current, total)| current > total)
    }))
}

pub(crate) fn attach_existing_plate(
    db: &FilamentDatabase,
    overview: &PrinterOverviewRow,
    state: &BambuLiveObservedStateRow,
) -> Result<(), InventoryError> {
    let positive_layer = plate_usage::current_positive_layer_report(state);
    let has_plan = state
        .job_details
        .as_ref()
        .is_some_and(|d| d.print_plate.is_some());
    if !positive_layer && !has_plan {
        return Ok(());
    }
    let Some(context) = live_print_usage_context(state) else {
        return Ok(());
    };
    let input = LiveUsageSessionInput {
        printer_id: &overview.printer.id,
        session_key: &context.session_key,
        job_name: context.job_name.as_deref(),
        print_type: context.print_type.as_deref(),
        observed_at: state.last_seen_at.as_deref(),
    };
    if let Some(run) = db.current_live_execution(input, execution_witness(state, None))? {
        let mut evidence = plate_usage::observation(state, overview, &context, run.started_at);
        evidence.session_id = Some(&run.id);
        if !positive_layer {
            evidence.feeder_slot = None;
            evidence.feeder_at = None;
        }
        if !has_plan && evidence.feeder_slot.is_none() {
            return Ok(());
        }
        evidence.progress = None;
        db.observe_live_plate_usage(&overview.printer.id, &run.session_key, evidence)?;
    }
    Ok(())
}

struct ExactTrayWeight<'a> {
    slot_id: &'a str,
    spool_id: &'a str,
    direct_grams: bool,
    observed_g: i64,
    observed_at: &'a str,
    completed_read: Option<(&'a str, &'a str)>,
    permits_job_context: bool,
    unloaded_feeder: bool,
    matched_rfid: &'a str,
    tray: &'a BambuLiveObservedTrayRow,
}

#[derive(Default)]
struct LiveSlotUpdates<'a> {
    weights: Vec<ExactTrayWeight<'a>>,
    active_studio_change: Option<ActiveStudioFeeder<'a>>,
}

struct ActiveStudioFeeder<'a> {
    slot_id: &'a str,
    at: &'a str,
    previous: Option<&'a str>,
    assigned: Option<String>,
}

fn auto_sync_live_slots<'a>(
    db: &FilamentDatabase,
    overview: &'a PrinterOverviewRow,
    observed: &'a BambuLiveObservedStateRow,
    session_id: Option<&str>,
    confirmed_feeder: Option<&str>,
    idle_profiles: &BTreeMap<String, String>,
    studio: &StudioProfiles,
) -> Result<LiveSlotUpdates<'a>, InventoryError> {
    let mut updates = LiveSlotUpdates::default();
    let refill = LiveRefill::observe(db, overview, observed)?;
    for tray in &observed.trays {
        // A reread can briefly report an unknown or empty tray before returning its identity.
        if reading_physical_rfid(observed, tray) {
            continue;
        }
        let read = tray_weight_read(observed, tray);
        let waiting_for_weight = matches!(read, TrayWeightRead::Pending);
        let completed_read = match read {
            TrayWeightRead::Pending if !tray.loaded || live_tray_identity_text(tray).is_none() => {
                continue
            }
            TrayWeightRead::Pending | TrayWeightRead::Ordinary => None,
            TrayWeightRead::Completed(start, end) => Some((start, end)),
        };
        let slot = overview.slots.iter().find(|slot| {
            bambu_live_slot_matches_tray(
                &slot.ams_id,
                slot.slot_index,
                tray.ams_index,
                tray.tray_index,
            )
        });

        if let Some((since, confirmed_at)) =
            crate::bambu_live_observation::current_blank_profile_at(observed, tray)
        {
            if !waiting_for_weight
                && session_id.is_none()
                && idle_profiles::idle_profile_observation(observed)
                && live_tray_identity_text(tray).is_none()
                && let Some(slot) = slot
                && let Some(spool) = slot.spool_id.as_deref()
                && crate::backend::database_observed_rfid::positive_rfid(
                    slot.spool_rfid_tag.as_deref(),
                )
                .is_none()
                && !refill.defers_empty(slot)
            {
                db.clear_blank_studio_slot(
                    &overview.printer.id,
                    &slot.slot_id,
                    spool,
                    since,
                    confirmed_at,
                )?;
            }
            // A blank palette cannot identify new filament or provide a weight sample.
            continue;
        }
        let slot_present_from_exist_bits = tray_auto_clear_presence_from_state(observed, tray);
        let auto_clear_empty_signal =
            should_auto_clear_live_slot(tray, slot_present_from_exist_bits);
        if auto_clear_empty_signal && slot.is_some_and(|s| refill.defers_empty(s)) {
            continue;
        }
        if let Some(estimated) = slot.filter(|s| s.live_can_correct_estimated_assignment)
            && let Some(spool_id) = estimated.spool_id.as_deref()
            && observed.online
            && observed.mqtt_connected
        {
            let replacement_seen_at = if auto_clear_empty_signal {
                tray.last_empty_seen_at.as_deref()
            } else if live_tray_identity_text(tray).is_some()
                && fresh_physical_rfid_report(observed, tray)
            {
                tray.last_identity_seen_at.as_deref()
            } else {
                None
            };
            if let Some(at) = replacement_seen_at.filter(|at| identity_is_recent(Some(at), 10)) {
                db.invalidate_estimated_slot_assignment(
                    &overview.printer.id,
                    &estimated.slot_id,
                    spool_id,
                    at,
                )?;
            }
        }
        let held = slot.and_then(|slot| refill.held(slot));
        if held.is_some_and(|held| !is_new_refill_slot_rfid(observed, tray, held)) {
            continue;
        }
        let release_hold_at = held.and_then(|held| held.held_at.as_deref());
        let has_tag = live_tray_identity_text(tray).is_some();
        let original_tag = has_tag && fresh_physical_rfid_report(observed, tray);
        if !has_tag
            && let Some(slot) = slot.filter(|s| s.spool_id.is_none())
            && let Some(cleared) = slot.live_cache_cleared_at.as_deref()
            && studio.contains_key(&(tray.ams_index, tray.tray_index))
            && (crate::bambu_live_observation::current_untagged_preset_at(observed, tray).is_none()
                || !(crate::bambu_live_observation::physical_slot_changed_after(
                    observed, tray, cleared,
                ) || db.manual_clear_profile_differs(&overview.printer.id, slot, tray)?))
        {
            // Polling the same untagged roll again cannot undo the user's explicit Empty.
            continue;
        }
        if !has_tag
            && !waiting_for_weight
            && let Some(studio_match) = studio.get(&(tray.ams_index, tray.tray_index))
            && let Some(slot) = slot
            && crate::backend::database_observed_rfid::positive_rfid(slot.spool_rfid_tag.as_deref())
                .is_none()
            && let Some(color) = tray.color_hex.as_deref()
            && let Some(at) =
                crate::bambu_live_observation::current_untagged_preset_at(observed, tray)
                    .filter(|at| identity_is_recent(Some(at), 10))
        {
            if !studio_match.changes_slot
                || (matches!(studio_match.evidence, StudioEvidence::OnlyCandidate(_))
                    && (session_id.is_some() || slot_present_from_exist_bits == Some(false)))
                || slot
                    .rfid_override_color_hex
                    .as_deref()
                    .is_some_and(|c| c.eq_ignore_ascii_case(color))
            {
                continue;
            }
            if let Some(run) = session_id {
                if confirmed_feeder == Some(slot.slot_id.as_str())
                    && let Some(file) =
                        crate::bambu_live::plate_lookup::active_plate_filament_for_studio(
                            observed, tray,
                        )
                    && slot_present_from_exist_bits != Some(false)
                {
                    let mut mapped = tray.clone();
                    mapped.file_filament = Some(file);
                    let change = db.reconcile_active_studio_slot(
                        &overview.printer.id,
                        slot,
                        run,
                        at,
                        color,
                        |db, current| studio_slot_change(db, current, &mapped, studio_match),
                    )?;
                    let assigned = match change {
                        StudioSlotChange::Keep => continue,
                        StudioSlotChange::Clear => None,
                        StudioSlotChange::Assign(id) => Some(id),
                    };
                    updates.active_studio_change = Some(ActiveStudioFeeder {
                        slot_id: &slot.slot_id,
                        at,
                        previous: slot.spool_id.as_deref(),
                        assigned,
                    });
                }
            } else if idle_profiles::idle_profile_observation(observed) {
                db.reconcile_studio_slot(
                    &overview.printer.id,
                    &slot.slot_id,
                    slot.spool_id.as_deref(),
                    at,
                    color,
                    |db, current| studio_slot_change(db, current, tray, studio_match),
                )?;
            }
            continue;
        }
        if has_tag && tray.matched_inventory_mode.as_deref() != Some("exact_rfid") {
            // A reported RFID can be registered by the user. Preset and color candidates
            // cannot claim it, even when there is only one plausible untagged inventory roll.
            if let Some(slot) = slot
                && original_tag
                && should_auto_clear_live_unknown_replacement(tray, slot)
            {
                db.reconcile_observed_slot_rfid(
                    crate::backend::database_observed_rfid::ObservedRfidAssignment {
                        printer_id: &overview.printer.id,
                        slot_id: &slot.slot_id,
                        previous: slot.spool_id.as_deref(),
                        target: None,
                        tray,
                        release_hold_at,
                    },
                )?;
            }
            continue;
        }
        if !has_tag
            && !waiting_for_weight
            && session_id.is_none()
            && !crate::bambu_live_observation::is_live_print_running(observed)
            && observed.online
            && observed.mqtt_connected
            && !observed.job_details_only
            && let Some(slot) =
                slot.filter(|slot| live_identity_text(slot.spool_rfid_tag.as_deref()).is_some())
            && crate::bambu_live_matching::configured_roll_conflicts(tray, slot)
            && let Some((at, explicit)) =
                crate::bambu_live_observation::current_tray_profile(observed, tray)
                    .filter(|(at, _)| identity_is_recent(Some(at), 10))
        {
            // Missing tag fields in a partial AMS report do not prove removal. Require
            // either explicit zero aliases or an audited physical removal and automatic RFID rebind.
            if (explicit || tray.last_empty_seen_at.is_some())
                && db.release_conflicting_rfid_profile(
                    &overview.printer.id,
                    slot,
                    tray,
                    at,
                    explicit,
                )?
            {
                continue;
            }
        }
        let auto_clear_color_replacement = slot
            .map(|configured_slot| {
                should_auto_clear_live_color_replacement(
                    tray,
                    configured_slot.live_color_hex.as_deref(),
                    configured_slot,
                )
            })
            .unwrap_or(false);

        // Empty or color-only reports cannot identify an outgoing untagged roll.
        if let Some(current_id) = slot.and_then(|slot| slot.spool_id.as_deref()) {
            let mutation = auto_clear_empty_signal || auto_clear_color_replacement;
            if mutation {
                let current = db.get_spool_with_master_by_id(current_id)?;
                let can_unload_automatically = current.as_ref().is_some_and(|row| {
                    row.master
                        .vendor
                        .trim()
                        .to_ascii_lowercase()
                        .starts_with("bambu")
                        && row.spool.rfid_tag.as_deref().is_some_and(|tag| {
                            !tag.trim().is_empty() && !tag.trim().chars().all(|c| c == '0')
                        })
                });
                if !can_unload_automatically {
                    continue;
                }
            }
        }

        if auto_clear_empty_signal || auto_clear_color_replacement {
            if let Some(slot) = slot
                && let Some(outgoing) = slot.spool_id.as_deref()
            {
                db.clear_observed_printer_slot(
                    &overview.printer.id,
                    &slot.slot_id,
                    outgoing,
                    auto_clear_empty_signal,
                    release_hold_at,
                    &json!({
                        "slot_id": slot.slot_id,
                        "slot_index": slot.slot_index,
                        "spool_id": outgoing,
                        "reason": if auto_clear_empty_signal {
                            "empty_signal"
                        } else {
                            "color_replacement_without_rfid"
                        },
                        "observed_tray_uuid": tray.tray_uuid,
                        "observed_tag_uid": tray.observed_rfid_tag,
                        "observed_color_hex": tray.color_hex,
                        "observed_at": if auto_clear_empty_signal {
                            tray.last_empty_seen_at.clone()
                        } else {
                            tray.last_identity_seen_at.clone()
                        },
                        "empty_observation_count": tray.empty_observation_count,
                        "tray_exist_bits": observed.ams_exist_bits.as_deref(),
                        "slot_present_from_exist_bits": slot_present_from_exist_bits,
                    }),
                )?;
            }
            continue;
        }

        if tray.matched_inventory_mode.as_deref() != Some("exact_rfid") {
            if studio.contains_key(&(tray.ams_index, tray.tray_index)) {
                // Only the confirmed physical preset reconciliation above can promote a Studio suggestion.
                continue;
            }
            let evidence_at = if observed.raw_payload_json.is_none() {
                tray.last_identity_seen_at.as_deref()
            } else {
                crate::bambu_live_observation::physical_tray_metadata_seen_at(observed, tray)
            };
            let replacement = slot.and_then(|slot| {
                let previous = slot.spool_id.as_deref()?;
                if !crate::bambu_live_matching::configured_roll_conflicts(tray, slot) {
                    return None;
                }
                let proof = if let Some(run) = session_id {
                    crate::bambu_live::plate_lookup::active_plate_confirms_profile(observed, tray)
                        .then_some(ObservedSlotEvidence::ActiveRun(run))
                } else {
                    idle_profiles
                        .get(&slot.slot_id)
                        .map(|at| ObservedSlotEvidence::IdleProfile(at))
                }?;
                Some((previous, proof))
            });
            if let Some(slot) = slot
                && (slot.spool_id.is_none() || replacement.is_some())
                && tray.loaded
                && slot_present_from_exist_bits != Some(false)
                && observed.online
                && observed.mqtt_connected
                && identity_is_recent(evidence_at, 10)
            {
                db.assign_observed_spool(
                    &overview.printer.id,
                    &slot.slot_id,
                    true,
                    replacement,
                    |db, current| {
                        if replacement.is_some()
                            && !crate::bambu_live_matching::configured_roll_conflicts(tray, current)
                        {
                            return Ok(None);
                        }
                        if live_identity_is_blocked_by_manual_clear(
                            evidence_at,
                            current.live_cache_cleared_at.as_deref(),
                        ) {
                            return Ok(None);
                        }
                        let facts = inventory_facts(db)?;
                        let rows = db.list_all_spools_with_master()?;
                        Ok(ranked_metadata_winner(tray, &rows, &facts))
                    },
                )?;
            }
            // Metadata/preset signals never authorize RFID weight estimation.
            continue;
        }

        let Some(spool_id) = tray.matched_inventory_spool_id.as_deref() else {
            continue;
        };
        if tray.matched_inventory_mode.as_deref() != Some("exact_rfid") {
            continue;
        }
        if !live_tray_has_recent_assignment_evidence(observed, tray) {
            continue;
        }
        let Some(slot) = slot else {
            continue;
        };
        if live_identity_is_blocked_by_manual_clear(
            tray.last_identity_seen_at.as_deref(),
            slot.live_cache_cleared_at.as_deref(),
        ) {
            continue;
        }
        let matched_rfid = if slot.spool_id.as_deref() != Some(spool_id) {
            if !observed.online
                || !observed.mqtt_connected
                || !tray.loaded
                || (slot.spool_id.is_some() && !original_tag)
            {
                continue;
            }
            if !db.reconcile_observed_slot_rfid(
                crate::backend::database_observed_rfid::ObservedRfidAssignment {
                    printer_id: &overview.printer.id,
                    slot_id: &slot.slot_id,
                    previous: slot.spool_id.as_deref(),
                    target: Some(spool_id),
                    tray,
                    release_hold_at,
                },
            )? {
                continue;
            }
            // A swap can carry a real incoming AMS weight in the same packet. Only
            // that roll's measured weight can proceed through the normal correction policy.
            if slot.spool_id.is_some()
                && observed.raw_payload_json.is_some()
                && parse_flexible_timestamp(tray.last_weight_seen_at.as_deref())
                    .zip(parse_flexible_timestamp(
                        tray.last_identity_seen_at.as_deref(),
                    ))
                    .is_none_or(|(weight, tag)| weight < tag)
            {
                continue;
            }
            let roll = db.get_spool_by_id(spool_id)?;
            tray.matching_rfid(roll.as_ref().and_then(|r| r.rfid_tag.as_deref()))
        } else {
            tray.matching_rfid(slot.spool_rfid_tag.as_deref())
        };

        if waiting_for_weight {
            continue;
        }
        if let (Some(observed_g), Some(matched_rfid), Some(observed_at)) = (
            tray.remaining_grams.filter(|g| *g >= 0),
            matched_rfid,
            tray.last_weight_seen_at.as_deref().or_else(|| {
                // Older persisted snapshots did not carry a separate weight clock.
                observed
                    .raw_payload_json
                    .is_none()
                    .then_some(tray.last_identity_seen_at.as_deref())
                    .flatten()
            }),
        ) && observed.online
            && observed.mqtt_connected
            && identity_is_recent(Some(observed_at), 10)
        {
            updates.weights.push(ExactTrayWeight {
                slot_id: &slot.slot_id,
                spool_id,
                direct_grams: tray.has_direct_weight(observed),
                observed_g,
                observed_at,
                completed_read,
                permits_job_context: observed.active_tray_index.is_none()
                    || bambu_live_active_tray_matches_slot(
                        &slot.ams_id,
                        slot.slot_index,
                        observed.active_ams_index,
                        observed.active_tray_index,
                    ),
                unloaded_feeder: observed.active_tray_index == Some(255),
                matched_rfid,
                tray,
            });
        }
    }
    refill.record_active(db, &overview.printer.id)?;
    Ok(updates)
}

fn tray_auto_clear_presence_from_state(
    observed: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<bool> {
    if tray.loaded && tray.ams_index.is_some() {
        // A new loaded report can precede the updated mask. Its normal live
        // matching must still run after a previous report marked this slot absent.
        return None;
    }
    // The empty row clears live identity and weight. A previously reported
    // positive sensor bit still prevents that weak row from unassigning a roll.
    last_reported_tray_presence(observed, tray)
}

pub(crate) fn should_auto_clear_live_slot(
    tray: &BambuLiveObservedTrayRow,
    slot_present_from_exist_bits: Option<bool>,
) -> bool {
    if slot_present_from_exist_bits == Some(true) {
        return false;
    }
    !tray.loaded
        && tray.observed_rfid_tag.is_none()
        && tray.tray_uuid.is_none()
        && tray.chip_id.is_none()
        && tray.empty_observation_count.unwrap_or(0) >= 1
}

pub(crate) fn should_auto_clear_live_unknown_replacement(
    tray: &BambuLiveObservedTrayRow,
    slot: &crate::backend::filament_database::PrinterAmsSlotRow,
) -> bool {
    if slot.spool_id.is_none()
        || !tray.loaded
        || tray.match_status.as_deref() != Some("unknown_rfid")
    {
        return false;
    }
    live_tray_identity_text(tray).is_some()
        && tray.matching_rfid(slot.spool_rfid_tag.as_deref()).is_none()
}

pub(crate) fn should_auto_clear_live_color_replacement(
    tray: &BambuLiveObservedTrayRow,
    previous_live_color_hex: Option<&str>,
    slot: &crate::backend::filament_database::PrinterAmsSlotRow,
) -> bool {
    if slot.spool_id.is_none() || !tray.loaded {
        return false;
    }
    // A slicer preference or swatch disagreement cannot dislodge a
    // physically identified roll or an existing choice on a mapped file tray.
    if live_tray_identity_text(tray).is_some()
        || live_identity_text(slot.spool_rfid_tag.as_deref()).is_some()
        || tray.file_filament.is_some()
    {
        return false;
    }
    let Some(observed_color_hex) = live_identity_text(tray.color_hex.as_deref()) else {
        return false;
    };
    let Some(previous_color_hex) = live_identity_text(previous_live_color_hex) else {
        return false;
    };
    !previous_color_hex.eq_ignore_ascii_case(observed_color_hex)
        && !live_color_matches_swatch(Some(observed_color_hex), slot.spool_hex_color.as_deref())
}

fn live_tray_has_physical_roll_signal(tray: &BambuLiveObservedTrayRow) -> bool {
    tray.loaded
        || live_identity_text(tray.observed_rfid_tag.as_deref()).is_some()
        || live_identity_text(tray.tray_uuid.as_deref()).is_some()
        || live_identity_text(tray.chip_id.as_deref()).is_some()
}

fn should_rebase_live_weight_from_loaded_zero(
    current_grams: i64,
    remaining_grams: i64,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    current_grams == 0 && remaining_grams > 0 && live_tray_has_physical_roll_signal(tray)
}

fn sync_live_weight(
    db: &FilamentDatabase,
    printer: &str,
    sample: ExactTrayWeight<'_>,
    session_id: Option<&str>,
    context: Option<&LivePrintUsageContext>,
) -> Result<(), InventoryError> {
    // Inventory, the per-spool adjustment receipt and both audit events commit together.
    db.with_write_transaction(|db| apply_live_weight(db, printer, sample, session_id, context))
}

fn apply_live_weight(
    db: &FilamentDatabase,
    printer: &str,
    sample: ExactTrayWeight<'_>,
    session_id: Option<&str>,
    context: Option<&LivePrintUsageContext>,
) -> Result<(), InventoryError> {
    let Some(spool) = db.get_spool_by_id(sample.spool_id)? else {
        return Ok(());
    };
    let current = spool.current_weight_g.or(spool.remaining_g);
    let correction = LiveAmsInventoryCorrection {
        printer_id: printer,
        slot_id: sample.slot_id,
        spool_id: sample.spool_id,
        matched_rfid: sample.matched_rfid,
        previous_g: current,
        observed_g: sample.observed_g,
        observed_at: sample.observed_at,
        session_id,
    };
    // A final report can arrive just after unloading. The database still requires this exact
    // slot and roll to have physically fed that execution before the sample timestamp.
    let session_key = context
        .filter(|c| {
            sample.permits_job_context || (sample.unloaded_feeder && c.finished_success.is_some())
        })
        .map(|c| c.session_key.as_str());
    let context = context.filter(|_| sample.permits_job_context);
    let decision = contextualize_live_weight_decision(
        classify_live_weight_update(current, sample.observed_g),
        context,
    );
    if decision != LiveWeightDecision::IgnoreUnchanged {
        db.ensure_spool_not_outbound_loan_locked(sample.spool_id)?;
    }
    // A carried measurement must keep its original decision as the print context changes.
    if !db.claim_live_ams_sample(&correction)? {
        return Ok(());
    }
    let tray = sample.tray;
    // Include unchanged physical readings as baselines for a later deliberate scan.
    // Legacy snapshots with only an identity clock have no independent weight sample.
    let confirmed = if let Some(nominal) = tray.tray_weight_g.filter(|n| *n > 0)
        && tray.last_weight_seen_at.is_some()
    {
        db.confirm_live_ams_discrepancy(&correction, sample.completed_read, session_key, nominal)?
    } else {
        false
    };
    let mut event = json!({
        "spool_id": sample.spool_id,
        "printer_id": printer,
        "slot_id": sample.slot_id,
        "grams": sample.observed_g,
        "remaining_grams": sample.observed_g,
        "previous_grams": current,
        "current_grams": current,
        "weight_observed_at": sample.observed_at,
        "observed_at": sample.observed_at,
        "source": "BAMBU_AMS",
        "usage_recorded_grams": 0,
        "usage_session_key": context.map(|c| c.session_key.as_str()),
        "finished_success": context.and_then(|c| c.finished_success),
        "matched_inventory_mode": tray.matched_inventory_mode,
        "match_status": tray.match_status,
        "tray_index": tray.tray_index,
        "tray_uuid": tray.tray_uuid,
        "remaining_percent": tray.remaining_percent,
        "tray_weight_g": tray.tray_weight_g,
        "nozzle_temp_c": context.and_then(|c| c.nozzle_temp_c),
        "nozzle_temp_fresh": context.map(|c| c.nozzle_temp_fresh),
        "recent_print_capable_nozzle": context.map(|c| c.recent_print_capable_nozzle),
        "thermal_state": context.and_then(|c| c.thermal_state_name()),
        "progress_percent": context.and_then(|c| c.progress_percent),
        "remaining_minutes": context.and_then(|c| c.remaining_minutes),
        "progress_percent_fresh": context.map(|c| c.progress_percent_fresh),
        "remaining_minutes_fresh": context.map(|c| c.remaining_minutes_fresh),
    });
    let mut relative_balance = None;
    let (spool_event, printer_event, accepted) = match decision {
        LiveWeightDecision::IgnoreUnchanged => {
            // Preserve this reading so its repetition cannot undo a subsequent plate debit.
            db.apply_live_ams_inventory_correction(correction)?;
            return Ok(());
        }
        LiveWeightDecision::AcceptBaseline => {
            ("WEIGHT_UPDATED", "LIVE_AUTO_WEIGHT_SYNC", "baseline")
        }
        // A plate debit may have brought a previously refused estimate within the ordinary
        // tolerance. Resolve its history before crediting any decrease to the current print.
        _ if confirmed => (
            "WEIGHT_CORRECTED",
            "LIVE_AUTO_WEIGHT_REBASED",
            "confirmed_discrepancy",
        ),
        LiveWeightDecision::AcceptDecrease { .. } => {
            ("WEIGHT_UPDATED", "LIVE_AUTO_WEIGHT_SYNC", "decrease")
        }
        LiveWeightDecision::IgnoreIncrease { increase_grams } => {
            let previous = current.expect("an increase has a previous weight");
            event["increase_grams"] = json!(increase_grams);
            if should_rebase_live_weight_from_loaded_zero(previous, sample.observed_g, tray) {
                event["reason"] = json!("live_loaded_zero_rebound");
                (
                    "WEIGHT_CORRECTED",
                    "LIVE_AUTO_WEIGHT_REBASED",
                    "loaded_zero_rebase",
                )
            } else if should_rebase_live_weight_before_usage(
                db,
                printer,
                sample.spool_id,
                previous,
                sample.observed_g,
                context,
            )? {
                event["reason"] = json!("pre_usage_ams_rebase");
                (
                    "WEIGHT_CORRECTED",
                    "LIVE_AUTO_WEIGHT_REBASED",
                    "pre_usage_rebase",
                )
            } else if sample.direct_grams
                && let Some(balance) = db.apply_live_ams_relative_drop(&correction)?
            {
                relative_balance = Some(balance);
                event["reason"] = json!("same_run_ams_decrease");
                event["remaining_grams"] = json!(balance);
                event["current_grams"] = json!(balance);
                (
                    "WEIGHT_UPDATED",
                    "LIVE_AUTO_WEIGHT_SYNC",
                    "relative_decrease",
                )
            } else {
                let key = live_weight_ignored_dedupe_key(
                    sample.spool_id,
                    context.map(|c| c.session_key.as_str()),
                    tray.tray_index,
                    current,
                    sample.observed_g,
                    increase_grams,
                );
                event["reason"] = json!("increase");
                event["dedupe_key"] = json!(key);
                event["dedupe_window_seconds"] = json!(LIVE_WEIGHT_IGNORED_DEDUPE_WINDOW_SECS);
                db.insert_printer_live_event_unless_recent_duplicate(
                    printer,
                    "LIVE_AUTO_WEIGHT_IGNORED",
                    &event,
                    &key,
                    LIVE_WEIGHT_IGNORED_DEDUPE_WINDOW_SECS,
                )?;
                return Ok(());
            }
        }
        LiveWeightDecision::RejectDropOutlier {
            drop_grams,
            max_sane_drop_grams,
        } => {
            event["reason"] = json!("drop_outlier");
            event["drop_grams"] = json!(drop_grams);
            event["max_sane_drop_grams"] = json!(max_sane_drop_grams);
            db.insert_printer_live_event(printer, "LIVE_AUTO_WEIGHT_REJECTED", &event)?;
            return Ok(());
        }
    };
    if relative_balance.is_some() || db.apply_live_ams_inventory_correction(correction)? {
        db.ensure_scale("bambu-ams", "Bambu AMS", "VIRTUAL")?;
        db.insert_weight_reading("bambu-ams", sample.spool_id, sample.observed_g, "BAMBU_AMS")?;
        event["accepted_decision"] = json!(accepted);
        if accepted == "confirmed_discrepancy" {
            event["reason"] = json!("confirmed_ams_discrepancy");
            if let Some((start, end)) = sample.completed_read {
                event["rfid_read_started_at"] = json!(start);
                event["rfid_read_completed_at"] = json!(end);
            }
        }
        event["stock_delta_g"] =
            json!(current.map(|before| relative_balance.unwrap_or(sample.observed_g) - before));
        db.insert_spool_history_event(sample.spool_id, spool_event, &event.to_string())?;
        db.insert_printer_live_event(printer, printer_event, &event)?;
    }
    Ok(())
}

fn live_usage_session_recently_completed_successfully(
    db: &FilamentDatabase,
    printer_id: &str,
    context: &LivePrintUsageContext,
) -> Result<bool, InventoryError> {
    db.live_usage_session_recently_completed_successfully(LiveUsageRecentCompletedSessionInput {
        printer_id,
        session_key: &context.session_key,
        observed_at: context.observed_at.as_deref(),
        max_age_seconds: LIVE_WEIGHT_RECENT_COMPLETED_TAIL_SYNC_SECS,
    })
}

fn should_rebase_live_weight_before_usage(
    db: &FilamentDatabase,
    printer_id: &str,
    spool_id: &str,
    current_grams: i64,
    remaining_grams: i64,
    usage_context: Option<&LivePrintUsageContext>,
) -> Result<bool, InventoryError> {
    let Some(context) = usage_context else {
        return Ok(false);
    };
    // A provisional session can first appear during unloading. Only raise the
    // baseline when a current timing signal puts this print outside its tail.
    let before_print_tail = (context.progress_percent_fresh
        && context
            .progress_percent
            .is_some_and(|p| (0..LIVE_WEIGHT_NEAR_FINISH_PROGRESS_PERCENT).contains(&p)))
        || (context.remaining_minutes_fresh
            && context
                .remaining_minutes
                .is_some_and(|m| m > LIVE_WEIGHT_NEAR_FINISH_MAX_REMAINING_MINUTES));
    if !context.is_provisional()
        || context.finished_success.is_some()
        || remaining_grams <= current_grams
        || !before_print_tail
    {
        return Ok(false);
    }
    let increase_grams = remaining_grams - current_grams;
    if increase_grams > max_sane_live_weight_drop(current_grams) {
        return Ok(false);
    }

    let already_decreased =
        db.live_session_has_ams_coverage(printer_id, &context.session_key, spool_id)?
            || db.live_usage_session_has_spool_usage(printer_id, &context.session_key, spool_id)?;
    Ok(!already_decreased)
}

pub(crate) fn classify_live_weight_update(
    current_grams: Option<i64>,
    next_grams: i64,
) -> LiveWeightDecision {
    let Some(current_grams) = current_grams else {
        return LiveWeightDecision::AcceptBaseline;
    };
    if current_grams == next_grams {
        return LiveWeightDecision::IgnoreUnchanged;
    }
    if next_grams > current_grams {
        return LiveWeightDecision::IgnoreIncrease {
            increase_grams: next_grams - current_grams,
        };
    }

    let drop_grams = current_grams - next_grams;
    let max_sane_drop_grams = max_sane_live_weight_drop(current_grams);
    if drop_grams > max_sane_drop_grams {
        return LiveWeightDecision::RejectDropOutlier {
            drop_grams,
            max_sane_drop_grams,
        };
    }

    LiveWeightDecision::AcceptDecrease {
        used_grams: drop_grams,
    }
}

fn max_sane_live_weight_drop(current_grams: i64) -> i64 {
    LIVE_WEIGHT_MIN_SANE_DROP_G.max(current_grams / LIVE_WEIGHT_MAX_SANE_DROP_RATIO_DIVISOR)
}

fn contextualize_live_weight_decision(
    decision: LiveWeightDecision,
    usage_context: Option<&LivePrintUsageContext>,
) -> LiveWeightDecision {
    let LiveWeightDecision::RejectDropOutlier { drop_grams, .. } = decision else {
        return decision;
    };
    if usage_context.is_some_and(|context| {
        context.can_accept_contextual_job_drop()
            && drop_grams <= LIVE_WEIGHT_MAX_CONTEXTUAL_JOB_DROP_G
    }) {
        return LiveWeightDecision::AcceptDecrease {
            used_grams: drop_grams,
        };
    }
    decision
}

fn live_weight_ignored_dedupe_key(
    spool_id: &str,
    usage_session_key: Option<&str>,
    tray_index: i64,
    current_grams: Option<i64>,
    remaining_grams: i64,
    increase_grams: i64,
) -> String {
    format!(
        "ams-weight-increase|spool={}|session={}|tray={}|current={}|remaining={remaining_grams}|increase={increase_grams}",
        spool_id.trim(),
        usage_session_key.unwrap_or("none").trim(),
        tray_index,
        current_grams
            .map(|value| value.to_string())
            .unwrap_or_else(|| "none".to_string()),
    )
}

#[derive(Clone, Debug)]
struct LivePrintUsageContext {
    session_key: String,
    job_name: Option<String>,
    print_type: Option<String>,
    progress_percent: Option<i64>,
    remaining_minutes: Option<i64>,
    observed_at: Option<String>,
    finished_success: Option<bool>,
    nozzle_temp_c: Option<f64>,
    nozzle_temp_fresh: bool,
    recent_print_capable_nozzle: bool,
    progress_percent_fresh: bool,
    remaining_minutes_fresh: bool,
}

impl LivePrintUsageContext {
    fn is_provisional(&self) -> bool {
        crate::backend::database_printer_usage_sessions::provisional_live_execution_key(
            &self.session_key,
        )
    }

    fn nozzle_blocks_filament_usage(&self) -> bool {
        self.finished_success != Some(true)
            && self.nozzle_temp_fresh
            && self.nozzle_temp_c.is_some_and(is_below_extrusion_temp)
    }

    fn should_track_running_usage_session(&self) -> bool {
        self.finished_success.is_none() && !self.nozzle_blocks_filament_usage()
    }

    fn can_accept_contextual_job_drop(&self) -> bool {
        self.finished_success.is_none()
            && !self.is_provisional()
            && !self.nozzle_blocks_filament_usage()
    }

    fn thermal_state_name(&self) -> Option<&'static str> {
        if self.nozzle_temp_c.is_some() && !self.nozzle_temp_fresh {
            return Some("stale");
        }
        nozzle_thermal_state_name(self.nozzle_temp_c)
    }

    fn is_near_finish_tail_signal(&self) -> bool {
        if !self.progress_percent_fresh || !self.remaining_minutes_fresh {
            return false;
        }
        self.progress_percent
            .is_some_and(|progress| progress >= LIVE_WEIGHT_NEAR_FINISH_PROGRESS_PERCENT)
            && self.remaining_minutes.is_some_and(|minutes| {
                (0..=LIVE_WEIGHT_NEAR_FINISH_MAX_REMAINING_MINUTES).contains(&minutes)
            })
    }

    fn should_use_recent_completed_session(&self) -> bool {
        self.finished_success == Some(true) || self.is_near_finish_tail_signal()
    }
}

fn live_print_usage_context(observed: &BambuLiveObservedStateRow) -> Option<LivePrintUsageContext> {
    let subtask_id = live_identity_text(observed.subtask_id.as_deref());
    let print_state = normalized_print_state(observed.gcode_state.as_deref());
    if print_state.as_deref() == Some("IDLE") {
        return None;
    }
    let failed = crate::bambu_live_observation::is_aborted_print_phase(print_state.as_deref());
    let credible_finished = matches!(print_state.as_deref(), Some("FINISH" | "FINISHED"))
        && is_credible_finished_print_state(observed);
    let finished_success = if credible_finished {
        Some(true)
    } else if failed {
        Some(false)
    } else if is_probable_completed_carried_print_state(observed) {
        Some(true)
    } else {
        None
    };
    if finished_success.is_none() && !is_live_print_running(observed) {
        return None;
    }

    let session_key = subtask_id
        .map(|subtask_id| format!("subtask:{subtask_id}"))
        .or_else(|| {
            has_anonymous_live_print_signal(observed)
                .then(|| LIVE_USAGE_PROVISIONAL_SESSION_KEY.to_string())
        })?;

    Some(LivePrintUsageContext {
        session_key,
        job_name: observed.subtask_name.clone(),
        print_type: observed.print_type.clone(),
        progress_percent: observed.progress_percent,
        remaining_minutes: observed.remaining_minutes,
        observed_at: observed.last_seen_at.clone(),
        finished_success,
        nozzle_temp_c: observed.nozzle_temp_c,
        nozzle_temp_fresh: observed.nozzle_temp_c.is_some()
            && observed_field_is_fresh(observed, "nozzle_temper_at"),
        recent_print_capable_nozzle: observed.nozzle_temp_c.is_some_and(is_print_capable_temp)
            || observed_recorded_field_is_recent(
                observed,
                "nozzle_print_capable_at",
                LIVE_USAGE_RECENT_PRINT_CAPABLE_NOZZLE_SECS,
            ),
        progress_percent_fresh: observed.progress_percent.is_some()
            && observed_field_is_fresh(observed, "progress_percent_at"),
        remaining_minutes_fresh: observed.remaining_minutes.is_some()
            && observed_field_is_fresh(observed, "remaining_minutes_at"),
    })
}

fn has_anonymous_live_print_signal(observed: &BambuLiveObservedStateRow) -> bool {
    (observed.gcode_state.is_some() && observed_field_is_fresh(observed, "gcode_state_at"))
        || (observed.progress_percent.is_some()
            && observed_field_is_fresh(observed, "progress_percent_at"))
        || (observed.remaining_minutes.is_some()
            && observed_field_is_fresh(observed, "remaining_minutes_at"))
}

/// A merged AMS or temperature packet can carry job values from a previous report.
/// Use the actual lifecycle field's clock, even when a later packet ended the batch.
fn current_job_report_at(observed: &BambuLiveObservedStateRow) -> Option<&str> {
    let at = observed.last_seen_at.as_deref()?;
    let Some(raw) = &observed.raw_payload_json else {
        return Some(at);
    };
    if let Some(batch_time) = raw.pointer("/_bfm_capture/job_report_at") {
        return batch_time.as_str();
    }
    let fields = [
        ("gcode_state_at", observed.gcode_state.is_some()),
        ("progress_percent_at", observed.progress_percent.is_some()),
        ("remaining_minutes_at", observed.remaining_minutes.is_some()),
    ];
    let recorded = raw.get("_bfm_observed_fields");
    fields
        .iter()
        .any(|(key, present)| {
            *present && recorded.and_then(|f| f.get(key)).and_then(|v| v.as_str()) == Some(at)
        })
        .then_some(at)
}

fn normalized_print_state(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_uppercase())
}

// MQTT deltas can refresh weight without repeating the RFID. The merger keeps
// that identity only while the tray remains compatible, and clears both identity
// and weight on removal/replacement. Do not refresh the identity timestamp here:
// an explicit manual clear still requires a newer RFID observation below.
fn fresh_physical_rfid_report(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    if !state.online
        || !state.mqtt_connected
        || !tray.loaded
        || state.job_details_only
        || !identity_is_recent(tray.last_identity_seen_at.as_deref(), 10)
    {
        return false;
    }
    if state.raw_payload_json.is_some() {
        return state
            .fresh_rfid_trays
            .contains(&(tray.ams_index.unwrap_or(0), tray.tray_index));
    }
    tray.last_identity_seen_at == state.last_seen_at
}

fn live_tray_has_recent_assignment_evidence(
    observed: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    if identity_is_recent(tray.last_identity_seen_at.as_deref(), 10) {
        return true;
    }
    if !observed.online
        || !observed.mqtt_connected
        || !tray.loaded
        || tray.remaining_grams.is_none()
        || !identity_is_recent(tray.last_weight_seen_at.as_deref(), 10)
    {
        return false;
    }
    let Some(identity_at) = parse_flexible_timestamp(tray.last_identity_seen_at.as_deref()) else {
        return false;
    };
    let Some(weight_at) = parse_flexible_timestamp(tray.last_weight_seen_at.as_deref()) else {
        return false;
    };
    weight_at >= identity_at
        && parse_flexible_timestamp(tray.last_empty_seen_at.as_deref())
            .is_none_or(|empty_at| empty_at < identity_at)
}

pub(crate) fn live_identity_is_blocked_by_manual_clear(
    observed_at: Option<&str>,
    cleared_at: Option<&str>,
) -> bool {
    let Some(cleared_at) = parse_flexible_timestamp(cleared_at) else {
        return false;
    };
    let Some(observed_at) = parse_flexible_timestamp(observed_at) else {
        return true;
    };
    observed_at <= cleared_at
}
