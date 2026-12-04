use super::*;

// Profile structure and identity fields from Bambu Studio's BBL/filament catalog.
fn system_file(root: &Path, folder: &str, value: Value) {
    let name = value["name"].as_str().unwrap();
    let path = Path::new("BBL/filament")
        .join(folder)
        .join(format!("{name}.json"));
    let mut data = json!({"type":"filament", "from":"system", "instantiation":"false"});
    data.as_object_mut()
        .unwrap()
        .extend(value.as_object().unwrap().clone());
    write(root, path.to_str().unwrap(), &data);
}

fn system_parents(root: &Path) {
    system_file(
        root,
        "",
        json!({
            "name":"fdm_filament_common", "filament_vendor":["Generic"], "filament_type":["PLA"]
        }),
    );
    system_file(
        root,
        "",
        json!({"name":"fdm_filament_pla","inherits":"fdm_filament_common"}),
    );
    system_file(
        root,
        "",
        json!({
            "name":"fdm_filament_pet","inherits":"fdm_filament_common","filament_type":["PETG"]
        }),
    );
}

fn esun_plus() -> Value {
    json!({"name":"eSUN PLA+ @base","filament_id":"GFL03","inherits":"fdm_filament_pla",
        "filament_vendor":["eSUN"]})
}

fn product_facts<'a>(index: &'a Index, key: &str) -> Option<(&'a str, &'a str, &'a str)> {
    let p = index.get(key)?.as_ref()?;
    Some((&p.name, &p.vendor, &p.material))
}

#[test]
fn system_gfl03_resolves_actual_inherited_settings_but_generic_and_machine_ids_do_not() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    system_parents(root);
    system_file(root, "", esun_plus());
    system_file(
        root,
        "",
        json!({"name":"eSUN PLA+ @BBL A1 0.2 nozzle","inherits":"eSUN PLA+ @base",
        "instantiation":"true","setting_id":"GFSL03_06"}),
    );
    system_file(
        root,
        "",
        json!({"name":"Generic PLA @base","filament_id":"GFL99","inherits":"fdm_filament_pla"}),
    );
    let index = scan_system(&[root.to_owned()]).unwrap();
    assert_eq!(
        product_facts(&index, "GFL03"),
        Some(("eSUN PLA+", "eSUN", "PLA"))
    );
    for id in [
        "GFL99",
        "gfl03",
        "GFl03",
        "GFSL03_06",
        "Pa000bc2",
        "fdm_filament_pla",
    ] {
        assert_eq!(product_facts(&index, id), None, "{id}");
    }
}

#[test]
fn gfl96_resolves_only_the_neutral_pla_silk_family_and_agreeing_inheritance() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    system_parents(root);
    let base = json!({"name":"Generic PLA Silk @base","filament_id":"GFL96","inherits":"fdm_filament_pla"});
    system_file(root, "", base.clone());
    let variant = json!({"name":"Generic PLA Silk @BBL P1P","inherits":"Generic PLA Silk @base",
        "instantiation":"true","setting_id":"GFSL99_12"});
    system_file(root, "", variant.clone());
    system_file(
        root,
        "",
        json!({"name":"Generic PLA @base","filament_id":"GFL99","inherits":"fdm_filament_pla"}),
    );
    let read = || scan_system(&[root.to_owned()]).unwrap();
    let index = read();
    assert_eq!(
        product_facts(&index, "GFL96"),
        Some(("Generic PLA Silk", "Generic", "PLA"))
    );
    for id in ["GFL99", "gfl96", "GFSL99_12"] {
        assert!(product_facts(&index, id).is_none());
    }
    for (key, value) in [
        ("filament_type", json!(["PETG"])),
        ("filament_vendor", json!(["Bambu Lab"])),
        ("filament_vendor", json!(["Generic", "eSUN"])),
    ] {
        let mut conflict = variant.clone();
        conflict[key] = value;
        system_file(root, "", conflict);
        assert!(product_facts(&read(), "GFL96").is_none(), "{key}");
    }
    system_file(root, "", variant);
    // Explicit leaf attributes cannot turn an incompatible ancestor into a neutral Silk profile.
    let mut wrong_ancestor = base;
    wrong_ancestor["filament_type"] = json!(["PLA"]);
    wrong_ancestor["filament_vendor"] = json!(["Generic"]);
    wrong_ancestor["inherits"] = json!("fdm_filament_pet");
    system_file(root, "", wrong_ancestor);
    assert!(product_facts(&read(), "GFL96").is_none());
}

#[test]
fn system_product_and_polymer_come_from_the_nearest_definition_across_vendor_folders() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    system_parents(root);
    for (folder, name, id, parent, vendor, polymer_override) in [
        (
            "",
            "Bambu PETG HF @base",
            "GFG02",
            "fdm_filament_pet",
            "Bambu Lab",
            None,
        ),
        (
            "",
            "PolyTerra PLA @base",
            "GFL01",
            "fdm_filament_pla",
            "Polymaker",
            None,
        ),
        (
            "SUNLU",
            "SUNLU PLA+ @base",
            "GFSNL03",
            "fdm_filament_pla",
            "SUNLU",
            None,
        ),
        (
            "Polymaker",
            "Fiberon PET-CF @base",
            "GFL54",
            "fdm_filament_pet",
            "Polymaker",
            Some("PET-CF"),
        ),
    ] {
        let mut v =
            json!({"name":name,"filament_id":id,"inherits":parent,"filament_vendor":[vendor]});
        if let Some(material) = polymer_override {
            v["filament_type"] = json!([material]);
        }
        system_file(root, folder, v);
    }
    let index = scan_system(&[root.to_owned()]).unwrap();
    assert_eq!(
        product_facts(&index, "GFG02"),
        Some(("Bambu PETG HF", "Bambu Lab", "PETG"))
    );
    assert_eq!(
        product_facts(&index, "GFL01"),
        Some(("PolyTerra PLA", "Polymaker", "PLA"))
    );
    assert_eq!(
        product_facts(&index, "GFSNL03"),
        Some(("SUNLU PLA+", "SUNLU", "PLA"))
    );
    assert_eq!(
        product_facts(&index, "GFL54"),
        Some(("Fiberon PET-CF", "Polymaker", "PET-CF"))
    );
}

#[test]
fn duplicate_system_installations_agree_or_leave_the_id_unresolved() {
    let tmp = tempdir().unwrap();
    let installed = tmp.path().join("profiles");
    let updated = tmp.path().join("system");
    for root in [&installed, &updated] {
        system_parents(root);
        system_file(root, "", esun_plus());
    }
    let roots = [installed, updated.clone()];
    assert_eq!(
        product_facts(&scan_system(&roots).unwrap(), "GFL03"),
        Some(("eSUN PLA+", "eSUN", "PLA"))
    );
    // Same name and ID, but one Studio installation resolves a different material.
    system_file(
        &updated,
        "",
        json!({"name":"fdm_filament_pla","inherits":"fdm_filament_common","filament_type":["ABS"]}),
    );
    assert_eq!(product_facts(&scan_system(&roots).unwrap(), "GFL03"), None);
}

#[test]
fn conflicting_inherited_model_settings_or_a_second_brand_cannot_claim_one_system_id() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    system_parents(root);
    system_file(root, "", esun_plus());
    let variant = |polymer: &str| {
        json!({
            "name":"eSUN PLA+ @BBL A1","inherits":"eSUN PLA+ @base","instantiation":"true",
            "setting_id":"GFSL03_05", "filament_type":[polymer]
        })
    };
    system_file(root, "", variant("PLA"));
    assert!(product_facts(&scan_system(&[root.to_owned()]).unwrap(), "GFL03").is_some());
    system_file(root, "", variant("PETG"));
    assert!(product_facts(&scan_system(&[root.to_owned()]).unwrap(), "GFL03").is_none());
    system_file(root, "", variant("PLA"));
    system_file(
        root,
        "",
        json!({
            "name":"Other PLA+ @base","filament_id":"GFL03","inherits":"fdm_filament_pla","filament_vendor":["Other"]
        }),
    );
    assert!(product_facts(&scan_system(&[root.to_owned()]).unwrap(), "GFL03").is_none());
}

#[cfg(unix)]
#[test]
fn system_catalog_never_resolves_profiles_from_symlinked_filament_folders() {
    use std::os::unix::fs::symlink;
    let tmp = tempdir().unwrap();
    let outside = tmp.path().join("outside");
    system_parents(&outside);
    system_file(&outside, "", esun_plus());
    let root = tmp.path().join("system");
    fs::create_dir_all(root.join("BBL")).unwrap();
    symlink(outside.join("BBL/filament"), root.join("BBL/filament")).unwrap();
    assert!(product_facts(&scan_system(&[root]).unwrap(), "GFL03").is_none());
}

#[test]
fn broken_system_ancestry_supplies_no_product_and_never_overrides_user_presets() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("system");
    let personal = "eSUN PLA Silk @Bambu Lab P1S 0.4 nozzle";
    write(
        tmp.path(),
        "user/local/filament/base/silk.json",
        &silk(personal),
    );
    system_file(&root, "", esun_plus());
    for kind in ["missing", "cycle", "path", "ambiguous"] {
        let parent = match kind {
            "missing" => "absent_base",
            "cycle" => "fdm_filament_pla",
            "path" => "../../elsewhere",
            _ => "duplicate_parent",
        };
        system_file(
            &root,
            "",
            json!({"name":"fdm_filament_pla","inherits":parent}),
        );
        if kind == "ambiguous" {
            system_file(
                &root,
                "Polymaker",
                json!({"name":"duplicate_parent","filament_type":["PLA"]}),
            );
            system_file(
                &root,
                "SUNLU",
                json!({"name":"duplicate_parent","filament_type":["PETG"]}),
            );
        }
        assert_eq!(
            product_facts(&scan_system(std::slice::from_ref(&root)).unwrap(), "GFL03"),
            None,
            "{kind}"
        );
    }
    assert_eq!(
        product_facts(&read(tmp.path()), ID),
        Some(("eSUN PLA Silk", "eSUN", "PLA"))
    );
}
