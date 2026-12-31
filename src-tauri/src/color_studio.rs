// Offline Color Studio operations. Both commands accept only archive bytes;
// writing a new file still uses download_project_model's no-clobber path.
use super::*;
use serde::Deserialize;
use std::io::Write;
use tauri::ipc::Response;

#[path = "color_studio_mesh.rs"]
mod mesh;
#[cfg(test)]
#[path = "color_studio_tests.rs"]
mod tests;

const SETTINGS: &str = "Metadata/project_settings.config";
const MODEL: &str = "3D/3dmodel.model";
const INVALID: &str = "invalid or unsupported 3MF";
const LARGE: &str = "3MF exceeds the preview limit";
const UNSAFE_COPY: &str = "cannot recolor this archive";
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
type Changes = BTreeMap<u32, String>;

async fn run(
    request: Request<'_>,
    work: impl FnOnce(&[u8]) -> Result<Vec<u8>, String> + Send + 'static,
) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(INVALID.into());
    };
    if bytes.is_empty() || bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(LARGE.into());
    }
    // A detailed plate can return over 90 MiB. Serialize large decodes before
    // duplicating the IPC buffer, including during quick plate changes.
    static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let permit = GATE.acquire().await.map_err(|_| INVALID)?;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        work(&bytes).map(Response::new)
    })
    .await
    .map_err(|_| INVALID)?
}

#[tauri::command]
pub(crate) async fn color_studio_mesh(request: Request<'_>) -> Result<Response, String> {
    let plate = request
        .headers()
        .get("x-fm-plate")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| positive(v).ok())
        .ok_or(INVALID)?;
    run(request, move |bytes| mesh::preview(bytes, plate)).await
}

#[tauri::command]
pub(crate) async fn color_studio_copy(request: Request<'_>) -> Result<Response, String> {
    let changes: Changes = request
        .headers()
        .get("x-fm-colors")
        .filter(|v| v.len() <= 8192)
        .and_then(|v| serde_json::from_slice(v.as_bytes()).ok())
        .ok_or(INVALID)?;
    run(request, move |bytes| copy(bytes, &changes)).await
}

#[derive(Deserialize)]
struct Palette<'a> {
    #[serde(borrow)]
    filament_colour: Vec<&'a str>,
}

fn palette(data: &[u8]) -> Result<Vec<&str>, String> {
    let colors = serde_json::from_slice::<Palette<'_>>(data)
        .map_err(|_| INVALID)?
        .filament_colour;
    if !(1..=256).contains(&colors.len()) {
        return Err(INVALID.into());
    }
    Ok(colors)
}

// Resolve only the borrowed strings at the top-level palette key. Patch six
// ASCII bytes in place so alpha, precision, whitespace, other occurrences of
// the same color, and unknown future settings remain byte-for-byte intact.
fn recolor(data: &mut [u8], changes: &Changes) -> Result<(), String> {
    if changes.is_empty() || changes.len() > 256 {
        return Err(INVALID.into());
    }
    let colors = palette(data)?;
    let mut edits = Vec::new();
    for (&id, value) in changes {
        let pos = id.checked_sub(1).ok_or(INVALID)? as usize;
        let old = *colors.get(pos).ok_or(INVALID)?;
        let new = value.strip_prefix('#').ok_or(INVALID)?;
        if new.len() != 6 || !new.bytes().all(|b| b.is_ascii_hexdigit()) || color(old).is_none() {
            return Err(INVALID.into());
        }
        let rgb = old.strip_prefix('#').unwrap_or(old);
        if rgb.trim() != rgb {
            return Err(INVALID.into());
        }
        let start = rgb.as_ptr().addr() - data.as_ptr().addr();
        edits.push((start, new.to_ascii_uppercase()));
    }
    for (start, hex) in edits {
        data[start..start + 6].copy_from_slice(hex.as_bytes());
    }
    Ok(())
}

fn check_copy(archive: &mut Archive<'_>) -> Result<(), String> {
    if archive.index_for_name(MODEL).is_none() {
        return Err(INVALID.into());
    }
    let mut names = BTreeSet::new();
    let mut expanded = MAX_GEOMETRY_BYTES + MAX_ARCHIVE_BYTES as u64;
    let mut compressed = MAX_ARCHIVE_BYTES as u64;
    let mut metadata = MAX_XML;
    for i in 0..archive.len() {
        let file = archive.by_index_raw(i).map_err(|_| INVALID)?;
        let name = file.name().map_err(|_| INVALID)?.into_owned();
        let key = name.to_ascii_lowercase();
        if file.encrypted()
            || file.is_symlink()
            || file.enclosed_name().is_none()
            || name.contains(['\\', ':', '\0'])
            || name.split('/').any(|s| s == "..")
            || key.contains(".gcode")
            || key.contains(".bgcode")
            || key.ends_with(".gco")
            || key.ends_with(".g")
            || key.contains("_xmlsignatures")
            || key.ends_with(".sigs")
            || key.ends_with(".sig")
            || key.ends_with(".p7s")
            || !names.insert(key.clone())
        {
            return Err(UNSAFE_COPY.into());
        }
        expanded = expanded.checked_sub(file.size()).ok_or(LARGE)?;
        compressed = compressed
            .checked_sub(file.compressed_size())
            .ok_or(LARGE)?;
        drop(file);
        if key == "[content_types].xml"
            || key.ends_with(".rels")
            || key == "metadata/slice_info.config"
        {
            let bytes = read_member(archive, &name, metadata)?;
            metadata -= bytes.len();
            let content = std::str::from_utf8(&bytes)
                .map_err(|_| INVALID)?
                .to_ascii_lowercase();
            // Bambu Studio writes an empty slice_info even in unsliced models.
            if content.contains("digital-signature")
                || content.contains("xmldsig")
                || (key == "metadata/slice_info.config" && content.contains("<plate"))
            {
                return Err(UNSAFE_COPY.into());
            }
        }
    }
    Ok(())
}

fn copy(bytes: &[u8], changes: &Changes) -> Result<Vec<u8>, String> {
    let mut archive = checked_archive(bytes)?;
    check_copy(&mut archive)?;
    let mut settings = read_member(&mut archive, SETTINGS, MAX_JSON)?;
    recolor(&mut settings, changes)?;
    model(&read_member(
        &mut archive,
        "Metadata/model_settings.config",
        MAX_XML,
    )?)?;
    let index = archive.index_for_name(SETTINGS).ok_or(INVALID)?;
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::with_capacity(bytes.len())));
    zip.set_raw_comment(archive.comment().into())
        .map_err(|_| INVALID)?;
    for i in 0..archive.len() {
        let file = archive.by_index_raw(i).map_err(|_| INVALID)?;
        if i == index {
            zip.start_file(SETTINGS, file.options())
                .map_err(|_| INVALID)?;
            zip.write_all(&settings).map_err(|_| INVALID)?;
        } else {
            zip.raw_copy_file(file).map_err(|_| INVALID)?;
        }
    }
    let result = zip.finish().map_err(|_| INVALID)?.into_inner();
    if result.len() > MAX_ARCHIVE_BYTES {
        return Err(LARGE.into());
    }
    checked_archive(&result)?;
    Ok(result)
}
