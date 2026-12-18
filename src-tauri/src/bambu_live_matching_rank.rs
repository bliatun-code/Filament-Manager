use super::{
    live_identity_text, live_material_families_match, live_tray_identity_text, normalize_hex_color,
    parse_swatch_colors, spool_vendor_is_bambu, StudioEvidence, StudioMatch,
};
use crate::backend::database_printer_facade::StudioSlotChange;
use crate::backend::database_printer_models::BambuLiveFileFilament;
use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveObservedTrayRow, FilamentDatabase, PrinterAmsSlotRow, SpoolWithMasterRow,
};
use crate::backend::inventory_domain::{OwnershipType, SpoolStatus};
use crate::bambu_studio_filament_profiles::StudioFilamentProfile;
use std::collections::HashSet;

#[path = "bambu_live_generic_material.rs"]
mod generic_material;

// These are distances between sRGB swatches in OKLab, scaled by 100. Allow
// slicer palettes to differ from catalog photography when the product matches.
const MAX_AUTO_DISTANCE: f64 = 13.0;
const MIN_RUNNER_UP_GAP: f64 = 4.0;
const MAX_SUGGESTION_DISTANCE: f64 = 25.0;

pub(super) struct RankedRolls {
    pub(super) ids: Vec<String>,
    pub(super) winner: Option<String>,
    pub(super) assigned_compatible: bool,
    winner_distance: Option<f64>,
}

#[derive(Default)]
pub(crate) struct InventoryFacts {
    pub(crate) unavailable: HashSet<String>,
    consumed: HashSet<String>,
    loaned: HashSet<String>,
}

pub(crate) fn inventory_facts(db: &FilamentDatabase) -> Result<InventoryFacts, InventoryError> {
    let mut unavailable: HashSet<_> = db
        .list_printer_overview()?
        .into_iter()
        .flat_map(|printer| printer.slots.into_iter().filter_map(|slot| slot.spool_id))
        .collect();
    let mut loaned = HashSet::new();
    for row in db.list_active_spool_loans()? {
        if row.loan.loan_direction == "OUTBOUND" {
            unavailable.insert(row.loan.spool_id.clone());
        }
        loaned.insert(row.loan.spool_id);
    }
    Ok(InventoryFacts {
        unavailable,
        consumed: db.spool_ids_with_recorded_consumption()?,
        loaned,
    })
}

fn compact(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '+')
        .flat_map(char::to_lowercase)
        .collect()
}

fn normalized_series<'a>(name: &'a str, vendor: &str, material: &str) -> &'a str {
    let name = if vendor.is_empty() {
        name
    } else {
        name.strip_prefix(vendor).unwrap_or(name)
    };
    name.strip_prefix(material).unwrap_or(name)
}

// Only an explicitly named, broad PLA Silk profile can span catalogue product lines.
// Keep the manufacturer's scope when present. Product-specific profiles still match exactly.
#[derive(Clone, Copy, PartialEq)]
enum SilkScope<'a> {
    AnyVendor,
    Vendor(&'a str),
}

fn broad_silk<'a>(name: &'a str, vendor: Option<&'a str>, material: &str) -> Option<SilkScope<'a>> {
    if !matches!(material, "pla" | "plasilk") {
        return None;
    }
    if name == "genericplasilk" && vendor.is_none_or(|v| v == "generic") {
        return Some(SilkScope::AnyVendor);
    }
    if let Some(vendor) = vendor {
        let product = name.strip_prefix(vendor).unwrap_or(name);
        return (!vendor.is_empty()
            && vendor != "generic"
            && matches!(product, "plasilk" | "silkpla"))
        .then_some(SilkScope::Vendor(vendor));
    }
    name.strip_suffix("plasilk")
        .or_else(|| name.strip_suffix("silkpla"))
        .filter(|vendor| !vendor.is_empty() && *vendor != "generic")
        .map(SilkScope::Vendor)
}

impl SilkScope<'_> {
    fn allows(self, vendor: &str) -> bool {
        !vendor.is_empty()
            && match self {
                Self::AnyVendor => true,
                Self::Vendor(known) => known == vendor,
            }
    }
}

fn silk_catalog_product(name: &str, vendor: &str, material: &str) -> bool {
    if !matches!(material, "pla" | "plasilk") {
        return false;
    }
    matches!(
        normalized_series(name, vendor, "pla"),
        "silk"
            | "silkpla"
            | "silk+"
            | "silkmagic"
            | "silkmulticolor"
            | "silkdualcolor"
            | "silktricolor"
    )
}

pub(super) fn reported_broad_silk(name: &str, material: &str) -> bool {
    broad_silk(
        &compact(name.split('@').next().unwrap_or(name)),
        None,
        &compact(material),
    )
    .is_some()
}

pub(super) fn studio_broad_silk(profile: &StudioFilamentProfile) -> bool {
    let name = compact(profile.name.split('@').next().unwrap_or(&profile.name));
    broad_silk(
        &name,
        Some(&compact(&profile.vendor)),
        &compact(&profile.material),
    )
    .is_some()
}

fn uses_generic_material_match(profile: &StudioFilamentProfile) -> bool {
    profile.vendor.eq_ignore_ascii_case("Generic") && !studio_broad_silk(profile)
}

pub(super) fn studio_matches_tray(
    profile: &StudioFilamentProfile,
    preset: &str,
    material: &str,
) -> bool {
    if uses_generic_material_match(profile) {
        return crate::bambu_studio_filament_profiles::bundled(preset) == Some(profile)
            && generic_material::tray_matches(profile, material);
    }
    named_studio_series(profile).is_some()
        && live_material_families_match(Some(&profile.material), material)
}

pub(super) fn same_silk_scope(
    name: &str,
    reported_vendor: Option<&str>,
    profile: &StudioFilamentProfile,
) -> bool {
    let firmware = compact(name.split('@').next().unwrap_or(name));
    let studio = compact(profile.name.split('@').next().unwrap_or(&profile.name));
    let material = compact(&profile.material);
    let vendor = compact(&profile.vendor);
    let reported_vendor = reported_vendor.map(compact);
    let reported = broad_silk(&firmware, reported_vendor.as_deref(), &material);
    reported.is_some() && reported == broad_silk(&studio, Some(&vendor), &material)
}

pub(super) fn named_studio_series(profile: &StudioFilamentProfile) -> Option<String> {
    let vendor = compact(&profile.vendor);
    let name = compact(profile.name.split('@').next()?);
    if vendor == "generic"
        && matches!(
            broad_silk(&name, Some(&vendor), &compact(&profile.material)),
            Some(SilkScope::AnyVendor)
        )
    {
        return Some("silk".into());
    }
    if vendor.is_empty() || vendor == "generic" {
        return None;
    }
    let series = normalized_series(&name, &vendor, &compact(&profile.material));
    (!series.is_empty() && !name.starts_with("generic") && !series.starts_with("generic"))
        .then(|| series.to_owned())
}

pub(super) fn corroborates_reported_name(name: &str, profile: &StudioFilamentProfile) -> bool {
    if same_silk_scope(name, None, profile) {
        return true;
    }
    let vendor = compact(&profile.vendor);
    if !specific_vendor(&vendor) && !uses_generic_material_match(profile) {
        return false;
    }
    let reported = compact(name.split('@').next().unwrap_or(name));
    let studio = compact(profile.name.split('@').next().unwrap_or(&profile.name));
    // Ignore punctuation and an optional manufacturer prefix, but keep the entire product series.
    reported.strip_prefix(&vendor).unwrap_or(&reported)
        == studio.strip_prefix(&vendor).unwrap_or(&studio)
}

fn specific_vendor(vendor: &str) -> bool {
    !matches!(
        vendor,
        "" | "unknown" | "generic" | "other" | "none" | "na" | "null"
    )
}

pub(super) fn studio_agrees_with_archive(
    profile: &StudioFilamentProfile,
    archived: &BambuLiveFileFilament,
) -> bool {
    let Some(name) = archived.profile.as_deref() else {
        return false;
    };
    if same_silk_scope(name, archived.vendor.as_deref(), profile) {
        return true;
    }
    let vendor = compact(&profile.vendor);
    let name = compact(name.split('@').next().unwrap_or(name));
    archived.vendor.as_deref().map(compact).as_ref() == Some(&vendor)
        && named_studio_series(profile).as_deref()
            == Some(normalized_series(
                &name,
                &vendor,
                &compact(&profile.material),
            ))
}

// A slicer's editable preset name only identifies a product if we can recognize
// the series independently of the live color or the availability of a roll.
pub(super) fn named_file_product(
    file: &BambuLiveFileFilament,
    inventory: &[SpoolWithMasterRow],
) -> bool {
    let Some(name) = live_identity_text(file.profile.as_deref()) else {
        return false;
    };
    let name = compact(name.split('@').next().unwrap_or(name));
    let vendor = file
        .vendor
        .as_deref()
        .map(compact)
        .filter(|v| specific_vendor(v));
    let material = compact(file.material.as_deref().unwrap_or_default());
    // The file can name a known product line that the library has never stocked.
    let known_pla_product = |brand: &str| {
        specific_vendor(brand)
            && (silk_catalog_product(&name, brand, &material)
                || (material == "pla"
                    && matches!(
                        normalized_series(&name, brand, &material),
                        "+" | "plus" | "matte"
                    )))
    };
    if vendor.as_deref().is_some_and(known_pla_product) {
        return true;
    }
    inventory.iter().any(|row| {
        let brand = compact(&row.master.vendor);
        if !specific_vendor(&brand)
            || vendor
                .as_ref()
                .map_or_else(|| !name.starts_with(&brand), |v| *v != brand)
            || !live_material_families_match(file.material.as_deref(), &row.master.material)
        {
            return false;
        }
        let product = compact(&row.master.filament_name);
        let material = compact(&row.master.material);
        let series = normalized_series(&product, &brand, &material);
        known_pla_product(&brand)
            || (!series.is_empty() && normalized_series(&name, &brand, &material) == series)
    })
}

pub(super) fn file_allows_studio_profile(
    file: &BambuLiveFileFilament,
    studio: &StudioFilamentProfile,
    inventory: &[SpoolWithMasterRow],
) -> bool {
    !named_file_product(file, inventory) && file_scope_allows_studio(file, studio)
}

pub(super) fn file_scope_allows_studio(
    file: &BambuLiveFileFilament,
    studio: &StudioFilamentProfile,
) -> bool {
    let vendor = compact(file.vendor.as_deref().unwrap_or_default());
    let studio_vendor = compact(&studio.vendor);
    let file_name = file.profile.as_deref().unwrap_or_default();
    if uses_generic_material_match(studio)
        && crate::bambu_studio_filament_profiles::bundled_generic_material_name(file_name)
            .is_some_and(|grade| !generic_material::tray_matches(studio, grade))
    {
        return false;
    }
    // Keep an explicitly named manufacturer's scope, even for a free-form preset.
    if specific_vendor(&vendor) && specific_vendor(&studio_vendor) && vendor != studio_vendor {
        return false;
    }
    let name = compact(file_name.split('@').next().unwrap_or(file_name));
    let material = compact(&studio.material);
    if broad_silk(&name, None, &material) == Some(SilkScope::AnyVendor) {
        return specific_vendor(&studio_vendor)
            && silk_catalog_product(&compact(&studio.name), &studio_vendor, &material);
    }
    true
}

pub(super) fn file_matches_tray(
    file: &BambuLiveFileFilament,
    material: &str,
    color: &str,
    studio: Option<&StudioFilamentProfile>,
) -> bool {
    file.material.as_deref().is_none_or(|m| {
        match studio.filter(|p| uses_generic_material_match(p)) {
            Some(p) => generic_material::tray_matches(p, m),
            None => live_material_families_match(Some(m), material),
        }
    }) && file.color_hex.as_deref().is_none_or(|c| {
        lab(c)
            .zip(lab(color))
            .is_some_and(|(a, b)| distance(a, b) <= 2.0)
    })
}

pub(crate) fn studio_slot_change(
    db: &FilamentDatabase,
    current: &PrinterAmsSlotRow,
    tray: &BambuLiveObservedTrayRow,
    selection: &StudioMatch,
) -> Result<StudioSlotChange, InventoryError> {
    // The writer rechecks the current physical slot, catalog products and all other slot/loan assignments.
    if let Some(expected) = &selection.source_revisions
        && db
            .studio_profile_sources()?
            .iter()
            .map(|s| &s.revision)
            .ne(expected.iter())
    {
        return Ok(StudioSlotChange::Keep);
    }
    let rows = db.list_all_spools_with_master()?;
    let facts = inventory_facts(db)?;
    let profile = match &selection.evidence {
        StudioEvidence::Profile(profile) => profile,
        StudioEvidence::OnlyCandidate(id) => {
            return Ok(
                if current.spool_id.is_none()
                    && tray.file_filament.is_none()
                    && single_roll(tray, &rows, &facts).as_ref() == Some(id)
                {
                    StudioSlotChange::Assign(id.clone())
                } else {
                    StudioSlotChange::Keep
                },
            );
        }
    };
    if tray.file_filament.as_ref().is_some_and(|file| {
        !file_allows_studio_profile(file, profile, &rows)
            || !file_matches_tray(
                file,
                &profile.material,
                tray.color_hex.as_deref().unwrap_or_default(),
                Some(profile),
            )
    }) {
        return Ok(StudioSlotChange::Keep);
    }
    let result = rank(
        tray,
        &rows,
        &facts,
        current.spool_id.as_deref(),
        Some(profile),
        tray.file_filament.as_ref(),
    );
    Ok(studio_slot_decision(current, tray, profile, &result))
}

pub(super) fn only_candidate(
    db: &FilamentDatabase,
    overview: &crate::backend::filament_database::PrinterOverviewRow,
    tray: &BambuLiveObservedTrayRow,
    rows: &[SpoolWithMasterRow],
    facts: &InventoryFacts,
    at: Option<&str>,
) -> Option<String> {
    let mut slots = overview.slots.iter().filter(|slot| {
        super::bambu_live_slot_matches_tray(
            &slot.ams_id,
            slot.slot_index,
            tray.ams_index,
            tray.tray_index,
        )
    });
    if slots.next()?.spool_id.is_some() || slots.next().is_some() || tray.file_filament.is_some() {
        return None;
    }
    let material = tray.filament_type.as_deref()?;
    if [tray.filament_name.as_deref(), tray.tray_id_name.as_deref()]
        .into_iter()
        .filter_map(live_identity_text)
        .any(|name| {
            !name.eq_ignore_ascii_case(material)
                && !name.eq_ignore_ascii_case("Generic")
                && !name.eq_ignore_ascii_case(&format!("Generic {material}"))
        })
    {
        return None;
    }
    let id = single_roll(tray, rows, facts)?;
    let archive = db
        .archived_bambu_filament_profile(
            &overview.printer.id,
            tray.tray_info_idx.as_deref()?,
            material,
            tray.color_hex.as_deref()?,
            at?,
        )
        .ok()?;
    matches!(archive, super::ArchivedFilamentProfile::Missing).then_some(id)
}

fn single_roll(
    tray: &BambuLiveObservedTrayRow,
    rows: &[SpoolWithMasterRow],
    facts: &InventoryFacts,
) -> Option<String> {
    let material = tray.filament_type.as_deref()?;
    let color = lab(tray.color_hex.as_deref()?)?;
    let mut candidates = rows.iter().filter(|row| {
        available(row, facts, None)
            && !on_loan(row, facts)
            && generic_material::plain_material_matches(
                material,
                &row.master.material,
                &row.master.filament_name,
            )
            && swatch_distance(color, row.master.hex_color.as_deref())
                .is_some_and(|distance| distance <= MAX_AUTO_DISTANCE)
    });
    let only = candidates.next()?;
    // Even one component of a multi-colour runner-up makes the choice uncertain.
    (candidates.next().is_none()
        && parse_swatch_colors(only.master.hex_color.as_deref())?.len() == 1)
        .then(|| only.spool.id.clone())
}

pub(super) fn studio_slot_decision(
    current: &PrinterAmsSlotRow,
    tray: &BambuLiveObservedTrayRow,
    profile: &StudioFilamentProfile,
    ranked: &RankedRolls,
) -> StudioSlotChange {
    if current.spool_id == ranked.winner && ranked.winner.is_some() {
        return StudioSlotChange::Keep;
    }
    if slot_identity_protected(current, tray) {
        return StudioSlotChange::Keep;
    }
    if uses_generic_material_match(profile) {
        // Material and palette can fill an empty slot, but cannot disprove an existing assignment.
        return match (&current.spool_id, &ranked.winner) {
            (None, Some(id)) => StudioSlotChange::Assign(id.clone()),
            _ => StudioSlotChange::Keep,
        };
    }
    let conflict = studio_product_conflict(current, profile);
    let different_product = conflict != ProductConflict::None;
    let physical_conflict = configured_roll_conflicts(tray, current);
    let different_reviewed_palette = current
        .rfid_override_color_hex
        .as_deref()
        .and_then(normalize_hex_color)
        .zip(tray.color_hex.as_deref().and_then(normalize_hex_color))
        .is_some_and(|(previous, now)| previous != now);
    let revisit_silk = studio_broad_silk(profile)
        && (current.live_can_correct_estimated_assignment
            || different_reviewed_palette
            || physical_conflict);
    let clearer_estimated_color = current.live_can_correct_estimated_assignment
        && ranked
            .winner_distance
            .zip(
                tray.color_hex
                    .as_deref()
                    .and_then(lab)
                    .and_then(|color| swatch_distance(color, current.spool_hex_color.as_deref())),
            )
            .is_some_and(|(winner, previous)| previous - winner >= MIN_RUNNER_UP_GAP);
    if current.spool_id.is_some() && !(different_product || revisit_silk || clearer_estimated_color)
    {
        return StudioSlotChange::Keep;
    }
    match &ranked.winner {
        Some(id) => StudioSlotChange::Assign(id.clone()),
        None if conflict == ProductConflict::NamedSeries
            || (physical_conflict && (different_product || revisit_silk)) =>
        {
            StudioSlotChange::Clear
        }
        None => StudioSlotChange::Keep,
    }
}

#[derive(PartialEq)]
enum ProductConflict {
    None,
    MaterialOrGeneric,
    NamedSeries,
}

fn slot_identity_protected(slot: &PrinterAmsSlotRow, tray: &BambuLiveObservedTrayRow) -> bool {
    use crate::backend::database_observed_rfid::positive_rfid;
    if slot.spool_id.is_none() {
        return false;
    }
    positive_rfid(slot.spool_rfid_tag.as_deref()).is_some()
        || positive_rfid(slot.rfid_override_tray_uuid.as_deref()).is_some()
        || slot
            .rfid_override_color_hex
            .as_deref()
            .and_then(normalize_hex_color)
            .zip(tray.color_hex.as_deref().and_then(normalize_hex_color))
            .is_some_and(|(chosen, reported)| chosen == reported)
        || (slot.live_cache_cleared_at.is_some() && slot.rfid_override_color_hex.is_none())
}

pub(super) fn contradicts_named_assignment(
    slot: &PrinterAmsSlotRow,
    tray: &BambuLiveObservedTrayRow,
    profile: &StudioFilamentProfile,
) -> bool {
    !slot_identity_protected(slot, tray)
        && studio_product_conflict(slot, profile) == ProductConflict::NamedSeries
}

fn studio_product_conflict(
    current: &PrinterAmsSlotRow,
    profile: &StudioFilamentProfile,
) -> ProductConflict {
    let (Some(master), Some(material), Some(name)) = (
        current.assigned_spool_details.as_ref(),
        live_identity_text(current.spool_material.as_deref()),
        live_identity_text(current.spool_filament_name.as_deref()),
    ) else {
        return ProductConflict::None;
    };
    let material_key = compact(material);
    let different_material = !matches!(material_key.as_str(), "unknown" | "generic" | "other")
        && !live_material_families_match(Some(material), &profile.material);
    let vendor = compact(&master.vendor);
    let name = compact(name);
    let series = normalized_series(&name, &vendor, &material_key);
    let known_series = !vendor.is_empty()
        && vendor != "generic"
        && !series.is_empty()
        && !series.contains("generic");
    let reported_vendor = compact(&profile.vendor);
    let incompatible = if let Some(silk) = broad_silk(
        &compact(&profile.name),
        Some(&reported_vendor),
        &compact(&profile.material),
    ) {
        !silk.allows(&vendor) || !silk_catalog_product(&name, &vendor, &material_key)
    } else {
        vendor != reported_vendor || Some(series) != named_studio_series(profile).as_deref()
    };
    if known_series
        && incompatible
        && specific_vendor(&vendor)
        && specific_vendor(&reported_vendor)
        && !matches!(series, "unknown" | "other" | "none" | "na" | "null")
        && named_studio_series(profile).is_some()
    {
        ProductConflict::NamedSeries
    } else if different_material || (known_series && incompatible) {
        ProductConflict::MaterialOrGeneric
    } else {
        ProductConflict::None
    }
}

fn lab(hex: &str) -> Option<[f64; 3]> {
    let hex = normalize_hex_color(hex)?;
    let value = u32::from_str_radix(&hex[1..], 16).ok()?;
    let [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(|byte| {
        let x = byte as f64 / 255.0;
        if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        }
    });
    // Björn Ottosson's linear-sRGB to OKLab transform (D65).
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    Some([
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ])
}

fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    100.0 * ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// A missing RFID alone says nothing about the roll. Require a physical contradiction
/// before treating an older slot assignment as an unreliable source for this feeder.
pub(crate) fn configured_roll_conflicts(
    tray: &BambuLiveObservedTrayRow,
    slot: &PrinterAmsSlotRow,
) -> bool {
    if !tray.loaded
        || slot.spool_id.is_none()
        || live_tray_identity_text(tray).is_some()
        || slot.rfid_override_tray_uuid.is_some()
    {
        return false;
    }
    if let Some(chosen_color) = slot.rfid_override_color_hex.as_deref() {
        if tray
            .color_hex
            .as_deref()
            .and_then(super::normalize_hex_color)
            == super::normalize_hex_color(chosen_color)
        {
            return false;
        }
    } else if slot.live_cache_cleared_at.is_some() {
        // Older manual selections may have no recorded palette. Preserve that user choice.
        return false;
    }
    if let (Some(reported), Some(stored)) = (
        live_identity_text(tray.filament_type.as_deref()),
        live_identity_text(slot.spool_material.as_deref()),
    ) && !live_material_families_match(Some(reported), stored)
    {
        return true;
    }
    let Some(color) = tray.color_hex.as_deref().and_then(lab) else {
        return false;
    };
    swatch_distance(color, slot.spool_hex_color.as_deref())
        .is_some_and(|d| d > MAX_SUGGESTION_DISTANCE)
}

fn swatch_distance(color: [f64; 3], swatch: Option<&str>) -> Option<f64> {
    parse_swatch_colors(swatch)?
        .iter()
        .filter_map(|swatch| lab(swatch))
        .map(|swatch| distance(color, swatch))
        .min_by(f64::total_cmp)
}

struct Candidate<'a> {
    row: &'a SpoolWithMasterRow,
    started: bool,
    full_and_unused: bool,
    distance: f64,
    series: bool,
    vendor: bool,
    automatic_palette: bool,
}

fn available(
    row: &SpoolWithMasterRow,
    facts: &InventoryFacts,
    assigned_here: Option<&str>,
) -> bool {
    let status = SpoolStatus::from_raw(Some(&row.spool.status));
    let here = Some(row.spool.id.as_str()) == assigned_here && status == SpoolStatus::Assigned;
    (here || (status == SpoolStatus::InStock && !facts.unavailable.contains(&row.spool.id)))
        && !spool_vendor_is_bambu(row)
        && live_identity_text(row.spool.rfid_tag.as_deref()).is_none()
        && row
            .spool
            .remaining_g
            .or(row.spool.current_weight_g)
            .is_none_or(|g| g > 0)
}

fn on_loan(row: &SpoolWithMasterRow, facts: &InventoryFacts) -> bool {
    OwnershipType::from_raw(Some(&row.spool.ownership_type)).is_borrowed_in()
        || facts.loaned.contains(&row.spool.id)
}

pub(super) fn rank(
    tray: &BambuLiveObservedTrayRow,
    inventory: &[SpoolWithMasterRow],
    facts: &InventoryFacts,
    assigned_here: Option<&str>,
    studio: Option<&StudioFilamentProfile>,
    file: Option<&BambuLiveFileFilament>,
) -> RankedRolls {
    let empty = || RankedRolls {
        ids: Vec::new(),
        winner: None,
        assigned_compatible: false,
        winner_distance: None,
    };
    let Some(material) = live_identity_text(tray.filament_type.as_deref()) else {
        return empty();
    };
    let Some(color) = tray.color_hex.as_deref().and_then(lab) else {
        return empty();
    };
    if !tray.loaded || live_tray_identity_text(tray).is_some() {
        return empty();
    }
    let material_key = compact(material);
    // A newly inserted roll can disagree with a cached file. Conflicting file
    // evidence must never strengthen its assignment.
    let file_agrees = file.is_none_or(|f| {
        file_matches_tray(
            f,
            material,
            tray.color_hex.as_deref().unwrap_or_default(),
            studio,
        )
    });
    let source_vendor = studio
        .map(|p| p.vendor.as_str())
        .or_else(|| file.and_then(|f| live_identity_text(f.vendor.as_deref())))
        .map(compact)
        .filter(|v| specific_vendor(v));
    let profile = studio
        .map(|p| p.name.as_str())
        .or_else(|| file.and_then(|f| live_identity_text(f.profile.as_deref())))
        .or_else(|| live_identity_text(tray.filament_name.as_deref()))
        .unwrap_or("")
        .split('@')
        .next()
        .unwrap_or("");
    // A Generic system material constrains eligible rolls without identifying a manufacturer.
    let generic = studio.filter(|p| uses_generic_material_match(p));
    let profile = if generic.is_some() {
        String::new()
    } else {
        compact(profile)
    };
    let silk = file_agrees
        .then(|| broad_silk(&profile, source_vendor.as_deref(), &material_key))
        .flatten();
    let neutral_silk = matches!(silk, Some(SilkScope::AnyVendor));
    let file_vendor = file
        .and_then(|f| f.vendor.as_deref())
        .map(compact)
        .filter(|v| specific_vendor(v));
    let mut candidates: Vec<_> = inventory
        .iter()
        .filter_map(|row| {
            if !available(row, facts, assigned_here) {
                return None;
            }
            let remaining = row.spool.remaining_g.or(row.spool.current_weight_g);
            let material_matches = generic.map_or_else(
                || live_material_families_match(Some(material), &row.master.material),
                |p| {
                    generic_material::inventory_matches(
                        p,
                        &row.master.material,
                        &row.master.filament_name,
                    )
                },
            );
            if !material_matches {
                return None;
            }
            let vendor_key = compact(&row.master.vendor);
            if neutral_silk && file_vendor.as_ref().is_some_and(|v| v != &vendor_key) {
                return None;
            }
            let vendor = if let Some(scope) = silk {
                scope.allows(&vendor_key)
            } else {
                source_vendor.as_ref().map_or_else(
                    || !vendor_key.is_empty() && profile.starts_with(&vendor_key),
                    |reported| !reported.is_empty() && *reported == vendor_key,
                )
            };
            if (file_agrees && source_vendor.is_some() || silk.is_some()) && !vendor {
                return None;
            }
            let reported_series = normalized_series(&profile, &vendor_key, &material_key);
            let inventory_name = compact(&row.master.filament_name);
            let inventory_series = normalized_series(&inventory_name, &vendor_key, &material_key);
            let compatible_silk =
                silk_catalog_product(&inventory_name, &vendor_key, &compact(&row.master.material));
            let series = if silk.is_some() {
                compatible_silk
            } else {
                !reported_series.is_empty()
                    && reported_series != "generic"
                    && !inventory_series.is_empty()
                    && reported_series == inventory_series
            };
            if (studio.is_some() || (compatible_silk && series)) && on_loan(row, facts) {
                return None;
            }
            if (file_agrees && source_vendor.is_some() && !reported_series.is_empty()
                || studio.is_some() && generic.is_none()
                || silk.is_some())
                && !series
            {
                return None;
            }
            let colors = parse_swatch_colors(row.master.hex_color.as_deref())?;
            let dist = colors
                .iter()
                .filter_map(|s| lab(s))
                .map(|v| distance(color, v))
                .min_by(f64::total_cmp)?;
            // A just-outside runner can still defeat the lead. Only the original
            // 13-point palette range is shown for a manufacturer-neutral profile.
            let plausible_distance = if neutral_silk {
                MAX_AUTO_DISTANCE + MIN_RUNNER_UP_GAP
            } else if series && vendor {
                MAX_SUGGESTION_DISTANCE
            } else {
                MAX_AUTO_DISTANCE
            };
            let weights = remaining.zip(row.spool.initial_weight_g);
            let started = facts.consumed.contains(&row.spool.id)
                || weights.is_some_and(|(remaining, initial)| remaining < initial);
            (dist <= plausible_distance).then_some(Candidate {
                row,
                started,
                full_and_unused: !started
                    && weights.is_some_and(|(remaining, initial)| remaining == initial),
                distance: dist,
                series,
                vendor,
                automatic_palette: colors.len() == 1 || (compatible_silk && series && vendor),
            })
        })
        .collect();
    candidates.sort_by(|a, b| {
        (b.series, b.vendor)
            .cmp(&(a.series, a.vendor))
            .then_with(|| a.distance.total_cmp(&b.distance))
            .then_with(|| b.started.cmp(&a.started))
            .then_with(|| a.row.spool.id.cmp(&b.row.spool.id))
    });
    let winner = candidates.first().filter(|best| {
        if generic.is_some() {
            // Resolve all eligible physical rolls before truncating the displayed suggestions.
            return file_agrees
                && best.automatic_palette
                && file_vendor
                    .as_ref()
                    .is_none_or(|v| *v == compact(&best.row.master.vendor))
                && candidates.iter().skip(1).all(|other| {
                    best.started && other.full_and_unused && same_product(best.row, other.row)
                });
        }
        let max_distance = if neutral_silk && (studio.is_some() || file.is_some()) {
            MAX_AUTO_DISTANCE
        } else if studio.is_some() {
            MAX_SUGGESTION_DISTANCE
        } else if file.is_some() {
            MAX_AUTO_DISTANCE
        } else {
            0.001
        };
        if !file_agrees
            || !best.series
            || !best.vendor
            || !best.automatic_palette
            || best.distance > max_distance
        {
            return false;
        }
        candidates
            .iter()
            .skip(1)
            .take_while(|runner| {
                runner.series
                    && runner.vendor
                    && runner.distance - best.distance < MIN_RUNNER_UP_GAP
            })
            .all(|runner| best.started && !runner.started && same_product(best.row, runner.row))
    });
    RankedRolls {
        // An existing assignment needs less evidence to remain consistent than a
        // new automatic placement. The P1S can stop reporting the file profile.
        assigned_compatible: file_agrees
            && candidates.iter().any(|candidate| {
                Some(candidate.row.spool.id.as_str()) == assigned_here
                    && candidate.distance
                        <= if studio.is_some() && !neutral_silk {
                            MAX_SUGGESTION_DISTANCE
                        } else {
                            MAX_AUTO_DISTANCE
                        }
            }),
        ids: candidates
            .iter()
            .filter(|candidate| !neutral_silk || candidate.distance <= MAX_AUTO_DISTANCE)
            .filter(|candidate| Some(candidate.row.spool.id.as_str()) != assigned_here)
            .map(|c| c.row.spool.id.clone())
            .collect(),
        winner: winner.map(|c| c.row.spool.id.clone()),
        winner_distance: winner.map(|c| c.distance),
    }
}

fn same_product(a: &SpoolWithMasterRow, b: &SpoolWithMasterRow) -> bool {
    a.master.vendor.eq_ignore_ascii_case(&b.master.vendor)
        && a.master.material.eq_ignore_ascii_case(&b.master.material)
        && compact(&a.master.filament_name) == compact(&b.master.filament_name)
        && a.master
            .color_name
            .eq_ignore_ascii_case(&b.master.color_name)
        && parse_swatch_colors(a.master.hex_color.as_deref())
            == parse_swatch_colors(b.master.hex_color.as_deref())
}
