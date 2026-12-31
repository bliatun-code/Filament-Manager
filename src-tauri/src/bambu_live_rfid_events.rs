//! Physical observations for prints whose feeder had no inventory assignment.
//! No slot mutation or accounting takes place here.
use crate::backend::database_observed_rfid::positive_rfid;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow as State, BambuLiveObservedTrayRow as Tray, FilamentDatabase,
};
use crate::backend::integrated_ams;
use crate::bambu_live_observation::{
    current_tray_profile, identity_is_recent, is_live_print_running, parse_flexible_timestamp,
    physical_slot_changed_after, reading_physical_rfid,
};
use serde_json::{json, Value};

#[cfg(test)]
#[path = "bambu_live_rfid_events_tests.rs"]
mod tests;

fn position(tray: &Tray) -> (i64, i64) {
    (tray.ams_index.unwrap_or(0), tray.tray_index)
}

fn slot_id(printer: &str, tray: &Tray) -> Option<String> {
    let (unit, index) = position(tray);
    integrated_ams::packed_slot(unit, index)?;
    (unit <= 255).then(|| format!("{printer}_ams_{}_slot_{}", unit + 1, index + 1))
}

fn aliases(tray: &Tray) -> [Option<&str>; 2] {
    [tray.tray_uuid.as_deref(), tray.observed_rfid_tag.as_deref()].map(positive_rfid)
}

fn same_tag(a: &Tray, b: &Tray) -> bool {
    aliases(a)
        .into_iter()
        .zip(aliases(b))
        .all(|pair| match pair {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            (None, None) => true,
            _ => false,
        })
}

fn ambiguous(state: &State, tray: &Tray) -> bool {
    tray.match_status.as_deref() == Some("ambiguous")
        || matches!(aliases(tray), [Some(a), Some(b)] if a.eq_ignore_ascii_case(b))
        || wire_rows(state, tray).nth(1).is_some()
        || state.trays.iter().any(|other| {
            !std::ptr::eq(other, tray)
                && (position(other) == position(tray)
                    || (other.loaded
                        && tray
                            .physical_rfids()
                            .any(|id| other.matching_rfid(Some(id)).is_some())))
        })
}

// Match merge_ams_trays coordinates, but reject duplicate reports of one
// position even when the last row happens to agree with the previous tag.
fn wire_rows<'a>(state: &'a State, tray: &Tray) -> impl Iterator<Item = &'a Value> {
    let id = |v: &Value| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok());
    let (unit, index) = position(tray);
    state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/ams/ams")?.as_array())
        .into_iter()
        .flatten()
        .enumerate()
        .filter(move |(i, row)| row.get("id").map_or(Some(*i as i64), id) == Some(unit))
        .filter_map(|(_, row)| row.get("tray")?.as_array())
        .flatten()
        .filter(move |row| id(&row["id"]) == Some(index))
}

// A single fresh alias may have refreshed last_identity_seen_at while the
// other alias was carried. Require both together in one physical tray row.
fn wire_pair<'a>(state: &State, tray: &'a Tray) -> Option<(&'a str, &'a str)> {
    let [Some(uuid), Some(uid)] = aliases(tray) else {
        return None;
    };
    let row = wire_rows(state, tray).next()?;
    (positive_rfid(row["tray_uuid"].as_str()) == Some(uuid)
        && positive_rfid(row["tag_uid"].as_str()) == Some(uid))
    .then_some((uuid, uid))
    .filter(|_| {
        [uuid, uid]
            .iter()
            .all(|id| id.len() <= 128 && !id.chars().any(char::is_control))
    })
}

pub(super) fn record(
    db: &FilamentDatabase,
    printer: &str,
    previous: Option<&State>,
    next: &State,
) -> Result<(), InventoryError> {
    if !next.online
        || !next.mqtt_connected
        || next
            .raw_payload_json
            .as_ref()
            .is_some_and(|raw| raw.pointer("/_bfm_capture/file_only") == Some(&Value::Bool(true)))
    {
        return Ok(());
    }
    let Some(at) = next.last_seen_at.as_deref() else {
        return Ok(());
    };
    let Some(now) = parse_flexible_timestamp(Some(at)) else {
        return Ok(());
    };
    let ended = previous.is_some_and(is_live_print_running) && !is_live_print_running(next);
    let reconnect = previous.is_some_and(|old| old.online && old.mqtt_connected)
        && next
            .raw_payload_json
            .as_ref()
            .and_then(|raw| raw.pointer("/_bfm_capture/first_subscription_snapshot"))
            .and_then(Value::as_bool)
            == Some(true);
    let mut events = Vec::new();
    let invalidate = |events: &mut Vec<_>, slot: &str, when: &str, reason: &str| {
        events.push((
            "LIVE_TRAY_RFID_INVALIDATED",
            json!({"slot_id":slot,"observed_at":when,"reason":reason}),
        ));
    };
    // A restart can lack an OFFLINE event. Even a temperature-only first
    // report breaks continuity with the previous subscription.
    if let Some(old) = previous.filter(|_| reconnect) {
        for tray in old
            .trays
            .iter()
            .filter(|t| t.loaded && t.physical_rfids().next().is_some())
        {
            if let Some(slot) = slot_id(printer, tray) {
                invalidate(&mut events, &slot, at, "resubscribed");
            }
        }
    }
    for tray in next.trays.iter().filter(|_| !next.job_details_only) {
        let old =
            previous.and_then(|state| state.trays.iter().find(|t| position(t) == position(tray)));
        let tagged = old.is_some_and(|t| t.loaded && t.physical_rfids().next().is_some());
        if reconnect && tagged {
            continue;
        }
        if !tray.loaded || tray.physical_rfids().next().is_none() {
            if tagged && let Some(slot) = slot_id(printer, tray) {
                if !tray.loaded
                    && let Some(empty) = tray.last_empty_seen_at.as_deref()
                {
                    invalidate(&mut events, &slot, empty, "empty");
                } else if let Some((seen, true)) = current_tray_profile(next, tray) {
                    invalidate(&mut events, &slot, seen, "untagged");
                } else {
                    invalidate(&mut events, &slot, at, "identity_lost");
                }
            }
            continue;
        }
        let changed = tagged && old.is_some_and(|t| !same_tag(t, tray));
        let fresh = next.fresh_rfid_trays.contains(&position(tray))
            && tray.last_identity_seen_at.as_deref() == Some(at);
        if next.fresh_rfid_trays.is_empty()
            && !changed
            && tray.match_status.as_deref() != Some("ambiguous")
        {
            continue;
        }
        let Some(slot) = slot_id(printer, tray) else {
            continue;
        };
        if ambiguous(next, tray) {
            if !previous
                .zip(old)
                .is_some_and(|(state, t)| ambiguous(state, t))
            {
                invalidate(&mut events, &slot, at, "ambiguous");
            }
            continue;
        }
        let newer = old
            .and_then(|t| parse_flexible_timestamp(t.last_identity_seen_at.as_deref()))
            .is_none_or(|old| now > old);
        if fresh
            && newer
            && !ended
            && tray.matched_inventory_mode.as_deref() != Some("exact_rfid")
            && identity_is_recent(Some(at), 3)
            && !reading_physical_rfid(next, tray)
            && !physical_slot_changed_after(next, tray, at)
            && tray.last_empty_seen_at.as_deref().is_none_or(|empty| {
                parse_flexible_timestamp(Some(empty)).is_some_and(|when| when < now)
            })
            && let Some((uuid, uid)) = wire_pair(next, tray)
        {
            // A different complete pair itself contradicts the old pair.
            if changed || db.tray_rfid_observation_due(printer, &slot, now.unix_timestamp())? {
                events.push(("LIVE_TRAY_RFID_OBSERVED", json!({
                    "slot_id":slot, "observed_at":at, "observed_tray_uuid":uuid, "observed_tag_uid":uid
                })));
            }
        } else if changed {
            invalidate(&mut events, &slot, at, "changed");
        }
    }
    if events.is_empty() {
        return Ok(());
    }
    db.with_write_transaction(|db| {
        for (kind, body) in events {
            db.insert_printer_live_event(printer, kind, &body)?;
        }
        Ok(())
    })
}
