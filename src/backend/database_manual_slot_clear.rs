use crate::backend::bambu_live_settings::bambu_live_integration_setting_key;
use crate::backend::database_ids::new_id;
use crate::backend::database_printer_models::{
    BambuLiveIntegrationRow, BambuLiveObservedStateRow, BambuLiveObservedTrayRow, PrinterAmsSlotRow,
};
use crate::backend::database_result::InventoryResult;
use crate::backend::filament_database::FilamentDatabase;
use crate::backend::inventory_engine::require_fresh_ams_accept_timestamp;
use crate::backend::printer_slot_live_mapping::bambu_live_slot_matches_tray;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct ClearedProfile {
    material: String,
    rgb: String,
    preset: Option<String>,
}

fn profile(tray: &BambuLiveObservedTrayRow) -> Option<ClearedProfile> {
    if !tray.loaded || tray.physical_rfids().next().is_some() {
        return None;
    }
    let material = tray.filament_type.as_deref()?.trim();
    let rgb = tray.color_hex.as_deref()?.trim().strip_prefix('#')?;
    if material.is_empty()
        || ["unknown", "generic", "none", "n/a", "null"]
            .iter()
            .any(|name| material.eq_ignore_ascii_case(name))
        || material.len() > 80
        || rgb.len() != 6
        || !rgb.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let preset = tray.tray_info_idx.as_deref().filter(|p| {
        p.len() <= 64
            && !p.is_empty()
            && p.bytes().all(|b| b.is_ascii_alphanumeric())
            && p.bytes().any(|b| b != b'0')
    });
    Some(ClearedProfile {
        material: material.to_ascii_uppercase(),
        rgb: rgb.to_ascii_uppercase(),
        preset: preset.map(str::to_owned),
    })
}

fn last_physical_profile(
    state: &BambuLiveObservedStateRow,
    ams: &str,
    slot_index: i64,
) -> Option<ClearedProfile> {
    if !state.online
        || !state.mqtt_connected
        || state
            .ams_reading_bits
            .as_deref()
            .is_some_and(|b| b.trim().bytes().any(|c| c != b'0'))
    {
        return None;
    }
    let tray = state
        .trays
        .iter()
        .find(|t| bambu_live_slot_matches_tray(ams, slot_index, t.ams_index, t.tray_index))?;
    let mut old = profile(tray)?;
    let fields = state
        .raw_payload_json
        .as_ref()?
        .get("_bfm_observed_fields")?;
    let clock = |field: &str| {
        fields
            .get(format!(
                "ams_{}_tray_{}_{field}_at",
                tray.ams_index.unwrap_or(0),
                tray.tray_index
            ))?
            .as_str()
    };
    let at = clock("metadata")?;
    if clock("untagged_profile") != Some(at)
        || require_fresh_ams_accept_timestamp(Some(at)).is_err()
    {
        return None;
    }
    if clock("untagged_preset") != Some(at) {
        old.preset = None;
    }
    Some(old)
}

impl FilamentDatabase {
    /// The manual assignment and its physical baseline share one transaction and clear timestamp.
    pub(in crate::backend) fn remember_manually_cleared_profile(
        &self,
        printer: &str,
        slot_id: &str,
    ) -> InventoryResult<()> {
        let conn = self.connection();
        let (ams, slot_index, cleared_at): (String, i64, String) = conn.query_row(
            "SELECT ams_id,slot_index,live_cache_cleared_at FROM ams_slots WHERE id=?1",
            [slot_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let integration = self
            .get_setting(&bambu_live_integration_setting_key(printer))?
            .and_then(|raw| serde_json::from_str::<BambuLiveIntegrationRow>(&raw).ok());
        let old = integration
            .filter(|i| i.enabled)
            .and_then(|i| i.observed_state)
            .and_then(|s| last_physical_profile(&s, &ams, slot_index));
        let details = serde_json::json!({"slot_id":slot_id,"profile":old});
        conn.execute(
            "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
             VALUES(?1,?2,'LIVE_MANUAL_SLOT_CLEARED',?3,?4)",
            params![new_id(), printer, details.to_string(), cleared_at],
        )?;
        Ok(())
    }

    /// The caller has a fresh full physical sample. Only a positively different profile
    /// can supersede this exact manual clear without an observed empty-to-loaded transition.
    pub fn manual_clear_profile_differs(
        &self,
        printer: &str,
        slot: &PrinterAmsSlotRow,
        candidate: &BambuLiveObservedTrayRow,
    ) -> InventoryResult<bool> {
        let Some(cleared_at) = slot.live_cache_cleared_at.as_deref() else {
            return Ok(false);
        };
        if slot.spool_id.is_some()
            || !bambu_live_slot_matches_tray(
                &slot.ams_id,
                slot.slot_index,
                candidate.ams_index,
                candidate.tray_index,
            )
        {
            return Ok(false);
        }
        let Some(new) = profile(candidate) else {
            return Ok(false);
        };
        // Exact comparison uses the existing (printer_id,created_at) index. A second manual
        // clear in the same second supersedes the first, even if it had no physical evidence.
        let previous: Option<String> = self.connection().query_row(
            "SELECT json_extract(e.payload_json,'$.profile') FROM printer_live_events e JOIN ams_slots s ON s.id=?2
             JOIN ams_units u ON u.id=s.ams_id AND u.printer_id=e.printer_id
             WHERE e.printer_id=?1 AND e.created_at=?3 AND e.event_type='LIVE_MANUAL_SLOT_CLEARED'
               AND s.spool_id IS NULL AND s.live_cache_cleared_at=?3
               AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json,'$.slot_id')=?2 END
             ORDER BY e.rowid DESC LIMIT 1",
            params![printer, slot.slot_id, cleared_at],
            |r| r.get::<_,Option<String>>(0),
        ).optional()?.flatten();
        let old = previous.and_then(|s| serde_json::from_str::<ClearedProfile>(&s).ok());
        Ok(old.is_some_and(|old| {
            old.rgb != new.rgb
                || old.material != new.material
                || old
                    .preset
                    .zip(new.preset)
                    .is_some_and(|(old, new)| old != new)
        }))
    }
}
