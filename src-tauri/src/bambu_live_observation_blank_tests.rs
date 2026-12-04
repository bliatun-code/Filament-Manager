use super::*;

fn ago(seconds: i64) -> String {
    (OffsetDateTime::now_utc() - TimeDuration::seconds(seconds))
        .format(&Rfc3339)
        .unwrap()
}

fn ams(row: Value) -> Value {
    json!({"ams":{"tray_exist_bits":"f","ams":[{"id":"0","tray":[row]}]}})
}

fn blank() -> Value {
    json!({"id":"2","tray_type":"","tray_info_idx":"","tray_sub_brands":"","tray_id_name":"",
           "tray_color":"FFFFFF00","tray_uuid":"00000000000000000000000000000000","tag_uid":"0000000000000000",
           "remain":-1,"tray_weight":"0","nozzle_temp_min":"190","nozzle_temp_max":"230"})
}

fn configured() -> Value {
    json!({"id":"2","tray_type":"PLA","tray_sub_brands":"eSUN PLA Matte","tray_color":"FFFFFFFF",
           "tray_info_idx":"Pfixture","tag_uid":"","tray_uuid":"","remain":62,"tray_weight":"1000"})
}

#[test]
fn configured_then_blank_forgets_opaque_swatch_and_roll_data_while_present() {
    let mut s = poll();
    receive(&mut s, None, &ago(70), ams(configured()));
    assert_eq!(tray(&s, 0, 2).color_hex.as_deref(), Some("#FFFFFF"));
    assert_eq!(tray(&s, 0, 2).remaining_grams, Some(620));
    let first = ago(60);
    receive(&mut s, None, &first, ams(blank()));
    let t = tray(&s, 0, 2);
    assert!(t.loaded);
    assert_eq!(t.last_empty_seen_at, None);
    assert_eq!(t.filament_type, None);
    assert_eq!(t.filament_name, None);
    assert_eq!(t.tray_info_idx, None);
    assert_eq!(t.color_hex, None);
    assert_eq!(t.remaining_grams, None);
    assert_eq!(t.last_weight_seen_at, None);
    assert_eq!(t.nozzle_temp_min_c, None);
    assert!(has_blank_profile(&s, t));
    assert_eq!(
        current_blank_profile_at(&s, t),
        Some((first.as_str(), first.as_str()))
    );
    let cache: BambuLiveObservedStateRow =
        serde_json::from_value(serde_json::to_value(s).unwrap()).unwrap();
    assert!(has_blank_profile(&cache, tray(&cache, 0, 2)));
    assert_eq!(current_blank_profile_at(&cache, tray(&cache, 0, 2)), None);
    let mut repeat = poll();
    let repeated = ago(45);
    receive(&mut repeat, Some(&cache), &repeated, ams(blank()));
    assert_eq!(
        current_blank_profile_at(&repeat, tray(&repeat, 0, 2)),
        Some((first.as_str(), repeated.as_str()))
    );
    receive(&mut repeat, None, &ago(40), ams(configured()));
    assert!(!has_blank_profile(&repeat, tray(&repeat, 0, 2)));
    assert_eq!(current_blank_profile_at(&repeat, tray(&repeat, 0, 2)), None);
    let next = ago(2);
    receive(&mut repeat, None, &next, ams(blank()));
    assert_eq!(
        current_blank_profile_at(&repeat, tray(&repeat, 0, 2)),
        Some((next.as_str(), next.as_str()))
    );
}

#[test]
fn only_one_complete_untagged_transparent_row_can_confirm_a_blank_profile() {
    let at = ago(30);
    let mut invalid = vec![json!({"id":"2"})];
    for field in [
        "tray_type",
        "tray_info_idx",
        "tray_sub_brands",
        "tray_uuid",
        "tag_uid",
        "tray_color",
    ] {
        let mut row = blank();
        row.as_object_mut().unwrap().remove(field);
        invalid.push(row);
    }
    for (field, value) in [
        ("tray_color", "FFFFFFFF"),
        ("tray_color", "FFFFFF"),
        ("tray_type", "PLA"),
        ("tray_info_idx", "GFL99"),
        ("tray_uuid", "abc"),
        ("tag_uid", "abc"),
        ("chip_id", "abc"),
        ("tray_sub_brands", "Matte"),
        ("tray_id_name", "SKU"),
    ] {
        let mut row = blank();
        row[field] = json!(value);
        invalid.push(row);
    }
    let mut state = poll();
    for row in invalid {
        receive(&mut state, None, &at, ams(row.clone()));
        assert!(!has_blank_profile(&state, tray(&state, 0, 2)), "{row:?}");
    }
    let mut read = ams(blank());
    read["ams"]["tray_reading_bits"] = json!("4");
    receive(&mut state, None, &at, read);
    assert_eq!(current_blank_profile_at(&state, tray(&state, 0, 2)), None);
    receive(
        &mut state,
        None,
        &ago(5),
        json!({"ams":{"tray_reading_bits":"0"}}),
    );
    assert_eq!(current_blank_profile_at(&state, tray(&state, 0, 2)), None);
}
