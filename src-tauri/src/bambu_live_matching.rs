use crate::backend::database_printer_filament_profiles::ArchivedFilamentProfile;
use crate::backend::database_printer_models::BambuLiveFileFilament;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, BambuLiveObservedTrayRow, FilamentDatabase, PrinterOverviewRow,
    SpoolWithMasterRow,
};
use crate::backend::inventory_domain::SpoolStatus;
use crate::backend::printer_slot_live_mapping::bambu_live_slot_matches_tray;
use crate::bambu_studio_filament_profiles::{
    custom_id, local_lookup, Lookup, SharedProfiles, StudioFilamentProfile,
};

#[path = "bambu_live_matching_rank.rs"]
mod ranked;
#[cfg(test)]
#[path = "bambu_live_matching_studio_tests.rs"]
mod studio_tests;
pub(crate) use ranked::studio_slot_change;
pub(crate) use ranked::{configured_roll_conflicts, inventory_facts, InventoryFacts};

const MAX_SUGGESTIONS: usize = 5;

pub(crate) enum StudioEvidence {
    Profile(StudioFilamentProfile),
    OnlyCandidate(String),
}
pub(crate) struct StudioMatch {
    pub(crate) evidence: StudioEvidence,
    pub(crate) changes_slot: bool,
    source_revisions: Option<std::sync::Arc<[String]>>,
}
pub(crate) type StudioProfiles = std::collections::BTreeMap<(Option<i64>, i64), StudioMatch>;

pub(crate) fn ranked_metadata_winner(
    tray: &BambuLiveObservedTrayRow,
    rows: &[SpoolWithMasterRow],
    facts: &InventoryFacts,
) -> Option<String> {
    ranked::rank(tray, rows, facts, None, None, tray.file_filament.as_ref()).winner
}

pub(crate) fn match_observed_trays(
    db: &FilamentDatabase,
    overview: &PrinterOverviewRow,
    state: &mut BambuLiveObservedStateRow,
) -> Result<StudioProfiles, InventoryError> {
    match_with_studio_profiles(db, overview, state, local_lookup)
}

pub(crate) fn match_with_studio_profiles<R: Into<Lookup>>(
    db: &FilamentDatabase,
    overview: &PrinterOverviewRow,
    state: &mut BambuLiveObservedStateRow,
    resolve: impl Fn(&str) -> R,
) -> Result<StudioProfiles, InventoryError> {
    let mut inventory = None;
    let shared = std::cell::OnceCell::new();
    let mut studio_profiles = StudioProfiles::new();
    for i in 0..state.trays.len() {
        if crate::bambu_live_observation::has_blank_profile(state, &state.trays[i]) {
            let tray = &mut state.trays[i];
            reset_tray_inventory_match(tray);
            tray.match_status = Some("profile_cleared".into());
            tray.match_note = None;
            continue;
        }
        let confirmed =
            crate::bambu_live_observation::recent_untagged_preset(state, &state.trays[i]);
        // Different slicer and AMS preset IDs can still refer to the same explicitly mapped feeder.
        let mapped_file = if state.trays[i].file_filament.is_none() {
            crate::bambu_live::plate_lookup::active_plate_filament_for_studio(
                state,
                &state.trays[i],
            )
        } else {
            None
        };
        let tray = &mut state.trays[i];
        reset_tray_inventory_match(tray);
        if live_tray_identity_text(tray).is_some() {
            let exact_matches = db.spools_for_tray_rfids(tray)?;
            if apply_exact_rfid_match_status(tray, &exact_matches) {
                if let Some(spool) = tray.matched_inventory_spool_id.as_deref()
                    && let Some(slot) = overview.slots.iter().find(|s| {
                        bambu_live_slot_matches_tray(
                            &s.ams_id,
                            s.slot_index,
                            tray.ams_index,
                            tray.tray_index,
                        )
                    })
                    && !db.observed_rfid_available_at(spool, &slot.slot_id)?
                {
                    reset_tray_inventory_match(tray);
                    tray.match_status = Some("no_clear_match".into());
                    tray.match_note =
                        Some("The registered RFID is assigned elsewhere or on loan.".into());
                }
                continue;
            }
        }
        let (rows, facts) = match &inventory {
            Some(inventory) => inventory,
            None => inventory.insert((db.list_all_spools_with_master()?, inventory_facts(db)?)),
        };
        let physical_at = crate::bambu_live_observation::tray_metadata_clock(
            state.raw_payload_json.as_ref(),
            tray,
        )
        .or(tray.last_metadata_seen_at.as_deref());
        let mut source_revisions = None;
        let mut unknown_custom = false;
        let profile = studio_suggestion_profile(
            db,
            &overview.printer.id,
            tray,
            rows,
            physical_at,
            tray.file_filament.as_ref().or(mapped_file.as_ref()),
            |id| {
                let local = resolve(id).into();
                if !custom_id(id) {
                    return local.known();
                }
                let sources = shared
                    .get_or_init(|| {
                        db.studio_profile_sources()
                            .map(|s| SharedProfiles::merge(&s))
                    })
                    .as_ref()
                    .ok()?;
                source_revisions = Some(sources.revisions.clone());
                let combined = sources.combine(id, local);
                unknown_custom = combined == Lookup::Missing;
                combined.known()
            },
        );
        let only = if unknown_custom && confirmed && mapped_file.is_none() {
            ranked::only_candidate(db, overview, tray, rows, facts, physical_at)
        } else {
            None
        };
        let changes_slot = apply_tray_match_status_after_exact(
            tray,
            overview,
            rows,
            facts,
            profile.as_ref(),
            mapped_file.as_ref(),
            confirmed,
        );
        let evidence = profile
            .map(StudioEvidence::Profile)
            .or_else(|| only.map(StudioEvidence::OnlyCandidate));
        if let Some(evidence) = evidence {
            studio_profiles.insert(
                (tray.ams_index, tray.tray_index),
                StudioMatch {
                    changes_slot: changes_slot
                        || matches!(evidence, StudioEvidence::OnlyCandidate(_)),
                    evidence,
                    source_revisions,
                },
            );
        }
    }
    // One available roll cannot establish which of two untagged trays contains it.
    for (key, suggestion) in &mut studio_profiles {
        if let StudioEvidence::OnlyCandidate(id) = &suggestion.evidence {
            suggestion.changes_slot = !state.trays.iter().any(|other| {
                other.loaded
                    && (other.ams_index, other.tray_index) != *key
                    && (other.candidate_spool_ids.contains(id)
                        || other.matched_inventory_spool_id.as_ref() == Some(id))
            });
        }
    }
    // Apply the display limit only after comparing all physical candidates.
    // Another tray can have closer colours that are ineligible for inference.
    for tray in &mut state.trays {
        tray.candidate_spool_ids.truncate(MAX_SUGGESTIONS);
    }
    // One physical roll cannot occupy two loaded slots. A conflicting report must not
    // move stock or attribute a plate to either tray until the printer resolves it.
    let mut reported = std::collections::HashMap::new();
    for tray in state.trays.iter().filter(|t| t.loaded) {
        let tags: std::collections::HashSet<_> =
            tray.physical_rfids().map(str::to_ascii_lowercase).collect();
        for tag in tags {
            *reported.entry(tag).or_insert(0) += 1;
        }
    }
    for tray in state.trays.iter_mut().filter(|t| t.loaded) {
        if tray
            .physical_rfids()
            .any(|id| reported[&id.to_ascii_lowercase()] > 1)
        {
            reset_tray_inventory_match(tray);
            tray.match_status = Some("ambiguous".into());
            tray.match_note = Some("Multiple loaded trays report the same physical RFID.".into());
        }
    }
    Ok(studio_profiles)
}

fn studio_suggestion_profile(
    db: &FilamentDatabase,
    printer: &str,
    tray: &BambuLiveObservedTrayRow,
    inventory: &[SpoolWithMasterRow],
    physical_at: Option<&str>,
    file: Option<&BambuLiveFileFilament>,
    resolve: impl FnOnce(&str) -> Option<StudioFilamentProfile>,
) -> Option<StudioFilamentProfile> {
    if !tray.loaded || live_tray_identity_text(tray).is_some() {
        return None;
    }
    let (Some(preset), Some(material), Some(swatch), Some(at)) = (
        live_identity_text(tray.tray_info_idx.as_deref()),
        live_identity_text(tray.filament_type.as_deref()),
        live_identity_text(tray.color_hex.as_deref()),
        physical_at,
    ) else {
        return None;
    };
    if file.is_some_and(|f| ranked::named_file_product(f, inventory)) {
        return None;
    }
    let named = live_identity_text(tray.filament_name.as_deref()).filter(|name| {
        !name.eq_ignore_ascii_case(material)
            && !name.eq_ignore_ascii_case("generic")
            && !name.eq_ignore_ascii_case(&format!("generic {material}"))
    });
    // A different or more specific product reported by the printer takes precedence.
    // A corroborating name and preset can identify the configured product series.
    let profile = resolve(preset).filter(|p| {
        ranked::studio_matches_tray(p, preset, material)
            && named.is_none_or(|name| ranked::corroborates_reported_name(name, p))
            && file.is_none_or(|f| {
                ranked::file_scope_allows_studio(f, p)
                    && ranked::file_matches_tray(f, material, swatch, Some(p))
            })
    })?;
    match db
        .archived_bambu_filament_profile_where(printer, preset, material, swatch, at, |archived| {
            !ranked::file_allows_studio_profile(archived, &profile, inventory)
        })
        .ok()?
    {
        ArchivedFilamentProfile::Ambiguous => None,
        ArchivedFilamentProfile::Unique(archived, _)
            if !ranked::studio_agrees_with_archive(&profile, &archived) =>
        {
            None
        }
        _ => Some(profile),
    }
}

pub(crate) fn count_review_trays(trays: &[BambuLiveObservedTrayRow]) -> usize {
    trays
        .iter()
        .filter(|tray| {
            !matches!(
                tray.match_status.as_deref(),
                None | Some("clear_match" | "unknown_from_printer" | "profile_cleared")
            )
        })
        .count()
}

#[cfg(test)]
pub(crate) fn apply_tray_match_status(
    tray: &mut BambuLiveObservedTrayRow,
    overview: &PrinterOverviewRow,
    all_spools: &[SpoolWithMasterRow],
) {
    reset_tray_inventory_match(tray);
    if apply_exact_rfid_match_status(tray, all_spools) {
        return;
    }
    apply_tray_match_status_after_exact(
        tray,
        overview,
        all_spools,
        &InventoryFacts::default(),
        None,
        None,
        false,
    );
    tray.candidate_spool_ids.truncate(MAX_SUGGESTIONS);
}

fn reset_tray_inventory_match(tray: &mut BambuLiveObservedTrayRow) {
    tray.candidate_spool_ids.clear();
    tray.matched_inventory_spool_id = None;
    tray.matched_inventory_mode = None;
}

fn apply_exact_rfid_match_status(
    tray: &mut BambuLiveObservedTrayRow,
    exact_match_candidates: &[SpoolWithMasterRow],
) -> bool {
    if live_tray_identity_text(tray).is_some() {
        let exact_matches: Vec<_> = exact_match_candidates
            .iter()
            .filter(|row| tray.matching_rfid(row.spool.rfid_tag.as_deref()).is_some())
            .collect();
        if let [spool] = exact_matches.as_slice() {
            if !crate::backend::database_observed_rfid::eligible_rfid_spool(spool) {
                tray.match_status = Some("no_clear_match".into());
                tray.match_note =
                    Some("The registered RFID belongs to an unavailable inventory roll.".into());
                return true;
            }
            tray.matched_inventory_spool_id = Some(spool.spool.id.clone());
            tray.matched_inventory_mode = Some("exact_rfid".into());
            tray.match_status = Some("clear_match".into());
            tray.match_note = Some("Exact RFID/AMS identity match against inventory.".into());
            return true;
        }
        if exact_matches.len() > 1 {
            tray.match_status = Some("ambiguous".to_string());
            tray.match_note =
                Some("Multiple inventory rolls share this saved RFID/AMS identity.".to_string());
            return true;
        }
    }
    false
}

fn apply_tray_match_status_after_exact(
    tray: &mut BambuLiveObservedTrayRow,
    overview: &PrinterOverviewRow,
    all_spools: &[SpoolWithMasterRow],
    facts: &InventoryFacts,
    studio: Option<&StudioFilamentProfile>,
    mapped_file: Option<&BambuLiveFileFilament>,
    confirmed: bool,
) -> bool {
    let has_live_unknown_rfid = tray.loaded && live_tray_identity_text(tray).is_some();
    if !tray.loaded {
        tray.match_status = Some("unknown_from_printer".to_string());
        tray.match_note = live_tray_identity_text(tray).map(|_| {
            "Showing last known good RFID/AMS identity until a stronger update arrives.".to_string()
        });
        return false;
    }

    let matching_slots: Vec<_> = overview
        .slots
        .iter()
        .filter(|slot| {
            bambu_live_slot_matches_tray(
                &slot.ams_id,
                slot.slot_index,
                tray.ams_index,
                tray.tray_index,
            )
        })
        .collect();

    if matching_slots.len() > 1 {
        tray.match_status = Some("ambiguous".to_string());
        tray.match_note = Some("Multiple configured slots share this tray index.".to_string());
        return false;
    }

    let assigned = matching_slots
        .first()
        .and_then(|slot| slot.spool_id.as_deref());
    let silk = studio.is_some_and(ranked::studio_broad_silk);
    let file = tray
        .file_filament
        .as_ref()
        .or(mapped_file.filter(|_| studio.is_some()));
    let mut ranked = ranked::rank(tray, all_spools, facts, assigned, studio, file);
    let named_conflict = confirmed
        && studio
            .zip(matching_slots.first())
            .is_some_and(|(p, &slot)| ranked::contradicts_named_assignment(slot, tray, p));
    if assigned.is_some() && studio.is_some() && !silk && !named_conflict {
        ranked.assigned_compatible |= ranked::rank(
            tray,
            all_spools,
            facts,
            assigned,
            None,
            tray.file_filament.as_ref(),
        )
        .assigned_compatible;
    }
    let changes_slot = studio
        .zip(matching_slots.first())
        .is_some_and(|(profile, &slot)| {
            !matches!(
                ranked::studio_slot_decision(slot, tray, profile, &ranked),
                crate::backend::database_printer_facade::StudioSlotChange::Keep
            )
        });
    let ambiguous_estimate = silk
        && ranked.winner.is_none()
        && ranked.assigned_compatible
        && !ranked.ids.is_empty()
        && matching_slots
            .first()
            .is_some_and(|slot| slot.live_can_correct_estimated_assignment);
    tray.candidate_spool_ids = ranked.ids;
    if let Some(slot) = matching_slots.first()
        && slot.spool_id.is_some()
    {
        if named_conflict {
            // A close palette or a generic material match cannot validate the old SKU.
            tray.match_status = Some(candidate_status(tray.candidate_spool_ids.len()).into());
            tray.match_note = None;
            return changes_slot;
        }
        let material_match = eq_ignore_case(
            tray.filament_type.as_deref(),
            slot.spool_material.as_deref(),
        );
        let name_match = live_name_matches(
            tray.filament_name.as_deref(),
            slot.spool_filament_name.as_deref(),
        );
        let color_match =
            live_color_matches_swatch(tray.color_hex.as_deref(), slot.spool_hex_color.as_deref());
        let score = [material_match, name_match, color_match]
            .into_iter()
            .filter(|value| *value)
            .count();
        if ambiguous_estimate {
            tray.match_status = Some("ambiguous".into());
            tray.match_note = None;
            return changes_slot;
        }
        if score >= 2 || ranked.assigned_compatible {
            tray.matched_inventory_spool_id = slot.spool_id.clone();
            tray.matched_inventory_mode = Some("configured_metadata".to_string());
            if has_live_unknown_rfid {
                tray.match_status = Some("unknown_rfid".to_string());
                tray.match_note = Some(match_note_with_preset_signal(
                    "AMS reported an RFID/AMS identity that is not registered in inventory."
                        .to_string(),
                    tray,
                ));
            } else {
                tray.match_status = Some("clear_match".to_string());
                tray.match_note = None;
            }
            return changes_slot;
        }
        tray.match_status = Some(
            if has_live_unknown_rfid {
                "unknown_rfid"
            } else {
                "no_clear_match"
            }
            .to_string(),
        );
        if has_live_unknown_rfid {
            tray.match_note = Some(match_note_with_preset_signal(
                "AMS reported an RFID/AMS identity that is not registered in inventory."
                    .to_string(),
                tray,
            ));
        }
        return changes_slot;
    }

    if studio.is_none()
        && !has_live_unknown_rfid
        && let Some(winner) = ranked.winner
    {
        tray.matched_inventory_spool_id = Some(winner);
        tray.matched_inventory_mode = Some("ranked_metadata".into());
        tray.match_status = Some("possible_match".into());
        tray.match_note = None;
        return changes_slot;
    }
    let reported_silk = tray
        .filament_name
        .as_deref()
        .zip(tray.filament_type.as_deref())
        .is_some_and(|(name, material)| ranked::reported_broad_silk(name, material));
    if (tray.file_filament.is_some() || studio.is_some() || reported_silk) && !has_live_unknown_rfid
    {
        tray.match_status = Some(candidate_status(tray.candidate_spool_ids.len()).into());
        tray.match_note = None;
        return changes_slot;
    }
    let candidates = find_inventory_candidates(tray, all_spools, has_live_unknown_rfid);
    tray.match_status = Some(if has_live_unknown_rfid {
        "unknown_rfid".to_string()
    } else {
        match candidates.len() {
            0 => "no_clear_match",
            1 => "possible_match",
            _ => "ambiguous",
        }
        .to_string()
    });
    if candidates.len() == 1 {
        tray.matched_inventory_spool_id = Some(candidates[0].spool.id.clone());
        tray.matched_inventory_mode = Some("inventory_metadata".to_string());
    }
    if has_live_unknown_rfid {
        tray.match_note = Some(match_note_with_preset_signal(
            "AMS reported an RFID/AMS identity that is not registered in inventory.".to_string(),
            tray,
        ));
    }
    changes_slot
}

fn candidate_status(count: usize) -> &'static str {
    match count {
        0 => "no_clear_match",
        1 => "possible_match",
        _ => "ambiguous",
    }
}

fn match_note_with_preset_signal(mut note: String, tray: &BambuLiveObservedTrayRow) -> String {
    if let Some(preset_note) = live_preset_signal_note(tray) {
        note.push(' ');
        note.push_str(&preset_note);
    }
    note
}

fn live_preset_signal_note(tray: &BambuLiveObservedTrayRow) -> Option<String> {
    let tray_info_idx = live_identity_text(tray.tray_info_idx.as_deref())?;
    let preset_display = match live_identity_text(tray.tray_id_name.as_deref()) {
        Some(name) => format!("{tray_info_idx} ({name})"),
        None => tray_info_idx.to_string(),
    };
    Some(format!(
        "Filament settings preset {preset_display} was observed via tray_info_idx; this is a material/settings hint, not a roll identity."
    ))
}

// Keep the exact aliases in sync with companion_browser/bambu_support_material.js.
pub(crate) fn support_material(value: &str) -> Option<&'static str> {
    let key: String = value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    match key
        .strip_prefix("bambulab")
        .or_else(|| key.strip_prefix("bambu"))
        .unwrap_or(&key)
    {
        "plas" | "suppla" | "supportforpla" | "supportforplanewversion" => Some("supportforpla"),
        "supportforplapetg" => Some("supportforplapetg"),
        _ => None,
    }
}

pub(crate) fn live_material_families_match(left: Option<&str>, right: &str) -> bool {
    fn family(value: &str) -> String {
        if let Some(support) = support_material(value) {
            return support.to_string();
        }
        let normalized: String = value
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect();
        [
            "pla", "petg", "abs", "asa", "tpu", "pc", "pa", "cpe", "hips", "pva", "pet", "pp",
            "pom", "support",
        ]
        .into_iter()
        .find(|token| normalized.starts_with(token))
        .or_else(|| {
            [
                "pla", "petg", "abs", "asa", "tpu", "pc", "pa", "cpe", "hips", "pva", "pet", "pp",
                "pom", "support",
            ]
            .into_iter()
            .find(|token| normalized.contains(token))
        })
        .map(str::to_string)
        .unwrap_or(normalized)
    }
    left.map(family)
        .is_some_and(|left| !left.is_empty() && left == family(right))
}

pub(crate) fn find_inventory_candidates<'a>(
    tray: &BambuLiveObservedTrayRow,
    all_spools: &'a [SpoolWithMasterRow],
    require_missing_rfid_tag: bool,
) -> Vec<&'a SpoolWithMasterRow> {
    all_spools
        .iter()
        .filter(|row| spool_available_for_live_metadata_match(row))
        .filter(|row| {
            !require_missing_rfid_tag
                || row
                    .spool
                    .rfid_tag
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .is_none()
        })
        .filter(|row| {
            if require_missing_rfid_tag && !spool_vendor_is_bambu(row) {
                return false;
            }
            let material_match =
                live_material_families_match(tray.filament_type.as_deref(), &row.master.material);
            // Name and colour alone must not cross the boundary between a
            // support product and regular PLA or a different support grade.
            if !material_match
                && tray.filament_type.as_deref().is_some_and(|material| {
                    support_material(material).is_some()
                        || support_material(&row.master.material).is_some()
                })
            {
                return false;
            }
            let observed_name = tray
                .filament_name
                .as_deref()
                .or(tray.tray_id_name.as_deref());
            let name_match = live_name_matches(observed_name, Some(&row.master.filament_name));
            // An identified Bambu profile (for example PLA Tough+) must not
            // automatically select a different series just because it is white PLA.
            if require_missing_rfid_tag
                && observed_name
                    .is_some_and(|name| live_name_has_distinctive_token(&live_name_tokens(name)))
                && !name_match
            {
                return false;
            }
            let color_match = live_color_matches_swatch(
                tray.color_hex.as_deref(),
                row.master.hex_color.as_deref(),
            );
            let has_color_signal = tray
                .color_hex
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .is_some();
            if require_missing_rfid_tag && has_color_signal {
                return color_match && (material_match || name_match);
            }
            [material_match, name_match, color_match]
                .into_iter()
                .filter(|value| *value)
                .count()
                >= 2
        })
        .collect()
}

fn spool_available_for_live_metadata_match(row: &SpoolWithMasterRow) -> bool {
    !matches!(
        SpoolStatus::from_raw(Some(&row.spool.status)),
        SpoolStatus::Empty
            | SpoolStatus::Lost
            | SpoolStatus::Missing
            | SpoolStatus::Deleted
            | SpoolStatus::Borrowed
    )
}

fn spool_vendor_is_bambu(row: &SpoolWithMasterRow) -> bool {
    row.master
        .vendor
        .trim()
        .to_ascii_lowercase()
        .contains("bambu")
}

pub(crate) fn live_identity_text(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

pub(crate) fn live_tray_identity_text(tray: &BambuLiveObservedTrayRow) -> Option<&str> {
    tray.physical_rfids().next()
}

fn eq_ignore_case(left: Option<&str>, right: Option<&str>) -> bool {
    let Some(left) = left.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let Some(right) = right.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    left.eq_ignore_ascii_case(right)
}

fn live_name_matches(left: Option<&str>, right: Option<&str>) -> bool {
    let Some(left) = left.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let Some(right) = right.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let profiles = (support_material(left), support_material(right));
    if profiles != (None, None) {
        return profiles.0 == profiles.1;
    }
    let left_tokens = live_name_tokens(left);
    let right_tokens = live_name_tokens(right);
    if left_tokens.is_empty() || right_tokens.is_empty() {
        return false;
    }
    if left_tokens == right_tokens {
        return live_name_has_distinctive_token(&left_tokens);
    }
    (live_name_has_distinctive_token(&left_tokens)
        && live_name_tokens_contain_sequence(&right_tokens, &left_tokens))
        || (live_name_has_distinctive_token(&right_tokens)
            && live_name_tokens_contain_sequence(&left_tokens, &right_tokens))
}

fn live_name_tokens(value: &str) -> Vec<String> {
    value
        .split(|character: char| !(character.is_ascii_alphanumeric() || character == '+'))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_lowercase())
        .collect()
}

fn live_name_has_distinctive_token(tokens: &[String]) -> bool {
    tokens.iter().any(|token| {
        let compact = token.trim_matches('+');
        compact.len() >= 2 && !live_name_token_is_material(compact)
    })
}

fn live_name_token_is_material(token: &str) -> bool {
    matches!(
        token,
        "pla"
            | "petg"
            | "abs"
            | "asa"
            | "tpu"
            | "pc"
            | "pa"
            | "cpe"
            | "hips"
            | "pva"
            | "pet"
            | "pp"
            | "pom"
            | "support"
    )
}

fn live_name_tokens_contain_sequence(haystack: &[String], needle: &[String]) -> bool {
    !needle.is_empty()
        && haystack.len() >= needle.len()
        && haystack
            .windows(needle.len())
            .any(|window| window == needle)
}

pub(crate) fn live_color_matches_swatch(observed: Option<&str>, candidate: Option<&str>) -> bool {
    let Some(observed_colors) = parse_swatch_colors(observed) else {
        return eq_ignore_case(observed, candidate);
    };
    let Some(candidate_colors) = parse_swatch_colors(candidate) else {
        return eq_ignore_case(observed, candidate);
    };
    observed_colors
        .iter()
        .all(|observed_color| candidate_colors.contains(observed_color))
}

fn parse_swatch_colors(value: Option<&str>) -> Option<Vec<String>> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }
    let lower = value.to_ascii_lowercase();
    let composite_inner = if lower.starts_with("multi(") && value.ends_with(')') {
        Some(&value[6..value.len() - 1])
    } else if lower.starts_with("gradient(") && value.ends_with(')') {
        Some(&value[9..value.len() - 1])
    } else {
        None
    };
    if let Some(inner) = composite_inner {
        let parts: Vec<_> = inner
            .split([',', ';'])
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .collect();
        if parts.len() < 2 {
            return None;
        }
        return parts.into_iter().map(normalize_hex_color).collect();
    }
    normalize_hex_color(value).map(|color| vec![color])
}

fn normalize_hex_color(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_start_matches('#');
    if !trimmed.is_ascii() {
        return None;
    }
    let rgb = match trimmed.len() {
        8 => &trimmed[..6],
        6 => trimmed,
        _ => return None,
    };
    rgb.chars()
        .all(|value| value.is_ascii_hexdigit())
        .then(|| format!("#{rgb}").to_uppercase())
}
