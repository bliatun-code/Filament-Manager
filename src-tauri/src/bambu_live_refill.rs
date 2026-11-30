use crate::backend::database_bambu_live_feeders::BambuLiveSlotFeeder;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase, PrinterAmsSlotRow,
    PrinterOverviewRow,
};
use crate::backend::printer_slot_live_mapping::{
    bambu_live_active_tray_matches_slot, bambu_live_slot_matches_tray,
    decode_bambu_tray_coordinate, parse_internal_ams_unit_index,
};
use crate::bambu_live_matching::live_tray_identity_text;
use crate::bambu_live_observation::{
    confirmed_tray_absence_at, first_unloaded_at, observed_auto_refill_at,
    observed_feeder_handover, observed_internal_feeder, observed_recorded_field_is_recent,
    parse_flexible_timestamp, refill_job_key, refill_print_is_running,
};
use time::{Duration, OffsetDateTime};

// MQTT can report the change of feeder and the empty filament path in separate polls.
const HANDOVER_SECONDS: i64 = 180;

pub(crate) struct LiveRefill {
    feeders: Vec<BambuLiveSlotFeeder>,
    active: Option<BambuLiveSlotFeeder>,
    pending_empty: Option<String>,
    handover: Option<(BambuLiveSlotFeeder, String)>,
}

impl LiveRefill {
    pub(crate) fn observe(
        db: &FilamentDatabase,
        overview: &PrinterOverviewRow,
        state: &BambuLiveObservedStateRow,
    ) -> Result<Self, InventoryError> {
        let printer_id = &overview.printer.id;
        let mut feeders = db.list_bambu_live_slot_feeders(printer_id)?;
        let print_state = state
            .gcode_state
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_ascii_uppercase();
        if matches!(
            print_state.as_str(),
            "IDLE"
                | "FINISH"
                | "FINISHED"
                | "FAILED"
                | "STOP"
                | "STOPPED"
                | "CANCELLED"
                | "PREPARE"
                | "PREPARING"
                | "SLICING"
        ) && state.online
            && state.mqtt_connected
            && recent_field(state, "gcode_state_at").is_some()
            && feeders.iter().any(|f| f.held_at.is_none())
        {
            db.forget_unheld_bambu_live_slot_feeders(printer_id)?;
            feeders.retain(|f| f.held_at.is_some());
        }
        let mut result = Self {
            feeders,
            active: None,
            pending_empty: None,
            handover: None,
        };
        if !state.online || !state.mqtt_connected || !refill_print_is_running(state, None) {
            return Ok(result);
        }
        let Some(observed_at) = state.last_seen_at.as_deref() else {
            return Ok(result);
        };
        let Some(now) = parse_flexible_timestamp(Some(observed_at)) else {
            return Ok(result);
        };
        let Some(job) = refill_job_key(state, None) else {
            return Ok(result);
        };
        result.active = exact_active_feeder(overview, state, &job, &result.feeders);
        result.confirm_hms_refills(db, overview, state, &job, now)?;
        if [
            "gcode_state_at",
            "progress_percent_at",
            "remaining_minutes_at",
        ]
        .iter()
        .any(|field| observed_recorded_field_is_recent(state, field, HANDOVER_SECONDS))
        {
            result.check_handover(db, overview, state, &job, now, observed_at)?;
        }
        Ok(result)
    }

    fn confirm_hms_refills(
        &mut self,
        db: &FilamentDatabase,
        overview: &PrinterOverviewRow,
        state: &BambuLiveObservedStateRow,
        job: &str,
        now: OffsetDateTime,
    ) -> Result<(), InventoryError> {
        let printer = &overview.printer.id;
        for slot in overview.slots.iter().filter(|slot| slot.spool_id.is_some()) {
            let Some(unit) = parse_internal_ams_unit_index(&slot.ams_id) else {
                continue;
            };
            if !(1..=8).contains(&unit) || !(1..=4).contains(&slot.slot_index) {
                continue;
            }
            let raw_slot = (unit - 1) * 4 + slot.slot_index - 1;
            let Some(event) = observed_auto_refill_at(state, raw_slot) else {
                continue;
            };
            let Some(event_at) = parse_flexible_timestamp(Some(event)) else {
                continue;
            };
            if !within_window(event_at, now) || self.held(slot).is_some() {
                continue;
            }
            let known = self
                .feeders
                .iter()
                .find(|f| f.slot_id == slot.slot_id && f.job_key == job);
            let source = if let Some(known) = known {
                if !parse_flexible_timestamp(Some(&known.last_fed_at))
                    .is_some_and(|at| at <= event_at)
                {
                    continue;
                }
                known.clone()
            } else {
                // A slot-specific HMS can prove which spool fed to runout even when
                // tray_now was omitted. Require its prior exact RFID and saved assignment.
                let Some(known) = prior_hms_source(db, printer, slot, job, event)? else {
                    continue;
                };
                db.record_bambu_live_slot_feeder(printer, &known)?;
                known
            };
            // HMS names the source only. Attach a destination only if its actual
            // tray_now transition and its saved slot assignment also agree.
            let destination = self.active.as_ref().filter(|target| {
                observed_feeder_handover(state).is_some_and(|(from, to, at)| {
                    from == raw_slot
                        && parse_flexible_timestamp(Some(at))
                            .is_some_and(|at| within_window(at, now))
                        && slot_by_coordinate(overview, to).is_some_and(|s| {
                            s.slot_id == target.slot_id
                                && s.spool_id.as_deref() == Some(&target.spool_id)
                        })
                })
            });
            if db.hold_bambu_live_slot_feeder_for_hms(printer, &source, destination, event)? {
                self.feeders.retain(|f| f.slot_id != slot.slot_id);
                self.feeders.push(BambuLiveSlotFeeder {
                    held_at: Some(event.to_owned()),
                    ..source
                });
            }
        }
        Ok(())
    }

    fn check_handover(
        &mut self,
        db: &FilamentDatabase,
        overview: &PrinterOverviewRow,
        state: &BambuLiveObservedStateRow,
        job: &str,
        now: OffsetDateTime,
        observed_at: &str,
    ) -> Result<(), InventoryError> {
        // The AMS may run on A2 for hours without repeating tray_now. Bound
        // the time between A2 disappearing and A3 taking over, not the print length.
        let transition = observed_feeder_handover(state);
        let source = if let Some(destination) = self.active.as_ref() {
            let Some((from, to, changed_at)) = transition else {
                return Ok(());
            };
            let Some(changed_at) = parse_flexible_timestamp(Some(changed_at)) else {
                return Ok(());
            };
            if !within_window(changed_at, now) {
                return Ok(());
            }
            let Some(target) = slot_by_coordinate(overview, to) else {
                return Ok(());
            };
            if target.slot_id != destination.slot_id {
                return Ok(());
            }
            let Some(slot) = slot_by_coordinate(overview, from) else {
                return Ok(());
            };
            self.feeders
                .iter()
                .find(|f| f.slot_id == slot.slot_id && f.job_key == job)
                .filter(|f| {
                    parse_flexible_timestamp(Some(&f.last_fed_at))
                        .is_some_and(|at| at <= changed_at)
                })
        } else {
            // Empty can arrive first, including an intermediate tray_now of 255.
            self.feeders
                .iter()
                .filter(|f| f.job_key == job)
                .max_by_key(|f| parse_flexible_timestamp(Some(&f.last_fed_at)))
        };
        let Some(source) = source.filter(|f| f.held_at.is_none()) else {
            return Ok(());
        };
        let Some(source_slot) = overview.slots.iter().find(|s| {
            s.slot_id == source.slot_id && s.spool_id.as_deref() == Some(&source.spool_id)
        }) else {
            return Ok(());
        };
        let Some(tray) = matching_tray(state, source_slot) else {
            return Ok(());
        };
        if tray.loaded || tray.tray_uuid.is_some() || tray.observed_rfid_tag.is_some() {
            return Ok(());
        }
        let Some(fed_at) = parse_flexible_timestamp(Some(&source.last_fed_at)) else {
            return Ok(());
        };
        let absent_at = parse_flexible_timestamp(confirmed_tray_absence_at(state, tray));
        // ID-only deltas cannot confirm a runout. They may precede the explicit mask.
        let unloaded_at = parse_flexible_timestamp(first_unloaded_at(state, tray));
        if !unloaded_at.is_some_and(|at| at >= fed_at && within_window(at, now)) {
            return Ok(());
        }
        if let Some(destination) = self.active.as_ref() {
            let same_filament = db
                .get_spool_by_id(&source.spool_id)?
                .zip(db.get_spool_by_id(&destination.spool_id)?)
                .is_some_and(|(a, b)| a.id != b.id && a.master_id == b.master_id);
            if !same_filament {
                return Ok(());
            }
            if absent_at.is_some_and(|at| at >= fed_at && within_window(at, now)) {
                self.handover = Some((source.clone(), observed_at.to_owned()));
            }
        }
        self.pending_empty = Some(source.slot_id.clone());
        Ok(())
    }

    pub(crate) fn defers_empty(&self, slot: &PrinterAmsSlotRow) -> bool {
        self.pending_empty.as_deref() == Some(&slot.slot_id)
    }

    pub(crate) fn held(&self, slot: &PrinterAmsSlotRow) -> Option<&BambuLiveSlotFeeder> {
        self.feeders.iter().find(|f| {
            f.held_at.is_some()
                && f.slot_id == slot.slot_id
                && slot.spool_id.as_deref() == Some(&f.spool_id)
        })
    }

    pub(crate) fn record_active(
        self,
        db: &FilamentDatabase,
        printer: &str,
    ) -> Result<(), InventoryError> {
        // An exact RFID may have established the first assignment during this poll.
        // The database checks that this is still the slot's occupant.
        if let Some(active) = self.active {
            if let Some((source, observed_at)) = self.handover {
                db.hold_bambu_live_slot_feeder(printer, &source, &active, &observed_at)?;
            }
            if !self.feeders.iter().any(|f| f == &active) {
                db.record_bambu_live_slot_feeder(printer, &active)?;
            }
        }
        Ok(())
    }
}

fn prior_hms_source(
    db: &FilamentDatabase,
    printer: &str,
    slot: &PrinterAmsSlotRow,
    job: &str,
    event: &str,
) -> Result<Option<BambuLiveSlotFeeder>, InventoryError> {
    let previous = db
        .list_bambu_live_integrations()?
        .into_iter()
        .find(|e| e.printer_id == printer)
        .and_then(|e| e.config.observed_state);
    let Some(tray) = previous
        .as_ref()
        .filter(|state| {
            state.mqtt_connected
                && state.online
                && refill_job_key(state, None).as_deref() == Some(job)
        })
        .and_then(|state| matching_tray(state, slot))
    else {
        return Ok(None);
    };
    let Some(spool) = slot.spool_id.as_deref() else {
        return Ok(None);
    };
    let same_saved_tag = live_tray_identity_text(tray)
        .zip(slot.spool_rfid_tag.as_deref())
        .is_some_and(|(seen, saved)| seen.eq_ignore_ascii_case(saved.trim()));
    let read_at = parse_flexible_timestamp(tray.last_identity_seen_at.as_deref());
    let event_at = parse_flexible_timestamp(Some(event));
    let cleared_at = parse_flexible_timestamp(slot.live_cache_cleared_at.as_deref());
    if !tray.loaded
        || !same_saved_tag
        || tray.matched_inventory_mode.as_deref() != Some("exact_rfid")
        || tray.matched_inventory_spool_id.as_deref() != Some(spool)
        || !read_at.zip(event_at).is_some_and(|(read, event)| {
            read <= event && cleared_at.is_none_or(|clear| read > clear)
        })
    {
        return Ok(None);
    }
    Ok(Some(BambuLiveSlotFeeder {
        slot_id: slot.slot_id.clone(),
        spool_id: spool.to_owned(),
        job_key: job.to_owned(),
        last_fed_at: event.to_owned(),
        tray_uuid: tray.tray_uuid.clone(),
        tag_uid: tray.observed_rfid_tag.clone(),
        held_at: None,
    }))
}

fn within_window(earlier: OffsetDateTime, later: OffsetDateTime) -> bool {
    (Duration::ZERO..=Duration::seconds(HANDOVER_SECONDS)).contains(&(later - earlier))
}

fn recent_field<'a>(state: &'a BambuLiveObservedStateRow, field: &str) -> Option<&'a str> {
    let raw = state
        .raw_payload_json
        .as_ref()?
        .get("_bfm_observed_fields")?
        .get(field)?
        .as_str()?;
    observed_recorded_field_is_recent(state, field, HANDOVER_SECONDS).then_some(raw)
}

fn slot_by_coordinate(overview: &PrinterOverviewRow, raw_index: i64) -> Option<&PrinterAmsSlotRow> {
    let (ams, tray) = decode_bambu_tray_coordinate(raw_index);
    overview
        .slots
        .iter()
        .find(|slot| bambu_live_active_tray_matches_slot(&slot.ams_id, slot.slot_index, ams, tray))
}

fn matching_tray<'a>(
    state: &'a BambuLiveObservedStateRow,
    slot: &PrinterAmsSlotRow,
) -> Option<&'a BambuLiveObservedTrayRow> {
    state.trays.iter().find(|tray| {
        bambu_live_slot_matches_tray(
            &slot.ams_id,
            slot.slot_index,
            tray.ams_index,
            tray.tray_index,
        )
    })
}

fn exact_active_feeder(
    overview: &PrinterOverviewRow,
    state: &BambuLiveObservedStateRow,
    job: &str,
    feeders: &[BambuLiveSlotFeeder],
) -> Option<BambuLiveSlotFeeder> {
    let active_at = recent_field(state, "active_tray_index_at")?;
    let at = parse_flexible_timestamp(Some(active_at))?;
    let slot = slot_by_coordinate(overview, observed_internal_feeder(state)?)?;
    let tray = matching_tray(state, slot)?;
    if !tray.loaded || tray.matched_inventory_mode.as_deref() != Some("exact_rfid") {
        return None;
    }
    let spool = tray.matched_inventory_spool_id.as_deref()?;
    if feeders
        .iter()
        .any(|f| f.held_at.is_some() && f.spool_id == spool)
    {
        return None;
    }
    let already_observed = feeders.iter().any(|f| {
        f.slot_id == slot.slot_id
            && f.spool_id == spool
            && f.job_key == job
            && f.last_fed_at == active_at
            && f.held_at.is_none()
    });
    let identity_at = parse_flexible_timestamp(tray.last_identity_seen_at.as_deref())?;
    // RFID can be repeated after tray_now in the same MQTT burst. A slot that
    // already held this exact roll can corroborate that reading across the gap.
    let continuously_assigned = slot.spool_id.as_deref() == Some(spool)
        && parse_flexible_timestamp(tray.last_empty_seen_at.as_deref())
            .is_none_or(|empty| empty < at);
    if (identity_at > at && !already_observed && !continuously_assigned)
        || parse_flexible_timestamp(slot.live_cache_cleared_at.as_deref())
            .is_some_and(|cleared| identity_at <= cleared)
    {
        return None;
    }
    Some(BambuLiveSlotFeeder {
        slot_id: slot.slot_id.clone(),
        spool_id: tray.matched_inventory_spool_id.clone()?,
        job_key: job.to_owned(),
        last_fed_at: active_at.to_owned(),
        tray_uuid: tray.tray_uuid.clone(),
        tag_uid: tray.observed_rfid_tag.clone(),
        held_at: None,
    })
}

pub(crate) fn is_new_refill_slot_rfid(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
    held: &BambuLiveSlotFeeder,
) -> bool {
    if !state.online || !state.mqtt_connected || !tray.loaded {
        return false;
    }
    let Some(at) = parse_flexible_timestamp(tray.last_identity_seen_at.as_deref()) else {
        return false;
    };
    if !parse_flexible_timestamp(state.last_seen_at.as_deref())
        .is_some_and(|now| within_window(at, now))
    {
        return false;
    }
    if !parse_flexible_timestamp(held.held_at.as_deref()).is_some_and(|since| at > since) {
        return false;
    }
    let mut differs = false;
    for (prior, current) in [
        (&held.tray_uuid, &tray.tray_uuid),
        (&held.tag_uid, &tray.observed_rfid_tag),
    ] {
        if let (Some(prior), Some(current)) = (prior, current) {
            if current.eq_ignore_ascii_case(prior) {
                return false;
            }
            differs = true;
        }
    }
    differs
        || (tray.matched_inventory_mode.as_deref() == Some("exact_rfid")
            && tray
                .matched_inventory_spool_id
                .as_deref()
                .is_some_and(|id| id != held.spool_id))
}
