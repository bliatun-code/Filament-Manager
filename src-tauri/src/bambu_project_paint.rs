// Bambu Studio stores a subdivision tree per painted triangle, in reverse
// hexadecimal order. Count pending faces rather than recursing on file input.
// See TriangleSelector::deserialize in BambuStudio/src/libslic3r.
use super::*;

fn decode(encoded: &str, colors: &mut BTreeSet<i64>) -> Option<()> {
    let mut digits = encoded.chars().rev().map(|c| c.to_digit(16));
    let mut pending = 1usize;
    let mut found = [0u64; 4];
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
        // Zero inherits the object's ordinary extruder.
        if id > 0 {
            found[((id - 1) / 64) as usize] |= 1 << ((id - 1) % 64);
        }
    }
    if digits.next().is_some() {
        return None;
    }
    for (i, mut word) in found.into_iter().enumerate() {
        while word != 0 {
            colors.insert((64 * i + word.trailing_zeros() as usize + 1) as i64);
            word &= word - 1;
        }
    }
    Some(())
}

// Component IDs are local to a mesh file. A single file can serve objects
// on different plates, so never combine all of its painted colors.
pub(super) fn read(data: &[u8]) -> Option<BTreeMap<i64, BTreeSet<i64>>> {
    let mut objects = BTreeMap::new();
    if !std::str::from_utf8(data).ok()?.contains("paint_color") {
        return Some(objects);
    }
    let mut reader = Reader::from_reader(data);
    let mut path = Vec::new();
    let mut active = None;
    loop {
        let event = reader.read_event().ok()?;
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
            Event::Eof => return path.is_empty().then_some(objects),
            _ => (),
        }
    }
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
