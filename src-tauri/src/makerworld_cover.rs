//! Local MakerWorld cover lookup. No name or path from an archive is ever
//! used to locate a file on disk.
use crate::backend::bambu_print_plate::MakerWorldIdentity;
use crate::bambu_live::plate_archive::valid_preview;
use quick_xml::{events::Event, Reader, XmlVersion};
use std::fs::File;
use std::io::{self, BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, Instant};
use zip::{unstable::read::ZipIterable, ZipArchive};

const MAX_ARCHIVE: u64 = 64 * 1024 * 1024;
const MAX_MODEL: usize = 256 * 1024;
const MAX_PNG: usize = 1024 * 1024;
const COVERS: [&str; 3] = [
    "Auxiliaries/.thumbnails/thumbnail_middle.png",
    "Auxiliaries/.thumbnails/thumbnail_3mf.png",
    "Auxiliaries/.thumbnails/thumbnail_small.png",
];

// Limit physical reads across seeks, including malformed ZIP directories.
// Member inflation is bounded independently below.
struct Limited<'a, R> {
    source: R,
    left: usize,
    total: &'a mut usize,
}

impl<R: Read> Read for Limited<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let len = buf.len().min(self.left).min(*self.total);
        if len == 0 && !buf.is_empty() {
            return Err(io::Error::other("archive read limit"));
        }
        let n = self.source.read(&mut buf[..len])?;
        self.left -= n;
        *self.total -= n;
        Ok(n)
    }
}

impl<R: Seek> Seek for Limited<'_, R> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.source.seek(pos)
    }
}

fn member<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str, max: usize) -> Option<Vec<u8>> {
    let file = zip.by_name(name).ok()?;
    if !file.is_file() || file.size() > max as u64 || file.compressed_size() > (max + 1024) as u64 {
        return None;
    }
    let size = file.size() as usize;
    let mut bytes = Vec::with_capacity(size);
    file.take(size as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() == size).then_some(bytes)
}

fn model_identity(xml: &[u8]) -> Option<MakerWorldIdentity> {
    let mut reader = Reader::from_reader(xml);
    reader.config_mut().expand_empty_elements = true;
    let (mut model, mut profile, mut region) = (None, None, None);
    let mut depth = 0usize;
    let mut root = false;
    loop {
        match reader.read_event().ok()? {
            Event::Start(e) => {
                if depth == 0 {
                    if root || e.name().as_ref() != "model" {
                        return None;
                    }
                    root = true;
                }
                if depth == 1 && e.name().as_ref() == "metadata" {
                    let attr = e.try_get_attribute("name").ok()??;
                    let name = attr.normalized_value(XmlVersion::Implicit1_0).ok()?;
                    let field = match name.as_ref() {
                        "DesignModelId" => Some(&mut model),
                        "DesignProfileId" => Some(&mut profile),
                        "DesignRegion" => Some(&mut region),
                        _ => None,
                    };
                    if let Some(field) = field {
                        let text = reader.read_text(e.name()).ok()?;
                        let value = text.as_ref();
                        if value.is_empty()
                            || value.len() > 64
                            || !value.bytes().all(|b| b.is_ascii_alphanumeric())
                            || value.bytes().all(|b| b == b'0')
                            || field.replace(value.to_owned()).is_some()
                        {
                            return None;
                        }
                        continue;
                    }
                }
                depth += 1;
                if depth > 32 {
                    return None;
                }
            }
            Event::End(_) => depth = depth.checked_sub(1)?,
            Event::DocType(_) => return None,
            Event::Eof if depth == 0 => break,
            Event::Eof => return None,
            _ => {}
        }
    }
    let profile = profile?;
    if !profile.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(MakerWorldIdentity {
        model: model?,
        profile,
        region,
    })
}

fn inspect<R: Read + Seek>(
    source: R,
    total: &mut usize,
    wanted: Option<&MakerWorldIdentity>,
) -> Option<(MakerWorldIdentity, Option<Vec<u8>>)> {
    let mut reader = BufReader::with_capacity(
        2048,
        Limited {
            source,
            left: 3 * 1024 * 1024,
            total,
        },
    );
    let count = ZipIterable::try_new(&mut reader, Default::default())
        .ok()?
        .len();
    if count > 2048 {
        return None;
    }
    let mut zip = ZipArchive::new(reader).ok()?;
    if zip.len() != count {
        return None;
    }
    zip.validate_header_consistency().ok()?;
    let id = model_identity(&member(&mut zip, "3D/3dmodel.model", MAX_MODEL)?)?;
    let cover = if wanted == Some(&id) {
        COVERS
            .iter()
            .find_map(|name| member(&mut zip, name, MAX_PNG).filter(|b| valid_preview(b)))
    } else {
        None
    };
    Some((id, cover))
}

pub(crate) fn identity(bytes: &[u8]) -> Option<MakerWorldIdentity> {
    if bytes.len() as u64 > MAX_ARCHIVE {
        return None;
    }
    let mut budget = 3 * 1024 * 1024;
    Some(inspect(Cursor::new(bytes), &mut budget, None)?.0)
}

struct Search<'a> {
    wanted: &'a MakerWorldIdentity,
    cover: Option<Vec<u8>>,
    entries: usize,
    folders: usize,
    files: usize,
    bytes: usize,
    deadline: Instant,
}

impl Search<'_> {
    fn next_entry(&mut self) -> Option<()> {
        self.entries = self.entries.checked_sub(1)?;
        (Instant::now() < self.deadline).then_some(())
    }

    fn consider(&mut self, file: File) -> Option<()> {
        self.files = self.files.checked_sub(1)?;
        let meta = file.metadata().ok()?;
        if !meta.is_file() || meta.len() > MAX_ARCHIVE {
            return Some(());
        }
        if let Some((_, Some(png))) = inspect(file, &mut self.bytes, Some(self.wanted)) {
            if self.cover.as_ref().is_some_and(|previous| previous != &png) {
                return None;
            }
            self.cover = Some(png);
        }
        (self.bytes != 0).then_some(())
    }

    // Open each child relative to the already opened directory. A replacement
    // symlink cannot redirect either traversal or a candidate file read.
    #[cfg(unix)]
    fn scan(&mut self, folder: &File, root: bool) -> Option<()> {
        use rustix::fs::{openat, Dir, FileType, Mode, OFlags};
        self.folders = self.folders.checked_sub(1)?;
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        for entry in Dir::read_from(folder).ok()? {
            self.next_entry()?;
            let entry = entry.ok()?;
            let name = entry.file_name();
            let bytes = name.to_bytes();
            if bytes.starts_with(b".") {
                continue;
            }
            let directory = match entry.file_type() {
                FileType::Directory if root => true,
                FileType::RegularFile
                    if bytes.len() > 4
                        && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".3mf") =>
                {
                    false
                }
                _ => continue,
            };
            let flags = if directory {
                flags | OFlags::DIRECTORY
            } else {
                flags
            };
            let Ok(fd) = openat(folder, name, flags, Mode::empty()) else {
                continue;
            };
            let file = File::from(fd);
            #[cfg(target_os = "macos")]
            if rustix::fs::fstat(&file).ok()?.st_flags & libc::UF_HIDDEN != 0 {
                continue;
            }
            if directory {
                self.scan(&file, false)?;
            } else {
                self.consider(file)?;
            }
        }
        Some(())
    }

    #[cfg(windows)]
    fn scan(&mut self, folder: &Path, root: bool) -> Option<()> {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
        };
        self.folders = self.folders.checked_sub(1)?;
        let skip = |m: &std::fs::Metadata| {
            m.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_REPARSE_POINT) != 0
        };
        if skip(&folder.symlink_metadata().ok()?) {
            return None;
        }
        for entry in folder.read_dir().ok()? {
            self.next_entry()?;
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            if entry.file_name().as_encoded_bytes().starts_with(b".") || skip(&meta) {
                continue;
            }
            let path = entry.path();
            if root && meta.is_dir() {
                self.scan(&path, false)?;
            } else if meta.is_file()
                && path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("3mf"))
            {
                let Ok(file) = File::options()
                    .read(true)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(path)
                else {
                    continue;
                };
                if !skip(&file.metadata().ok()?) {
                    self.consider(file)?;
                }
            }
        }
        Some(())
    }
}

pub(crate) fn find_cover(folder: &Path, wanted: &MakerWorldIdentity) -> Option<Vec<u8>> {
    let mut search = Search {
        wanted,
        cover: None,
        entries: 16_384,
        folders: 256,
        files: 256,
        bytes: 48 * 1024 * 1024,
        deadline: Instant::now() + Duration::from_secs(4),
    };
    #[cfg(unix)]
    {
        use rustix::fs::{open, Mode, OFlags};
        let dir = open(
            folder,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .ok()?;
        search.scan(&File::from(dir), true)?;
    }
    #[cfg(windows)]
    search.scan(folder, true)?;
    search.cover.filter(|_| Instant::now() < search.deadline)
}

#[cfg(test)]
#[path = "makerworld_cover_tests.rs"]
mod tests;
