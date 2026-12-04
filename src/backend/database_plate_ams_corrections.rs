//! An RFID reading adjusts remaining inventory. Its change may cover a known feeder's future
//! plate debit, but it never constitutes print consumption or starts a live session.
use super::{bound_spool, decode, encode, update_spool_weight, FilamentDatabase};
use crate::backend::database_loan_queries::spool_is_outbound_loan_locked;
use crate::backend::database_result::{InventoryError, InventoryResult};
use crate::backend::database_settings::{get_setting, set_setting};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[path = "database_ams_discrepancy.rs"]
pub(crate) mod discrepancy;

#[derive(Clone, Copy)]
pub struct LiveAmsInventoryCorrection<'a> {
    pub printer_id: &'a str,
    pub slot_id: &'a str,
    pub spool_id: &'a str,
    pub matched_rfid: &'a str,
    pub previous_g: Option<i64>,
    pub observed_g: i64,
    pub observed_at: &'a str,
    pub session_id: Option<&'a str>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    at: String,
    grams: i64,
}

fn timestamp(at: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(at, &Rfc3339).ok()
}

fn receipt_key(spool: &str) -> String {
    format!("bambu_ams_inventory_reading:{spool}")
}

fn remember(conn: &Connection, input: &LiveAmsInventoryCorrection<'_>) -> InventoryResult<()> {
    let receipt = Receipt {
        at: input.observed_at.to_owned(),
        grams: input.observed_g,
    };
    let value = serde_json::to_string(&receipt).map_err(|e| InventoryError::Db(e.to_string()))?;
    // An explicit user acceptance can refer to an earlier still-valid AMS snapshot.
    // Its inventory change stands, but a later automatic reading must retain its clock.
    conn.execute("INSERT INTO settings(key,value) VALUES(?1,?2)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value
        WHERE julianday(json_extract(excluded.value,'$.at')) >= julianday(json_extract(settings.value,'$.at'))",
        params![receipt_key(input.spool_id), value])?;
    Ok(())
}

fn review_key(spool: &str) -> String {
    format!("bambu_ams_inventory_reviewed_at:{spool}")
}

fn matches_physical_target(
    conn: &Connection,
    input: &LiveAmsInventoryCorrection<'_>,
) -> InventoryResult<bool> {
    let tag = input.matched_rfid.trim();
    if input.observed_g < 0 || tag.is_empty() || tag.chars().all(|c| c == '0') {
        return Ok(false);
    }
    let previous: Option<Option<i64>> = conn
        .query_row(
            "SELECT COALESCE(f.current_weight_g, f.remaining_g) FROM filament_spools f
         JOIN ams_slots s ON s.spool_id=f.id JOIN ams_units u ON u.id=s.ams_id
         WHERE f.id=?1 AND s.id=?2 AND u.printer_id=?3 AND f.deleted_at IS NULL
           AND f.status IN ('ASSIGNED','IN_USE') AND trim(f.rfid_tag)=?4 COLLATE NOCASE
           AND NOT EXISTS (SELECT 1 FROM filament_spools other
             WHERE other.deleted_at IS NULL AND other.id!=f.id
               AND trim(other.rfid_tag)=?4 COLLATE NOCASE
               AND REPLACE(REPLACE(UPPER(TRIM(COALESCE(other.status,''))),'-','_'),' ','_')
                   NOT IN ('LOST','MISSING','DELETED','BORROWED','LOANED_OUT','LOANED'))",
            params![input.spool_id, input.slot_id, input.printer_id, tag],
            |r| r.get(0),
        )
        .optional()?;
    Ok(previous == Some(input.previous_g) && !spool_is_outbound_loan_locked(conn, input.spool_id)?)
}

impl FilamentDatabase {
    /// Claim the actual sample time before applying contextual plausibility rules. A raw weight
    /// declined while idle must not become fresh just because a job starts on the next heartbeat.
    pub fn claim_live_ams_sample(
        &self,
        input: &LiveAmsInventoryCorrection<'_>,
    ) -> InventoryResult<bool> {
        let claim = |conn: &Connection| {
            let Some(at) = timestamp(input.observed_at) else {
                return Ok(false);
            };
            if !matches_physical_target(conn, input)? {
                return Ok(false);
            }
            let key = review_key(input.spool_id);
            if get_setting(conn, &key)?
                .as_deref()
                .and_then(timestamp)
                .is_some_and(|seen| at <= seen)
            {
                return Ok(false);
            }
            if let Some(last) = get_setting(conn, &receipt_key(input.spool_id))? {
                let last: Receipt =
                    serde_json::from_str(&last).map_err(|e| InventoryError::Db(e.to_string()))?;
                if timestamp(&last.at).is_none_or(|seen| at <= seen) {
                    return Ok(false);
                }
            }
            set_setting(conn, &key, input.observed_at)?;
            Ok(true)
        };
        if self.connection().is_autocommit() {
            self.with_inventory_transaction(claim)
        } else {
            claim(self.connection())
        }
    }

    pub fn live_session_has_ams_coverage(
        &self,
        printer_id: &str,
        session_key: &str,
        spool_id: &str,
    ) -> InventoryResult<bool> {
        let conn = self.connection();
        let Some(id) = super::find_active_live_usage_session(conn, printer_id, session_key)? else {
            return Ok(false);
        };
        // Separately recorded inventory reductions can prevent an early-job rebound without
        // treating the roll as having a booked consumption line.
        Ok(conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM printer_live_usage_sessions u,
                 json_each(u.plate_evidence_json,'$.ams_net_decrease_g') credit
                 WHERE u.id=?1 AND u.finished_at IS NULL AND credit.key=?2 AND credit.value>0)",
            params![id, spool_id],
            |r| r.get(0),
        )?)
    }

    /// Call after the printer has authenticated this exact roll and accepted the fresh AMS estimate.
    /// Returns true only when this call actually changed the assigned roll's inventory weight.
    pub fn apply_live_ams_inventory_correction(
        &self,
        input: LiveAmsInventoryCorrection<'_>,
    ) -> InventoryResult<bool> {
        let apply = |conn: &Connection| {
            let Some(at) = timestamp(input.observed_at) else {
                return Ok(false);
            };
            if !matches_physical_target(conn, &input)? {
                return Ok(false);
            }
            let reviewed = get_setting(conn, &review_key(input.spool_id))?;
            if reviewed
                .as_deref()
                .and_then(timestamp)
                .is_some_and(|seen| at < seen)
            {
                return Ok(false);
            }
            let assessment = discrepancy::assessment(conn, &input)?;
            let last = get_setting(conn, &receipt_key(input.spool_id))?
                .map(|v| serde_json::from_str::<Receipt>(&v))
                .transpose()
                .map_err(|e| InventoryError::Db(e.to_string()))?;
            if let Some(last) = last {
                if timestamp(&last.at).is_none_or(|seen| at <= seen) {
                    return Ok(false);
                }
                // A new status timestamp can repeat the old percentage after the plate debit.
                // Keep its clock, without restoring the old grams in physical inventory.
                if last.grams == input.observed_g
                    && !assessment.as_ref().is_some_and(|s| s.confirmed)
                {
                    remember(conn, &input)?;
                    return Ok(false);
                }
            }
            if input.previous_g == Some(input.observed_g) {
                remember(conn, &input)?;
                return Ok(false);
            }
            update_spool_weight(
                conn,
                input.spool_id,
                Some(input.observed_g),
                Some(input.observed_g),
            )?;
            if let Some(e) = &assessment
                && let Some(coverage_g) = e.coverage
            {
                record_live_ams_correction(
                    conn,
                    &LiveAmsInventoryCorrection {
                        // The older physical discrepancy predates this job. Only a change actually
                        // seen on its own feeder can cover any portion of its file debit.
                        previous_g: Some(input.observed_g + coverage_g),
                        session_id: e.session.as_deref(),
                        ..input
                    },
                )?;
            } else {
                record_live_ams_correction(conn, &input)?;
            }
            if let Some(e) = assessment {
                discrepancy::baseline(conn, &input, e.nominal, e.session.as_deref())?;
            }
            Ok(true)
        };
        if self.connection().is_autocommit() {
            self.with_inventory_transaction(apply)
        } else {
            apply(self.connection())
        }
    }
}

/// Called within the same transaction as a validated automatic or explicitly accepted inventory
/// update. The caller already checked the slot, RFID, observation and original inventory value.
pub(crate) fn record_live_ams_correction(
    conn: &Connection,
    input: &LiveAmsInventoryCorrection<'_>,
) -> InventoryResult<()> {
    remember(conn, input)?;
    let Some(previous) = input.previous_g else {
        return Ok(());
    };
    if previous == input.observed_g {
        return Ok(());
    }
    let session: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT id,plate_evidence_json FROM printer_live_usage_sessions
         WHERE printer_id=?1 AND status='RUNNING' AND finished_at IS NULL
           AND (id=?2 OR (?2 IS NULL AND 1=(SELECT COUNT(*) FROM printer_live_usage_sessions
                 WHERE printer_id=?1 AND finished_at IS NULL)))
           AND julianday(started_at)<=julianday(?3)
           AND julianday(?3)<=julianday(last_seen_at,'+3 minutes')",
            params![input.printer_id, input.session_id, input.observed_at],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, raw)) = session else {
        return Ok(());
    };
    let mut data = decode(raw.as_deref())?;
    let first = data
        .first_feeder_at
        .get(input.slot_id)
        .and_then(|spools| spools.get(input.spool_id));
    if bound_spool(&data, input.slot_id) != Some(input.spool_id)
        || !first
            .and_then(|first| timestamp(first))
            .zip(timestamp(input.observed_at))
            .is_some_and(|(first, at)| first <= at)
    {
        return Ok(());
    }
    *data
        .ams_net_decrease_g
        .entry(input.spool_id.to_owned())
        .or_default() += previous - input.observed_g;
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=?2 WHERE id=?1",
        params![id, encode(&data)?],
    )?;
    Ok(())
}
