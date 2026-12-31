//! Complete the usage ledger of an already successful print. This path never
//! updates inventory, fractional balances, AMS receipts or current slot assignments.
use super::{
    allocations, decode, new_id, whole_grams, BambuPrintPlate, Evidence, FilamentDatabase, Plan,
};
use crate::backend::{
    bambu_print_plate::{member_index, task_archive_name, valid_file_name},
    database_printer_live_events::insert_printer_live_event,
    database_result::{InventoryError, InventoryResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeSet;

#[path = "database_plate_history_auto.rs"]
mod automatic;
pub(crate) use automatic::recover_finished_plate;
#[path = "database_plate_history_rfid.rs"]
mod rfid;
#[path = "database_plate_history_sources.rs"]
pub(super) mod sources;

fn invalid() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "common.invalid_request",
        message: "No matching completed print with missing usage".into(),
    }
}

fn base(name: &str) -> &str {
    let stem = &name[..name.len() - 4];
    if stem.to_ascii_lowercase().ends_with(".gcode") {
        &stem[..stem.len() - 6]
    } else {
        stem
    }
}

fn witnessed_job(name: &str, data: &Evidence) -> Option<(String, i64, i64)> {
    let run = data.execution.as_ref()?;
    let expected = task_archive_name(name)?;
    let file = run.file.as_deref()?;
    let plate = run.plate.filter(|n| *n > 0)?;
    let layers = run.layers.filter(|n| *n > 0)?;
    if !(member_index(file) == Some(plate)
        || valid_file_name(file) && base(file) == base(&expected))
        || data.conflict
        || !data.feeder_uncertainty.is_empty()
        || data.feeders.is_empty()
    {
        return None;
    }
    let mut rolls = BTreeSet::new();
    for (slot, ids) in &data.feeders {
        if slot.trim().is_empty()
            || ids.is_empty()
            || ids
                .iter()
                .any(|id| id.trim().is_empty() || !rolls.insert(id))
            || data.feeders.len() > 1 && !data.mapped_slots.values().any(|mapped| mapped == slot)
        {
            return None;
        }
    }
    Some((expected, plate, layers))
}

// Resolve only a working copy. The original feeder IDs and their clocks stay
// in the receipt, and live settlement keeps its single-registration rule.
fn resolve_feeders(
    conn: &Connection,
    session: &str,
    data: &mut Evidence,
    plan: Option<&Plan>,
) -> rusqlite::Result<bool> {
    if data.feeders.values().all(|ids| ids.len() == 1) {
        return Ok(data.observed_from_start());
    }
    // A fully witnessed single feeder already has an unambiguous allocation
    // when the original file contains just one used filament.
    let single =
        data.observed_from_start() && data.feeders.len() == 1 && data.mapped_slots.is_empty();
    if !single
        && (data.mapped_slots.len() != data.feeders.len()
            || data
                .mapped_slots
                .iter()
                .any(|(id, slot)| *id < 1 || !data.feeders.contains_key(slot))
            || plan.is_some_and(|plan| {
                plan.filament_mg
                    .iter()
                    .any(|(id, mg)| *mg > 0 && !data.mapped_slots.contains_key(id))
            }))
    {
        return Ok(false);
    }
    rfid::resolve(conn, session, data, false)
}

/// Offer only recoverable jobs, without exposing evidence or roll IDs to the client.
/// The write transaction independently rechecks these conditions and the actual plate.
pub(crate) fn recovery_layers(
    conn: &Connection,
    session: &str,
    name: Option<&str>,
    raw: Option<&str>,
) -> rusqlite::Result<Option<i64>> {
    let (Some(name), Some(raw)) = (name, raw) else {
        return Ok(None);
    };
    let Ok(mut data) = decode(Some(raw)) else {
        return Ok(None);
    };
    if data.plan.is_some() || data.file_usage_settled || data.history_only {
        return Ok(None);
    }
    let Some((_, _, layers)) = witnessed_job(name, &data) else {
        return Ok(None);
    };
    if !resolve_feeders(conn, session, &mut data, None)? {
        return Ok(None);
    }
    let mut exists =
        conn.prepare_cached("SELECT 1 FROM filament_spools WHERE id=?1 AND deleted_at IS NULL")?;
    for roll in data.feeders.values().flatten() {
        if !exists.exists([roll])? {
            return Ok(None);
        }
    }
    Ok(Some(layers))
}

struct Allocation {
    plan: Plan,
    parts: std::collections::BTreeMap<String, i64>,
}

// The read-only preview and the final transaction use identical validation.
// None means the exact plan was already recorded, never a second debit.
fn checked_allocation(
    conn: &Connection,
    printer: &str,
    session: &str,
    plate: &BambuPrintPlate,
    layers: i64,
) -> InventoryResult<Option<Allocation>> {
    let plan = Plan::from_plate(plate)
        .filter(|p| {
            p.total_mg > 0
                && p.sha256.len() == 64
                && p.sha256.bytes().all(|b| b.is_ascii_hexdigit())
                && valid_file_name(&plate.file_name)
                && layers > 0
        })
        .ok_or_else(invalid)?;
    let (name, raw, empty) = conn.query_row(
                "SELECT job_name,plate_evidence_json,
                    total_used_g=0 AND plate_usage_source IS NULL AND plate_estimated_mg IS NULL
                    AND NOT EXISTS(SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=?2)
                 FROM printer_live_usage_sessions
                 WHERE printer_id=?1 AND id=?2 AND status='COMPLETED' AND success=1
                    AND source='BAMBU_LIVE' AND julianday(finished_at) IS NOT NULL
                    AND job_name IS NOT NULL AND plate_evidence_json IS NOT NULL",
                params![printer,session], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?))
            ).optional()?.ok_or_else(invalid)?;
    let mut data = decode(Some(&raw))?;
    let (expected, index, recorded_layers) = witnessed_job(&name, &data).ok_or_else(invalid)?;
    if base(&plate.file_name) != base(&expected) || index != plan.plate || recorded_layers != layers
    {
        return Err(invalid());
    }
    if data.history_only && data.file_usage_settled && data.plan.as_ref() == Some(&plan) {
        return Ok(None);
    }
    if !empty
        || data.plan.is_some()
        || data.file_usage_settled
        || data.history_only
        || !resolve_feeders(conn, session, &mut data, Some(&plan))?
    {
        return Err(invalid());
    }
    let allocation = complete_allocation(conn, &data, plan)?.ok_or_else(invalid)?;
    Ok(Some(allocation))
}

fn complete_allocation(
    conn: &Connection,
    data: &Evidence,
    plan: Plan,
) -> InventoryResult<Option<Allocation>> {
    // Use the unique feeders witnessed at the time, even if the user
    // has moved them since. Never distribute an unknown remainder.
    let parts = allocations(data, &plan, plan.total_mg, true);
    let count = plan.filament_mg.values().filter(|mg| **mg > 0).count();
    if count == 0
        || parts.len() != count
        || data.feeders.len() != count
        || (plan.filament_mg.values().sum::<i64>() - plan.total_mg).abs() > 10 * count as i64
        || parts.values().sum::<i64>() != plan.total_mg
    {
        return Ok(None);
    }

    for id in parts.keys() {
        if !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM filament_spools WHERE id=?1 AND deleted_at IS NULL)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(None);
        }
    }
    Ok(Some(Allocation { plan, parts }))
}

impl FilamentDatabase {
    /// The caller obtained the plate and its layer count from a bounded, parsed
    /// archive, never from client-supplied estimates. Return false for a repeat.
    pub fn record_missing_print_usage(
        &self,
        printer: &str,
        session: &str,
        plate: &BambuPrintPlate,
        layers: i64,
        picture: Option<&[u8]>,
    ) -> InventoryResult<bool> {
        self.record_usage_when(printer, session, plate, layers, picture, |_| Ok(()))
    }

    fn record_usage_when(
        &self,
        printer: &str,
        session: &str,
        plate: &BambuPrintPlate,
        layers: i64,
        picture: Option<&[u8]>,
        check: impl FnOnce(&Self) -> InventoryResult<()>,
    ) -> InventoryResult<bool> {
        self.with_write_transaction(|db| {
            let conn = db.connection();
            let Some(allocation) = checked_allocation(conn, printer, session, plate, layers)?
            else {
                return Ok(false);
            };
            check(db)?;
            record_allocation(conn, printer, session, allocation, None)?;
            if db
                .get_bambu_live_integration(printer)?
                .is_some_and(|cfg| cfg.enabled && cfg.media_enabled)
            {
                db.archive_project_plate(printer, plate, picture)?;
            }
            Ok(true)
        })
    }
}

// Both manual and automatic recovery use this history-only ledger. Never call
// the live balance settlement for an already observed historical allocation.
fn record_allocation(
    conn: &Connection,
    printer: &str,
    session: &str,
    Allocation { plan, parts }: Allocation,
    resolution: Option<serde_json::Value>,
) -> InventoryResult<()> {
    let mut cumulative = 0;
    for (spool, mg) in &parts {
        let before = whole_grams(cumulative);
        cumulative += *mg;
        let changed = conn.execute(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             SELECT ?1,?2,?3,?4,?5 FROM filament_spools WHERE id=?3 AND deleted_at IS NULL",
            params![new_id(),session,spool,whole_grams(cumulative)-before,mg],
        )?;
        if changed != 1 {
            return Err(invalid());
        }
    }
    let encoded = serde_json::to_string(&plan).map_err(|e| InventoryError::Db(e.to_string()))?;
    let changed = conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_usage_source='plate', plate_estimated_mg=?2,
            total_used_g=?3, plate_evidence_json=json_set(plate_evidence_json,
                '$.plan',json(?4),'$.file_usage_settled',json('true'),'$.history_only',json('true'))
         WHERE id=?1 AND plate_usage_source IS NULL AND total_used_g=0",
        params![session, plan.total_mg, whole_grams(plan.total_mg), encoded],
    )?;
    if changed != 1 {
        return Err(invalid());
    }
    let mut receipt = serde_json::json!({
        "session_id":session,"source":"plate","accounting":"history_only",
        "plate_index":plan.plate,"plan_mg":plan.total_mg,"estimated_mg":plan.total_mg,
        "attributed_job_g":whole_grams(plan.total_mg),"inventory_debited_g":0,
        "extra_attributed_g":0,"unallocated_mg":0,"unallocated_g":0
    });
    if let Some(proof) = resolution {
        let changed = conn.execute(
            "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,
             '$.conflict',json('false'),'$.conflict_resolution',json(?2))
             WHERE id=?1 AND json_extract(plate_evidence_json,'$.conflict')=1",
            params![session, proof.to_string()],
        )?;
        if changed != 1 {
            return Err(invalid());
        }
        receipt["conflict_resolution"] = proof;
    }
    insert_printer_live_event(conn, printer, "LIVE_PLATE_USAGE_SETTLED", &receipt)
}
