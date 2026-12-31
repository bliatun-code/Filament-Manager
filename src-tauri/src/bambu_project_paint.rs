// Bambu Studio stores a subdivision tree per painted triangle, in reverse
// hexadecimal order. Count pending faces rather than recursing on file input.
// See TriangleSelector::deserialize in BambuStudio/src/libslic3r.
use super::*;
use std::io::BufReader;

pub(super) type Paint = BTreeMap<i64, BTreeSet<i64>>;

fn visit(encoded: &str, mut leaf: impl FnMut(u32)) -> Option<()> {
    let mut digits = encoded.chars().rev().map(|c| c.to_digit(16));
    let mut pending = 1usize;
    while pending != 0 {
        let code = digits.next()??;
        let split = code & 3;
        if split != 0 {
            // One face becomes split + 1 children.
            pending += split as usize;
            continue;
        }
        pending -= 1;
        let mut id = code >> 2;
        if id == 3 {
            loop {
                let extra = digits.next()??;
                id += extra;
                if id > 256 {
                    return None;
                }
                if extra != 15 {
                    break;
                }
            }
        }
        leaf(id);
    }
    if digits.next().is_some() {
        return None;
    }
    Some(())
}

// The preview has one swatch per source triangle. Approximate boundaries
// within a triangle by the most frequent leaf, leaving the source untouched.
pub(super) fn face(encoded: &str) -> Option<u32> {
    if encoded.len() <= 2 {
        let mut id = 0;
        visit(encoded, |color| id = color)?;
        return Some(id);
    }
    let mut counts = [0u32; 257];
    let mut best = 0;
    visit(encoded, |id| {
        counts[id as usize] += 1;
        if counts[id as usize] > counts[best as usize] {
            best = id;
        }
    })?;
    Some(best)
}

fn decode(encoded: &str, colors: &mut BTreeSet<i64>) -> Option<()> {
    let mut found = [0u64; 4];
    visit(encoded, |id| {
        // Zero inherits the object's ordinary extruder.
        if id > 0 {
            found[((id - 1) / 64) as usize] |= 1 << ((id - 1) % 64);
        }
    })?;
    for (i, mut word) in found.into_iter().enumerate() {
        while word != 0 {
            colors.insert((64 * i + word.trailing_zeros() as usize + 1) as i64);
            word &= word - 1;
        }
    }
    Some(())
}

// Older Bambu projects put meshes and components in the root member. Paint
// can still be previewed even when a revision transfer isn't supported.
pub(super) fn inline(archive: &mut ZipArchive<Cursor<&[u8]>>) -> Option<Paint> {
    let file = archive.by_name("3D/3dmodel.model").ok()?;
    let size = file.size();
    if size > MAX_GEOMETRY_BYTES {
        return None;
    }
    let mut source = file.take(size + 1);
    let result = read(BufReader::new(&mut source))?;
    (source.limit() == 1).then_some(result)
}

// Component IDs are local to a mesh file. A single file can serve objects
// on different plates, so never combine all of its painted colors.
pub(super) fn read(data: impl std::io::BufRead) -> Option<Paint> {
    let mut objects = BTreeMap::new();
    let mut components = Vec::new();
    let mut reader = Reader::from_reader(data);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut path = Vec::new();
    let mut active = None;
    loop {
        buf.clear();
        let event = reader.read_event_into(&mut buf).ok()?;
        if event.len() > MAX_XML {
            return None;
        }
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let name = e.name();
                let tag = name.as_ref();
                if path.as_slice() == ["model", "resources"] && tag == "object" {
                    let id = positive(&attribute(e, "id")?).ok()?;
                    if objects.len() >= 8192 || objects.insert(id, BTreeSet::new()).is_some() {
                        return None;
                    }
                    active = Some(id);
                }
                if tag == "component"
                    && path.as_slice() == ["model", "resources", "object", "components"]
                    && e.try_get_attribute("p:path").ok()?.is_none()
                {
                    if components.len() >= 16384 {
                        return None;
                    }
                    components.push((active?, positive(&attribute(e, "objectid")?).ok()?));
                }
                if tag == "triangle"
                    && path.as_slice() == ["model", "resources", "object", "mesh", "triangles"]
                    && let Some(value) = e.try_get_attribute("paint_color").ok()?
                {
                    let _ = decode(value.value.as_ref(), objects.get_mut(&active?)?);
                }
                if matches!(event, Event::Start(_)) {
                    path.push(match tag {
                        "model" => "model",
                        "resources" => "resources",
                        "object" => "object",
                        "components" => "components",
                        "mesh" => "mesh",
                        "triangles" => "triangles",
                        _ => "other",
                    });
                    if path.len() > 32 {
                        return None;
                    }
                }
            }
            Event::End(_) => {
                path.pop()?;
            }
            Event::DocType(_) => return None,
            Event::Eof => break,
            _ => (),
        }
    }
    for (parent, child) in components {
        let colors = objects.get(&child)?.clone();
        objects.get_mut(&parent)?.extend(colors);
    }
    path.is_empty().then_some(objects)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_faces_use_reversed_child_codes_and_extended_palette_ids() {
        let mut ids = BTreeSet::new();
        // Four children, the last split into two. Zero inherits the base.
        decode("0FC011C0C83", &mut ids).unwrap();
        assert_eq!(ids, BTreeSet::from([2, 3, 4, 18]));
    }

    #[test]
    fn malformed_faces_cannot_contribute_partial_colors() {
        let mut ids = BTreeSet::new();
        for invalid in [
            "",
            "81",
            "C",
            "FC",
            "z8",
            "880",
            "1C8",
            "0FFFFFFFFFFFFFFFFFC",
        ] {
            assert!(decode(invalid, &mut ids).is_none(), "{invalid}");
        }
        assert!(ids.is_empty());
    }
}
