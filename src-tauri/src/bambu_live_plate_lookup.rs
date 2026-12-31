use super::{fetch_print_plate, PrinterObserver};
use crate::backend::bambu_print_plate::{
    member_index, task_archive_name, valid_file_name, BambuPrintPlate, BambuPrintPlateFilament,
};
use crate::backend::database_printer_models::{
    BambuLiveFileFilament, BambuLiveJobDetails, BambuLiveJobTrayKind, BambuLiveObservedStateRow,
    BambuLiveObservedTrayRow,
};
use crate::bambu_live_observation::{
    is_aborted_print_phase, is_live_print_running, observed_field_is_fresh,
};
use std::time::Duration;
use tokio::{sync::watch, task::JoinHandle, time::Instant};

#[derive(Clone, PartialEq)]
pub(super) struct PlateRequest {
    pub(super) name: String,
    pub(super) index: Option<i64>,
    pub(super) total_layers: Option<i64>,
    pub(super) inferred: bool,
}

impl PlateRequest {
    pub(super) fn from_job(job: &BambuLiveJobDetails, label: Option<&str>) -> Option<Self> {
        let file = job.gcode_file.as_deref()?;
        if valid_file_name(file) {
            return Some(Self {
                name: file.to_owned(),
                index: job.plate_index,
                total_layers: job.total_layers.filter(|_| job.plate_index.is_none()),
                inferred: false,
            });
        }
        let index = member_index(file)?;
        if job.plate_index.is_some_and(|i| i != index) {
            return None;
        }
        Some(Self {
            name: task_archive_name(label?)?,
            index: Some(index),
            total_layers: Some(job.total_layers.filter(|n| *n > 0)?),
            inferred: true,
        })
    }

    pub(super) fn alternate(&self) -> Option<String> {
        if !self.inferred || self.name.to_ascii_lowercase().ends_with(".gcode.3mf") {
            return None;
        }
        let name = format!("{}.gcode.3mf", self.name.strip_suffix(".3mf")?);
        valid_file_name(&name).then_some(name)
    }

    pub(super) fn matches(&self, plate: &BambuPrintPlate) -> bool {
        self.index.is_none_or(|i| i == plate.plate_index)
            && (plate.file_name == self.name || self.alternate().as_ref() == Some(&plate.file_name))
    }

    fn ready_to_download(&self, state: &BambuLiveObservedStateRow) -> bool {
        // With only plate_N.gcode the archive name comes from the task title.
        // During upload the previous slice can still occupy that path, even
        // with exactly the same layer count. PREPARE can already report 2%.
        if !self.inferred {
            return true;
        }
        if state.gcode_state.as_deref() != Some("RUNNING") {
            return false;
        }
        match state.job_details.as_ref().and_then(|job| job.current_layer) {
            Some(layer) => layer > 0 && observed_field_is_fresh(state, "job_details/current_layer"),
            None => {
                state
                    .progress_percent
                    .is_some_and(|p| (1..100).contains(&p))
                    && observed_field_is_fresh(state, "progress_percent_at")
            }
        }
    }
}

/// The worker belongs to one printer subscription. Never reuse an archive solely
/// because a different execution has the same file name on the printer.
#[derive(Default)]
pub(super) struct PlateLookup {
    file: Option<PlateRequest>,
    download: Option<JoinHandle<Result<BambuPrintPlate, String>>>,
    retry_at: Option<Instant>,
}

impl Drop for PlateLookup {
    fn drop(&mut self) {
        if let Some(task) = self.download.take() {
            task.abort();
        }
    }
}

impl PlateLookup {
    #[cfg(test)]
    pub(super) fn from_download(
        file_name: &str,
        total_layers: Option<i64>,
        download: JoinHandle<Result<BambuPrintPlate, String>>,
    ) -> Self {
        Self {
            file: Some(PlateRequest {
                name: file_name.to_owned(),
                index: None,
                total_layers,
                inferred: false,
            }),
            download: Some(download),
            retry_at: None,
        }
    }

    pub(super) fn has_result(&self) -> bool {
        self.download.as_ref().is_some_and(JoinHandle::is_finished)
    }
    pub(super) async fn update(
        &mut self,
        state: &mut BambuLiveObservedStateRow,
        previous: Option<&BambuLiveObservedStateRow>,
        observer: &PrinterObserver,
        stop: &mut watch::Receiver<bool>,
    ) {
        let file = state
            .job_details
            .as_ref()
            .and_then(|job| PlateRequest::from_job(job, state.subtask_name.as_deref()));
        let running = is_live_print_running(state);
        let phase = state.gcode_state.as_deref();
        let terminal =
            matches!(phase, Some("FINISH" | "FINISHED")) || is_aborted_print_phase(phase);
        let new_execution = previous.is_some_and(|old| {
            if crate::bambu_live_observation::explicit_execution_change(state, old)
                || (!is_live_print_running(old) && running)
                || old
                    .subtask_name
                    .as_ref()
                    .zip(state.subtask_name.as_ref())
                    .is_some_and(|(a, b)| a != b)
                || (matches!(
                    old.gcode_state.as_deref(),
                    Some("RUNNING" | "PAUSE" | "PAUSED")
                ) && matches!(
                    state.gcode_state.as_deref(),
                    Some("PREPARE" | "PREPARING" | "SLICING")
                ))
            {
                return true;
            }
            old.job_details
                .as_ref()
                .zip(state.job_details.as_ref())
                .is_some_and(|(a, b)| {
                    fn changed<T: PartialEq>(a: &Option<T>, b: &Option<T>) -> bool {
                        matches!((a,b), (Some(old),Some(new)) if old != new)
                    }
                    changed(&a.gcode_start_time, &b.gcode_start_time)
                        || changed(&a.subtask_id, &b.subtask_id)
                        || changed(&a.task_id, &b.task_id)
                        || changed(&a.job_id, &b.job_id)
                        || changed(&a.project_id, &b.project_id)
                })
        });
        let reset = self.file != file || new_execution;
        if reset {
            // A later MQTT index may confirm the plate already found by layer count.
            // Keep its metadata only within the same subscription, execution and file.
            let confirmation = match (&self.file, &file) {
                (Some(old), Some(new))
                    if !new_execution && old.name == new.name && old.index.is_none() =>
                {
                    new.index
                }
                _ => None,
            };
            *self = Self::default();
            self.file = file.clone();
            if let Some(details) = state.job_details.as_mut() {
                details.print_plate = confirmation.and_then(|index| {
                    details
                        .print_plate
                        .take()
                        .or_else(|| previous?.job_details.as_ref()?.print_plate.clone())
                        .filter(|plate| {
                            plate.plate_index == index
                                && Some(&plate.file_name) == details.gcode_file.as_ref()
                        })
                });
                details.planned_weight_g = None;
            }
        }
        let ready = file
            .as_ref()
            .is_some_and(|request| request.ready_to_download(state));
        if let (Some(request), Some(details)) = (file, state.job_details.as_mut()) {
            if !reset && details.print_plate.is_none() {
                details.print_plate = previous
                    .and_then(|old| old.job_details.as_ref())
                    .filter(|old| {
                        PlateRequest::from_job(
                            old,
                            previous.and_then(|p| p.subtask_name.as_deref()),
                        )
                        .as_ref()
                            == Some(&request)
                    })
                    .and_then(|old| old.print_plate.clone());
            }
            if details.print_plate.is_none()
                && ready
                && running
                && !terminal
                && self.download.is_none()
                && self.retry_at.is_none_or(|at| Instant::now() >= at)
            {
                let context = observer.clone();
                let cancel = stop.clone();
                self.download = Some(tokio::spawn(async move {
                    fetch_print_plate(&context, &request, cancel).await
                }));
            }
            // Most jobs finish long after the background read. A fast cancellation
            // may arrive first; collect its already-running bounded read before closing the ledger.
            if details.print_plate.is_none()
                && self
                    .download
                    .as_ref()
                    .is_some_and(|task| terminal || task.is_finished())
                && let Some(mut task) = self.download.take()
            {
                tokio::select! {
                    biased;
                    _ = stop.changed() => { task.abort(); }
                    result = &mut task => {
                        if let Ok(Ok(plate)) = result {
                            details.print_plate = Some(plate);
                        } else {
                            self.retry_at = Some(Instant::now() + Duration::from_secs(60));
                        }
                    }
                }
            }
        }
        bind_file_filaments(state, previous);
    }
}

fn compatible(filament: &BambuPrintPlateFilament, tray: &BambuLiveObservedTrayRow) -> bool {
    let compatible_pair =
        |a: Option<&str>, b: Option<&str>| a.zip(b).is_none_or(|(x, y)| x.eq_ignore_ascii_case(y));
    compatible_pair(
        filament.profile_id.as_deref(),
        tray.tray_info_idx.as_deref(),
    ) && compatible_pair(filament.material.as_deref(), tray.filament_type.as_deref())
        && (consistent_color(filament, tray) || same_preset(filament, tray))
}

fn same_preset(filament: &BambuPrintPlateFilament, tray: &BambuLiveObservedTrayRow) -> bool {
    filament
        .profile_id
        .as_ref()
        .zip(tray.tray_info_idx.as_ref())
        .is_some_and(|(a, b)| !a.trim().is_empty() && a.eq_ignore_ascii_case(b))
}

fn consistent_color(filament: &BambuPrintPlateFilament, tray: &BambuLiveObservedTrayRow) -> bool {
    filament
        .color
        .as_deref()
        .zip(tray.color_hex.as_deref())
        .is_none_or(|(file, live)| {
            crate::bambu_live_matching::live_color_matches_swatch(Some(live), Some(file))
        })
}

fn mapped_to_tray(
    filament: &BambuPrintPlateFilament,
    map: &crate::backend::database_printer_models::BambuLiveJobTrayMapping,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    let Some(mapped) = filament
        .filament_id
        .checked_sub(1)
        .and_then(|n| usize::try_from(n).ok())
        .and_then(|n| map.slots.get(n))
    else {
        return false;
    };
    match mapped.kind {
        BambuLiveJobTrayKind::Ams => {
            mapped.ams_index == tray.ams_index && mapped.tray_index == Some(tray.tray_index)
        }
        BambuLiveJobTrayKind::External => {
            tray.ams_index.is_none() && Some(tray.tray_index) == mapped.ams_index
        }
        _ => false,
    }
}

fn active_slot_filament<'a>(
    state: &'a BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<&'a BambuPrintPlateFilament> {
    let details = state.job_details.as_ref()?;
    let plate = details.print_plate.as_ref()?;
    if !tray.loaded
        || tray.ams_index.is_none()
        || state.active_ams_index != tray.ams_index
        || state.active_tray_index != Some(tray.tray_index)
        || !observed_field_is_fresh(state, "active_tray_index_at")
        || !is_live_print_running(state)
        || !PlateRequest::from_job(details, state.subtask_name.as_deref())
            .is_some_and(|r| r.matches(plate))
    {
        return None;
    }
    let mut used = plate.filaments.iter().filter(|f| f.used_g > 0.0);
    let single = used.clone().count() == 1;
    let mut used = used.by_ref().filter(|f| {
        details
            .tray_mapping
            .as_ref()
            .map_or(single, |map| mapped_to_tray(f, map, tray))
    });
    let filament = used.next()?;
    (used.next().is_none() && (details.tray_mapping.is_some() || same_preset(filament, tray)))
        .then_some(filament)
}

/// The physical preset can differ from a generic slicer preset. Require an actual
/// feeder mapping in that case, plus agreement on the physical material and palette.
pub(crate) fn active_plate_filament_for_studio(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> Option<BambuLiveFileFilament> {
    let filament = active_slot_filament(state, tray)?;
    let material = filament.material.as_deref()?;
    if !crate::bambu_live_matching::live_material_families_match(
        tray.filament_type.as_deref(),
        material,
    ) || filament.color.is_none()
        || tray.color_hex.is_none()
        || !consistent_color(filament, tray)
    {
        return None;
    }
    Some(file_profile(filament, tray))
}

/// A remembered profile is enough to suggest candidates. Changing an occupied slot needs
/// a profile from the active file, mapped to the physical feeder in this execution.
pub(crate) fn active_plate_confirms_profile(
    state: &BambuLiveObservedStateRow,
    tray: &BambuLiveObservedTrayRow,
) -> bool {
    let (Some(filament), Some(profile)) = (
        active_slot_filament(state, tray),
        tray.file_filament.as_ref(),
    ) else {
        return false;
    };
    same_preset(filament, tray)
        && compatible(filament, tray)
        && consistent_color(filament, tray)
        && filament.color.is_some()
        && profile.color_hex.is_some()
        && profile.vendor.is_some()
        && profile.vendor == filament.vendor
        && profile.profile.is_some()
        && profile.profile == filament.profile_name
        && profile.material == filament.material
}

fn file_profile(
    filament: &BambuPrintPlateFilament,
    tray: &BambuLiveObservedTrayRow,
) -> BambuLiveFileFilament {
    BambuLiveFileFilament {
        profile: filament.profile_name.clone(),
        vendor: filament.vendor.clone(),
        material: filament.material.clone(),
        color_hex: filament
            .color
            .clone()
            .filter(|_| consistent_color(filament, tray)),
    }
}

pub(crate) fn bind_file_filaments(
    state: &mut BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
) {
    let fresh_feeder = observed_field_is_fresh(state, "active_tray_index_at");
    let job = state.job_details.as_ref();
    let plate = job.and_then(|details| details.print_plate.as_ref());
    let used = plate
        .map(|plate| {
            plate
                .filaments
                .iter()
                .filter(|f| f.used_g > 0.0)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let mapping = job.and_then(|details| details.tray_mapping.as_ref());
    let mut external = state
        .trays
        .iter()
        .filter(|t| t.loaded && t.ams_index.is_none() && matches!(t.tray_index, 254 | 255));
    let primary_external = external
        .next()
        .map(|t| t.tray_index)
        .filter(|_| external.next().is_none());
    for tray in &mut state.trays {
        // Reuse the profile learned for this slot as long as the printer continues to
        // identify the same preset and swatch. This keeps alternatives available on Replace.
        tray.file_filament = previous
            .and_then(|p| {
                p.trays.iter().find(|old| {
                    old.loaded
                        && tray.loaded
                        && old.ams_index == tray.ams_index
                        && old.tray_index == tray.tray_index
                        && tray.tray_info_idx.is_some()
                        && old.tray_info_idx == tray.tray_info_idx
                        && old.color_hex == tray.color_hex
                        && old.filament_type == tray.filament_type
                        && old.observed_rfid_tag == tray.observed_rfid_tag
                        && old.tray_uuid == tray.tray_uuid
                })
            })
            .and_then(|old| old.file_filament.clone());
        if !tray.loaded {
            continue;
        }
        let mut matches = used.iter().copied().filter(|f| {
            if !compatible(f, tray) {
                return false;
            }
            if let Some(map) = mapping {
                return mapped_to_tray(f, map, tray);
            }
            // P1S can omit the palette map entirely. A single used filament,
            // the actual feeder and the same nonempty settings ID identify its profile.
            let feeding =
                if state.active_ams_index.is_none() && state.active_tray_index == Some(254) {
                    tray.ams_index.is_none() && primary_external == Some(tray.tray_index)
                } else {
                    state.active_tray_index != Some(255)
                        && state.active_ams_index == tray.ams_index
                        && state.active_tray_index == Some(tray.tray_index)
                };
            used.len() == 1 && fresh_feeder && feeding && same_preset(f, tray)
        });
        if let Some(f) = matches.next()
            && matches.next().is_none()
        {
            tray.file_filament = Some(file_profile(f, tray));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bambu_live_observation::default_offline_state;
    use serde_json::json;

    fn live() -> BambuLiveObservedStateRow {
        let mut state = default_offline_state();
        state.online = true;
        state.gcode_state = Some("RUNNING".into());
        state.active_ams_index = Some(0);
        state.active_tray_index = Some(3);
        state.trays = serde_json::from_value(json!([
          {"ams_index":0,"tray_index":0,"loaded":true,"filament_type":"ABS","tray_info_idx":"ABS"},
          {"ams_index":0,"tray_index":3,"loaded":true,"filament_type":"PLA","tray_info_idx":"profile","color_hex":"#0EE2A0"}
        ])).unwrap();
        state.job_details = Some(serde_json::from_value(json!({"gcode_file":"boat.3mf",
          "print_plate":{"file_name":"boat.3mf","content_sha256":"abc","plate_index":1,"weight_g":11.39,"objects":[],
          "filaments":[{"filament_id":4,"profile_id":"profile","profile_name":"eSUN PLA Matte","vendor":"eSUN","color":"#0EE2A0","used_g":11.39,"material":"PLA"}]}})).unwrap());
        state
    }

    #[test]
    fn inferred_archive_waits_for_printing_even_when_warmup_reports_progress() {
        let mut state = live();
        let job = state.job_details.as_mut().unwrap();
        let explicit = PlateRequest::from_job(job, None).unwrap();
        job.gcode_file = Some("plate_1.gcode".into());
        job.total_layers = Some(400);
        job.current_layer = Some(0);
        let request = PlateRequest::from_job(job, Some("Repeat")).unwrap();
        state.progress_percent = Some(2);
        state.gcode_state = Some("PREPARE".into());
        assert!(!request.ready_to_download(&state));
        assert!(explicit.ready_to_download(&state));
        state.gcode_state = Some("RUNNING".into());
        assert!(!request.ready_to_download(&state));
        state.job_details.as_mut().unwrap().current_layer = Some(1);
        state.progress_percent = Some(0);
        assert!(request.ready_to_download(&state));
        state.last_seen_at = Some("2026-12-01T10:06:00Z".into());
        state.raw_payload_json = Some(json!({"_bfm_observed_fields":{
            "job_details":{"current_layer":"2026-12-01T10:00:00Z"},
            "progress_percent_at":"2026-12-01T10:06:00Z"
        }}));
        assert!(!request.ready_to_download(&state));
        state.job_details.as_mut().unwrap().current_layer = None;
        assert!(!request.ready_to_download(&state));
        state.progress_percent = Some(1);
        assert!(request.ready_to_download(&state));
        state.gcode_state = Some("FAILED".into());
        assert!(!request.ready_to_download(&state));
    }

    #[test]
    fn actual_feeder_joins_single_filament_even_without_mapping_and_keeps_actual_color() {
        let mut state = live();
        state.trays[1].color_hex = Some("#22DE88".into());
        bind_file_filaments(&mut state, None);
        assert!(state.trays[0].file_filament.is_none());
        let hint = state.trays[1].file_filament.as_ref().unwrap();
        assert_eq!(hint.vendor.as_deref(), Some("eSUN"));
        assert!(hint.color_hex.is_none());
        assert_eq!(state.trays[1].color_hex.as_deref(), Some("#22DE88"));
        // The typed setting remains known on unload of the nozzle while the roll is still in its slot.
        let previous = state.clone();
        state.active_tray_index = Some(255);
        state.job_details = None;
        bind_file_filaments(&mut state, Some(&previous));
        assert_eq!(
            state.trays[1].file_filament,
            previous.trays[1].file_filament
        );
        state.trays[1].tray_info_idx = Some("changed".into());
        bind_file_filaments(&mut state, Some(&previous));
        assert!(state.trays[1].file_filament.is_none());
    }

    #[test]
    fn conflicting_mapping_or_several_unmapped_filaments_do_not_identify_a_spool() {
        let mut state = live();
        state.job_details.as_mut().unwrap().tray_mapping = Some(
            serde_json::from_value(json!({
            "source":"ams_mapping","slots":[{"kind":"unused"},{"kind":"unused"},{"kind":"unused"},
            {"kind":"ams","ams_index":0,"tray_index":0}]}))
            .unwrap(),
        );
        bind_file_filaments(&mut state, None);
        assert!(state.trays.iter().all(|tray| tray.file_filament.is_none()));
        let job = state.job_details.as_mut().unwrap();
        job.tray_mapping = None;
        let filaments = &mut job.print_plate.as_mut().unwrap().filaments;
        let mut second = filaments[0].clone();
        second.filament_id = 1;
        filaments.push(second);
        bind_file_filaments(&mut state, None);
        assert!(state.trays.iter().all(|tray| tray.file_filament.is_none()));
    }

    #[test]
    fn legacy_external_feeder_and_unloaded_sentinel_are_distinct() {
        let mut state = live();
        state.active_ams_index = None;
        state.trays[1].ams_index = None;
        state.trays[1].tray_index = 255;
        state.active_tray_index = Some(254);
        bind_file_filaments(&mut state, None);
        assert!(state.trays[1].file_filament.is_some());
        state.active_tray_index = Some(255);
        bind_file_filaments(&mut state, None);
        assert!(state.trays[1].file_filament.is_none());
    }
}
