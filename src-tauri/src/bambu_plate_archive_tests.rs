use super::*;
use std::io::Write;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

fn archive(xml: &str, settings: Value, gcode: &[usize]) -> Vec<u8> {
    let members = gcode
        .iter()
        .map(|plate| {
            (
                format!("Metadata/plate_{plate}.gcode"),
                b"test sliced plate".to_vec(),
            )
        })
        .collect::<Vec<_>>();
    archive_with_members(xml, settings, &members)
}

fn archive_with_members(xml: &str, settings: Value, members: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, bytes) in [
        ("Metadata/slice_info.config", xml.as_bytes().to_vec()),
        (
            "Metadata/project_settings.config",
            serde_json::to_vec(&settings).unwrap(),
        ),
    ] {
        zip.start_file(name, options).unwrap();
        zip.write_all(&bytes).unwrap();
    }
    for (name, bytes) in members {
        zip.start_file(name.as_str(), options).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

const PLATE: &str = r##"<plate><metadata key="index" value="1"/><metadata key="weight" value="11.39"/><metadata key="prediction" value="2476"/><object identify_id="117" name="Boat &amp; stand" skipped="false"/><object identify_id="118" name="Hidden" skipped="true"/><filament id="4" type="PLA" tray_info_idx="P0000a01" color="#0EE2A0" used_g="11.39" used_m="3.88"/></plate>"##;
fn settings() -> Value {
    serde_json::json!({"filament_ids":["unrelated","b","c","P0000a01"],"filament_settings_id":["Wrong filament","b","c","eSUN PLA Matte @Bambu Lab P1S 0.4 nozzle"],"filament_vendor":["one","two","three","eSUN"],"filament_colour":["#FF0000","","","#0EE2A0"],"filament_type":["ABS","","","PLA"]})
}

fn png(rgb: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
    encoder.set_color(png::ColorType::Rgb);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(rgb)
        .unwrap();
    bytes
}

#[test]
fn preview_is_opt_in_and_reads_only_the_selected_sliced_plate() {
    let xml = format!("<config>{}{}</config>", indexed_plate(1), indexed_plate(2));
    let blue = png(&[0, 0, 255]);
    let red = png(&[255, 0, 0]);
    let mut members = vec![
        (
            "Metadata/plate_1.gcode".into(),
            b"; total layer number: 60\n".to_vec(),
        ),
        (
            "Metadata/plate_2.gcode".into(),
            b"; total layer number: 286\n".to_vec(),
        ),
        ("Metadata/plate_1.png".into(), blue.clone()),
        ("Metadata/plate_2.png".into(), red.clone()),
    ];
    let archive = archive_with_members(&xml, Value::Null, &members);
    let (plate, image) = read_plate("test.3mf", None, Some(286), &archive, true).unwrap();
    assert_eq!(plate.plate_index, 2);
    assert_eq!(image, Some(red));
    assert_eq!(
        read_plate("test.3mf", Some(1), None, &archive, true)
            .unwrap()
            .1,
        Some(blue)
    );
    assert!(read_plate("test.3mf", None, None, &archive, true).is_err());
    assert_eq!(
        read_plate("test.3mf", Some(2), None, &archive, false).unwrap(),
        (plate, None)
    );
    members[3].1 = b"not an image".to_vec();
    let bad_preview = archive_with_members(&xml, Value::Null, &members);
    let (plan, image) = read_plate("test.3mf", Some(2), None, &bad_preview, true).unwrap();
    assert_eq!(plan.plate_index, 2);
    assert!(image.is_none());
}
#[test]
fn slice_and_project_palette_use_one_based_filament_position_and_preserve_fractional_units() {
    let data = archive(&format!("<config>{PLATE}</config>"), settings(), &[1]);
    let plate = parse_archive("Boat.3mf", None, None, &data).unwrap();
    assert_eq!(plate.prediction_seconds, Some(2476));
    assert_eq!(plate.weight_g, 11.39);
    assert_eq!(plate.plate_index, 1);
    assert_eq!(plate.content_sha256, sha256_hex(&data));
    assert_eq!(plate.objects.len(), 1);
    assert_eq!(plate.objects[0].name.as_deref(), Some("Boat & stand"));
    let f = &plate.filaments[0];
    assert_eq!(f.filament_id, 4);
    assert_eq!(f.used_g, 11.39);
    assert_eq!(f.used_m, Some(3.88));
    assert_eq!(
        f.profile_name.as_deref(),
        Some("eSUN PLA Matte @Bambu Lab P1S 0.4 nozzle")
    );
    assert_eq!(f.vendor.as_deref(), Some("eSUN"));
    assert_eq!(f.profile_id.as_deref(), Some("P0000a01"));
    assert_eq!(f.color.as_deref(), Some("#0EE2A0"));
}
#[test]
fn multi_plate_requires_exact_selection_and_sliced_toolpath() {
    let second = PLATE
        .replace("key=\"index\" value=\"1\"", "key=\"index\" value=\"2\"")
        .replace("11.39", "7.68");
    let xml = format!("<config>{PLATE}{second}</config>");
    let data = archive(&xml, Value::Null, &[1, 2]);
    assert!(parse_archive("same.gcode.3mf", None, None, &data).is_err());
    assert!(parse_archive("same.gcode.3mf", Some(3), None, &data).is_err());
    assert_eq!(
        parse_archive("same.gcode.3mf", Some(2), None, &data)
            .unwrap()
            .weight_g,
        7.68
    );
    let model = archive(&xml, Value::Null, &[]);
    assert!(parse_archive("same.gcode.3mf", Some(1), None, &model).is_err());
}
#[test]
fn conflicting_palette_cannot_replace_the_plate_profile() {
    let mut profile = settings();
    profile["filament_ids"][3] = serde_json::json!("another");
    let data = archive(&format!("<config>{PLATE}</config>"), profile, &[1]);
    let f = parse_archive("test.3mf", None, None, &data)
        .unwrap()
        .filaments
        .remove(0);
    assert!(f.profile_name.is_none() && f.vendor.is_none());
    assert_eq!(f.profile_id.as_deref(), Some("P0000a01"));
}
#[test]
fn invalid_grams_duplicate_filaments_unbounded_metadata_and_unsafe_paths_are_rejected() {
    for attr in ["-1", "NaN", "inf", "garbage"] {
        let xml = PLATE.replace("used_g=\"11.39\"", &format!("used_g=\"{attr}\""));
        assert!(xml_plates(format!("<config>{xml}</config>").as_bytes()).is_err());
    }
    let duplicate = PLATE.replace("</plate>", "<filament id=\"4\" used_g=\"1\"/></plate>");
    assert!(xml_plates(format!("<config>{duplicate}</config>").as_bytes()).is_err());
    let large = archive(&" ".repeat(MAX_XML + 1), Value::Null, &[1]);
    assert!(parse_archive("file.3mf", None, None, &large).is_err());
    for name in [
        "../other.3mf",
        "/cache/valid.3mf",
        "a\\b.3mf",
        "x\r\nRETR stolen.3mf",
        "hidden.gcode",
        ".file.3mf",
        "ftp://host/data.3mf",
    ] {
        assert!(!valid_file_name(name));
    }
}

fn indexed_plate(index: usize) -> String {
    PLATE.replace(
        "key=\"index\" value=\"1\"",
        &format!("key=\"index\" value=\"{index}\""),
    )
}

fn toolpath(index: usize, layers: i64) -> (String, Vec<u8>) {
    // Bambu Studio puts this field in a short comment block before all settings and moves.
    let header = format!("; HEADER_BLOCK_START\r\n; BambuStudio 02.09.02.62\r\n; total layer number: {layers}\r\n; HEADER_BLOCK_END\r\nG1 X10\r\n");
    (format!("Metadata/plate_{index}.gcode"), header.into_bytes())
}

pub(crate) fn sliced_example() -> Vec<u8> {
    archive_with_members(
        &format!("<config>{PLATE}</config>"),
        Value::Null,
        &[toolpath(1, 240)],
    )
}

#[test]
fn inferred_archive_requires_the_reported_toolpath_and_matching_layer_count() {
    let data = sliced_example();
    let read =
        |index, layers| read_checked_plate("boat.3mf", Some(index), layers, &data, true, true);
    assert_eq!(read(1, Some(240)).unwrap().0.weight_g, 11.39);
    assert!(read(1, None).is_err());
    assert!(read(1, Some(239)).is_err());
    assert!(read(2, Some(240)).is_err());
}

#[test]
fn unique_bambu_header_matches_tripod_plate_and_explicit_index_takes_priority() {
    let second = indexed_plate(2).replace("11.39", "7.68");
    let xml = format!("<config>{PLATE}{second}</config>");
    let data = archive_with_members(&xml, Value::Null, &[toolpath(2, 286), toolpath(1, 445)]);
    let inferred = parse_archive("Tripod.gcode.3mf", None, Some(286), &data).unwrap();
    let explicit = parse_archive("Tripod.gcode.3mf", Some(2), None, &data).unwrap();
    assert_eq!(inferred, explicit);
    assert_eq!((inferred.plate_index, inferred.weight_g), (2, 7.68));
    assert_eq!(
        parse_archive("Tripod.gcode.3mf", Some(1), Some(286), &data)
            .unwrap()
            .plate_index,
        1
    );
    assert!(parse_archive("Tripod.gcode.3mf", Some(3), Some(286), &data).is_err());
    let single = archive_with_members(
        &format!("<config>{second}</config>"),
        Value::Null,
        &[toolpath(2, 286)],
    );
    assert_eq!(
        parse_archive("one.3mf", None, Some(445), &single)
            .unwrap()
            .plate_index,
        2
    );
}

#[test]
fn ambiguous_or_unverifiable_candidates_never_pick_one_plate() {
    let second = indexed_plate(2);
    let xml = format!("<config>{PLATE}{second}</config>");
    let mut conflicting = toolpath(2, 286);
    conflicting.1=b"; HEADER_BLOCK_START\n; total layer number: 445\n; total layer number: 286\n; HEADER_BLOCK_END\n".to_vec();
    let unknown = (
        toolpath(2, 286).0,
        b"; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n".to_vec(),
    );
    let inconsistent = (String::from("Metadata/plate_02.gcode"), toolpath(2, 445).1);
    for (manifest, members, hint) in [
        (
            xml.clone(),
            vec![toolpath(1, 286), toolpath(2, 286)],
            Some(286),
        ),
        (
            xml.clone(),
            vec![toolpath(1, 445), toolpath(2, 286)],
            Some(200),
        ),
        (xml.clone(), vec![toolpath(1, 445), toolpath(2, 286)], None),
        (xml.clone(), vec![toolpath(1, 286), unknown], Some(286)),
        (xml.clone(), vec![toolpath(1, 286), conflicting], Some(286)),
        (xml.clone(), vec![toolpath(1, 286)], Some(286)),
        (
            xml.clone(),
            vec![toolpath(1, 286), toolpath(2, 445), toolpath(3, 100)],
            Some(286),
        ),
        (
            xml.clone(),
            vec![toolpath(1, 286), toolpath(2, 445), inconsistent],
            Some(286),
        ),
        (
            format!("<config>{PLATE}{PLATE}</config>"),
            vec![toolpath(1, 286)],
            Some(286),
        ),
        (
            xml.replace("key=\"index\" value=\"2\"", "key=\"index\" value=\"0\""),
            vec![toolpath(1, 286), toolpath(2, 445)],
            Some(286),
        ),
    ] {
        let data = archive_with_members(&manifest, Value::Null, &members);
        assert!(parse_archive("test.3mf", None, hint, &data).is_err());
    }
    let conflicting_index =
        PLATE.replace("</plate>", r#"<metadata key="index" value="2"/></plate>"#);
    assert!(xml_plates(format!("<config>{conflicting_index}</config>").as_bytes()).is_err());
}

#[test]
fn bounded_layer_scan_rejects_incomplete_headers_and_skips_large_toolpath_bodies() {
    let (_, mut gcode) = toolpath(2, 286);
    gcode.resize(MAX_GCODE_HEADER_BYTES * 4, b'X');
    let mut input = Cursor::new(&gcode);
    assert_eq!(
        header_layer_count(&mut input, gcode.len() as u64).unwrap(),
        286
    );
    assert!(input.position() <= MAX_GCODE_HEADER_BYTES as u64);
    let mut overlong = b"; HEADER_BLOCK_START\n; total layer number: 286\n; ".to_vec();
    overlong.resize(MAX_GCODE_HEADER_BYTES + 20, b'x');
    overlong.extend_from_slice(b"\n; HEADER_BLOCK_END\n");
    assert!(header_layer_count(&mut overlong.as_slice(), overlong.len() as u64).is_err());
    for bad in ["0", "-1", "286.9", "286;", "999999999999999999999999"] {
        let header = format!("; total layer number: {bad}\nG1 X10\n");
        assert!(header_layer_count(&mut header.as_bytes(), header.len() as u64).is_err());
    }
    let indices = 1..=MAX_LAYER_CANDIDATES + 1;
    let manifest = indices.clone().map(indexed_plate).collect::<String>();
    let members = indices.map(|i| toolpath(i, i as i64)).collect::<Vec<_>>();
    let data = archive_with_members(
        &format!("<config>{manifest}</config>"),
        Value::Null,
        &members,
    );
    assert!(parse_archive("test.3mf", None, Some(2), &data).is_err());
}

#[test]
fn project_usage_receipt_has_a_checked_layer_count_for_every_plate_without_objects_or_commands() {
    let xml = format!("<config>{PLATE}{}</config>", indexed_plate(2));
    let data = archive_with_members(&xml, settings(), &[toolpath(1, 240), toolpath(2, 321)]);
    let name = "Test.gcode.3mf";
    let receipt = usage_slice(name, &data).unwrap();
    assert!(receipt.valid());
    assert_eq!(receipt.files.len(), 2);
    for record in &receipt.files {
        let index = record.plate.plate_index;
        assert_eq!(record.layers, if index == 1 { 240 } else { 321 });
        let mut original =
            read_checked_plate(name, Some(index), Some(record.layers), &data, true, false)
                .unwrap()
                .0;
        original.objects.clear();
        assert_eq!(original, record.plate);
    }
    assert!(usage_slice("Test.3mf", &data).is_none());
    assert!(usage_slice("../Test.gcode.3mf", &data).is_none());
    assert!(usage_slice(name, &archive(&xml, settings(), &[1, 2])).is_none());
    assert!(usage_slice(
        name,
        &archive_with_members(&xml, settings(), &[toolpath(1, 240)])
    )
    .is_none());
}
