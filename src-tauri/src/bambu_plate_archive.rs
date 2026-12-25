use super::tls_identity::sha256_hex;
use crate::backend::bambu_print_plate::{
    BambuPrintPlate, BambuPrintPlateFilament, BambuPrintPlateObject,
};
use quick_xml::{
    events::{BytesStart, Event},
    Reader, XmlVersion,
};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::{Cursor, Read},
};
use zip::{unstable::read::ZipIterable, ZipArchive};

#[path = "bambu_project_preview.rs"]
pub(crate) mod project_preview;

pub(super) const MAX_ARCHIVE_BYTES: usize = 64 * 1024 * 1024;
const MAX_XML: usize = 2 * 1024 * 1024;
const MAX_JSON: usize = 4 * 1024 * 1024;
const MAX_XML_PLATES: usize = 256;
const MAX_GCODE_HEADER_BYTES: usize = 8 * 1024;
// At most 512 KiB of toolpath data may be inflated to disambiguate one archive.
const MAX_LAYER_CANDIDATES: usize = 64;

pub(super) use crate::backend::bambu_print_plate::valid_file_name;

fn read_member(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    name: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut file = archive
        .by_name(name)
        .map_err(|_| "required plate metadata is unavailable")?;
    if file.size() > limit as u64 {
        return Err("plate metadata exceeds the size limit".into());
    }
    let size = file.size() as usize;
    let mut bytes = Vec::with_capacity(size);
    (&mut file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "invalid compressed plate metadata")?;
    if bytes.len() != size {
        return Err("plate metadata size mismatch".into());
    }
    Ok(bytes)
}

#[cfg(test)]
pub(super) fn parse_archive(
    name: &str,
    index: Option<i64>,
    total_layers: Option<i64>,
    bytes: &[u8],
) -> Result<BambuPrintPlate, String> {
    read_plate(name, index, total_layers, bytes, false).map(|(plate, _)| plate)
}

fn checked_archive(bytes: &[u8]) -> Result<ZipArchive<Cursor<&[u8]>>, String> {
    let cursor = Cursor::new(bytes);
    let iterable = ZipIterable::try_new(cursor.clone(), Default::default())
        .map_err(|_| "invalid printer archive")?;
    if iterable.len() > 8192 {
        return Err("too many entries in printer archive".into());
    }
    let mut archive = ZipArchive::new(cursor).map_err(|_| "invalid printer archive")?;
    if archive.len() != iterable.len() {
        return Err("duplicate archive entries".into());
    }
    archive
        .validate_header_consistency()
        .map_err(|_| "inconsistent printer archive")?;
    Ok(archive)
}

pub(super) fn read_plate(
    name: &str,
    index: Option<i64>,
    total_layers: Option<i64>,
    bytes: &[u8],
    with_preview: bool,
) -> Result<(BambuPrintPlate, Option<Vec<u8>>), String> {
    read_checked_plate(name, index, total_layers, bytes, with_preview, false)
}

/// When a file is identified by the task name, verify the execution's layer
/// count even for a single toolpath or a plate selected by its explicit index.
pub(crate) fn read_checked_plate(
    name: &str,
    index: Option<i64>,
    total_layers: Option<i64>,
    bytes: &[u8],
    with_preview: bool,
    verify_layers: bool,
) -> Result<(BambuPrintPlate, Option<Vec<u8>>), String> {
    if !valid_file_name(name) || bytes.len() > MAX_ARCHIVE_BYTES || index.is_some_and(|i| i < 1) {
        return Err("invalid printer plate request".into());
    }
    let mut archive = checked_archive(bytes)?;
    let slice = read_member(&mut archive, "Metadata/slice_info.config", MAX_XML)?;
    let mut plate = select_plate(&mut archive, xml_plates(&slice)?, index, total_layers)?;
    // Model-only 3MF projects can contain previews and stale print estimates.
    if archive
        .index_for_name(&format!("Metadata/plate_{}.gcode", plate.plate_index))
        .is_none()
    {
        return Err("the selected plate has no sliced toolpath".into());
    }
    if verify_layers {
        let expected = total_layers
            .filter(|n| *n > 0)
            .ok_or("missing layer count")?;
        let mut toolpath = archive
            .by_name(&format!("Metadata/plate_{}.gcode", plate.plate_index))
            .map_err(|_| "could not read sliced toolpath header")?;
        let size = toolpath.size();
        if header_layer_count(&mut toolpath, size)? != expected {
            return Err("wrong layer count for this print".into());
        }
    }
    let settings = "Metadata/project_settings.config";
    if archive.index_for_name(settings).is_some() {
        let bytes = read_member(&mut archive, settings, MAX_JSON)?;
        let settings: Value =
            serde_json::from_slice(&bytes).map_err(|_| "invalid slicer project settings")?;
        for filament in &mut plate.filaments {
            apply_profile(filament, &settings);
        }
    }
    plate.file_name = name.to_owned();
    plate.content_sha256 = sha256_hex(bytes);
    // Optional media must never invalidate a usable print plan.
    let preview = if with_preview {
        read_member(
            &mut archive,
            &format!("Metadata/plate_{}.png", plate.plate_index),
            2 * 1024 * 1024,
        )
        .ok()
        .filter(|png| valid_preview(png))
    } else {
        None
    };
    Ok((plate, preview))
}

/// Extract only the information needed for a later receipt. The Host parses
/// the uploaded archive once. Never accept a client's table of estimates.
/// Some old exports have incomplete headers. They remain useful for planning.
pub(crate) fn usage_slice(
    name: &str,
    bytes: &[u8],
) -> Option<crate::backend::database_plate_usage::ProjectSlice> {
    use crate::backend::database_plate_usage::{ProjectSlice, RecoveryFile};
    if !valid_file_name(name)
        || !name.to_ascii_lowercase().ends_with(".gcode.3mf")
        || bytes.len() > MAX_ARCHIVE_BYTES
    {
        return None;
    }
    let mut archive = checked_archive(bytes).ok()?;
    let info = read_member(&mut archive, "Metadata/slice_info.config", MAX_XML).ok()?;
    let plates = xml_plates(&info).ok()?;
    if plates.len() > MAX_LAYER_CANDIDATES {
        return None;
    }
    let settings = "Metadata/project_settings.config";
    let profiles: Option<Value> = if archive.index_for_name(settings).is_some() {
        Some(serde_json::from_slice(&read_member(&mut archive, settings, MAX_JSON).ok()?).ok()?)
    } else {
        None
    };
    let digest = sha256_hex(bytes);
    let mut files = Vec::new();
    for (index, raw) in plates {
        let mut toolpath = archive
            .by_name(&format!("Metadata/plate_{index}.gcode"))
            .ok()?;
        let size = toolpath.size();
        let layers = header_layer_count(&mut toolpath, size).ok()?;
        let mut plate = raw.into_print_plate(index).ok()?;
        if let Some(settings) = profiles.as_ref() {
            for filament in &mut plate.filaments {
                apply_profile(filament, settings);
            }
        }
        plate.objects.clear();
        plate.file_name = name.to_owned();
        plate.content_sha256 = digest.clone();
        files.push(RecoveryFile { layers, plate });
    }
    let slice = ProjectSlice {
        imported_at: time::OffsetDateTime::now_utc().unix_timestamp(),
        files,
    };
    slice.valid().then_some(slice)
}

pub(crate) fn valid_preview(bytes: &[u8]) -> bool {
    let decoder = png::Decoder::new_with_limits(
        Cursor::new(bytes),
        png::Limits {
            bytes: 8 * 1024 * 1024,
        },
    );
    let Ok(mut reader) = decoder.read_info() else {
        return false;
    };
    let info = reader.info();
    if !(1..=1024).contains(&info.width)
        || !(1..=1024).contains(&info.height)
        || info.animation_control.is_some()
    {
        return false;
    }
    let Some(size) = reader
        .output_buffer_size()
        .filter(|size| *size <= 8 * 1024 * 1024)
    else {
        return false;
    };
    reader.next_frame(&mut vec![0; size]).is_ok() && reader.finish().is_ok()
}

fn select_plate(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    mut plates: BTreeMap<i64, Plate>,
    requested: Option<i64>,
    total_layers: Option<i64>,
) -> Result<BambuPrintPlate, String> {
    let index = if let Some(index) = requested {
        index
    } else {
        // An unlisted toolpath can be the selected plate too. Compare all candidates or none.
        let mut toolpaths = BTreeSet::new();
        for name in archive.file_names() {
            let name = name.map_err(|_| "invalid archive member name")?;
            if let Some(number) = name
                .strip_prefix("Metadata/plate_")
                .and_then(|s| s.strip_suffix(".gcode"))
            {
                let index = number
                    .parse::<i64>()
                    .ok()
                    .filter(|n| *n > 0 && n.to_string() == number)
                    .ok_or("invalid sliced toolpath index")?;
                toolpaths.insert(index);
            }
        }
        if !toolpaths.iter().eq(plates.keys()) {
            return Err("slicer plate indices do not match the sliced toolpaths".into());
        }
        if plates.len() == 1 {
            *plates.first_key_value().expect("one plate").0
        } else {
            let expected = total_layers
                .filter(|n| *n > 0)
                .ok_or("slicer plate selection is ambiguous")?;
            if plates.len() > MAX_LAYER_CANDIDATES {
                return Err("too many toolpaths to compare layer counts".into());
            }
            let mut selected = None;
            for index in toolpaths {
                let mut gcode = archive
                    .by_name(&format!("Metadata/plate_{index}.gcode"))
                    .map_err(|_| "could not read sliced toolpath header")?;
                let size = gcode.size();
                if header_layer_count(&mut gcode, size)? == expected
                    && selected.replace(index).is_some()
                {
                    return Err("slicer plate selection is ambiguous".into());
                }
            }
            selected.ok_or("no sliced plate matches the reported layer count")?
        }
    };
    let plate = plates
        .remove(&index)
        .ok_or("requested slicer plate is missing")?;
    plate.into_print_plate(index)
}

/// Read only a bounded prefix. A truncated line or an unfinished header cannot establish
/// that the plate has exactly one declared layer count.
fn header_layer_count(gcode: &mut impl Read, size: u64) -> Result<i64, String> {
    let limit = size.min(MAX_GCODE_HEADER_BYTES as u64) as usize;
    let mut prefix = Vec::with_capacity(limit);
    gcode
        .take(limit as u64)
        .read_to_end(&mut prefix)
        .map_err(|_| "invalid compressed toolpath header")?;
    if prefix.len() != limit {
        return Err("incomplete toolpath header".into());
    }
    let entire_member = size <= MAX_GCODE_HEADER_BYTES as u64;
    let prefix = prefix.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&prefix);
    let mut count = None;
    let mut framed = false;
    for line in prefix.split_inclusive(|&c| c == b'\n') {
        if !entire_member && !line.ends_with(b"\n") {
            break;
        }
        let line = line.trim_ascii();
        if line.is_empty() {
            continue;
        }
        let Some(comment) = line.strip_prefix(b";") else {
            if framed {
                break;
            }
            return count.ok_or_else(|| "missing toolpath layer count".into());
        };
        let comment = comment.trim_ascii();
        match comment {
            b"HEADER_BLOCK_START" if !framed && count.is_none() => framed = true,
            b"HEADER_BLOCK_START" => return Err("ambiguous toolpath header".into()),
            b"HEADER_BLOCK_END" if framed => {
                return count.ok_or_else(|| "missing toolpath layer count".into())
            }
            b"HEADER_BLOCK_END" => return Err("invalid toolpath header".into()),
            _ => {
                let mut fields = comment.splitn(2, |&c| c == b':');
                if let (Some(key), Some(value)) = (fields.next(), fields.next())
                    && key.trim_ascii() == b"total layer number"
                {
                    let number = value.trim_ascii();
                    let layers = std::str::from_utf8(number)
                        .ok()
                        .filter(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
                        .and_then(|s| s.parse::<i64>().ok())
                        .filter(|n| *n > 0)
                        .ok_or("invalid toolpath layer count")?;
                    if count.replace(layers).is_some() {
                        return Err("duplicate toolpath layer count".into());
                    }
                }
            }
        }
    }
    if entire_member && !framed {
        return count.ok_or_else(|| "missing toolpath layer count".into());
    }
    Err("could not verify the complete toolpath header within the read limit".into())
}

fn field<'a>(attrs: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    attrs.get(key).map(|v| v.trim()).filter(|v| !v.is_empty())
}

fn safe_text(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty() && value.len() <= 512 && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

fn nonnegative(value: Option<&str>) -> Option<f64> {
    value?
        .parse::<f64>()
        .ok()
        .filter(|x| x.is_finite() && *x >= 0.)
}

fn color(value: &str) -> Option<String> {
    let hex = value.trim().strip_prefix('#').unwrap_or(value.trim());
    (matches!(hex.len(), 6 | 8) && hex.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| format!("#{}", hex.to_ascii_uppercase()))
}

fn apply_profile(f: &mut BambuPrintPlateFilament, settings: &Value) {
    let position = (f.filament_id - 1) as usize;
    let palette = |key: &str| settings.get(key)?.as_array()?.get(position)?.as_str();
    let profile_id = palette("filament_ids").and_then(safe_text);
    let material = palette("filament_type").and_then(safe_text);
    let palette_color = palette("filament_colour").and_then(color);
    let agrees = |a: &Option<String>, b: &Option<String>| {
        a.as_ref()
            .zip(b.as_ref())
            .is_none_or(|(x, y)| x.eq_ignore_ascii_case(y))
    };
    if !agrees(&f.profile_id, &profile_id)
        || !agrees(&f.material, &material)
        || !agrees(&f.color, &palette_color)
    {
        return;
    }
    f.profile_name = palette("filament_settings_id").and_then(safe_text);
    f.vendor = palette("filament_vendor").and_then(safe_text);
    f.profile_id = f.profile_id.take().or(profile_id);
    f.material = f.material.take().or(material);
    f.color = f.color.take().or(palette_color);
}

#[derive(Default)]
struct Plate {
    index: Option<i64>,
    prediction: Option<i64>,
    weight: Option<f64>,
    objects: Vec<BambuPrintPlateObject>,
    filaments: Vec<BambuPrintPlateFilament>,
}

impl Plate {
    fn element(&mut self, e: &BytesStart<'_>) -> Result<(), String> {
        let tag = e.name();
        if !matches!(tag.as_ref(), "metadata" | "object" | "filament") {
            return Ok(());
        }
        let mut attrs = HashMap::new();
        for a in e.attributes() {
            let a = a.map_err(|_| "invalid plate attributes")?;
            let key = a.key.as_ref();
            let value = a
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| "invalid XML attribute")?;
            attrs.insert(key.to_owned(), value.into_owned());
        }
        let get = |k| field(&attrs, k);
        match tag.as_ref() {
            "metadata" => match get("key") {
                Some("index") => {
                    let index = get("value")
                        .and_then(|v| v.parse().ok())
                        .filter(|i| *i > 0)
                        .ok_or("invalid slicer plate index")?;
                    if self.index.replace(index).is_some() {
                        return Err("duplicate slicer plate index".into());
                    }
                }
                Some("prediction") => {
                    self.prediction = get("value")
                        .and_then(|v| v.parse().ok())
                        .filter(|x| *x >= 0)
                }
                Some("weight") => self.weight = nonnegative(get("value")),
                _ => {}
            },
            "object" if get("skipped") != Some("true") => {
                if self.objects.len() >= 2048 {
                    return Err("too many plate objects".into());
                }
                self.objects.push(BambuPrintPlateObject {
                    id: get("identify_id").and_then(safe_text),
                    name: get("name").and_then(safe_text),
                });
            }
            "filament" => {
                let id = get("id")
                    .and_then(|v| v.parse().ok())
                    .filter(|i| (1..=256).contains(i))
                    .ok_or("invalid slicer filament ID")?;
                if self.filaments.iter().any(|f| f.filament_id == id) {
                    return Err("duplicate slicer filament ID".into());
                }
                self.filaments.push(BambuPrintPlateFilament {
                    filament_id: id,
                    material: get("type").and_then(safe_text),
                    profile_id: get("tray_info_idx").and_then(safe_text),
                    color: get("color").and_then(color),
                    profile_name: None,
                    vendor: None,
                    used_g: nonnegative(get("used_g")).ok_or("missing or invalid sliced grams")?,
                    used_m: nonnegative(get("used_m")),
                });
            }
            _ => {}
        }
        Ok(())
    }
}

fn xml_plates(bytes: &[u8]) -> Result<BTreeMap<i64, Plate>, String> {
    let mut reader = Reader::from_reader(bytes);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut active: Option<Plate> = None;
    let mut plates = BTreeMap::new();
    loop {
        match reader.read_event().map_err(|_| "invalid plate XML")? {
            Event::Start(e) => {
                depth += 1;
                if depth > 32 {
                    return Err("plate XML nesting exceeds limit".into());
                }
                if depth == 1 && e.name().as_ref() != "config" {
                    return Err("unexpected plate XML root".into());
                }
                if depth == 2 && e.name().as_ref() == "plate" {
                    active = Some(Plate::default());
                }
                if depth == 3
                    && let Some(plate) = active.as_mut()
                {
                    plate.element(&e)?;
                }
            }
            Event::End(e) => {
                if depth == 2 && e.name().as_ref() == "plate" {
                    let plate = active.take().ok_or("invalid plate XML")?;
                    let index = plate.index.ok_or("missing slicer plate index")?;
                    if plates.len() >= MAX_XML_PLATES {
                        return Err("too many slicer plates".into());
                    }
                    if plates.insert(index, plate).is_some() {
                        return Err("duplicate slicer plate index".into());
                    }
                }
                depth = depth.checked_sub(1).ok_or("invalid plate XML")?;
            }
            Event::DocType(_) => return Err("unsupported plate XML document type".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 || plates.is_empty() {
        return Err("incomplete plate XML".into());
    }
    Ok(plates)
}

impl Plate {
    fn into_print_plate(self, index: i64) -> Result<BambuPrintPlate, String> {
        if self.filaments.is_empty() {
            return Err("no sliced filament lines".into());
        }
        Ok(BambuPrintPlate {
            file_name: String::new(),
            content_sha256: String::new(),
            plate_index: index,
            prediction_seconds: self.prediction,
            weight_g: self.weight.ok_or("missing plate weight")?,
            objects: self.objects,
            filaments: self.filaments,
        })
    }
}

#[cfg(test)]
#[path = "bambu_plate_archive_tests.rs"]
pub(crate) mod tests;
