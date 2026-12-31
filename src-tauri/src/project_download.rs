// Only export an inspected 3MF. Never overwrite files or accept paths from the webview.
use std::io::{self, Read, Write};
use std::path::Path;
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

// Bambu Studio derives the job name from the saved filename. Keep the
// digest-suffixed Color Studio stem that was used to create the FM plan.
fn studio_name(name: &str) -> bool {
    let Some((stem, digest)) = name.rsplit_once(" - CS-") else {
        return false;
    };
    digest.len() == 12
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && !stem.trim().is_empty()
        && stem
            .chars()
            .all(|c| c.is_alphanumeric() || " -_".contains(c))
        && name.chars().count() <= 80
}

fn identical_file(path: &Path, bytes: &[u8]) -> io::Result<bool> {
    let plain = |metadata: std::fs::Metadata| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return false;
            }
        }
        metadata.is_file() && metadata.len() == bytes.len() as u64
    };
    if !plain(path.symlink_metadata()?) {
        return Ok(false);
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use rustix::fs::OFlags;
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options.open(path)?;
    if !plain(file.metadata()?) {
        return Ok(false);
    }
    let mut buffer = [0u8; 16384];
    for expected in bytes.chunks(buffer.len()) {
        let chunk = &mut buffer[..expected.len()];
        file.read_exact(chunk)?;
        if chunk != expected {
            return Ok(false);
        }
    }
    Ok(file.read(&mut buffer[..1])? == 0)
}

// On a collision vary the directory, since changing the basename would break
// the match with the planned print. Never reuse a directory in Downloads.
fn studio_collision(
    folder: &Path,
    filename: &str,
    temp: tempfile::NamedTempFile,
) -> io::Result<String> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("FM-Color-Studio-").rand_bytes(12);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let dir = builder.tempdir_in(folder)?;
    #[cfg(unix)]
    {
        use rustix::fs::{open, Mode, OFlags, CWD};
        // Pin the new directory so a replacement link cannot redirect the move.
        let target = open(
            dir.path(),
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        #[cfg(any(target_os = "linux", target_vendor = "apple"))]
        {
            use rustix::fs::{renameat_with, RenameFlags};
            renameat_with(CWD, temp.path(), &target, filename, RenameFlags::NOREPLACE)?;
            // The old temporary path no longer belongs to us.
            let mut temp = temp;
            temp.disable_cleanup(true);
        }
        #[cfg(not(any(target_os = "linux", target_vendor = "apple")))]
        rustix::fs::linkat(
            CWD,
            temp.path(),
            &target,
            filename,
            rustix::fs::AtFlags::empty(),
        )?;
    }
    #[cfg(not(unix))]
    {
        #[cfg(windows)]
        let _guard = {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
            };
            // Keep the directory open without delete sharing until the move completes.
            let handle = std::fs::File::options()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(dir.path())?;
            let meta = handle.metadata()?;
            if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            handle
        };
        temp.persist_noclobber(dir.path().join(filename))
            .map_err(|error| error.error)?;
    }
    Ok(dir.keep().join(filename).to_string_lossy().into_owned())
}

fn save(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<String> {
    let safe: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || " -_".contains(*c))
        .take(48)
        .collect();
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    if studio_name(name) {
        let filename = format!("{name}.3mf");
        let path = folder.join(&filename);
        return match temp.persist_noclobber(&path) {
            Ok(_) => Ok(path.to_string_lossy().into_owned()),
            Err(error)
                if error.error.kind() == io::ErrorKind::AlreadyExists
                    || path.symlink_metadata().is_ok() =>
            {
                if identical_file(&path, bytes).unwrap_or(false) {
                    return Ok(path.to_string_lossy().into_owned());
                }
                studio_collision(folder, &filename, error.file)
            }
            Err(error) => Err(error.error),
        };
    }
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
    assert_eq!(Path::new(&first), dir.path().join("FM-snow-1.3mf"));
    assert_eq!(Path::new(&next), dir.path().join("FM-snow-2.3mf"));
    assert_eq!(std::fs::read(first).unwrap(), b"one");
    assert_eq!(std::fs::read(next).unwrap(), b"two");
}

#[test]
fn studio_names_preserve_print_matching_without_overwriting_downloads() {
    let dir = tempfile::tempdir().unwrap();
    let name = "Båt 2_blå - CS-012345abcdef";
    let mut data = vec![42; 32769];
    let path = save(dir.path(), name, &data).unwrap();
    assert_eq!(Path::new(&path), dir.path().join(format!("{name}.3mf")));
    assert_eq!(save(dir.path(), name, &data).unwrap(), path);
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    data[32768] = 43;
    let second = save(dir.path(), name, &data).unwrap();
    let third = save(dir.path(), name, b"third").unwrap();
    for saved in [&second, &third] {
        let child = Path::new(saved).parent().unwrap();
        assert_eq!(child.parent(), Some(dir.path()));
        assert!(!child.is_symlink());
        assert_eq!(Path::new(saved).file_name(), Path::new(&path).file_name());
    }
    assert_ne!(second, third);
    assert_eq!(std::fs::read(second).unwrap(), data);
    assert_eq!(std::fs::read(third).unwrap(), b"third");
    assert_eq!(std::fs::read(path).unwrap()[32768], 42);
}

#[test]
fn exact_stems_are_limited_to_safe_studio_names() {
    let suffix = " - CS-abc123def456";
    assert!(studio_name(&format!(
        "{}{suffix}",
        "ø".repeat(80 - suffix.len())
    )));
    assert!(!studio_name(&format!(
        "{}{suffix}",
        "ø".repeat(81 - suffix.len())
    )));
    for invalid in [
        "", " ", "..", "../x", "folder/x", "C:\\x", ".file", "a:b", "a\nb",
    ] {
        assert!(!studio_name(&format!("{invalid}{suffix}")));
    }
    for invalid in [
        "abcdef12345",
        "ABCDEF123456",
        "abcdef12345x",
        "abcdef1234567",
    ] {
        assert!(!studio_name(&format!("Boat - CS-{invalid}")));
    }
}

#[cfg(unix)]
#[test]
fn studio_copy_never_reuses_a_symbolic_link() {
    let dir = tempfile::tempdir().unwrap();
    let name = "Model - CS-012345abcdef";
    let link = dir.path().join(format!("{name}.3mf"));
    let target = dir.path().join("original.3mf");
    std::fs::write(&target, b"same bytes").unwrap();
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let result = save(dir.path(), name, b"same bytes").unwrap();
    let saved = Path::new(&result);
    assert_eq!(saved.file_name(), link.file_name());
    assert_eq!(saved.parent().unwrap().parent(), Some(dir.path()));
    assert!(!saved.is_symlink());
    assert_eq!(std::fs::read(saved).unwrap(), b"same bytes");
    assert!(link.is_symlink());
    assert_eq!(std::fs::read(target).unwrap(), b"same bytes");
}
