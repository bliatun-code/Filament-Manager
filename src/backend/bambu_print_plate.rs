use serde::{Deserialize, Serialize};

/// Original design and print profile identifiers used only for project artwork.
/// They never identify an execution, a particular G-code revision or a spool.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MakerWorldIdentity {
    pub model: String,
    pub profile: String,
    pub region: Option<String>,
}

/// Some printers report the sliced member inside the archive as the job file.
/// It identifies one plate, never the archive or the design.
pub fn member_index(file: &str) -> Option<i64> {
    let number = file.strip_prefix("plate_")?.strip_suffix(".gcode")?;
    let index: i64 = number.parse().ok()?;
    (index > 0 && index.to_string() == number).then_some(index)
}

pub fn valid_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name.trim() == name
        && !name.starts_with('.')
        && name.to_ascii_lowercase().ends_with(".3mf")
        && !name.contains(['/', '\\', ':', '?', '#', '*'])
        && !name.chars().any(char::is_control)
}

/// An exact, flat task name is the only alternate source of an archive name.
pub fn task_archive_name(label: &str) -> Option<String> {
    if label.is_empty() || label.trim() != label || label.to_ascii_lowercase().ends_with(".gcode") {
        return None;
    }
    let name = if label.to_ascii_lowercase().ends_with(".3mf") {
        label.to_owned()
    } else {
        format!("{label}.3mf")
    };
    valid_file_name(&name).then_some(name)
}

/// Slicer estimates for a specific plate in a specific version of the printer file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BambuPrintPlate {
    pub file_name: String,
    pub content_sha256: String,
    pub plate_index: i64,
    pub prediction_seconds: Option<i64>,
    pub weight_g: f64,
    pub objects: Vec<BambuPrintPlateObject>,
    pub filaments: Vec<BambuPrintPlateFilament>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BambuPrintPlateObject {
    pub id: Option<String>,
    pub name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BambuPrintPlateFilament {
    /// One-based position in the slicer's filament palette.
    pub filament_id: i64,
    pub material: Option<String>,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub vendor: Option<String>,
    pub color: Option<String>,
    pub used_g: f64,
    pub used_m: Option<f64>,
}
