//! Resolve Bambu AMS system filament IDs from separately installed BBL catalogues.
use super::{
    compatible_silk_parent, directory, generic_pla_silk, label, limit, merge_profile,
    product_profile, single_label, FileBudget, Index,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const MAX_SYSTEM_FILES: usize = 8192;
const MAX_SYSTEM_ENTRIES: usize = 16_384;
const MAX_SYSTEM_BYTES: u64 = 32 * 1024 * 1024;
const MAX_INHERITANCE: usize = 32;

pub(super) fn system_id(id: &str) -> bool {
    id.strip_prefix("GF").is_some_and(|suffix| {
        (1..=30).contains(&suffix.len())
            && suffix
                .bytes()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    })
}

pub(super) fn system_roots(
    os: &str,
    env: impl Fn(&str) -> Option<PathBuf>,
    config: &[PathBuf],
) -> Vec<PathBuf> {
    let mut roots: Vec<_> = config.iter().map(|p| p.join("system")).collect();
    let absolute = |key| env(key).filter(|p| p.is_absolute());
    match os {
        "macos" => {
            for applications in std::iter::once(PathBuf::from("/Applications"))
                .chain(absolute("HOME").map(|home| home.join("Applications")))
            {
                for app in ["BambuStudio.app", "Bambu Studio.app"] {
                    roots.push(applications.join(app).join("Contents/Resources/profiles"));
                }
            }
        }
        "windows" => {
            if let Some(programs) = absolute("ProgramFiles") {
                roots.push(programs.join("Bambu Studio/resources/profiles"));
            }
            if let Some(user) = absolute("LOCALAPPDATA") {
                roots.push(user.join("Programs/Bambu Studio/resources/profiles"));
            }
        }
        "linux" => {
            for prefix in ["/usr/share", "/usr/local/share", "/opt", "/app/share"] {
                for app in ["BambuStudio", "bambu-studio"] {
                    roots.push(Path::new(prefix).join(app).join("profiles"));
                    roots.push(Path::new(prefix).join(app).join("resources/profiles"));
                }
            }
        }
        _ => {}
    }
    roots
}

#[derive(PartialEq)]
struct Definition {
    name: String,
    parent: Option<String>,
    id: Option<String>,
    vendor: Option<String>,
    material: Option<String>,
    valid: bool,
}

impl Definition {
    fn parse(value: &Value) -> Option<Self> {
        // A present but invalid attribute blocks fallback to an inherited value.
        let string = |key: &str| {
            value
                .get(key)
                .map(|v| v.as_str().and_then(label).unwrap_or("").to_owned())
        };
        let attribute = |key: &str| {
            value
                .get(key)
                .map(|v| single_label(v).unwrap_or("").to_owned())
        };
        let id = value.get("filament_id").map(|v| {
            v.as_str()
                .filter(|id| system_id(id))
                .unwrap_or("")
                .to_owned()
        });
        let name = string("name").unwrap_or_default();
        if name.is_empty() && id.is_none() {
            return None;
        }
        Some(Self {
            valid: !name.is_empty()
                && value["type"].as_str() == Some("filament")
                && value
                    .get("from")
                    .is_none_or(|v| v.as_str().is_some_and(|s| s.eq_ignore_ascii_case("system"))),
            name,
            id,
            parent: string("inherits"),
            vendor: attribute("filament_vendor"),
            material: attribute("filament_type"),
        })
    }
}

#[derive(Default)]
struct SystemScan {
    budget: FileBudget,
    entries: usize,
}

impl SystemScan {
    fn read_folder(
        &mut self,
        folder: &Path,
        descend: bool,
        definitions: &mut Vec<Definition>,
    ) -> io::Result<()> {
        for entry in fs::read_dir(folder)? {
            self.entries += 1;
            if self.entries > MAX_SYSTEM_ENTRIES {
                return Err(limit());
            }
            let entry = entry?;
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if descend && entry.file_type()?.is_dir() && directory(&entry.path())? {
                self.read_folder(&entry.path(), false, definitions)?;
            } else if let Some(value) =
                self.budget
                    .read_json(&entry, MAX_SYSTEM_FILES, MAX_SYSTEM_BYTES)?
                && let Some(definition) = Definition::parse(&value)
            {
                definitions.push(definition);
            }
        }
        Ok(())
    }
}

fn add_catalogue(index: &mut Index, definitions: &[Definition]) {
    // A duplicate name with different identity metadata cannot safely be used as a parent.
    let mut named: HashMap<&str, Option<&Definition>> = HashMap::new();
    for def in definitions {
        named
            .entry(&def.name)
            .and_modify(|stored| {
                if stored.is_some_and(|previous| previous != def) {
                    *stored = None;
                }
            })
            .or_insert(Some(def));
    }
    for def in definitions {
        let mut current = Some(def);
        let mut visited = HashSet::new();
        let mut id = None;
        let mut vendor = None;
        let mut material = None;
        let mut complete = false;
        let neutral_silk = generic_pla_silk(&def.name);
        let mut compatible = true;
        while let Some(node) = current {
            if visited.len() >= MAX_INHERITANCE || !visited.insert(&node.name) {
                break;
            }
            id = id.or(node.id.as_deref());
            vendor = vendor.or(node.vendor.as_deref());
            material = material.or(node.material.as_deref());
            if neutral_silk {
                compatible &= compatible_silk_parent(&node.name)
                    && node
                        .vendor
                        .as_deref()
                        .is_none_or(|s| s.eq_ignore_ascii_case("Generic"))
                    && node
                        .material
                        .as_deref()
                        .is_none_or(|s| s.eq_ignore_ascii_case("PLA"));
            }
            if !node.valid {
                break;
            }
            match node.parent.as_deref() {
                Some(parent) => current = named.get(parent).copied().flatten(),
                None => {
                    complete = true;
                    break;
                }
            }
        }
        let Some(id) = id.filter(|id| system_id(id)) else {
            continue;
        };
        let profile =
            (complete && compatible && named.get(def.name.as_str()).is_some_and(Option::is_some))
                .then(|| product_profile(&def.name, vendor?, material?))
                .flatten();
        merge_profile(index, id, profile);
    }
}

pub(super) fn scan_system(roots: &[PathBuf]) -> io::Result<Index> {
    let mut scan = SystemScan::default();
    let mut index = Index::new();
    let mut visited = HashSet::new();
    for root in roots {
        if !visited.insert(root) || !directory(root)? {
            continue;
        }
        // Check the known application/configuration directories themselves, including
        // components below the installation, before entering the BBL catalogue.
        if let Some(app) = root.ancestors().find(|p| {
            p.file_name().and_then(|f| f.to_str()).is_some_and(|s| {
                matches!(
                    s,
                    "BambuStudio.app"
                        | "Bambu Studio.app"
                        | "BambuStudio"
                        | "Bambu Studio"
                        | "bambu-studio"
                )
            })
        }) {
            let mut accessible = true;
            for part in root.ancestors().take_while(|p| p.starts_with(app)) {
                if !directory(part)? {
                    accessible = false;
                    break;
                }
            }
            if !accessible {
                continue;
            }
        }
        let vendor = root.join("BBL");
        let folder = vendor.join("filament");
        if directory(&vendor)? && directory(&folder)? {
            let mut definitions = Vec::new();
            scan.read_folder(&folder, true, &mut definitions)?;
            add_catalogue(&mut index, &definitions);
        }
    }
    Ok(index)
}
