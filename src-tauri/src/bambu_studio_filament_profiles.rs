pub(crate) use crate::backend::database_studio_profiles::{custom_id, StudioFilamentProfile};
use crate::backend::database_studio_profiles::{StudioProfileEntry, StudioProfileSource};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::env;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[path = "bambu_studio_system_filament_profiles.rs"]
mod system;
use system::{scan_system, system_id, system_roots};

#[cfg(test)]
#[path = "bambu_studio_filament_profiles_tests.rs"]
mod tests;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Lookup {
    Known(StudioFilamentProfile),
    Missing,
    Blocked,
}

impl From<Option<StudioFilamentProfile>> for Lookup {
    fn from(profile: Option<StudioFilamentProfile>) -> Self {
        profile.map_or(Self::Missing, Self::Known)
    }
}

impl Lookup {
    pub(crate) fn known(self) -> Option<StudioFilamentProfile> {
        if let Self::Known(profile) = self {
            Some(profile)
        } else {
            None
        }
    }
}

#[derive(Deserialize)]
struct SystemFilament {
    id: String,
    #[serde(flatten)]
    profile: StudioFilamentProfile,
}

// BBL 02.09.00.89. Each filament_id describes the same product across machine/nozzle presets.
const SYSTEM_FILAMENTS_JSON: &str =
    include_str!("../../src/data/bambu_studio_system_filaments.json");
static BUNDLED_SYSTEM_PROFILES: LazyLock<HashMap<String, StudioFilamentProfile>> =
    LazyLock::new(|| {
        let entries: Vec<SystemFilament> = serde_json::from_str(SYSTEM_FILAMENTS_JSON)
            .expect("bundled Bambu Studio system filaments must be valid");
        entries.into_iter().map(|e| (e.id, e.profile)).collect()
    });

const CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_ENTRIES: usize = 4096;
const MAX_ACCOUNTS: usize = 32;
const MAX_FILES: usize = 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024;
const MAX_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
type Index = HashMap<String, Option<StudioFilamentProfile>>;

fn lookup(index: &Index, id: &str) -> Lookup {
    match index.get(id) {
        None => Lookup::Missing,
        Some(None) => Lookup::Blocked,
        Some(Some(profile)) => Lookup::Known(profile.clone()),
    }
}

pub(crate) fn sharing_snapshot() -> io::Result<Vec<StudioProfileEntry>> {
    let roots = studio_roots(env::consts::OS, |key| env::var_os(key).map(PathBuf::from));
    share_from(&roots)
}

pub(crate) fn share_from(roots: &[PathBuf]) -> io::Result<Vec<StudioProfileEntry>> {
    let mut entries: Vec<_> = scan(roots)?
        .into_iter()
        .map(|(id, profile)| StudioProfileEntry { id, profile })
        .collect();
    entries.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    Ok(entries)
}

pub(crate) fn valid_share(entries: &[StudioProfileEntry]) -> bool {
    entries.windows(2).all(|w| w[0].id < w[1].id)
        && entries.iter().all(|entry| {
            custom_id(&entry.id)
                && entry.profile.as_ref().is_none_or(|p| {
                    product_profile(&p.name, &p.vendor, &p.material).as_ref() == Some(p)
                })
        })
}

/// This index belongs to one library read, never to the process-wide Studio file cache.
pub(crate) struct SharedProfiles {
    index: Index,
    pub revisions: std::sync::Arc<[String]>,
}

impl SharedProfiles {
    pub(crate) fn merge(sources: &[StudioProfileSource]) -> Self {
        let mut index = Index::new();
        for source in sources {
            for entry in &source.entries {
                merge_profile(&mut index, &entry.id, entry.profile.clone());
            }
        }
        Self {
            index,
            revisions: sources.iter().map(|s| s.revision.clone()).collect(),
        }
    }

    pub(crate) fn combine(&self, id: &str, local: Lookup) -> Lookup {
        if !custom_id(id) {
            return local;
        }
        match (local, lookup(&self.index, id)) {
            (Lookup::Missing, other) | (other, Lookup::Missing) => other,
            (Lookup::Known(a), Lookup::Known(b)) if agree(&a, &b) => Lookup::Known(a),
            _ => Lookup::Blocked,
        }
    }
}

pub(crate) fn bundled(preset_id: &str) -> Option<&'static StudioFilamentProfile> {
    BUNDLED_SYSTEM_PROFILES.get(preset_id)
}

#[cfg(test)]
pub(crate) fn bundled_profiles() -> impl Iterator<Item = &'static StudioFilamentProfile> {
    BUNDLED_SYSTEM_PROFILES.values()
}

pub(crate) fn bundled_generic_material_name(name: &str) -> Option<&'static str> {
    let name = name.split('@').next()?.trim();
    if !name.split_once(' ')?.0.eq_ignore_ascii_case("Generic") {
        return None;
    }
    BUNDLED_SYSTEM_PROFILES
        .values()
        .find(|p| p.name.eq_ignore_ascii_case(name))?
        .name
        .strip_prefix("Generic ")
}

#[cfg(test)]
pub(crate) fn resolve(preset_id: &str) -> Option<StudioFilamentProfile> {
    local_lookup(preset_id).known()
}

pub(crate) fn local_lookup(preset_id: &str) -> Lookup {
    static USER_CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    static SYSTEM_CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    let user = custom_id(preset_id);
    if !user {
        if !system_id(preset_id) {
            return Lookup::Blocked;
        }
        if let Some(profile) = bundled(preset_id) {
            return Lookup::Known(profile.clone());
        }
    }
    // Tests use fixture directories for installed Studio profiles, never the developer's presets.
    if cfg!(test) {
        return Lookup::Missing;
    }
    let env_path = |key: &str| env::var_os(key).map(PathBuf::from);
    let cache = if user { &USER_CACHE } else { &SYSTEM_CACHE };
    let Ok(mut cache) = cache.get_or_init(Mutex::default).lock() else {
        return Lookup::Blocked;
    };
    cache.lookup_for(
        preset_id,
        Instant::now(),
        if user {
            CACHE_TTL
        } else {
            Duration::from_secs(15 * 60)
        },
        || {
            let roots = studio_roots(env::consts::OS, env_path);
            if user {
                scan(&roots)
            } else {
                scan_system(&system_roots(env::consts::OS, env_path, &roots))
            }
        },
    )
}

fn studio_roots(os: &str, env_path: impl Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let absolute_env = |key| env_path(key).filter(|p| p.is_absolute());
    match os {
        "macos" => absolute_env("HOME")
            .map(|p| p.join("Library/Application Support/BambuStudio"))
            .into_iter()
            .collect(),
        "windows" => absolute_env("APPDATA")
            .map(|p| p.join("BambuStudio"))
            .into_iter()
            .collect(),
        "linux" => {
            let home = absolute_env("HOME");
            let native = absolute_env("XDG_CONFIG_HOME")
                .or_else(|| home.as_ref().map(|p| p.join(".config")));
            let mut roots: Vec<_> = native.map(|p| p.join("BambuStudio")).into_iter().collect();
            if let Some(flatpak) =
                home.map(|p| p.join(".var/app/com.bambulab.BambuStudio/config/BambuStudio"))
                && !roots.contains(&flatpak)
            {
                roots.push(flatpak);
            }
            roots
        }
        _ => Vec::new(),
    }
}

#[derive(Default)]
struct Cache {
    refreshed_at: Option<Instant>,
    profiles: Option<Index>,
}

impl Cache {
    #[cfg(test)]
    fn lookup(
        &mut self,
        id: &str,
        now: Instant,
        rescan: impl FnOnce() -> io::Result<Index>,
    ) -> Option<StudioFilamentProfile> {
        self.lookup_for(id, now, CACHE_TTL, rescan).known()
    }

    fn lookup_for(
        &mut self,
        id: &str,
        now: Instant,
        ttl: Duration,
        rescan: impl FnOnce() -> io::Result<Index>,
    ) -> Lookup {
        if self
            .refreshed_at
            .is_none_or(|last| now.saturating_duration_since(last) >= ttl)
        {
            // Incomplete scans must not preserve a winner from a removed or conflicting file.
            self.profiles = rescan().ok();
            self.refreshed_at = Some(now);
        }
        self.profiles
            .as_ref()
            .map_or(Lookup::Blocked, |index| lookup(index, id))
    }
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

fn directory(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(m.is_dir() && !is_link(&m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn limit() -> io::Error {
    io::Error::other("Studio filament profile scan limit reached")
}

#[derive(Default)]
struct Scan {
    index: Index,
    entries: usize,
    accounts: usize,
    budget: FileBudget,
}

#[derive(Default)]
struct FileBudget {
    files: usize,
    bytes: u64,
}

fn scan(roots: &[PathBuf]) -> io::Result<Index> {
    let mut scan = Scan::default();
    for root in roots {
        let users = root.join("user");
        if !directory(root)? || !directory(&users)? {
            continue;
        }
        for account in fs::read_dir(&users)? {
            scan.count_entry()?;
            let account = account?;
            if account.file_name().to_string_lossy().starts_with('.')
                || !directory(&account.path())?
            {
                continue;
            }
            scan.accounts += 1;
            if scan.accounts > MAX_ACCOUNTS {
                return Err(limit());
            }
            let filament = account.path().join("filament");
            if directory(&filament)? {
                scan.read_profiles(&filament)?;
                let base = filament.join("base");
                if directory(&base)? {
                    scan.read_profiles(&base)?;
                }
            }
        }
    }
    Ok(scan.index)
}

impl Scan {
    fn count_entry(&mut self) -> io::Result<()> {
        self.entries += 1;
        if self.entries > MAX_ENTRIES {
            Err(limit())
        } else {
            Ok(())
        }
    }

    fn read_profiles(&mut self, folder: &Path) -> io::Result<()> {
        for entry in fs::read_dir(folder)? {
            self.count_entry()?;
            let entry = entry?;
            if let Some(value) = self.budget.read_json(&entry, MAX_FILES, MAX_TOTAL_BYTES)? {
                self.add_definition(&value);
            }
        }
        Ok(())
    }

    fn add_definition(&mut self, value: &Value) {
        let Some(id) = value["filament_id"].as_str().filter(|id| custom_id(id)) else {
            return;
        };
        let profile = parse_profile(value);
        merge_profile(&mut self.index, id, profile);
    }
}

fn agree(a: &StudioFilamentProfile, b: &StudioFilamentProfile) -> bool {
    // Studio can spell a series "PETG +HS" or "PETG+HS" on different
    // machines. Keep the plus itself significant, e.g. PLA and PLA+.
    fn parts(value: &str) -> impl Iterator<Item = String> + '_ {
        value
            .split('+')
            .map(|part| part.trim().to_ascii_lowercase())
    }
    a.vendor.eq_ignore_ascii_case(&b.vendor)
        && parts(&a.material).eq(parts(&b.material))
        && parts(&a.name).eq(parts(&b.name))
}

fn merge_profile(index: &mut Index, id: &str, profile: Option<StudioFilamentProfile>) {
    index
        .entry(id.to_owned())
        .and_modify(|found| {
            match (found.as_ref(), profile.as_ref()) {
                (Some(a), Some(b)) if agree(a, b) => {
                    // The reviewed digest must not depend on directory iteration order.
                    if (&b.name, &b.vendor, &b.material) < (&a.name, &a.vendor, &a.material) {
                        *found = Some(b.clone());
                    }
                }
                _ => *found = None,
            }
        })
        .or_insert(profile);
}

// Open only bounded regular JSON files in directories supplied by the caller. Both scanners
// share these checks; system bundles contain several thousand small definitions.
impl FileBudget {
    fn read_json(
        &mut self,
        entry: &fs::DirEntry,
        max_files: usize,
        max_bytes: u64,
    ) -> io::Result<Option<Value>> {
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "json")
            || entry.file_name().to_string_lossy().starts_with('.')
        {
            return Ok(None);
        }
        let metadata = fs::symlink_metadata(&path)?;
        if is_link(&metadata) || !metadata.is_file() {
            return Ok(None);
        }
        self.files += 1;
        if self.files > max_files || metadata.len() > MAX_FILE_BYTES {
            return Err(limit());
        }
        let mut file = File::open(&path)?;
        let opened = file.metadata()?;
        if !opened.is_file() || is_link(&opened) {
            return Err(io::Error::other("Studio profile changed during scan"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if (metadata.dev(), metadata.ino()) != (opened.dev(), opened.ino()) {
                return Err(io::Error::other("Studio profile changed during scan"));
            }
        }
        let remaining = MAX_FILE_BYTES.min(max_bytes - self.bytes);
        if opened.len() > remaining {
            return Err(limit());
        }
        let mut bytes = Vec::new();
        (&mut file).take(remaining + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > remaining {
            return Err(limit());
        }
        self.bytes += bytes.len() as u64;
        Ok(serde_json::from_slice(&bytes).ok())
    }
}

fn label(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty()
        && value.len() <= 200
        && !value.chars().any(char::is_control)
        && !["unknown", "generic", "n/a", "none", "null"]
            .iter()
            .any(|s| value.eq_ignore_ascii_case(s)))
    .then_some(value)
}

fn single_label(value: &Value) -> Option<&str> {
    // Keep the literal Studio vendor distinct from a missing or invalid attribute.
    fn attribute(s: &str) -> Option<&str> {
        if s.trim().eq_ignore_ascii_case("Generic") {
            Some("Generic")
        } else {
            label(s)
        }
    }
    if let Some(s) = value.as_str() {
        return attribute(s);
    }
    let list = value.as_array()?;
    let first = attribute(list.first()?.as_str()?)?;
    list.iter()
        .all(|item| {
            item.as_str()
                .and_then(attribute)
                .is_some_and(|s| s.eq_ignore_ascii_case(first))
        })
        .then_some(first)
}

fn parse_profile(value: &Value) -> Option<StudioFilamentProfile> {
    if value
        .get("type")
        .is_some_and(|kind| kind.as_str() != Some("filament"))
    {
        return None;
    }
    let name = value["name"].as_str()?;
    if generic_pla_silk(name)
        && value
            .get("inherits")
            .is_some_and(|parent| !parent.as_str().is_some_and(compatible_silk_parent))
    {
        return None;
    }
    product_profile(
        name,
        single_label(&value["filament_vendor"])?,
        single_label(&value["filament_type"])?,
    )
}

fn product_name(name: &str) -> &str {
    name.split_once(" @")
        .map_or(name, |(product, _)| product)
        .trim()
}

fn generic_pla_silk(name: &str) -> bool {
    let mut terms = product_name(name)
        .split(|c: char| c.is_ascii_whitespace() || matches!(c, '.' | '-'))
        .filter(|term| !term.is_empty());
    ["Generic", "PLA", "Silk"].iter().all(|expected| {
        terms
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case(expected))
    }) && terms.next().is_none()
}

fn compatible_silk_parent(name: &str) -> bool {
    generic_pla_silk(name)
        || product_name(name).eq_ignore_ascii_case("Generic PLA")
        || matches!(name, "fdm_filament_pla" | "fdm_filament_common")
}

fn product_profile(name: &str, vendor: &str, material: &str) -> Option<StudioFilamentProfile> {
    let name = label(product_name(label(name)?))?;
    if generic_pla_silk(name) {
        return (vendor.eq_ignore_ascii_case("Generic") && material.eq_ignore_ascii_case("PLA"))
            .then(|| StudioFilamentProfile {
                name: "Generic PLA Silk".to_owned(),
                vendor: "Generic".to_owned(),
                material: "PLA".to_owned(),
            });
    }
    let vendor = label(vendor)?;
    let material = label(material)?;
    if name.eq_ignore_ascii_case(material)
        || name.eq_ignore_ascii_case(vendor)
        || name
            .split_whitespace()
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("generic"))
    {
        return None;
    }
    Some(StudioFilamentProfile {
        name: name.to_owned(),
        vendor: vendor.to_owned(),
        material: material.to_owned(),
    })
}
