//! The current physical preset can identify a retained spool after a restart, without opening a job.
use super::{identity_is_recent, normalized_print_state};
use crate::backend::database_printer_filament_profiles::ArchivedFilamentProfile;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase, PrinterOverviewRow,
};
use crate::backend::printer_slot_live_mapping::bambu_live_slot_matches_tray;
use crate::bambu_live_matching::{configured_roll_conflicts, live_tray_identity_text};
use crate::bambu_live_observation::{is_live_print_running, physical_tray_metadata_seen_at};
use std::collections::BTreeMap;

fn reported_named_profile(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    let Some(name) = tray
        .filament_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    else {
        return false;
    };
    let Some(units) = state
        .raw_payload_json
        .as_ref()
        .and_then(|raw| raw.pointer("/ams/ams"))
        .and_then(|v| v.as_array())
    else {
        return false;
    };
    let number = |v: &serde_json::Value| v.as_i64().or_else(|| v.as_str()?.parse().ok());
    units
        .iter()
        .find(|u| u.get("id").and_then(number) == tray.ams_index)
        .and_then(|u| u.get("tray")?.as_array())
        .into_iter()
        .flatten()
        .any(|t| {
            t.get("id").and_then(number) == Some(tray.tray_index)
                && t.get("tray_sub_brands").and_then(|v| v.as_str()) == Some(name)
        })
}

#[derive(Default)]
pub(crate) struct IdleProfiles {
    pub(crate) confirmed: BTreeMap<String, String>,
    injected: Vec<usize>,
}

impl IdleProfiles {
    pub(crate) fn clear_transient_hints(self, state: &mut BambuLiveObservedStateRow) {
        for index in self.injected {
            state.trays[index].file_filament = None;
        }
    }
}

pub(super) fn idle_profile_observation(state: &BambuLiveObservedStateRow) -> bool {
    let idle = match normalized_print_state(state.gcode_state.as_deref()).as_deref() {
        Some("IDLE" | "FINISH" | "FINISHED") => true,
        None => {
            state.active_ams_index.is_none() && matches!(state.active_tray_index, None | Some(255))
        }
        phase => crate::bambu_live_observation::is_aborted_print_phase(phase),
    };
    idle && state.online
        && state.mqtt_connected
        && !state.job_details_only
        && !is_live_print_running(state)
}

pub(crate) fn restore_idle_profiles(
    db: &FilamentDatabase,
    overview: &PrinterOverviewRow,
    state: &mut BambuLiveObservedStateRow,
) -> Result<IdleProfiles, InventoryError> {
    let mut profiles = IdleProfiles::default();
    if !idle_profile_observation(state) {
        return Ok(profiles);
    }
    for i in 0..state.trays.len() {
        let tray = &state.trays[i];
        let (Some(_), Some(preset), Some(material), Some(color)) = (
            tray.ams_index,
            tray.tray_info_idx.as_deref(),
            tray.filament_type.as_deref(),
            tray.color_hex.as_deref(),
        ) else {
            continue;
        };
        if !tray.loaded || live_tray_identity_text(tray).is_some() || preset.trim().is_empty() {
            continue;
        }
        let Some(at) = physical_tray_metadata_seen_at(state, tray)
            .filter(|at| identity_is_recent(Some(at), 3))
        else {
            continue;
        };
        let Some(slot) = overview.slots.iter().find(|s| {
            bambu_live_slot_matches_tray(&s.ams_id, s.slot_index, tray.ams_index, tray.tray_index)
        }) else {
            continue;
        };
        if !configured_roll_conflicts(tray, slot) {
            continue;
        }
        let named = reported_named_profile(state, tray);
        match db.archived_bambu_filament_profile(
            &overview.printer.id,
            preset,
            material,
            color,
            at,
        )? {
            ArchivedFilamentProfile::Unique(profile, when) => {
                // An explicitly reported different product can reuse a preset and color.
                let product = |s: &str| {
                    s.split('@')
                        .next()
                        .unwrap_or(s)
                        .chars()
                        .filter(|c| c.is_alphanumeric())
                        .flat_map(char::to_lowercase)
                        .collect::<String>()
                };
                let changed_name = named
                    && tray
                        .filament_name
                        .as_deref()
                        .zip(profile.profile.as_deref())
                        .is_some_and(|(reported, archived)| {
                            product(reported) != product(archived)
                                && product(reported) != product(material)
                        });
                if !changed_name
                    && tray
                        .file_filament
                        .as_ref()
                        .is_none_or(|prior| prior == &profile)
                {
                    profiles.confirmed.insert(slot.slot_id.clone(), when);
                    if tray.file_filament.is_none() {
                        profiles.injected.push(i);
                    }
                    state.trays[i].file_filament = Some(profile);
                }
            }
            ArchivedFilamentProfile::Missing if tray.file_filament.is_none() && named => {
                // Without a plate profile the ranker requires exact catalog color, vendor, product
                // series and an eligible winner. A generic firmware material cannot qualify.
                profiles
                    .confirmed
                    .insert(slot.slot_id.clone(), at.to_owned());
            }
            _ => {}
        }
    }
    Ok(profiles)
}
