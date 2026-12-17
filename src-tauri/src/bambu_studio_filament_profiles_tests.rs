use super::*;
use serde_json::json;
use std::cell::Cell;
use tempfile::tempdir;

const ID: &str = "Pa000bc2";

fn silk(name: &str) -> Value {
    json!({
        "name": name,
        "filament_id": ID,
        "filament_vendor": ["eSUN"],
        "filament_type": ["PLA"],
        "filament_settings_id": [name],
        "default_filament_colour": ["#EE33AA"],
        "from": "User"
    })
}

fn write(root: &Path, path: &str, value: &Value) -> PathBuf {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, value.to_string()).unwrap();
    path
}

fn read(root: &Path) -> Index {
    scan(&[root.to_owned()]).unwrap()
}

#[path = "bambu_studio_system_filament_profiles_tests.rs"]
mod system_catalog;

#[test]
fn bundled_system_ids_resolve_all_103_products_without_studio() {
    let mut products = std::collections::HashSet::new();
    let entries: Vec<SystemFilament> = serde_json::from_str(SYSTEM_FILAMENTS_JSON).unwrap();
    assert_eq!(entries.len(), 103);
    assert_eq!(BUNDLED_SYSTEM_PROFILES.len(), entries.len());
    for entry in entries {
        assert!(system_id(&entry.id));
        assert!(!entry.profile.vendor.trim().is_empty());
        assert!(!entry.profile.material.trim().is_empty());
        assert!(!entry.profile.name.trim().is_empty() && !entry.profile.name.contains(" @"));
        assert!(products.insert((entry.profile.vendor.clone(), entry.profile.name.clone())));
        assert_eq!(resolve(&entry.id), Some(entry.profile));
    }
    for (id, name, vendor, material) in [
        ("GFA10", "Bambu PLA Tough+", "Bambu Lab", "PLA"),
        ("GFL52", "Fiberon PA12-CF", "Polymaker", "PA-CF"),
        ("GFL96", "Generic PLA Silk", "Generic", "PLA"),
        ("GFL99", "Generic PLA", "Generic", "PLA"),
        ("GFT97", "Generic PPS", "Generic", "PPS"),
    ] {
        let profile = resolve(id).unwrap();
        assert_eq!(
            (
                profile.name.as_str(),
                profile.vendor.as_str(),
                profile.material.as_str()
            ),
            (name, vendor, material)
        );
    }
    for absent in ["GFUNKNOWN", "gfl03", "Pa000bc2", "GFL03 @BBL P1S"] {
        assert_eq!(resolve(absent), None);
    }
}

#[test]
fn standard_roots_require_absolute_directories_and_deduplicate_linux_flatpak() {
    let temp = tempdir().unwrap();
    let home = temp.path();
    let paths = |key: &str| match key {
        "HOME" => Some(home.to_owned()),
        "APPDATA" => Some(home.join("Roaming")),
        "XDG_CONFIG_HOME" => Some(PathBuf::from("relative")),
        _ => None,
    };
    assert_eq!(
        studio_roots("macos", paths),
        [home.join("Library/Application Support/BambuStudio")]
    );
    assert_eq!(
        studio_roots("windows", paths),
        [home.join("Roaming/BambuStudio")]
    );
    let flatpak = home.join(".var/app/com.bambulab.BambuStudio/config");
    assert_eq!(
        studio_roots("linux", paths),
        [
            home.join(".config/BambuStudio"),
            flatpak.join("BambuStudio")
        ]
    );
    assert_eq!(
        studio_roots("linux", |key| if key == "XDG_CONFIG_HOME" {
            Some(flatpak.clone())
        } else {
            paths(key)
        }),
        [flatpak.join("BambuStudio")]
    );
    assert!(studio_roots("windows", |_| Some(PathBuf::from("relative"))).is_empty());
}

#[test]
fn account_limit_returns_no_partial_winner() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    write(root, "user/0/filament/Winner.json", &silk("eSUN PLA Silk"));
    for i in 1..=MAX_ACCOUNTS {
        fs::create_dir(root.join("user").join(i.to_string())).unwrap();
    }
    assert!(scan(&[root.to_owned()]).is_err());
}

#[test]
fn shared_mac_and_windows_identities_are_stable_but_keep_product_differences() {
    let temp = tempdir().unwrap();
    let root = |os, env| {
        studio_roots(os, |key| (key == env).then(|| temp.path().join(os)))
            .pop()
            .unwrap()
    };
    let mac = root("macos", "HOME");
    let windows = root("windows", "APPDATA");
    let preset = |name: &str| {
        json!({
            "name":name,"filament_id":ID,"filament_vendor":["eSUN"],"filament_type":["PETG"],
            "nozzle_temperature":["245"],"notes":"never shared","setting_id":"private",
        })
    };
    write(
        &mac,
        "user/one/filament/04.json",
        &preset("eSUN PETG +HS @Bambu Lab P1S 0.4 nozzle"),
    );
    let other = "user/two/filament/base/02.json";
    write(
        &windows,
        other,
        &preset("eSUN PETG+HS @Bambu Lab P1S 0.2 nozzle"),
    );
    let from_mac = share_from(std::slice::from_ref(&mac)).unwrap();
    let from_windows = share_from(std::slice::from_ref(&windows)).unwrap();
    let shared = SharedProfiles::merge(&[StudioProfileSource {
        device: "client".to_owned(),
        revision: "1".to_owned(),
        entries: from_mac.clone(),
    }]);
    assert!(shared
        .combine(ID, from_windows[0].profile.clone().into())
        .known()
        .is_some());
    let preview = share_from(&[mac.clone(), windows.clone()]).unwrap();
    assert_eq!(
        preview,
        share_from(&[windows.clone(), mac.clone()]).unwrap()
    );
    assert!(valid_share(&preview));
    assert_eq!(
        serde_json::to_value(preview).unwrap(),
        json!([
            {"id":ID,"profile":{"name":"eSUN PETG +HS","vendor":"eSUN","material":"PETG"}}
        ])
    );
    for name in ["eSUN PETG HS", "eSUN PETG", "eSUN PETG Basic"] {
        write(&windows, other, &preset(name));
        let result = share_from(&[mac.clone(), windows.clone()]).unwrap();
        assert_eq!(
            result,
            vec![StudioProfileEntry {
                id: ID.to_owned(),
                profile: None
            }]
        );
        assert_eq!(
            shared.combine(ID, lookup(&read(&windows), ID)),
            Lookup::Blocked
        );
    }
}

#[test]
fn named_product_requires_explicit_case_sensitive_custom_id() {
    let temp = tempdir().unwrap();
    let root = temp.path();
    write(
        root,
        "user/default/filament/base/04.json",
        &silk("eSUN PLA Silk @Bambu Lab P1S 0.4 nozzle"),
    );
    let mut duplicate = silk("eSUN PLA Silk @Bambu Lab P1S 0.2 nozzle");
    duplicate["default_filament_colour"] = json!(["#000000"]);
    write(root, "user/another/filament/base/02.json", &duplicate);
    write(
        root,
        "user/default/filament/Pa000bc2.json",
        &json!({
            "name":"P1S eSUN PLA-marble Filament", "from":"User",
            "inherits":"Generic PLA","filament_settings_id":[ID],"setting_id":ID
        }),
    );
    let mut other_case = silk("eSUN PLA Matte");
    other_case["filament_id"] = json!("PA000BC2");
    write(root, "user/default/filament/other.json", &other_case);
    let index = read(root);
    let resolved = index.get(ID).unwrap().as_ref().unwrap();
    assert_eq!(
        (
            &resolved.name[..],
            &resolved.vendor[..],
            &resolved.material[..]
        ),
        ("eSUN PLA Silk", "eSUN", "PLA")
    );
    assert_eq!(index["PA000BC2"].as_ref().unwrap().name, "eSUN PLA Matte");
    assert!(!index.contains_key("pa000bc2"));
    for invalid in [
        "GFL99",
        "GFA00",
        "P",
        "P0000000",
        "Pf00/4bc9",
        " Pa000bc2 ",
        "pa000bc2",
    ] {
        assert!(!custom_id(invalid), "{invalid}");
    }
}

#[test]
fn disagreement_and_incomplete_definitions_never_supply_a_winner() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let valid = silk("eSUN PLA Silk");
    write(root, "user/100/filament/base/valid.json", &valid);
    for (field, different) in [
        ("name", json!("eSUN PLA Matte")),
        ("filament_vendor", json!(["Other"])),
        ("filament_type", json!(["PETG"])),
        ("filament_vendor", json!(["eSUN", "Other"])),
        ("filament_vendor", json!([])),
        ("filament_type", json!("unknown")),
        ("type", json!("process")),
        ("name", json!("Generic PLA @Bambu Lab P1S")),
    ] {
        let mut conflict = valid.clone();
        conflict[field] = different;
        write(root, "user/200/filament/published.json", &conflict);
        assert_eq!(read(root)[ID], None, "{field}");
    }
    let mut same = valid;
    same["filament_vendor"] = json!("eSUN");
    same["filament_type"] = json!(["PLA", "PLA"]);
    write(root, "user/200/filament/published.json", &same);
    assert!(read(root)[ID].is_some());
}

#[test]
fn personal_generic_silk_requires_the_named_family_matching_vendor_polymer_and_parent() {
    let tmp = tempdir().unwrap();
    let path = "user/local/filament/base/neutral.json";
    let mut valid = silk("Generic.PLA-Silk @Bambu Lab P1S 0.4 nozzle");
    valid["filament_vendor"] = json!(["generic", "Generic"]);
    valid["inherits"] = json!("Generic PLA Silk @BBL P1P");
    write(tmp.path(), path, &valid);
    let profile = read(tmp.path())[ID].clone().unwrap();
    assert_eq!(
        (
            profile.name.as_str(),
            profile.vendor.as_str(),
            profile.material.as_str()
        ),
        ("Generic PLA Silk", "Generic", "PLA")
    );
    for (key, value) in [
        ("filament_type", json!(["PETG"])),
        ("filament_vendor", json!(["eSUN"])),
        ("filament_vendor", json!(["Generic", "eSUN"])),
        ("filament_vendor", Value::Null),
        ("name", json!("Generic PLA")),
        ("name", json!("Generic PLA Silk+")),
        ("name", json!("eSUN PLA Silk")),
        ("inherits", json!("Generic PETG @base")),
        ("inherits", json!("eSUN PLA Silk @base")),
        ("inherits", Value::Null),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        write(tmp.path(), path, &invalid);
        assert!(
            read(tmp.path())[ID].is_none(),
            "unexpected profile for {invalid}"
        );
    }
}

#[test]
fn unrelated_and_unreadable_profile_formats_do_not_become_filaments() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let sample = silk("eSUN PLA Silk");
    for path in [
        "system/BBL/filament/base/file.json",
        "user/first/process/file.json",
        "user/first/filament/nested/file.json",
        "user/first/filament/base/sub/file.json",
        "user/first/filament/preset.info",
        "user/first/filament/.private.json",
        "user/.hidden/filament/base/preset.json",
        "user/account.json",
    ] {
        write(root, path, &sample);
    }
    let invalid_json = write(root, "user/first/filament/broken.json", &sample);
    fs::write(invalid_json, b"truncated {").unwrap();
    let mut generic = sample;
    generic["filament_id"] = json!("GFL99");
    write(root, "user/first/filament/generic.json", &generic);
    assert!(read(root).is_empty());
    assert!(read(&root.join("absent")).is_empty());
}

#[cfg(unix)]
#[test]
fn symlinked_accounts_folders_and_files_are_never_followed() {
    use std::os::unix::fs::symlink;
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("Studio");
    let outside = tmp.path().join("outside");
    let sample = silk("eSUN PLA Silk");
    let outside_file = write(&outside, "filament/base/preset.json", &sample);
    fs::create_dir_all(root.join("user/real/filament")).unwrap();
    fs::create_dir_all(root.join("user/other")).unwrap();
    symlink(&outside, root.join("user/linked-account")).unwrap();
    symlink(outside.join("filament"), root.join("user/other/filament")).unwrap();
    symlink(
        outside.join("filament/base"),
        root.join("user/real/filament/base"),
    )
    .unwrap();
    symlink(outside_file, root.join("user/real/filament/bad.json")).unwrap();
    assert!(read(&root).is_empty());
    let linked_root = tmp.path().join("linked-studio");
    write(&root, "user/real/filament/valid.json", &sample);
    symlink(&root, &linked_root).unwrap();
    assert!(read(&linked_root).is_empty());
}

#[test]
fn caching_reloads_changes_removals_and_misses_and_drops_incomplete_results() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let now = Instant::now();
    let mut cache = Cache::default();
    let count = Cell::new(0);
    let scan_now = || {
        count.set(count.get() + 1);
        scan(&[root.to_owned()])
    };
    assert_eq!(cache.lookup(ID, now, scan_now), None);
    let path = write(
        root,
        "user/1/filament/base/definition.json",
        &silk("eSUN PLA Silk"),
    );
    assert_eq!(cache.lookup(ID, now + CACHE_TTL / 2, scan_now), None);
    assert_eq!(cache.lookup("Pother", now + CACHE_TTL / 2, scan_now), None);
    assert_eq!(count.get(), 1);
    assert_eq!(
        cache.lookup(ID, now + CACHE_TTL, scan_now).unwrap().name,
        "eSUN PLA Silk"
    );
    fs::write(&path, silk("eSUN PLA Matte").to_string()).unwrap();
    assert_eq!(
        cache
            .lookup(ID, now + CACHE_TTL * 2, scan_now)
            .unwrap()
            .name,
        "eSUN PLA Matte"
    );
    // An oversized definition could hold a conflicting version of this ID.
    let oversized = path.with_file_name("oversized.json");
    File::create(&oversized)
        .unwrap()
        .set_len(MAX_FILE_BYTES + 1)
        .unwrap();
    assert!(cache.lookup(ID, now + CACHE_TTL * 3, scan_now).is_none());
    fs::remove_file(oversized).unwrap();
    assert!(cache.lookup(ID, now + CACHE_TTL * 4, scan_now).is_some());
    fs::remove_file(path).unwrap();
    assert!(cache.lookup(ID, now + CACHE_TTL * 5, scan_now).is_none());
}
