//! Grouping hints for completed local history only. Neither a MakerWorld design
//! nor a plate preview proves that an execution belongs to a production plan.
use super::{standard, BambuPrintPlate, FilamentDatabase, MakerWorldIdentity, ProjectRun};
use crate::backend::bambu_print_plate::valid_file_name;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::Cursor,
    sync::{LazyLock, Mutex},
};

type Hash = [u8; 32];

#[derive(Deserialize)]
struct Archive {
    #[serde(flatten)]
    plate: BambuPrintPlate,
    makerworld: Option<MakerWorldIdentity>,
}

struct Keys {
    plate: BambuPrintPlate,
    model: Option<String>,
    preview: Option<String>,
}

fn key(fields: impl Serialize) -> Option<String> {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(serde_json::to_vec(&fields).ok()?) {
        write!(hex, "{byte:02x}").ok()?;
    }
    Some(hex)
}

fn meaningful(name: &str) -> bool {
    if name.trim() != name
        || name.len() > 512
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let lower = name.to_lowercase();
    let mut stem = lower.as_str();
    for ext in [".3mf", ".gcode", ".stl", ".obj", ".step"] {
        stem = stem.strip_suffix(ext).unwrap_or(stem);
    }
    let stem =
        stem.trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, ' ' | '_' | '-' | '.'));
    stem.chars().any(char::is_alphabetic)
        && !matches!(
            stem,
            "default"
                | "untitled"
                | "model"
                | "object"
                | "part"
                | "plate"
                | "print"
                | "cube"
                | "test"
        )
}

fn design_id(design: &MakerWorldIdentity) -> Option<(&str, &str)> {
    let region = design.region.as_deref()?;
    let model = design.model.as_str();
    let profile = design.profile.as_str();
    (region.len() == 2
        && region.bytes().all(|b| b.is_ascii_uppercase())
        && (6..=64).contains(&model.len())
        && model.bytes().all(|b| b.is_ascii_alphanumeric())
        && !model
            .strip_prefix(region)
            .unwrap_or(model)
            .bytes()
            .all(|b| b == b'0')
        && (1..=64).contains(&profile.len())
        && profile.bytes().all(|b| b.is_ascii_digit())
        && !profile.bytes().all(|b| b == b'0'))
    .then_some((region, model))
}

// Only cache a deterministic property of the exact PNG bytes. No archive ID,
// task metadata or library state is shared between calls.
static PREVIEWS: LazyLock<Mutex<HashMap<Hash, Option<Hash>>>> = LazyLock::new(Default::default);

fn preview(bytes: &[u8]) -> Option<Hash> {
    let hash = Hash::from(Sha256::digest(bytes));
    if let Ok(cache) = PREVIEWS.lock()
        && let Some(key) = cache.get(&hash)
    {
        return *key;
    }
    let key = decode_preview(bytes, hash);
    if let Ok(mut cache) = PREVIEWS.lock() {
        if cache.len() >= 512 {
            cache.clear();
        }
        cache.insert(hash, key);
    }
    key
}

fn decode_preview(bytes: &[u8], exact: Hash) -> Option<Hash> {
    let mut decoder = png::Decoder::new_with_limits(
        Cursor::new(bytes),
        png::Limits {
            bytes: 8 * 1024 * 1024,
        },
    );
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if !(64..=1024).contains(&info.width)
        || !(64..=1024).contains(&info.height)
        || info.animation_control.is_some()
    {
        return None;
    }
    let mut pixels = vec![
        0;
        reader
            .output_buffer_size()
            .filter(|n| *n <= 4 * 1024 * 1024)?
    ];
    let frame = reader.next_frame(&mut pixels).ok()?;
    reader.finish().ok()?;
    let samples = frame.color_type.samples();
    let pixels = pixels.get(..frame.buffer_size())?;
    let count = pixels.len() / samples;
    let threshold = count / 64;
    if matches!(
        frame.color_type,
        png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
    ) {
        let alpha: Vec<u8> = pixels
            .chunks_exact(samples)
            .map(|p| p[samples - 1])
            .collect();
        let clear = alpha.iter().filter(|&&a| a == 0).count();
        let solid = alpha.iter().filter(|&&a| a >= 128).count();
        if solid < threshold {
            return None;
        }
        if clear >= threshold {
            // Require a varying outline, not a rectangular background. The
            // complete mask (including antialiasing) must agree byte for byte.
            let mut spans = std::collections::BTreeSet::new();
            for row in alpha.chunks_exact(frame.width as usize) {
                if let Some(left) = row.iter().position(|&a| a >= 128) {
                    spans.insert((left, row.iter().rposition(|&a| a >= 128)?));
                }
                if spans.len() >= 8 {
                    return Some(
                        Sha256::new()
                            .chain_update(b"plate-alpha-v1")
                            .chain_update(frame.width.to_be_bytes())
                            .chain_update(frame.height.to_be_bytes())
                            .chain_update(alpha)
                            .finalize()
                            .into(),
                    );
                }
            }
        }
    }
    // A flat or nearly empty image is not a useful secondary identity.
    let first = pixels.get(..samples)?;
    (pixels
        .chunks_exact(samples)
        .filter(|p| *p != first)
        .take(threshold)
        .count()
        == threshold)
        .then_some(exact)
}

fn read(metadata: &str, picture: Option<&[u8]>, digest: &str, index: i64) -> Option<Keys> {
    let Archive { plate, makerworld } = serde_json::from_str(metadata).ok()?;
    if plate.plate_index != index
        || plate.content_sha256 != digest
        || !valid_file_name(&plate.file_name)
    {
        return None;
    }
    let mut keys = Keys {
        plate,
        model: None,
        preview: None,
    };
    let plate = &keys.plate;
    if (1..=1024).contains(&plate.objects.len())
        && let Some(mut names) = plate
            .objects
            .iter()
            .map(|o| o.name.as_deref())
            .collect::<Option<Vec<_>>>()
        && names.iter().all(|name| meaningful(name))
    {
        names.sort_unstable();
        keys.model = makerworld
            .as_ref()
            .and_then(design_id)
            .and_then(|id| key(("makerworld-v1", id, index, &names)));
        keys.preview = picture
            .filter(|_| meaningful(&plate.file_name))
            .and_then(preview)
            .and_then(|hash| key(("plate-preview-v1", hash, &plate.file_name, index, &names)));
    }
    Some(keys)
}

pub(super) fn include(
    db: &FilamentDatabase,
    printer: &str,
    runs: &mut [ProjectRun],
) -> rusqlite::Result<()> {
    let conn = db.connection();
    // The standards include all spool groups. Read them once, only if needed.
    let standards = std::cell::OnceCell::new();
    let mut assigned =
        conn.prepare_cached("SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=?1")?;
    // The caller only projects a digest for a verified, settled local execution.
    // Repeated prints of a single archive share one bounded lookup per snapshot.
    let mut query = conn.prepare_cached(
        "SELECT metadata, CASE WHEN length(picture) BETWEEN 1 AND ?4 THEN picture END
         FROM project_plate_archive WHERE printer_id=?1 AND digest=?2 AND plate=?3
           AND length(CAST(metadata AS BLOB)) <= 1048576",
    )?;
    let mut seen = HashMap::new();
    let mut budget = 16 * 1024 * 1024;
    for run in runs {
        let (true, Some(digest), Some(index)) =
            (run.archived_plate, run.plate_digest.as_deref(), run.plate)
        else {
            continue;
        };
        let entry = match seen.entry((digest, index)) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => {
                let keys = query
                    .query_row(
                        params![printer, digest, index, budget.min(2 * 1024 * 1024) as i64],
                        |row| {
                            let picture = row.get_ref(1)?.as_blob().ok();
                            budget -= picture.map_or(0, <[u8]>::len);
                            Ok(row
                                .get_ref(0)?
                                .as_str()
                                .ok()
                                .and_then(|raw| read(raw, picture, digest, index)))
                        },
                    )
                    .optional()?
                    .flatten();
                e.insert(keys)
            }
        };
        if let Some(keys) = entry
            && Some(keys.plate.weight_g) == run.grams
            && run
                .file
                .as_ref()
                .is_none_or(|file| *file == keys.plate.file_name)
        {
            run.model_key.clone_from(&keys.model);
            run.preview_key.clone_from(&keys.preview);
            if run.cost.is_none()
                && !assigned.exists([&run.id])?
                && let Some(snapshot) = standards.get_or_init(|| db.get_filament_standards().ok())
            {
                run.standard_cost = standard::standard_cost(snapshot, &keys.plate);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "database_project_identity_tests.rs"]
mod tests;
