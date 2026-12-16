use super::{
    as_i64, normalized_gcode_state, parse_flexible_timestamp, LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS,
};
use crate::backend::database_printer_models::{
    BambuLiveJobDetails, BambuLiveJobMappingSource, BambuLiveJobTray, BambuLiveJobTrayKind,
    BambuLiveJobTrayMapping, BambuLiveObservedStateRow,
};
use serde_json::{json, Value};

pub(super) fn is_execution_id(id: &str) -> bool {
    let id = id.trim();
    !id.is_empty()
        && id != "-1"
        && !id.bytes().all(|byte| byte == b'0')
        && !id.chars().any(char::is_control)
}

fn reported_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Number(number) => number
            .as_u64()
            .filter(|id| *id > 0)
            .map(|id| id.to_string()),
        Value::String(text) => {
            let text = text.trim();
            is_execution_id(text).then(|| text.to_owned())
        }
        _ => None,
    }
}

fn file_name(value: &Value) -> Option<String> {
    let path = value.as_str()?.split(['?', '#']).next()?.trim();
    let path = match path.split_once("://") {
        Some((_, authority_path)) => authority_path.split_once('/')?.1,
        None => path,
    };
    let name = path.rsplit(['/', '\\']).next()?;
    (!matches!(name, "" | "." | "..") && !name.chars().any(char::is_control))
        .then(|| name.to_owned())
}

pub(super) fn parse(
    print: &Value,
    message: &Value,
    at: Option<&str>,
) -> Option<BambuLiveJobDetails> {
    let id = |key: &str| reported_id(print.get(key)).or_else(|| reported_id(message.get(key)));
    let details = BambuLiveJobDetails {
        print_plate: None,
        planned_weight_g: None,
        gcode_file: print.get("gcode_file").and_then(file_name),
        plate_index: as_i64(print.get("plate_idx")).filter(|index| *index > 0),
        current_layer: as_i64(print.get("layer_num")).filter(|layer| *layer >= 0),
        total_layers: as_i64(print.get("total_layer_num")).filter(|layers| *layers > 0),
        gcode_start_time: as_i64(print.get("gcode_start_time")).filter(|seconds| *seconds > 0),
        project_id: id("project_id"),
        profile_id: id("profile_id"),
        task_id: id("task_id"),
        subtask_id: id("subtask_id"),
        model_id: id("model_id"),
        job_id: id("job_id"),
        tray_mapping: mapping(print, "mapping", BambuLiveJobMappingSource::Mapping, at).or_else(
            || {
                mapping(
                    print,
                    "ams_mapping",
                    BambuLiveJobMappingSource::AmsMapping,
                    at,
                )
            },
        ),
        observed_at: None,
    };
    (details != BambuLiveJobDetails::default()).then(|| BambuLiveJobDetails {
        observed_at: at.map(str::to_owned),
        ..details
    })
}

fn mapping(
    print: &Value,
    key: &str,
    source: BambuLiveJobMappingSource,
    at: Option<&str>,
) -> Option<BambuLiveJobTrayMapping> {
    let entries = print.get(key)?.as_array()?;
    Some(BambuLiveJobTrayMapping {
        source,
        observed_at: at.map(str::to_owned),
        slots: entries
            .iter()
            .map(|entry| decode_slot(source, as_i64(Some(entry))))
            .collect(),
    })
}

fn decode_slot(source: BambuLiveJobMappingSource, raw: Option<i64>) -> BambuLiveJobTray {
    use crate::backend::integrated_ams;
    use BambuLiveJobMappingSource::{AmsMapping, Mapping};
    use BambuLiveJobTrayKind::{Ams, External, Unknown, Unused};
    // ams_mapping uses flat slots. Some touchscreen jobs encode AMS HT as unit * 4.
    // mapping packs a unit and tray in separate bytes and can describe an external holder.
    let (kind, coordinate) = match (source, raw) {
        (AmsMapping, Some(value @ 0..=15)) => (Ams, Some((value / 4, value % 4))),
        (AmsMapping, Some(value @ 16..=23)) => (Ams, Some((128 + value - 16, 0))),
        (AmsMapping, Some(value @ 512..=540)) if value % 4 == 0 => (Ams, Some((value / 4, 0))),
        (AmsMapping, Some(value)) => integrated_ams::racks()
            .find(|rack| (rack.tray_base..rack.tray_base + rack.slots).contains(&value))
            .map_or((Unknown, None), |rack| {
                (Ams, Some((rack.unit_id, value - rack.tray_base)))
            }),
        (Mapping, Some(0xffff)) => (Unused, None),
        (Mapping, Some(value @ 0..=0xffff)) => match (value >> 8, value & 255) {
            (unit @ 0..=3, tray @ 0..=3) => (Ams, Some((unit, tray))),
            (unit @ 128..=135, 0) => (Ams, Some((unit, 0))),
            (unit, tray)
                if integrated_ams::for_unit(unit).is_some_and(|rack| tray < rack.slots) =>
            {
                (Ams, Some((unit, tray)))
            }
            (unit @ 254..=255, 0) => (External, Some((unit, 0))),
            _ => (Unknown, None),
        },
        _ => (Unknown, None),
    };
    BambuLiveJobTray {
        kind,
        raw,
        ams_index: coordinate.map(|(unit, _)| unit),
        tray_index: coordinate.map(|(_, tray)| tray),
    }
}

fn active(phase: Option<&str>) -> bool {
    matches!(
        phase,
        Some("PREPARE" | "PREPARING" | "SLICING" | "RUNNING" | "PAUSE" | "PAUSED")
    )
}

fn terminal(phase: Option<&str>) -> bool {
    matches!(phase, Some("FINISH" | "FINISHED" | "IDLE")) || super::is_aborted_print_phase(phase)
}

fn conflicts<T: PartialEq>(current: &Option<T>, incoming: &Option<T>) -> bool {
    current
        .as_ref()
        .zip(incoming.as_ref())
        .is_some_and(|(a, b)| a != b)
}

#[derive(Default)]
pub(super) struct FieldClocks {
    pub(super) prestart_command: bool,
    reset: bool,
    updated: Vec<&'static str>,
    pending_mapping: Option<Value>,
}

impl FieldClocks {
    fn record(&mut self, d: &BambuLiveJobDetails) {
        self.updated.extend(
            [
                ("gcode_file", d.gcode_file.is_some()),
                ("plate_index", d.plate_index.is_some()),
                ("current_layer", d.current_layer.is_some()),
                ("total_layers", d.total_layers.is_some()),
                ("gcode_start_time", d.gcode_start_time.is_some()),
                ("project_id", d.project_id.is_some()),
                ("profile_id", d.profile_id.is_some()),
                ("task_id", d.task_id.is_some()),
                ("subtask_id", d.subtask_id.is_some()),
                ("model_id", d.model_id.is_some()),
                ("job_id", d.job_id.is_some()),
                ("tray_mapping", d.tray_mapping.is_some()),
            ]
            .into_iter()
            .filter_map(|(key, seen)| seen.then_some(key)),
        );
    }

    pub(super) fn apply(self, state: &mut BambuLiveObservedStateRow) {
        if self.updated.is_empty() && !self.reset && self.pending_mapping.is_none() {
            return;
        }
        let raw = state.raw_payload_json.get_or_insert_with(|| json!({}));
        let fields = &mut raw["_bfm_observed_fields"];
        if !fields.is_object() {
            *fields = json!({});
        }
        if let Some(pending) = self.pending_mapping {
            fields["pending_job_mapping"] = pending;
        }
        let clocks = &mut fields["job_details"];
        if self.reset || !clocks.is_object() {
            *clocks = json!({});
        }
        for key in self.updated {
            let observed_at = if key == "tray_mapping" {
                state
                    .job_details
                    .as_ref()
                    .and_then(|details| details.tray_mapping.as_ref())
                    .and_then(|mapping| mapping.observed_at.as_deref())
            } else {
                state.last_seen_at.as_deref()
            };
            clocks[key] = json!(observed_at);
        }
    }
}

fn recent(now: Option<&str>, before: Option<&str>) -> bool {
    parse_flexible_timestamp(now)
        .zip(parse_flexible_timestamp(before))
        .is_some_and(|(now, before)| {
            let elapsed = now - before;
            (time::Duration::ZERO..=time::Duration::seconds(LIVE_USAGE_SIGNAL_FRESH_MAX_AGE_SECS))
                .contains(&elapsed)
        })
}

#[derive(serde::Serialize, serde::Deserialize)]
struct PendingMapping {
    subtask_id: u64,
    gcode_start_time: Option<i64>,
    mapping: BambuLiveJobTrayMapping,
}

fn positive_subtask(details: &BambuLiveJobDetails) -> Option<u64> {
    details
        .subtask_id
        .as_deref()?
        .parse()
        .ok()
        .filter(|id| *id > 0)
}

pub(super) fn discard_closed_fields(
    details: &mut Option<BambuLiveJobDetails>,
    clocks: Option<&Value>,
    end: time::OffsetDateTime,
) {
    let (Some(job), Some(clocks)) = (details.as_mut(), clocks) else {
        return;
    };
    let finished = |key: &str| {
        parse_flexible_timestamp(clocks.get(key).and_then(Value::as_str))
            .is_some_and(|seen| seen <= end)
    };
    if finished("gcode_file")
        || finished("plate_index")
        || (job.plate_index.is_none() && finished("total_layers"))
    {
        job.print_plate = None;
        job.planned_weight_g = None;
    }
    macro_rules! discard {
        ($($field:ident),+ $(,)?) => {
            $(if finished(stringify!($field)) { job.$field = None; })+
        };
    }
    discard!(
        gcode_file,
        plate_index,
        current_layer,
        total_layers,
        gcode_start_time,
        project_id,
        profile_id,
        task_id,
        subtask_id,
        model_id,
        job_id,
        tray_mapping
    );
    let mut remaining = FieldClocks::default();
    remaining.record(job);
    if remaining.updated.is_empty() {
        *details = None;
    }
}

pub(super) fn predates_run(
    state: &BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
    incoming: Option<&BambuLiveJobDetails>,
) -> bool {
    let baseline = if state.raw_payload_json.is_some() {
        Some(state)
    } else {
        previous.filter(|previous| {
            previous.online
                && previous.mqtt_connected
                && recent(
                    state.last_seen_at.as_deref(),
                    previous.last_seen_at.as_deref(),
                )
        })
    };
    let start = baseline
        .and_then(|state| state.job_details.as_ref())
        .and_then(|details| details.gcode_start_time);
    start
        .zip(incoming.and_then(|details| details.gcode_start_time))
        .is_some_and(|(current, incoming)| incoming < current)
}

pub(super) fn confirms_different_execution(
    previous: Option<&BambuLiveObservedStateRow>,
    phase: Option<&str>,
    incoming: Option<&BambuLiveJobDetails>,
) -> bool {
    let (Some(previous), Some(new)) = (previous, incoming) else {
        return false;
    };
    if !active(normalized_gcode_state(phase).as_deref()) {
        return false;
    }
    let old = previous.job_details.as_ref();
    let old_subtask = old
        .and_then(|old| old.subtask_id.as_deref())
        .or(previous.subtask_id.as_deref())
        .filter(|id| is_execution_id(id));
    old_subtask
        .zip(new.subtask_id.as_deref())
        .is_some_and(|(a, b)| a != b)
        || old.is_some_and(|old| {
            conflicts(&old.gcode_start_time, &new.gcode_start_time)
                || conflicts(&old.task_id, &new.task_id)
                || conflicts(&old.job_id, &new.job_id)
        })
}

pub(super) fn belongs_to_another_subtask(
    previous: Option<&BambuLiveObservedStateRow>,
    incoming: Option<&BambuLiveJobDetails>,
) -> bool {
    let previous = previous
        .filter(|state| active(normalized_gcode_state(state.gcode_state.as_deref()).as_deref()));
    let (Some(old), Some(new)) = (
        previous.and_then(|state| state.job_details.as_ref()),
        incoming,
    ) else {
        return false;
    };
    // A layer/file/mapping delta can preserve a subtask ID from a previous job.
    // It carries no lifecycle evidence and must not relabel an inventory session.
    new.gcode_start_time.is_none()
        && conflicts(&old.subtask_id, &new.subtask_id)
        && (new.current_layer.is_some()
            || new.total_layers.is_some()
            || new.plate_index.is_some()
            || new.gcode_file.is_some()
            || new.tray_mapping.is_some())
}

pub(super) fn merge(
    state: &mut BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
    print: &Value,
    mut delta: Option<BambuLiveJobDetails>,
    anonymous_restart: bool,
) -> FieldClocks {
    let mut clocks = FieldClocks::default();
    if anonymous_restart {
        clocks.reset = true;
        clocks.pending_mapping = Some(Value::Null);
        if let Some(details) = &delta {
            clocks.record(details);
        }
        state.job_details = delta;
        return clocks;
    }
    let first_in_poll = state.raw_payload_json.is_none();
    let at = state.last_seen_at.as_deref();
    let previous = previous.filter(|prior| {
        prior.online && prior.mqtt_connected && recent(at, prior.last_seen_at.as_deref())
    });
    let prior_phase = normalized_gcode_state(
        state
            .gcode_state
            .as_deref()
            .or_else(|| previous?.gcode_state.as_deref()),
    );
    let phase = normalized_gcode_state(print.get("gcode_state").and_then(Value::as_str));
    let last_evidence = state
        .raw_payload_json
        .as_ref()
        .or_else(|| previous?.raw_payload_json.as_ref())
        .and_then(|raw| raw.get("_bfm_observed_fields"));
    let pending = last_evidence
        .and_then(|evidence| evidence.get("pending_job_mapping"))
        .filter(|value| value.is_object());
    if !active(phase.as_deref())
        && !active(prior_phase.as_deref())
        && print.get("command").and_then(Value::as_str) == Some("project_file")
    {
        clocks.prestart_command = true;
        // A touchscreen start can send the tray selection before the first RUNNING
        // report. An anonymous/rejected command cannot identify the eventual run.
        let candidate = delta.as_ref().and_then(|details| {
            let result = print.get("result").and_then(Value::as_str);
            if result.is_some_and(|result| !result.eq_ignore_ascii_case("success")) {
                return None;
            }
            Some(PendingMapping {
                subtask_id: positive_subtask(details)?,
                gcode_start_time: details.gcode_start_time,
                mapping: details.tray_mapping.clone()?,
            })
        });
        clocks.pending_mapping = Some(json!(candidate));
    } else if let Some(value) = pending {
        let saved = serde_json::from_value::<PendingMapping>(value.clone()).ok();
        if let Some(saved) = saved.filter(|saved| recent(at, saved.mapping.observed_at.as_deref()))
        {
            if terminal(phase.as_deref())
                && (phase.as_deref() != Some("IDLE") || active(prior_phase.as_deref()))
            {
                clocks.pending_mapping = Some(Value::Null);
            } else if (active(phase.as_deref()) || active(prior_phase.as_deref()))
                && let Some(details) = delta.as_mut()
                && let Some(job) = positive_subtask(details)
            {
                if saved.subtask_id == job
                    && !conflicts(&saved.gcode_start_time, &details.gcode_start_time)
                    && details.tray_mapping.is_none()
                {
                    details.tray_mapping = Some(saved.mapping);
                }
                clocks.pending_mapping = Some(Value::Null);
            }
        } else {
            clocks.pending_mapping = Some(Value::Null);
        }
    }
    if first_in_poll {
        state.job_details = previous.and_then(|prior| prior.job_details.clone());
        clocks.reset = state.job_details.is_none();
    }
    if terminal(prior_phase.as_deref()) {
        if !active(phase.as_deref()) {
            return clocks;
        }
        state.job_details = None;
        clocks.reset = true;
    }
    let recent_phase = [
        "gcode_state_at",
        "progress_percent_at",
        "remaining_minutes_at",
    ]
    .into_iter()
    .any(|key| {
        recent(
            at,
            last_evidence
                .and_then(|fields| fields.get(key))
                .and_then(Value::as_str),
        )
    });
    let reporting_progress = as_i64(print.get("mc_percent"))
        .is_some_and(|pct| (0..100).contains(&pct))
        || as_i64(print.get("mc_remaining_time")).is_some_and(|mins| mins > 0);
    // A metadata packet alone cannot establish that the printer is executing a job.
    // Keep the last known details on the terminal snapshot for history; its display
    // copy is cleared separately. Additional idle packets must not alter that snapshot.
    if !(active(phase.as_deref())
        || active(prior_phase.as_deref()) && (recent_phase || reporting_progress))
    {
        state.job_details = None;
        clocks.reset = true;
        return clocks;
    }
    if matches!(phase.as_deref(), Some("PREPARE" | "PREPARING" | "SLICING"))
        && matches!(prior_phase.as_deref(), Some("RUNNING" | "PAUSE" | "PAUSED"))
    {
        state.job_details = None;
        clocks.reset = true;
    }
    let previous_name = state
        .subtask_name
        .as_deref()
        .or_else(|| previous?.subtask_name.as_deref());
    let name_changed = previous_name
        .zip(print.get("subtask_name").and_then(Value::as_str))
        .is_some_and(|(old, new)| !new.trim().is_empty() && old != new.trim());
    let Some(mut incoming) = delta else {
        if name_changed {
            state.job_details = None;
            clocks.reset = true;
        }
        return clocks;
    };
    let Some(old) = state.job_details.take() else {
        clocks.record(&incoming);
        state.job_details = Some(incoming);
        return clocks;
    };
    let changed_subtask = conflicts(&old.subtask_id, &incoming.subtask_id);
    let new_run = name_changed
        || conflicts(&old.gcode_start_time, &incoming.gcode_start_time)
        || changed_subtask
        || conflicts(&old.task_id, &incoming.task_id)
        || conflicts(&old.job_id, &incoming.job_id)
        || conflicts(&old.project_id, &incoming.project_id)
        || conflicts(&old.plate_index, &incoming.plate_index)
        || conflicts(&old.gcode_file, &incoming.gcode_file);
    if new_run && !active(phase.as_deref()) && incoming.gcode_start_time.is_none() && !name_changed
    {
        // Legacy subtask IDs also identify consumption sessions. When that ID
        // changes without a fresh phase, attaching either set of details is ambiguous.
        if changed_subtask {
            clocks.reset = true;
        } else {
            state.job_details = Some(old);
        }
        return clocks;
    }
    clocks.record(&incoming);
    clocks.reset |= new_run;
    if !new_run {
        incoming.print_plate = old.print_plate;
        incoming.gcode_file = incoming.gcode_file.or(old.gcode_file);
        incoming.plate_index = incoming.plate_index.or(old.plate_index);
        incoming.current_layer = incoming.current_layer.or(old.current_layer);
        incoming.total_layers = incoming.total_layers.or(old.total_layers);
        incoming.gcode_start_time = incoming.gcode_start_time.or(old.gcode_start_time);
        incoming.project_id = incoming.project_id.or(old.project_id);
        incoming.profile_id = incoming.profile_id.or(old.profile_id);
        incoming.task_id = incoming.task_id.or(old.task_id);
        incoming.subtask_id = incoming.subtask_id.or(old.subtask_id);
        incoming.model_id = incoming.model_id.or(old.model_id);
        incoming.job_id = incoming.job_id.or(old.job_id);
        incoming.tray_mapping = incoming.tray_mapping.or(old.tray_mapping);
    }
    state.job_details = Some(incoming);
    clocks
}
