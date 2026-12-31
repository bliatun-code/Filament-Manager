// Offline preview of a user-selected document. No file paths, printer calls,
// inventory writes or credentials cross this boundary.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use sha2::{Digest, Sha256};
#[path = "project_download.rs"]
pub(crate) mod download;
#[path = "bambu_project_identity.rs"]
mod identity;
#[path = "bambu_project_paint.rs"]
mod paint;
#[path = "color_studio.rs"]
pub(crate) mod studio;
use tauri::ipc::{InvokeBody, Request};

const MAX_GEOMETRY_BYTES: u64 = 256 * 1024 * 1024;

#[tauri::command]
pub(crate) async fn inspect_bambu_project(request: Request<'_>) -> Result<Value, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("invalid project".into());
    };
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err("project too large".into());
    }
    // Older projects have only the profile-specific export key. The previous
    // preset name lets this offline inspection test that exact key as well.
    let previous = request
        .headers()
        .get("x-project-profile")
        .filter(|h| h.len() <= 684)
        .and_then(|h| STANDARD.decode(h.as_bytes()).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .and_then(|s| safe_text(&s));
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || inspect_for_profile(&bytes, previous.as_deref()))
        .await
        .map_err(|_| "invalid project")?
}

#[derive(Default)]
struct ModelPlate {
    index: Option<i64>,
    name: Option<String>,
    objects: Vec<i64>,
    instances: Vec<usize>,
    ids: Vec<String>,
    options: Sha256,
}

fn attribute(e: &BytesStart<'_>, key: &str) -> Option<String> {
    let a = e.try_get_attribute(key).ok()??;
    safe_text(&a.normalized_value(XmlVersion::Implicit1_0).ok()?)
}

fn positive(value: &str) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| "invalid id".into())
}

#[derive(Default)]
struct ObjectInfo {
    materials: BTreeSet<i64>,
    config: Sha256,
    extruder: Option<u32>,
    parts: BTreeMap<i64, Part>,
}

struct Part {
    normal: bool,
    extruder: Option<u32>,
}
type ObjectMaterials = BTreeMap<i64, ObjectInfo>;

fn model(bytes: &[u8]) -> Result<(Vec<ModelPlate>, ObjectMaterials), String> {
    let mut reader = Reader::from_reader(bytes);
    reader.config_mut().expand_empty_elements = true;
    let mut path: Vec<&str> = Vec::new();
    let mut plates = Vec::new();
    let mut indices = BTreeSet::new();
    let mut objects = ObjectMaterials::new();
    let mut root_seen = false;
    let mut active = None;
    let mut part = None;
    let mut current = ModelPlate::default();
    loop {
        match reader.read_event().map_err(|_| "invalid model")? {
            Event::Start(e) => {
                if path.len() >= 32 {
                    return Err("model nesting".into());
                }
                let tag = e.name();
                let field = |key| attribute(&e, key);
                if path.starts_with(&["config", "object"])
                    && field("key").as_deref() != Some("source_file")
                    && let Some(info) = active.and_then(|id| objects.get_mut(&id))
                {
                    info.config.update((e.len() as u64).to_le_bytes());
                    info.config.update(e.as_bytes());
                }
                if path.as_slice() == ["config", "plate"]
                    && tag.as_ref() == "metadata"
                    && !matches!(
                        field("key").as_deref(),
                        Some("plater_name" | "locked" | "filament_maps" | "filament_volume_maps")
                    )
                {
                    current.options.update((e.len() as u64).to_le_bytes());
                    current.options.update(e.as_bytes());
                }
                match (path.as_slice(), tag.as_ref()) {
                    ([], "config") if !root_seen => root_seen = true,
                    ([], _) => return Err("unknown model".into()),
                    (["config"], "object") => {
                        let id = positive(&field("id").ok_or("object id")?)?;
                        if objects.insert(id, ObjectInfo::default()).is_some() {
                            return Err("duplicate object".into());
                        }
                        active = Some(id);
                    }
                    (["config", "object"], "part") => {
                        part = field("id").and_then(|v| positive(&v).ok());
                        if let (Some(info), Some(id)) =
                            (active.and_then(|id| objects.get_mut(&id)), part)
                        {
                            let normal = field("subtype").is_none_or(|s| s == "normal_part");
                            info.parts.insert(
                                id,
                                Part {
                                    normal,
                                    extruder: None,
                                },
                            );
                        }
                    }
                    (["config", "object"] | ["config", "object", "part"], "metadata")
                        if field("key").as_deref() == Some("extruder") =>
                    {
                        if let Some(set) = active.and_then(|id| objects.get_mut(&id))
                            && let Some(id) = field("value")
                                .and_then(|v| positive(&v).ok())
                                .filter(|v| *v <= 256)
                        {
                            set.materials.insert(id);
                            if path.len() == 2 {
                                set.extruder = Some(id as u32);
                            } else if let Some(p) = part.and_then(|key| set.parts.get_mut(&key)) {
                                p.extruder = Some(id as u32);
                            }
                        }
                    }
                    (["config", "plate"], "metadata") => match field("key").as_deref() {
                        Some("plater_id") => {
                            let id = positive(&field("value").ok_or("plate id")?)?;
                            if current.index.replace(id).is_some() || !indices.insert(id) {
                                return Err("duplicate plate".into());
                            }
                        }
                        Some("plater_name") => current.name = field("value"),
                        _ => (),
                    },
                    (["config", "plate", "model_instance"], "metadata")
                        if field("key").as_deref() == Some("instance_id") =>
                    {
                        if let Some(n) = field("value").and_then(|v| v.parse().ok()) {
                            current.instances.push(n);
                        }
                    }
                    (["config", "plate", "model_instance"], "metadata")
                        if field("key").as_deref() == Some("identify_id") =>
                    {
                        if let Some(id) = field("value") {
                            current.ids.push(id);
                        }
                    }
                    (["config", "plate", "model_instance"], "metadata")
                        if field("key").as_deref() == Some("object_id") =>
                    {
                        current
                            .objects
                            .push(positive(&field("value").ok_or("instance id")?)?);
                    }
                    _ => (),
                }
                path.push(match tag.as_ref() {
                    "config" => "config",
                    "object" => "object",
                    "plate" => "plate",
                    "part" => "part",
                    "model_instance" => "model_instance",
                    _ => "other",
                });
            }
            Event::End(_) => {
                if path.as_slice() == ["config", "plate"] {
                    if current.index.is_none() || plates.len() >= MAX_XML_PLATES {
                        return Err("invalid plate".into());
                    }
                    plates.push(std::mem::take(&mut current));
                }
                path.pop().ok_or("model structure")?;
            }
            Event::DocType(_) => return Err("unsupported doctype".into()),
            Event::Eof => break,
            _ => (),
        }
    }
    if !path.is_empty() || plates.is_empty() {
        return Err("missing plates".into());
    }
    Ok((plates, objects))
}

fn preview_material(settings: &Value, id: i64, line: Option<&BambuPrintPlateFilament>) -> Value {
    let position = (id - 1) as usize;
    let get = |key: &str| settings[key].get(position)?.as_str().and_then(safe_text);
    let material = line
        .and_then(|f| f.material.clone())
        .or_else(|| get("filament_type"));
    let swatch = line
        .and_then(|f| f.color.clone())
        .or_else(|| get("filament_colour").as_deref().and_then(color));
    let mut row =
        json!({"id":id, "material":material, "color":swatch, "grams":line.map(|f|f.used_g)});
    // Studio can export support as plain PLA in the palette. Read its
    // one-based preset independently of the physical AMS slot.
    let sliced = line.and_then(|f| f.profile_id.as_deref());
    let preset = get("filament_ids");
    let conflict = sliced
        .zip(preset.as_deref())
        .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b));
    let profile = sliced.or(preset.as_deref()).map(str::to_ascii_uppercase);
    let raw = material.as_deref().unwrap_or_default();
    let support = crate::bambu_live_matching::support_material(raw);
    for (code, family, label) in [
        ("GFS02", "supportforpla", "PLA-S"),
        ("GFS05", "supportforplapetg", "Support for PLA/PETG"),
    ] {
        let named = support == Some(family);
        if !named
            && ![sliced, preset.as_deref()]
                .into_iter()
                .flatten()
                .any(|p| p.eq_ignore_ascii_case(code))
        {
            continue;
        }
        let compatible =
            named || raw.eq_ignore_ascii_case("PLA") || raw.eq_ignore_ascii_case("SUPPORT");
        if compatible && !conflict && profile.as_deref().is_none_or(|p| p == code) {
            row["material"] = json!(label);
            // Older saved estimates may only say PLA. Keep the verified
            // preset so a matching estimate can recover the support grade.
            if profile.is_some() {
                row["profileId"] = json!(code);
            }
        } else {
            row["material"] = Value::Null;
        }
        return row;
    }
    if !raw.to_ascii_uppercase().starts_with("TPU") {
        return row;
    }

    // Both TPU diameters can be exported as "TPU". Use the one-based
    // filament palette, never the plate position or the nozzle diameter.
    if conflict {
        // Inconsistent slice and palette metadata cannot establish a grade.
        row["material"] = Value::Null;
        return row;
    }
    if let Some(code) = profile.filter(|s| {
        s.len() == 5 && s.starts_with("GFU") && s[3..].bytes().all(|b| b.is_ascii_digit())
    }) {
        row["profileId"] = json!(code);
    }
    if let Some(value) = settings["filament_diameter"]
        .get(position)
        .filter(|v| !v.is_null())
    {
        let mm = value
            .as_f64()
            .or_else(|| value.as_str()?.trim().parse().ok());
        if let Some(mm) = mm.filter(|n| n.is_finite() && *n > 0.0) {
            row["diameterMm"] = json!(mm);
        } else {
            row["material"] = Value::Null;
        }
    }
    row
}

fn inspect(bytes: &[u8]) -> Result<Value, String> {
    inspect_for_profile(bytes, None)
}

fn inspect_for_profile(bytes: &[u8], previous: Option<&str>) -> Result<Value, String> {
    let mut archive = checked_archive(bytes)?;
    let (plates, mut objects) = model(&read_member(
        &mut archive,
        "Metadata/model_settings.config",
        MAX_XML,
    )?)?;
    let settings: Value = serde_json::from_slice(&read_member(
        &mut archive,
        "Metadata/project_settings.config",
        MAX_JSON,
    )?)
    .map_err(|_| "invalid settings")?;
    let settings_hash = sha256_hex(&serde_json::to_vec(&settings).map_err(|_| "invalid settings")?);
    let (layout_hash, previous_hash) = identity::profile_hashes(&settings, previous);
    let geometry = identity::Geometry::read(&mut archive);
    let count = settings["filament_colour"].as_array().map_or(0, Vec::len);
    let inline = if geometry.is_none() && count > 1 {
        paint::inline(&mut archive)
    } else {
        None
    };
    if let Some(paint) = geometry.as_ref().map(|g| &g.paint).or(inline.as_ref()) {
        for (id, colors) in paint {
            if let Some(object) = objects.get_mut(id) {
                object
                    .materials
                    .extend(colors.iter().copied().filter(|n| *n as usize <= count));
            }
        }
    }
    let mut slices = read_member(&mut archive, "Metadata/slice_info.config", MAX_XML)
        .ok()
        .and_then(|xml| xml_plates(&xml).ok())
        .unwrap_or_default();
    let mut result = Vec::new();
    let mut budget = 8 * 1024 * 1024;
    let mut lines = 0;
    for plate in plates {
        let index = plate.index.ok_or("missing index")?;
        let mut layers = None;
        let sliced = slices.remove(&index).and_then(|s| {
            let mut entry = archive
                .by_name(&format!("Metadata/plate_{index}.gcode"))
                .ok()?;
            let size = entry.size();
            if size == 0 {
                return None;
            }
            let plate = s.into_print_plate(index).ok()?;
            // Older exports may still have estimates but no readable layer
            // count. Only a checked toolpath header can supply that number.
            layers = header_layer_count(&mut entry, size).ok();
            Some(plate)
        });
        let ids: BTreeSet<_> = if let Some(s) = &sliced {
            s.filaments.iter().map(|f| f.filament_id).collect()
        } else {
            plate
                .objects
                .iter()
                .filter_map(|id| objects.get(id).map(|o| &o.materials))
                .flatten()
                .copied()
                .collect()
        };
        lines += ids.len();
        if lines > 1024 {
            return Err("too many materials".into());
        }
        let mut materials = Vec::new();
        for id in ids {
            let line = sliced
                .as_ref()
                .and_then(|s| s.filaments.iter().find(|f| f.filament_id == id));
            materials.push(preview_material(&settings, id, line));
        }
        let image = if result.len() < 32 && budget > 0 {
            read_member(
                &mut archive,
                &format!("Metadata/plate_{index}.png"),
                budget.min(2 * 1024 * 1024),
            )
            .ok()
            .filter(|b| valid_preview(b))
            .map(|b| {
                budget -= b.len();
                STANDARD.encode(b)
            })
        } else {
            None
        };
        let revision = geometry
            .as_ref()
            .and_then(|g| g.signature(&plate, &objects, &settings_hash));
        let shape_key = geometry
            .as_ref()
            .and_then(|g| g.signature(&plate, &objects, ""));
        let previous_revision = previous_hash
            .as_ref()
            .and_then(|hash| geometry.as_ref()?.signature(&plate, &objects, hash));
        let parts = sliced
            .as_ref()
            .map(|s| s.objects.len())
            .filter(|n| *n > 0)
            .unwrap_or(plate.objects.len());
        let ids = if let Some(s) = &sliced {
            s.objects
                .iter()
                .map(|o| o.id.clone().unwrap_or_default())
                .collect()
        } else if plate.ids.len() == plate.objects.len() {
            plate.ids
        } else {
            vec![]
        };
        let layout_key = layout_hash
            .as_ref()
            .and_then(|hash| identity::export_key(hash, image.as_deref(), ids.clone()));
        let previous_export_key = previous_hash
            .as_ref()
            .and_then(|hash| identity::export_key(hash, image.as_deref(), ids.clone()));
        let export_key = identity::export_key(&settings_hash, image.as_deref(), ids);
        result.push(json!({"parts":parts,"revision":revision,"exportKey":export_key,"index":index,"name":plate.name,"image":image,"materials":materials,
            "layoutKey":layout_key,"shapeKey":shape_key,"previousExportKey":previous_export_key,"previousRevision":previous_revision,
            "layers":layers,"seconds":sliced.as_ref().and_then(|s|s.prediction_seconds),"grams":sliced.map(|s|s.weight_g)}));
    }
    // Prefer the assembled model over the first plate. Never follow paths
    // or external URLs from package relationships. Plates keep priority
    // within the shared preview budget, including for their export keys.
    let cover = [
        "Auxiliaries/.thumbnails/thumbnail_middle.png",
        "Auxiliaries/.thumbnails/thumbnail_3mf.png",
        "Auxiliaries/.thumbnails/thumbnail_small.png",
    ]
    .into_iter()
    .find_map(|name| {
        read_member(&mut archive, name, budget.min(1024 * 1024))
            .ok()
            .filter(|bytes| valid_preview(bytes))
            .map(|bytes| STANDARD.encode(bytes))
    });
    Ok(
        json!({"cover":cover,"digest":sha256_hex(bytes),"printer":settings["printer_settings_id"].as_str().and_then(safe_text),"plates":result}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn project(xml: &str, toolpath: bool) -> Vec<u8> {
        project_with_mesh(xml, toolpath, "<model>geometry</model>")
    }

    fn project_with_mesh(xml: &str, toolpath: bool, mesh: &str) -> Vec<u8> {
        fixture(
            xml,
            toolpath,
            mesh,
            r##"{"filament_type":["PLA","PETG","PLA","PLA","PLA"],"filament_colour":["#FF00FF","#FFFFFF","#C12E1F","#FF6A13","#00FF00"]}"##,
            r#"<filament id="1" used_g="7.68" type="ABS"/>"#,
        )
    }

    fn fixture(xml: &str, toolpath: bool, mesh: &str, settings: &str, filament: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let mut add = |name: &str, data: &str| {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        };
        add("Metadata/model_settings.config", xml);
        add(
            "3D/3dmodel.model",
            r#"<model><object id="8"><components><component p:path="/3D/Objects/a.model" objectid="7"/></components></object><build><item objectid="8" printable="1"/></build></model>"#,
        );
        add("3D/Objects/a.model", mesh);
        add("Metadata/project_settings.config", settings);
        add(
            "Metadata/slice_info.config",
            &format!(
                r#"<config><plate><metadata key="index" value="2"/><metadata key="weight" value="7.68"/><metadata key="prediction" value="3668"/>{filament}</plate></config>"#
            ),
        );
        if toolpath {
            add("Metadata/plate_2.gcode", "; total layer number: 625\nG1 X1")
        }
        zip.finish().unwrap().into_inner()
    }
    #[test]
    fn cover_ignores_invalid_images_and_uses_a_valid_fallback() {
        let bytes = project(MODEL, false);
        assert!(inspect(&bytes).unwrap()["cover"].is_null());
        let mut zip = zip::ZipWriter::new_append(Cursor::new(bytes)).unwrap();
        zip.start_file(
            "Auxiliaries/.thumbnails/thumbnail_middle.png",
            SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"invalid").unwrap();
        let mut png = Vec::new();
        png::Encoder::new(&mut png, 1, 1)
            .write_header()
            .unwrap()
            .write_image_data(&[0])
            .unwrap();
        zip.start_file(
            "Auxiliaries/.thumbnails/thumbnail_3mf.png",
            SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(&png).unwrap();
        let archive = zip.finish().unwrap().into_inner();
        assert_eq!(inspect(&archive).unwrap()["cover"], STANDARD.encode(png));
    }

    const MODEL: &str = r#"<config><object id="8"><metadata key="extruder" value="2"/></object><plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="8"/></model_instance></plate></config>"#;

    #[test]
    fn plain_pla_palette_entries_with_support_presets_are_not_model_filament() {
        let settings = r##"{"filament_type":["PLA","PLA"],"filament_ids":["GFA00","GFS02"],
            "filament_colour":["#FFFFFF","#FFFFFF"]}"##;
        let line = r#"<filament id="2" type="PLA" tray_info_idx="GFS02" used_g="0.72"/>"#;
        let preview = |settings: &str, line: &str, sliced| {
            let bytes = fixture(MODEL, sliced, "<model/>", settings, line);
            inspect(&bytes).unwrap()["plates"][0]["materials"][0].clone()
        };
        for sliced in [false, true] {
            let row = preview(settings, line, sliced);
            assert_eq!(row["id"], 2);
            assert_eq!(row["material"], "PLA-S");
            assert_eq!(row["profileId"], "GFS02");
            assert_eq!(row["grams"].is_number(), sliced);
        }
        let sliced_only = preview("{}", &line.replace("GFS02", "gfs02"), true);
        assert_eq!(sliced_only["material"], "PLA-S");
        assert_eq!(sliced_only["profileId"], "GFS02");
        let basic = settings.replace("GFS02", "GFA00");
        assert_eq!(preview(&basic, line, false)["material"], "PLA");
        let conflict = preview(&basic, line, true);
        assert!(conflict["material"].is_null());
        assert!(conflict.get("profileId").is_none());
        let dual = settings.replace("GFS02", "GFS05");
        let palette_only = preview(&dual, line, false);
        assert_eq!(palette_only["material"], "Support for PLA/PETG");
        assert_eq!(palette_only["profileId"], "GFS05");
        let named = preview(r#"{"filament_type":["PLA","PLA-S"]}"#, line, false);
        assert_eq!(named["material"], "PLA-S");
        assert!(named.get("profileId").is_none());
        assert_eq!(
            preview(settings, &line.replace("PLA", "PLA-S"), true)["material"],
            "PLA-S"
        );
    }

    #[test]
    fn tpu_preview_uses_palette_position_and_sliced_profile_for_both_file_types() {
        let settings = r##"{"filament_type":["TPU-AMS","TPU"],"filament_ids":["GFU02","GFU06"],
            "filament_diameter":[1.75,"2.85"],"filament_colour":["#000000","#000000"]}"##;
        let filament = r#"<filament id="2" type="TPU" tray_info_idx="GFU06" nozzle_diameter="0.4" used_g="7.68"/>"#;
        let preview = |settings, filament, sliced| {
            let bytes = fixture(MODEL, sliced, "<model/>", settings, filament);
            inspect(&bytes).unwrap()["plates"][0]["materials"][0].clone()
        };
        for sliced in [false, true] {
            let row = preview(settings, filament, sliced);
            assert_eq!(row["id"], 2);
            assert_eq!(row["material"], "TPU");
            assert_eq!(row["diameterMm"], 2.85);
            assert_eq!(row["profileId"], "GFU06");
            assert_eq!(row["grams"].is_number(), sliced);
        }
        let ams = r#"<filament id="1" type="TPU-AMS" tray_info_idx="GFU02" used_g="7.68"/>"#;
        assert_eq!(preview(settings, ams, true)["diameterMm"], 1.75);
        assert_eq!(preview("{}", ams, true)["profileId"], "GFU02");
        let mismatch = settings.replace("GFU06", "GFU02");
        assert!(preview(&mismatch, filament, true)["material"].is_null());
        let invalid = settings.replace("2.85", "NaN");
        assert!(preview(&invalid, filament, false)["material"].is_null());
    }

    #[test]
    fn revision_ignores_transient_identifiers_but_tracks_material_and_geometry() {
        let xml=MODEL.replace("</model_instance>",r#"<metadata key="instance_id" value="0"/><metadata key="identify_id" value="123"/></model_instance>"#);
        let revision =
            |s: &str| inspect(&project(s, false)).unwrap()["plates"][0]["revision"].clone();
        assert!(revision(&xml).is_string());
        assert_eq!(revision(&xml), revision(&xml.replace("123", "456")));
        assert_ne!(
            revision(&xml),
            revision(&xml.replace("extruder", "disabled"))
        );
        assert!(revision(MODEL).is_null());
        let export =
            |id: &str| identity::export_key("settings", Some("image"), vec![id.to_string()]);
        assert_ne!(export("123"), export("456"));
        assert!(export("").is_none());
    }

    #[test]
    fn profile_keys_verify_the_layout_and_can_reconstruct_a_legacy_export() {
        let xml = MODEL.replace("</model_instance>", r#"<metadata key="instance_id" value="0"/><metadata key="identify_id" value="123"/></model_instance>"#);
        let preview = |xml: &str, printer: &str, color: &str, mesh: &str, old: Option<&str>| {
            let settings = json!({"printer_settings_id": printer,"filament_type":["PLA","PETG"],"filament_colour":["#FF00FF",color]});
            let id = if xml.contains("456") { "456" } else { "123" };
            let slice = format!(
                r#"<object identify_id="{id}" name="Boat" skipped="false"/><filament id="2" used_g="7.68" type="PETG"/>"#
            );
            let bytes = fixture(xml, old.is_some(), mesh, &settings.to_string(), &slice);
            let mut zip = zip::ZipWriter::new_append(Cursor::new(bytes)).unwrap();
            let mut png = Vec::new();
            png::Encoder::new(&mut png, 1, 1)
                .write_header()
                .unwrap()
                .write_image_data(&[0])
                .unwrap();
            zip.start_file("Metadata/plate_2.png", SimpleFileOptions::default())
                .unwrap();
            zip.write_all(&png).unwrap();
            let bytes = zip.finish().unwrap().into_inner();
            inspect_for_profile(&bytes, old).unwrap()["plates"][0].clone()
        };
        let original = preview(&xml, "P3C", "#FFFFFF", "mesh", None);
        let next = preview(&xml, "P1S", "#FFFFFF", "mesh", Some("P3C"));
        for key in ["exportKey", "layoutKey", "shapeKey", "revision"] {
            assert!(original[key].is_string(), "{key}");
        }
        assert!(original["grams"].is_null());
        assert_eq!(next["grams"], 7.68);
        assert_ne!(original["exportKey"], next["exportKey"]);
        assert_eq!(original["exportKey"], next["previousExportKey"]);
        assert_eq!(original["revision"], next["previousRevision"]);
        assert_eq!(original["shapeKey"], next["shapeKey"]);
        assert_eq!(original["layoutKey"], next["layoutKey"]);
        for wrong in [
            preview(
                &xml.replace("123", "456"),
                "P1S",
                "#FFFFFF",
                "mesh",
                Some("P3C"),
            ),
            preview(&xml, "P1S", "#333333", "mesh", Some("P3C")),
        ] {
            assert_ne!(original["layoutKey"], wrong["layoutKey"]);
            assert_ne!(original["exportKey"], wrong["previousExportKey"]);
        }
        let other = preview(&xml, "P1S", "#FFFFFF", "other", Some("P3C"));
        assert_ne!(original["shapeKey"], other["shapeKey"]);
        assert_ne!(original["revision"], other["previousRevision"]);
    }

    #[test]
    fn model_only_never_uses_leftover_slice_estimates() {
        let result = inspect(&project(MODEL, false)).unwrap();
        let row = &result["plates"][0];
        assert_eq!(row["index"], 2);
        assert_eq!(row["parts"], 1);
        assert_eq!(row["materials"][0]["material"], "PETG");
        assert!(row["grams"].is_null() && row["seconds"].is_null());
    }
    #[test]
    fn painted_components_add_only_referenced_palette_entries_without_estimates() {
        let mesh = r#"<model><resources>
          <object id="7"><mesh><triangles>
            <triangle/><triangle paint_color="8"/><triangle paint_color="0C"/>
            <triangle paint_color="1C"/><triangle paint_color="1C"/>
            <triangle paint_color="3C"/>
          </triangles></mesh></object>
          <object id="9"><mesh><triangles><triangle paint_color="2C"/></triangles></mesh></object>
        </resources></model>"#;
        let xml = MODEL.replace(r#"key="extruder" value="2""#, r#"key="extruder" value="1""#);
        let result = inspect(&project_with_mesh(&xml, false, mesh)).unwrap();
        let row = &result["plates"][0];
        let materials = row["materials"].as_array().unwrap();
        assert_eq!(
            materials
                .iter()
                .map(|m| m["color"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["#FF00FF", "#FFFFFF", "#C12E1F", "#FF6A13"]
        );
        assert!(materials.iter().all(|m| m["grams"].is_null()));
        assert!(row["grams"].is_null() && row["seconds"].is_null());

        let sliced = inspect(&project_with_mesh(&xml, true, mesh)).unwrap();
        let materials = sliced["plates"][0]["materials"].as_array().unwrap();
        assert_eq!(materials.len(), 1);
        assert_eq!(materials[0]["grams"], 7.68);
    }

    #[test]
    fn matching_sliced_plate_takes_priority() {
        let result = inspect(&project(MODEL, true)).unwrap();
        let row = &result["plates"][0];
        assert_eq!(row["materials"][0]["material"], "ABS");
        assert_eq!(row["grams"], 7.68);
        assert_eq!(row["seconds"], 3668);
        assert_eq!(row["layers"], 625);
        assert!(inspect(&project(MODEL, false)).unwrap()["plates"][0]["layers"].is_null());
    }
    #[test]
    fn rejects_ambiguous_and_non_project_files() {
        assert!(inspect(b"not a project").is_err());
        assert!(inspect(&project(
            &MODEL.replace(
                "</config>",
                r#"<plate><metadata key="plater_id" value="2"/></plate></config>"#
            ),
            false
        ))
        .is_err());
        assert!(inspect(&project(&format!("<!DOCTYPE config>{MODEL}"), false)).is_err());
    }
}
