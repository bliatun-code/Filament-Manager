// Only export an inspected 3MF to a new file. No paths supplied by the webview.
use std::io::Write;
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;

#[tauri::command]
pub(crate) async fn download_project_model(
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("invalid project".into());
    };
    if data.len() > super::MAX_ARCHIVE_BYTES + 1024 {
        return Err("project too large".into());
    }
    let data = data.clone();
    let folder = app
        .path()
        .download_dir()
        .map_err(|_| "downloads unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        let split = data
            .iter()
            .take(1024)
            .position(|b| *b == 0)
            .ok_or("invalid name")?;
        let name = std::str::from_utf8(&data[..split]).map_err(|_| "invalid name")?;
        let bytes = &data[split + 1..];
        if bytes.len() > super::MAX_ARCHIVE_BYTES {
            return Err("project too large".into());
        }
        super::inspect(bytes)?;
        save(&folder, name, bytes).map_err(|_| "save failed".into())
    })
    .await
    .map_err(|_| "save failed")?
}

fn save(folder: &std::path::Path, name: &str, bytes: &[u8]) -> std::io::Result<String> {
    let safe: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(48)
        .collect();
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    for n in 1..=1000 {
        let path = folder.join(format!("FM-{}-{n}.3mf", safe.trim()));
        match temp.persist_noclobber(&path) {
            Ok(_) => return Ok(path.to_string_lossy().into_owned()),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.file,
            Err(e) => return Err(e.error),
        }
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

#[test]
fn copies_only_to_new_files() {
    let dir = tempfile::tempdir().unwrap();
    let first = save(dir.path(), "../snow", b"one").unwrap();
    let next = save(dir.path(), "../snow", b"two").unwrap();
    assert_eq!(std::path::Path::new(&first).parent(), Some(dir.path()));
    assert_eq!(std::fs::read(first).unwrap(), b"one");
    assert_eq!(std::fs::read(next).unwrap(), b"two");
}
