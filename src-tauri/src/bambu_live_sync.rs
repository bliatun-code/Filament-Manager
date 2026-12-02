use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveIntegrationEntryRow, BambuLiveObservedStateRow, FilamentDatabase,
};
use crate::bambu_live_matching::match_observed_trays;
use crate::bambu_live_usage::sync_observed_usage;

/// Build the read-only telemetry shared by desktop and paired clients from one DB snapshot.
pub(crate) fn printer_display_integrations(
    db: &FilamentDatabase,
) -> Result<Vec<BambuLiveIntegrationEntryRow>, InventoryError> {
    let mut integrations = db.list_bambu_live_integrations()?;
    for entry in &mut integrations {
        let Some(observed) = entry.config.observed_state.as_mut() else {
            continue;
        };
        let Some(overview) = db.get_printer_overview(&entry.printer_id)? else {
            continue;
        };
        match_observed_trays(db, &overview, &mut observed.trays)?;
        if let Some(finished_at) = db.last_closed_print_at_if_idle(&entry.printer_id)? {
            crate::bambu_live_observation::hide_finished_job_fields(observed, &finished_at);
        }
    }
    Ok(integrations)
}

pub(crate) fn enrich_with_match_status(
    db: &FilamentDatabase,
    printer_id: &str,
    mut observed: BambuLiveObservedStateRow,
) -> Result<BambuLiveObservedStateRow, InventoryError> {
    let overview = match db.get_printer_overview(printer_id)? {
        Some(value) => value,
        None => return Ok(observed),
    };

    match_observed_trays(db, &overview, &mut observed.trays)?;
    sync_observed_usage(db, &overview, &observed)?;
    Ok(observed)
}

#[cfg(test)]
pub(crate) use crate::bambu_live_matching::apply_tray_match_status;
#[cfg(test)]
pub(crate) use crate::bambu_live_observation::tray_exist_bits_slot_present;
#[cfg(test)]
pub(crate) use crate::bambu_live_usage::{
    classify_live_weight_update, live_identity_is_blocked_by_manual_clear,
    should_auto_clear_live_color_replacement, should_auto_clear_live_slot,
    should_auto_clear_live_unknown_replacement, slot_override_matches_live_unknown,
    LiveWeightDecision,
};
