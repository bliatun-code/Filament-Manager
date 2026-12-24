use crate::backend::database_result::InventoryError;
use crate::backend::filament_database::{
    BambuLiveIntegrationEntryRow, BambuLiveObservedStateRow, FilamentDatabase,
};
use crate::bambu_live_matching::{match_observed_trays, match_with_studio_profiles};
use crate::bambu_live_usage::sync_observed_usage;
use crate::bambu_studio_filament_profiles::{local_lookup, Lookup};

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
        observed.discard_unverified_rack_weights();
        match_observed_trays(db, &overview, observed)?;
        if let Some(finished_at) = db.last_closed_print_at_if_idle(&entry.printer_id)? {
            crate::bambu_live_observation::hide_finished_job_fields(observed, &finished_at);
        }
        crate::bambu_live_observation::project_job_activity(observed);
        crate::bambu_live_usage::project_display_plate(db, &entry.printer_id, observed)?;
        crate::bambu_live_observation::project_tray_metadata_clocks(observed);
    }
    Ok(integrations)
}

pub(crate) fn enrich_with_match_status(
    db: &FilamentDatabase,
    printer_id: &str,
    observed: BambuLiveObservedStateRow,
) -> Result<BambuLiveObservedStateRow, InventoryError> {
    enrich_with_studio_resolver(db, printer_id, observed, local_lookup)
}

pub(crate) fn enrich_with_studio_resolver<R: Into<Lookup>>(
    db: &FilamentDatabase,
    printer_id: &str,
    mut observed: BambuLiveObservedStateRow,
    resolver: impl Fn(&str) -> R,
) -> Result<BambuLiveObservedStateRow, InventoryError> {
    let overview = match db.get_printer_overview(printer_id)? {
        Some(value) => value,
        None => return Ok(observed),
    };

    observed.discard_unverified_rack_weights();
    let idle_profiles =
        crate::bambu_live_usage::restore_idle_profiles(db, &overview, &mut observed)?;
    let studio = match_with_studio_profiles(db, &overview, &mut observed, &resolver)?;
    if !observed.job_details_only {
        sync_observed_usage(db, &overview, &observed, &idle_profiles.confirmed, &studio)?;
    } else {
        crate::bambu_live_usage::attach_existing_plate(db, &overview, &observed)?;
    }
    if (!studio.is_empty()
        || !idle_profiles.confirmed.is_empty()
        || !observed.fresh_rfid_trays.is_empty())
        && let Some(updated) = db.get_printer_overview(printer_id)?
        && updated
            .slots
            .iter()
            .zip(&overview.slots)
            .any(|(new, old)| new.spool_id != old.spool_id)
    {
        match_with_studio_profiles(db, &updated, &mut observed, &resolver)?;
    }
    // Prior plates supplied ranking evidence for this idle update only.
    idle_profiles.clear_transient_hints(&mut observed);
    Ok(observed)
}
