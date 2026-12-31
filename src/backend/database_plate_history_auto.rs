//! A re-sliced job can initially carry the preceding print's archive. Only resolve
//! that specific conflict, inside the transaction closing the physical execution.
use super::{
    base, complete_allocation, decode, record_allocation, rfid, witnessed_job, BambuPrintPlate,
    Evidence, InventoryResult, Plan,
};
use crate::backend::{
    bambu_print_plate::valid_file_name,
    database_printer_models::{
        BambuLiveJobDetails, BambuLiveJobTrayKind, BambuLiveObservedStateRow,
    },
    database_printer_usage_sessions::{
        execution_base_key, execution_time, provisional_live_execution_key,
    },
    database_project_library::digest,
    integrated_ams::packed_slot,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
struct Start {
    subtask_id: String,
    subtask_name: String,
    job_details: BambuLiveJobDetails,
}

struct Run {
    printer: String,
    name: String,
    key: String,
    start: String,
    end: String,
    raw: String,
}

impl Run {
    fn confirmed_start(
        &self,
        conn: &Connection,
        report: &BambuLiveObservedStateRow,
        job: &BambuLiveJobDetails,
        data: &Evidence,
    ) -> rusqlite::Result<bool> {
        let mut query = conn.prepare(
            "SELECT payload_json FROM printer_live_events
             WHERE printer_id=?1 AND event_type='LIVE_PRINT_STARTED'
               AND created_at BETWEEN datetime(?2) AND datetime(?3) LIMIT 2",
        )?;
        let mut events = query.query(params![self.printer, self.start, self.end])?;
        let Some(row) = events.next()? else {
            return Ok(false);
        };
        let Ok(first) = serde_json::from_str::<Start>(&row.get::<_, String>(0)?) else {
            return Ok(false);
        };
        let (Some(before), Some(after)) = (&first.job_details.tray_mapping, &job.tray_mapping)
        else {
            return Ok(false);
        };
        let mapping_in_run = execution_time(&self.start)
            .zip(execution_time(&self.end))
            .zip(after.observed_at.as_deref().and_then(execution_time))
            .is_some_and(|((start, end), at)| (start..=end).contains(&at));
        if events.next()?.is_some()
            || provisional_live_execution_key(&self.key)
            || execution_base_key(&self.key) != format!("subtask:{}", first.subtask_id)
            || report.subtask_id.as_ref() != Some(&first.subtask_id)
            || first.subtask_name != self.name
            || first.job_details.current_layer != Some(0)
            || first.job_details.gcode_file != job.gcode_file
            || first.job_details.plate_index != job.plate_index
            || first
                .job_details
                .total_layers
                .is_some_and(|n| Some(n) != job.total_layers)
            || first
                .job_details
                .gcode_start_time
                .is_some_and(|t| Some(t) != job.gcode_start_time)
            || before.observed_at.as_ref() != Some(&self.start)
            || !mapping_in_run
            || before.slots != after.slots
            || before.source != after.source
            || data.mapped_slots.len() != data.feeders.len()
        {
            return Ok(false);
        }
        // Compare physical coordinates, never the spool currently assigned to a slot.
        for (filament, slot) in &data.mapped_slots {
            let Some(tray) = usize::try_from(*filament)
                .ok()
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| after.slots.get(i))
            else {
                return Ok(false);
            };
            let (Some(unit), Some(index)) = (tray.ams_index, tray.tray_index) else {
                return Ok(false);
            };
            if tray.kind != BambuLiveJobTrayKind::Ams
                || packed_slot(unit, index).is_none()
                || *slot != format!("{}_ams_{}_slot_{}", self.printer, unit + 1, index + 1)
                || data.feeders.get(slot).is_none_or(|ids| ids.len() != 1)
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn confirmed_archives(
        &self,
        conn: &Connection,
        old: &Plan,
        plate: &BambuPrintPlate,
    ) -> rusqlite::Result<bool> {
        // The discarded plan must belong to a different, already closed job. A
        // matching basename or layer count alone cannot distinguish reprints.
        let prior: Option<String> = conn
            .query_row(
                "SELECT json_extract(plate_evidence_json,'$.plan') FROM printer_live_usage_sessions
             WHERE printer_id=?1 AND source='BAMBU_LIVE' AND job_name=?2
               AND status IN ('FAILED','COMPLETED') AND plate_usage_source IS NOT NULL
               AND julianday(finished_at)<julianday(?3) AND json_valid(plate_evidence_json)
               AND NOT coalesce(json_extract(plate_evidence_json,'$.conflict'),0)
               AND json_extract(plate_evidence_json,'$.plan.plate')=?4
             ORDER BY julianday(finished_at) DESC LIMIT 1",
                params![self.printer, self.name, self.start, old.plate],
                |r| r.get(0),
            )
            .optional()?;
        if prior
            .and_then(|raw| serde_json::from_str::<Plan>(&raw).ok())
            .as_ref()
            != Some(old)
        {
            return Ok(false);
        }
        // Archiving deduplicates by content. An old row cannot prove a fresh
        // download during this execution. Reject competing reads too.
        let mut query = conn.prepare(
            "SELECT digest,metadata FROM project_plate_archive WHERE printer_id=?1
             AND captured_at BETWEEN datetime(?2) AND datetime(?3) LIMIT 2",
        )?;
        let mut rows = query.query(params![self.printer, self.start, self.end])?;
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        let archived = serde_json::from_str::<BambuPrintPlate>(&row.get::<_, String>(1)?).ok();
        Ok(row.get::<_, String>(0)? == plate.content_sha256
            && archived.as_ref() == Some(plate)
            && rows.next()?.is_none())
    }
}

pub(crate) fn recover_finished_plate(
    conn: &Connection,
    session: &str,
    report: &BambuLiveObservedStateRow,
    finished: &str,
) -> InventoryResult<()> {
    let Some(job) = report.job_details.as_ref() else {
        return Ok(());
    };
    let Some(plate) = job.print_plate.as_ref() else {
        return Ok(());
    };
    let fresh = execution_time(finished)
        .zip(report.last_seen_at.as_deref().and_then(execution_time))
        .is_some_and(|(end, seen)| {
            (time::Duration::ZERO..=time::Duration::minutes(3)).contains(&(seen - end))
        });
    if !report.online
        || !report.mqtt_connected
        || report.job_details_only
        || !matches!(report.gcode_state.as_deref(), Some("FINISH" | "FINISHED"))
        || report.progress_percent != Some(100)
        || !fresh
        || job.current_layer != job.total_layers
        || job.plate_index != Some(plate.plate_index)
        || !digest(&plate.content_sha256)
        || !valid_file_name(&plate.file_name)
    {
        return Ok(());
    }
    let candidate = conn.query_row(
        "SELECT printer_id,job_name,session_key,started_at,finished_at,plate_evidence_json
         FROM printer_live_usage_sessions WHERE id=?1 AND source='BAMBU_LIVE'
           AND status='COMPLETED' AND success=1 AND finished_at=?2 AND job_name=?3
           AND plate_usage_source IS NULL AND plate_estimated_mg IS NULL AND total_used_g=0
           AND json_extract(plate_evidence_json,'$.conflict')=1
           AND json_type(plate_evidence_json,'$.superseded_plan')='object'
           AND NOT EXISTS(SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=?1)
           AND NOT EXISTS(SELECT 1 FROM printer_live_events e WHERE e.printer_id=printer_live_usage_sessions.printer_id
              AND event_type='LIVE_PLATE_USAGE_SETTLED' AND json_valid(payload_json)
              AND json_extract(payload_json,'$.session_id')=?1)",
        params![session, finished, report.subtask_name],
        |r| Ok(Run {
            printer: r.get(0)?,
            name: r.get(1)?,
            key: r.get(2)?,
            start: r.get(3)?,
            end: r.get(4)?,
            raw: r.get(5)?,
        }),
    ).optional()?;
    let Some(run) = candidate else { return Ok(()) };
    let mut data = decode(Some(&run.raw))?;
    let (Some(old), Some(plan)) = (data.superseded_plan.take(), Plan::from_plate(plate)) else {
        return Ok(());
    };
    if data.file_usage_settled
        || data.history_only
        || data.rfid_linked
        || !data.rfid_pending_mg.is_empty()
        || data.plan.as_ref() != Some(&plan)
        || plan.total_mg <= 0
        || plan
            .filament_mg
            .iter()
            .any(|(id, mg)| *mg > 0 && !data.mapped_slots.contains_key(id))
        || !digest(&old.sha256)
        || old.plate != plan.plate
        || old.sha256 == plan.sha256
        || data
            .execution
            .as_ref()
            .is_none_or(|r| r.file != job.gcode_file)
        || data.start_time != job.gcode_start_time
    {
        return Ok(());
    }

    // Clear only on the validation copy. The original stays conflicted unless
    // every check succeeds and the history-only receipt commits.
    data.conflict = false;
    let Some((expected, index, layers)) = witnessed_job(&run.name, &data) else {
        return Ok(());
    };
    if base(&plate.file_name) != base(&expected)
        || index != plan.plate
        || Some(layers) != job.total_layers
        || !run.confirmed_start(conn, report, job, &data)?
        || !run.confirmed_archives(conn, &old, plate)?
        || !rfid::resolve(conn, session, &mut data, true)?
    {
        return Ok(());
    }
    let Some(allocation) = complete_allocation(conn, &data, plan)? else {
        return Ok(());
    };
    if data
        .ams_net_decrease_g
        .keys()
        .any(|id| !allocation.parts.contains_key(id))
    {
        return Ok(());
    }
    record_allocation(
        conn,
        &run.printer,
        session,
        allocation,
        Some(json!({
            "decision":"verified_archive_rfid","previous_conflict":true,
            "superseded_sha256":old.sha256,"archive_sha256":plate.content_sha256,
            "finished_at":run.end,"feeders":data.feeders.len()
        })),
    )
}
