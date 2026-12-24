//! Layouts in the printer catalog use the firmware's zero-based AMS unit ID.
//! An AMS 3H/3P slot has three different coordinates. The DB uses one-based
//! unit and slot numbers, live trays report local zero-based IDs, and the
//! packed presence mask uses the offset in Bambu Studio's DevAms::GetTrayId.
use std::sync::LazyLock;

#[derive(serde::Deserialize)]
pub struct IntegratedAms {
    pub name: String,
    pub unit_id: i64,
    pub slots: i64,
    pub tray_base: i64,
}

#[derive(serde::Deserialize)]
struct Model {
    model: String,
    integrated_ams: Option<IntegratedAms>,
}

static RACKS: LazyLock<Vec<(String, IntegratedAms)>> = LazyLock::new(|| {
    serde_json::from_str::<Vec<Model>>(include_str!("../data/supported_printer_models.json"))
        .expect("valid printer model catalog")
        .into_iter()
        .filter_map(|m| Some((m.model, m.integrated_ams?)))
        .collect()
});

pub fn racks() -> impl Iterator<Item = &'static IntegratedAms> {
    RACKS.iter().map(|(_, rack)| rack)
}

pub fn for_model(model: &str) -> Option<&'static IntegratedAms> {
    RACKS
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(model.trim()))
        .map(|(_, rack)| rack)
}

pub fn for_unit(id: i64) -> Option<&'static IntegratedAms> {
    racks().find(|rack| rack.unit_id == id)
}

pub fn slot_count(unit: i64) -> i64 {
    for_unit(unit).map_or(4, |rack| rack.slots)
}

/// Integrated racks can report 24% for 247 g on a 250 g sample. Only use
/// percentage fallback where the observed kilogram basis agrees with the roll.
pub fn can_derive_weight(unit: Option<i64>, capacity_g: i64) -> bool {
    capacity_g == 1000 || unit.and_then(for_unit).is_none()
}

pub fn local_mask(unit: i64, raw: u128) -> u16 {
    (raw & ((1 << slot_count(unit)) - 1)) as u16
}

pub fn packed_slot(unit: i64, slot: i64) -> Option<i64> {
    if unit < 0 || !(0..slot_count(unit)).contains(&slot) {
        return None;
    }
    let base = match for_unit(unit) {
        Some(rack) => rack.tray_base,
        None => unit.checked_mul(4)?,
    };
    base.checked_add(slot)
}
