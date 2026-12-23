//! Display-only proof of a completed model. After FINISH the MQTT merger
//! deliberately clears the job counters on the next temperature/AMS report.
use super::{archive_name, Target};
use crate::backend::database_printer_models::BambuLiveObservedStateRow;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FIELD: &str = "_bfm_completed_model";

#[derive(Serialize, Deserialize)]
struct FinishedModel {
    file: String,
    name: String,
    subtask_id: Option<String>,
    index: Option<i64>,
    layers: Option<i64>,
    execution: String,
    #[serde(default)]
    inferred: bool,
}

fn integer(v: &Value, key: &str) -> Option<i64> {
    let value = v.get(key)?;
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn subtask_id(v: &Value) -> Option<String> {
    let value = v.get("subtask_id")?;
    value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_i64().map(|n| n.to_string()))
}

impl FinishedModel {
    fn from_report(print: &Value, at: &str) -> Option<Self> {
        if !matches!(print.get("gcode_state")?.as_str()?, "FINISH" | "FINISHED")
            || integer(print, "mc_percent") != Some(100)
        {
            return None;
        }
        let name = print.get("subtask_name")?.as_str()?;
        if name.is_empty() || name.len() > 255 || name.chars().any(char::is_control) {
            return None;
        }
        let raw = print.get("gcode_file").and_then(Value::as_str);
        let index = integer(print, "plate_idx").filter(|n| *n > 0);
        let layers = integer(print, "total_layer_num").filter(|n| *n > 0);
        let member = raw.and_then(super::member_index);
        let file = if let Some(i) = member {
            if index.is_some_and(|v| v != i) || layers.is_none() {
                return None;
            }
            super::task_archive_name(name)?
        } else {
            archive_name(raw, Some(name))?
        };
        Some(Self {
            file,
            name: name.into(),
            subtask_id: subtask_id(print),
            index: index.or(member),
            layers,
            inferred: member.is_some(),
            execution: integer(print, "gcode_start_time")
                .filter(|n| *n > 0)
                .map(|n| format!("start:{n}"))
                .unwrap_or_else(|| format!("report:{at}")),
        })
    }
    fn matches(&self, state: &BambuLiveObservedStateRow) -> bool {
        state.subtask_name.as_ref().is_none_or(|n| n == &self.name)
            && self
                .subtask_id
                .as_ref()
                .zip(state.subtask_id.as_ref())
                .is_none_or(|(a, b)| a == b)
    }
    fn previous(state: &BambuLiveObservedStateRow) -> Option<Self> {
        serde_json::from_value(state.raw_payload_json.as_ref()?.get(FIELD)?.clone()).ok()
    }
}

/// Only a single authenticated wire report can establish FINISH. Remember it
/// across partial reports on this subscription without restoring accounting state.
pub(in crate::bambu_live) fn observe(
    next: &mut BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
    packet: &Value,
    at: &str,
) {
    let print = packet.get("print").unwrap_or(packet);
    let phase = print.get("gcode_state").and_then(Value::as_str);
    let keep = phase.is_none_or(|p| matches!(p, "FINISH" | "FINISHED" | "IDLE"))
        && integer(print, "mc_percent").is_none_or(|pct| pct == 100);
    let previous = previous
        .filter(|_| keep)
        .and_then(FinishedModel::previous)
        .filter(|m| m.matches(next));
    let completed = match (FinishedModel::from_report(print, at), previous) {
        (Some(new), Some(old))
            if new.execution.starts_with("report:")
                && old.file == new.file
                && old.name == new.name
                && old.subtask_id == new.subtask_id
                && old.index == new.index
                && old.layers == new.layers =>
        {
            Some(old)
        }
        (Some(new), _) => Some(new),
        (None, old) => old,
    };
    if let Some(raw) = next
        .raw_payload_json
        .as_mut()
        .and_then(Value::as_object_mut)
    {
        raw.remove(FIELD);
        if let Some(value) = completed.and_then(|m| serde_json::to_value(m).ok()) {
            raw.insert(FIELD.into(), value);
        }
    }
}

pub(super) fn remembered(state: &BambuLiveObservedStateRow) -> Option<Target> {
    if state
        .gcode_state
        .as_deref()
        .is_some_and(|phase| !matches!(phase, "FINISH" | "FINISHED" | "IDLE"))
    {
        return None;
    }
    let model = FinishedModel::previous(state)?;
    if !model.matches(state) || !super::valid_file_name(&model.file) {
        return None;
    }
    Some(Target {
        file: model.file,
        label: model.name,
        layers: model.layers,
        index: model.index,
        execution: Some(model.execution),
        sha: None,
        finished: true,
        inferred: model.inferred,
    })
}
