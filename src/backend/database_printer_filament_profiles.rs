//! Resolve the printer's preset against actual used filaments in its recent archived plates.
use super::database_core::FilamentDatabase;
use super::database_printer_models::BambuLiveFileFilament;
use super::database_result::InventoryResult;
use rusqlite::params;

pub enum ArchivedFilamentProfile {
    Missing,
    Ambiguous,
    Unique(BambuLiveFileFilament, String),
}

impl FilamentDatabase {
    pub fn archived_bambu_filament_profile(
        &self,
        printer: &str,
        preset: &str,
        material: &str,
        swatch: &str,
        measured_at: &str,
    ) -> InventoryResult<ArchivedFilamentProfile> {
        self.archived_bambu_filament_profile_where(
            printer,
            preset,
            material,
            swatch,
            measured_at,
            |_| true,
        )
    }

    pub fn archived_bambu_filament_profile_where(
        &self,
        printer: &str,
        preset: &str,
        material: &str,
        swatch: &str,
        measured_at: &str,
        include: impl Fn(&BambuLiveFileFilament) -> bool,
    ) -> InventoryResult<ArchivedFilamentProfile> {
        let mut query = self.connection().prepare(
            "WITH recent AS MATERIALIZED (
                SELECT created_at, payload_json FROM printer_live_events
                WHERE printer_id = ?1 AND created_at <= datetime(?5)
                  AND event_type IN ('LIVE_PRINT_STARTED','LIVE_PRINT_FINISHED')
                ORDER BY created_at DESC, rowid DESC LIMIT 128
             )
             SELECT trim(f.value ->> '$.vendor'), trim(f.value ->> '$.profile_name'), max(created_at)
             FROM recent e, json_each(e.payload_json,'$.job_details.print_plate.filaments') f
             WHERE (e.payload_json ->> '$.job_details.print_plate.file_name') =
                   (e.payload_json ->> '$.job_details.gcode_file')
               AND (e.payload_json ->> '$.job_details.print_plate.plate_index') > 0
               AND length(e.payload_json ->> '$.job_details.print_plate.content_sha256') > 0
               AND (f.value ->> '$.used_g') > 0
               AND trim(f.value ->> '$.profile_id') = ?2 COLLATE NOCASE
               AND trim(f.value ->> '$.material') = ?3 COLLATE NOCASE
               AND trim(f.value ->> '$.color') = ?4 COLLATE NOCASE
               AND length(trim(f.value ->> '$.vendor')) > 0 AND length(trim(f.value ->> '$.profile_name')) > 0
             GROUP BY lower(trim(f.value ->> '$.vendor')), lower(trim(f.value ->> '$.profile_name'))",
        )?;
        let mut rows = query.query(params![
            printer,
            preset.trim(),
            material.trim(),
            swatch.trim(),
            measured_at
        ])?;
        let mut result = ArchivedFilamentProfile::Missing;
        while let Some(row) = rows.next()? {
            let profile = BambuLiveFileFilament {
                vendor: Some(row.get(0)?),
                profile: Some(row.get(1)?),
                material: Some(material.to_owned()),
                color_hex: Some(swatch.to_owned()),
            };
            if include(&profile) {
                if matches!(result, ArchivedFilamentProfile::Unique(..)) {
                    return Ok(ArchivedFilamentProfile::Ambiguous);
                }
                result = ArchivedFilamentProfile::Unique(profile, row.get(2)?);
            }
        }
        Ok(result)
    }
}
