// Match model revisions by their actual component meshes and placement. A
// missing/unsupported representation still permits preview, never transfer.
use super::*;
use sha2::{Digest, Sha256};

#[derive(Default)]
pub(super) struct Geometry {
    pub(super) paint: BTreeMap<i64, BTreeSet<i64>>,
    components: BTreeMap<i64, Vec<String>>,
    placements: BTreeMap<i64, Vec<String>>,
    unit: String,
}

impl Geometry {
    pub(super) fn read(archive: &mut ZipArchive<Cursor<&[u8]>>) -> Option<Self> {
        let xml = read_member(archive, "3D/3dmodel.model", MAX_XML).ok()?;
        let mut reader = Reader::from_reader(xml.as_slice());
        let mut result = Self::default();
        let mut files = HashMap::new();
        let mut budget = 128 * 1024 * 1024;
        let mut active = None;
        let mut depth = 0;
        loop {
            match reader.read_event().ok()? {
                Event::Start(e) => {
                    depth += 1;
                    if depth > 32 {
                        return None;
                    }
                    match e.name().as_ref() {
                        "model" => result.unit = attribute(&e, "unit").unwrap_or_default(),
                        "object" => {
                            let id = positive(&attribute(&e, "id")?).ok()?;
                            if active.is_some() || result.components.insert(id, vec![]).is_some() {
                                return None;
                            }
                            active = Some(id);
                        }
                        "mesh" | "component" | "item" => return None,
                        _ => (),
                    }
                }
                Event::End(e) => {
                    depth -= 1;
                    if e.name().as_ref() == "object" {
                        active = None;
                    }
                }
                Event::Empty(e) => match e.name().as_ref() {
                    "component" => {
                        let path = attribute(&e, "p:path")?;
                        let name = path.strip_prefix('/').unwrap_or(&path);
                        if !name.starts_with("3D/Objects/")
                            || !name.ends_with(".model")
                            || name.contains("..")
                        {
                            return None;
                        }
                        if !files.contains_key(name) {
                            let data = read_member(archive, name, budget).ok()?;
                            if data.is_empty() {
                                return None;
                            }
                            budget -= data.len();
                            let colors = paint::read(&data).unwrap_or_default();
                            files.insert(name.to_owned(), (sha256_hex(&data), colors));
                        }
                        let (hash, colors) = &files[name];
                        if let Some(id) = attribute(&e, "objectid").and_then(|v| positive(&v).ok())
                            && let Some(painted) = colors.get(&id)
                        {
                            result.paint.entry(active?).or_default().extend(painted);
                        }
                        result.components.get_mut(&active?)?.push(format!(
                            "{}:{}",
                            hash,
                            sha256_hex(e.as_bytes())
                        ));
                    }
                    "item" => {
                        let id = positive(&attribute(&e, "objectid")?).ok()?;
                        result
                            .placements
                            .entry(id)
                            .or_default()
                            .push(sha256_hex(e.as_bytes()));
                    }
                    _ => (),
                },
                Event::DocType(_) => return None,
                Event::Eof => {
                    for components in result.components.values_mut() {
                        if !components.is_empty() {
                            *components = vec![sha256_hex(components.join("|").as_bytes())];
                        }
                    }
                    return (depth == 0).then_some(result);
                }
                _ => (),
            }
        }
    }

    pub(super) fn signature(
        &self,
        plate: &ModelPlate,
        objects: &ObjectMaterials,
        settings: &str,
    ) -> Option<String> {
        if plate.objects.is_empty() || plate.instances.len() != plate.objects.len() {
            return None;
        }
        let mut parts = vec![];
        for (&id, &instance) in plate.objects.iter().zip(&plate.instances) {
            let components = self.components.get(&id)?;
            if components.is_empty() {
                return None;
            }
            let pose = self.placements.get(&id)?.get(instance)?;
            let config = objects.get(&id)?.config.clone().finalize();
            let mut hash = Sha256::new();
            hash.update(config);
            hash.update(pose);
            for mesh in components {
                hash.update(mesh);
            }
            parts.push(hash.finalize());
        }
        parts.sort();
        let mut hash = Sha256::new();
        hash.update(settings);
        hash.update(&self.unit);
        hash.update(plate.options.clone().finalize());
        for part in parts {
            hash.update(part);
        }
        Some(sha256_hex(&hash.finalize()))
    }
}

// The normal export key remains strict. Compare different printer presets
// only on explicit imports, retaining all non-profile settings (including
// filament IDs, colors and diameters), object IDs and the plate image.
pub(super) fn profile_hashes(
    settings: &Value,
    previous: Option<&str>,
) -> (Option<String>, Option<String>) {
    let Some(current) = settings["printer_settings_id"].as_str().and_then(safe_text) else {
        return (None, None);
    };
    let mut copy = settings.clone();
    let hash = |value: &Value| serde_json::to_vec(value).ok().map(|data| sha256_hex(&data));
    let legacy = previous.filter(|name| *name != current).and_then(|name| {
        copy["printer_settings_id"] = json!(name);
        hash(&copy)
    });
    if let Some(map) = copy.as_object_mut() {
        for key in [
            "printer_settings_id",
            "printer_model",
            "printer_variant",
            "print_settings_id",
            "nozzle_diameter",
            "printable_area",
            "printable_height",
        ] {
            map.remove(key);
        }
    }
    (hash(&copy), legacy)
}

pub(super) fn export_key(
    settings: &str,
    image: Option<&str>,
    mut ids: Vec<String>,
) -> Option<String> {
    if ids.is_empty() || ids.iter().any(|id| positive(id).is_err()) {
        return None;
    }
    ids.sort();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return None;
    }
    Some(sha256_hex(
        &serde_json::to_vec(&(settings, sha256_hex(image?.as_bytes()), ids)).ok()?,
    ))
}
