// Accept a Bambu layout of build instances and either inline meshes or
// component references to package members. Never follow external links.
use super::*;
use std::io::BufReader;

const MAX_FACES: usize = 3_000_000;
const MAX_ITEMS: usize = 16_384;
const RECORD: usize = 40;
type Point = [f32; 3];

#[derive(Clone, Copy)]
struct Transform([f32; 12]);

const IDENTITY: Transform = Transform([1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.]);

impl Transform {
    fn read(e: &BytesStart<'_>) -> Result<Self, String> {
        let Some(raw) = e.try_get_attribute("transform").map_err(|_| INVALID)? else {
            return Ok(IDENTITY);
        };
        let mut values = raw.value.split_ascii_whitespace();
        let mut result = IDENTITY;
        for field in &mut result.0 {
            *field = finite(values.next().ok_or(INVALID)?)?;
        }
        if values.next().is_some() || result.determinant().abs() < 1e-18 {
            return Err(INVALID.into());
        }
        Ok(result)
    }

    fn determinant(self) -> f32 {
        let [a, b, c, d, e, f, g, h, i, ..] = self.0;
        a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    }

    // 3MF uses row vectors. Apply the component transform, then the build
    // item transform. Translations occupy the last three entries.
    fn apply(self, [x, y, z]: Point) -> Point {
        let m = self.0;
        std::array::from_fn(|i| x * m[i] + y * m[3 + i] + z * m[6 + i] + m[9 + i])
    }
}

fn finite(raw: &str) -> Result<f32, String> {
    raw.parse::<f32>()
        .ok()
        .filter(|x| x.abs() <= 1e7)
        .ok_or_else(|| INVALID.into())
}

struct Component {
    file: String,
    id: i64,
    pose: Transform,
}

#[derive(Default)]
struct Object {
    components: Vec<Component>,
    vertices: Vec<Point>,
    faces: Vec<[u32; 4]>,
}

#[derive(Default)]
struct Document {
    objects: BTreeMap<i64, Object>,
    items: BTreeMap<i64, Vec<Option<Transform>>>,
}

fn vertex(e: &BytesStart<'_>) -> Result<Point, String> {
    let mut coordinates = [f32::NAN; 3];
    for attr in e.attributes() {
        let attr = attr.map_err(|_| INVALID)?;
        let index = match attr.key.as_ref() {
            "x" => 0,
            "y" => 1,
            "z" => 2,
            _ => continue,
        };
        coordinates[index] = finite(attr.value.as_ref())?;
    }
    if coordinates.iter().any(|n| !n.is_finite()) {
        return Err(INVALID.into());
    }
    Ok(coordinates)
}

fn triangle(e: &BytesStart<'_>, n: usize) -> Result<[u32; 4], String> {
    let mut face = [u32::MAX, u32::MAX, u32::MAX, 0];
    for attr in e.attributes() {
        let attr = attr.map_err(|_| INVALID)?;
        let value = attr.value.as_ref();
        match attr.key.as_ref() {
            "v1" => face[0] = value.parse().map_err(|_| INVALID)?,
            "v2" => face[1] = value.parse().map_err(|_| INVALID)?,
            "v3" => face[2] = value.parse().map_err(|_| INVALID)?,
            "paint_color" => face[3] = paint::face(value).ok_or(INVALID)?,
            // No reliable mapping from independent 3MF property tables to
            // the selected Bambu filament palette.
            "pid" | "p1" | "p2" | "p3" => return Err(INVALID.into()),
            _ => (),
        }
    }
    if face[..3].iter().any(|&index| index as usize >= n) {
        return Err(INVALID.into());
    }
    Ok(face)
}

fn component(e: &BytesStart<'_>) -> Result<Component, String> {
    let file = if e
        .try_get_attribute("p:path")
        .map_err(|_| INVALID)?
        .is_some()
    {
        let path = attribute(e, "p:path").ok_or(INVALID)?;
        let name = path.strip_prefix('/').unwrap_or(&path);
        if !name.starts_with("3D/Objects/")
            || !name.ends_with(".model")
            || name.contains("..")
            || name.contains([':', '\\'])
        {
            return Err(INVALID.into());
        }
        name.to_string()
    } else {
        MODEL.to_string()
    };
    Ok(Component {
        file,
        id: positive(&attribute(e, "objectid").ok_or(INVALID)?)?,
        pose: Transform::read(e)?,
    })
}

// Decode each referenced member at most once. Individual XML events and
// expanded bytes, index counts and instanced triangle counts all have caps.
fn document(archive: &mut Archive<'_>, name: &str, budget: &mut u64) -> Result<Document, String> {
    let file = archive.by_name(name).map_err(|_| INVALID)?;
    let size = file.size();
    *budget = budget.checked_sub(size).ok_or(LARGE)?;
    let mut reader = Reader::from_reader(BufReader::with_capacity(65536, file.take(size + 1)));
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut result = Document::default();
    let mut object = None;
    let mut depth = 0;
    let mut root = false;
    let mut references = 0;
    let mut vertices = 0;
    let mut faces = 0;
    loop {
        buf.clear();
        let event = reader.read_event_into(&mut buf).map_err(|_| INVALID)?;
        if event.len() > MAX_XML {
            return Err(LARGE.into());
        }
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let tag = e.name();
                if depth == 0 && (tag.as_ref() != "model" || root) {
                    return Err(INVALID.into());
                }
                match tag.as_ref() {
                    "model" => {
                        if root || attribute(e, "unit").is_some_and(|unit| unit != "millimeter") {
                            return Err(INVALID.into());
                        }
                        root = true;
                    }
                    "object" if depth == 2 && object.is_none() => {
                        let id = positive(&attribute(e, "id").ok_or(INVALID)?)?;
                        if result.objects.len() >= MAX_ITEMS
                            || result.objects.contains_key(&id)
                            || matches!(event, Event::Empty(_))
                        {
                            return Err(INVALID.into());
                        }
                        object = Some((id, Object::default()));
                    }
                    "component" if depth == 4 => {
                        references += 1;
                        object
                            .as_mut()
                            .ok_or(INVALID)?
                            .1
                            .components
                            .push(component(e)?);
                    }
                    "item" if depth == 2 => {
                        references += 1;
                        let id = positive(&attribute(e, "objectid").ok_or(INVALID)?)?;
                        let printed =
                            !matches!(attribute(e, "printable").as_deref(), Some("0" | "false"));
                        result.items.entry(id).or_default().push(if printed {
                            Some(Transform::read(e)?)
                        } else {
                            None
                        });
                    }
                    "vertex" if depth == 5 => {
                        vertices += 1;
                        object.as_mut().ok_or(INVALID)?.1.vertices.push(vertex(e)?);
                    }
                    "triangle" if depth == 5 => {
                        faces += 1;
                        let mesh = &mut object.as_mut().ok_or(INVALID)?.1;
                        mesh.faces.push(triangle(e, mesh.vertices.len())?);
                    }
                    "component" | "object" | "item" | "vertex" | "triangle" => {
                        return Err(INVALID.into())
                    }
                    _ => (),
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
                if depth > 32 || references > MAX_ITEMS || vertices > MAX_FACES || faces > MAX_FACES
                {
                    return Err(LARGE.into());
                }
            }
            Event::End(e) => {
                if e.name().as_ref() == "object" {
                    let (id, mesh) = object.take().ok_or(INVALID)?;
                    result.objects.insert(id, mesh);
                }
                depth -= 1;
            }
            Event::DocType(_) => return Err(INVALID.into()),
            Event::Eof if root && depth == 0 && reader.buffer_position() == size => {
                return Ok(result)
            }
            Event::Eof => return Err(INVALID.into()),
            _ => (),
        }
    }
}

struct Placement {
    id: i64,
    part: Transform,
    item: Transform,
    base: u32,
}

fn plan(
    root: &Document,
    plate: ModelPlate,
    info: &ObjectMaterials,
) -> Result<BTreeMap<String, Vec<Placement>>, String> {
    if plate.instances.len() != plate.objects.len() {
        return Err(INVALID.into());
    }
    let mut plan = BTreeMap::<String, Vec<Placement>>::new();
    let mut instances = BTreeSet::new();
    let mut count = 0;
    for (id, instance) in plate.objects.into_iter().zip(plate.instances) {
        if !instances.insert((id, instance)) {
            return Err(INVALID.into());
        }
        let Some(item) = *root
            .items
            .get(&id)
            .and_then(|items| items.get(instance))
            .ok_or(INVALID)?
        else {
            continue;
        };
        let object = root.objects.get(&id).ok_or(INVALID)?;
        let config = info.get(&id).ok_or(INVALID)?;
        let direct = Component {
            file: MODEL.into(),
            id,
            pose: IDENTITY,
        };
        let parts = if object.components.is_empty() {
            std::slice::from_ref(&direct)
        } else if object.faces.is_empty() {
            &object.components
        } else {
            return Err(INVALID.into());
        };
        for part in parts {
            count += 1;
            if count > MAX_ITEMS {
                return Err(LARGE.into());
            }
            let meta = config.parts.get(&part.id);
            if meta.is_none() && !config.parts.is_empty() {
                return Err(INVALID.into());
            }
            if meta.is_some_and(|m| !m.normal) {
                continue;
            }
            let base = meta
                .and_then(|m| m.extruder)
                .or(config.extruder)
                .unwrap_or(1);
            plan.entry(part.file.clone()).or_default().push(Placement {
                id: part.id,
                part: part.pose,
                item,
                base,
            });
        }
    }
    Ok(plan)
}

fn render(
    out: &mut Vec<u8>,
    doc: &Document,
    placements: &[Placement],
    palette_size: u32,
) -> Result<(), String> {
    for p in placements {
        let mesh = doc.objects.get(&p.id).ok_or(INVALID)?;
        if mesh.faces.is_empty() || !mesh.components.is_empty() {
            return Err(INVALID.into());
        }
        if out.len() / RECORD + mesh.faces.len() > MAX_FACES {
            return Err(LARGE.into());
        }
        out.reserve(mesh.faces.len() * RECORD);
        let mirrored =
            p.part.determinant().is_sign_negative() != p.item.determinant().is_sign_negative();
        for &[a, b, c, paint] in &mesh.faces {
            let id = if paint == 0 { p.base } else { paint };
            if id == 0 || id > palette_size {
                return Err(INVALID.into());
            }
            for index in if mirrored { [a, c, b] } else { [a, b, c] } {
                let point = p.item.apply(p.part.apply(mesh.vertices[index as usize]));
                for v in point {
                    if !v.is_finite() || v.abs() > 1e7 {
                        return Err(INVALID.into());
                    }
                    out.extend_from_slice(&v.to_le_bytes());
                }
            }
            out.extend_from_slice(&id.to_le_bytes());
        }
    }
    Ok(())
}

pub(super) fn preview(bytes: &[u8], index: i64) -> Result<Vec<u8>, String> {
    let mut archive = checked_archive(bytes)?;
    let count = palette(&read_member(&mut archive, SETTINGS, MAX_JSON)?)?.len() as u32;
    let (plates, info) = model(&read_member(
        &mut archive,
        "Metadata/model_settings.config",
        MAX_XML,
    )?)?;
    let plate = plates
        .into_iter()
        .find(|p| p.index == Some(index))
        .ok_or(INVALID)?;
    let mut budget = MAX_GEOMETRY_BYTES;
    let root = document(&mut archive, MODEL, &mut budget)?;
    let mut plan = plan(&root, plate, &info)?;
    let mut out = Vec::new();
    if let Some(local) = plan.remove(MODEL) {
        render(&mut out, &root, &local, count)?;
    }
    drop(root);
    for (name, placements) in plan {
        let doc = document(&mut archive, &name, &mut budget)?;
        render(&mut out, &doc, &placements, count)?;
    }
    if out.is_empty() {
        return Err(INVALID.into());
    }
    Ok(out)
}
