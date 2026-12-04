use serde::{Deserialize, Serialize};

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
