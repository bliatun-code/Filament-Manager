use super::*;

const SETTINGS_JSON: &str = r##"{
    "other": {"filament_colour":["#111111"],"number":1.0000000000000000001},
    "filament_type":["PLA","PLA","PETG"],
    "filament_colour": [ "#111111", "#11223380", "#0000FF" ]
}"##;
const CONFIG: &str = r#"<config><object id="8"><metadata key="extruder" value="2"/>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="3"/></part>
  <part id="2" subtype="negative_part"/><part id="3" subtype="modifier_part"/>
  <part id="4" subtype="normal_part"/>
  </object><plate><metadata key="plater_id" value="2"/><model_instance>
  <metadata key="object_id" value="8"/><metadata key="instance_id" value="1"/>
  </model_instance></plate>
  <plate><metadata key="plater_id" value="5"/><model_instance>
  <metadata key="object_id" value="8"/><metadata key="instance_id" value="0"/>
  </model_instance></plate></config>"#;
const ROOT: &str = r#"<model unit="millimeter"><resources>
  <object id="8"><components>
    <component objectid="1" p:path="/3D/Objects/part.model" transform="1 0 0 0 1 0 0 0 1 2 0 0"/>
    <component objectid="2" p:path="/3D/Objects/part.model"/>
    <component objectid="3" p:path="/3D/Objects/part.model"/>
    <component objectid="4" p:path="/3D/Objects/part.model"/>
  </components></object></resources>
  <build><item objectid="8" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/>
  <item objectid="8" transform="0 1 0 -1 0 0 0 0 1 3 4 5"/></build></model>"#;
const GEOMETRY: &str = r#"<mesh><vertices>
    <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/>
    </vertices><triangles>
    <triangle v1="0" v2="1" v3="2"/><triangle v3="1" v1="0" v2="2" paint_color="4"/>
    <triangle v1="0" v2="1" v3="2" paint_color="88483"/>
    </triangles></mesh>"#;
const PATH: &str = "3D/Objects/part.model";

fn objects() -> String {
    (1..=4)
        .map(|id| format!(r#"<object id="{id}">{GEOMETRY}</object>"#))
        .collect()
}

fn example(root: &str, extra: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let child = format!("<model><resources>{}</resources></model>", objects());
    let base = [
        (MODEL, root),
        (PATH, child.as_str()),
        (SETTINGS, SETTINGS_JSON),
        ("Metadata/model_settings.config", CONFIG),
        ("Metadata/plate_2.png", "unchanged"),
    ];
    for &(name, text) in base.iter().chain(extra) {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn point(data: &[u8]) -> [f32; 3] {
    std::array::from_fn(|i| f32::from_le_bytes(data[i * 4..i * 4 + 4].try_into().unwrap()))
}

#[test]
fn external_parts_select_instances_and_respect_paint_transform_and_winding() {
    let bytes = example(ROOT, &[]);
    let data = mesh::preview(&bytes, 2).unwrap();
    let ids: Vec<_> = data
        .as_chunks::<40>()
        .0
        .iter()
        .map(|record| u32::from_le_bytes(record[36..].try_into().unwrap()))
        .collect();
    assert_eq!(data.len(), 6 * 40);
    assert_eq!(ids, [3, 1, 2, 2, 1, 2]);
    assert_eq!(point(&data), [3., 6., 5.]);
    assert_eq!(point(&data[12..]), [3., 7., 5.]);
    assert_eq!(point(&data[24..]), [2., 6., 5.]);
    let reflected = mesh::preview(&bytes, 5).unwrap();
    assert_eq!(point(&reflected[12..]), [-2., 1., 0.]);
    assert!(mesh::preview(&bytes, 1).is_err());
}

#[test]
fn inline_components_match_separate_mesh_members() {
    let inline = ROOT
        .replace(r#" p:path="/3D/Objects/part.model""#, "")
        .replace("<resources>", &format!("<resources>{}", objects()));
    assert_eq!(
        mesh::preview(&example(&inline, &[]), 2).unwrap(),
        mesh::preview(&example(ROOT, &[]), 2).unwrap()
    );
    let plate = &inspect(&example(&inline, &[])).unwrap()["plates"][0];
    assert_eq!(plate["materials"][0]["color"], "#111111");
    assert!(plate["revision"].is_null());
    let mesh = inline.replace(r#"v1="0""#, r#"v1="42""#);
    let nan = inline.replace(r#"x="0""#, r#"x="NaN""#);
    let paint = inline.replace(r#"paint_color="4""#, r#"paint_color="FC""#);
    for invalid in [
        mesh,
        nan,
        paint,
        ROOT.replace("3D/Objects", "../outside"),
        ROOT.replace("3 4 5", "3 4"),
        ROOT.replace("millimeter", "meter"),
        format!("<!DOCTYPE model>{ROOT}"),
    ] {
        assert!(mesh::preview(&example(&invalid, &[]), 2).is_err());
    }
}

#[test]
fn recolored_copy_retains_other_settings_members_and_alpha_and_can_be_opened() {
    let original = example(ROOT, &[("Metadata/slice_info.config", "<config/>")]);
    let edits = Changes::from([(1, "#00ccff".into()), (2, "#ff0000".into())]);
    let changed = copy(&original, &edits).unwrap();
    let mut before = checked_archive(&original).unwrap();
    let mut after = checked_archive(&changed).unwrap();
    assert_eq!(before.len(), after.len());
    for name in [
        MODEL,
        PATH,
        "Metadata/model_settings.config",
        "Metadata/plate_2.png",
        "Metadata/slice_info.config",
    ] {
        assert_eq!(
            read_member(&mut before, name, MAX_XML).unwrap(),
            read_member(&mut after, name, MAX_XML).unwrap()
        );
    }
    assert_eq!(
        read_member(&mut before, SETTINGS, MAX_JSON).unwrap(),
        SETTINGS_JSON.as_bytes()
    );
    assert_eq!(
        read_member(&mut after, SETTINGS, MAX_JSON).unwrap(),
        SETTINGS_JSON
            .replace("[ \"#111111\"", "[ \"#00CCFF\"")
            .replace("#11223380", "#FF000080")
            .as_bytes()
    );
    assert_eq!(
        mesh::preview(&changed, 2).unwrap(),
        mesh::preview(&original, 2).unwrap()
    );
    let preview = inspect(&changed).unwrap();
    let source = inspect(&original).unwrap();
    assert_ne!(preview["digest"], source["digest"]);
    assert_ne!(
        preview["plates"][0]["revision"],
        source["plates"][0]["revision"]
    );
    assert_eq!(
        preview["plates"][0]["shapeKey"],
        source["plates"][0]["shapeKey"]
    );
    assert_eq!(preview["plates"][0]["materials"][0]["color"], "#00CCFF");
    assert_eq!(preview["plates"][0]["materials"][1]["color"], "#FF000080");
}

#[test]
fn copy_rejects_toolpaths_signatures_and_unavailable_palette_ids() {
    let edits = Changes::from([(1, "#00ccff".into())]);
    for member in [
        ("Metadata/plate_2.GCODE", "G1 X3"),
        ("Metadata/slice_info.config", "<config><plate/></config>"),
        ("_xmlsignatures/sig1.xml", ""),
        (
            "_rels/.rels",
            r#"<Relationship Type="digital-signature/origin"/>"#,
        ),
        ("../invalid", ""),
    ] {
        assert!(copy(&example(ROOT, &[member]), &edits).is_err());
    }
    let original = example(ROOT, &[]);
    for (id, value) in [
        (0, "#000000"),
        (4, "#000000"),
        (2, "#zzzzzz"),
        (2, "#FFFFFFCC"),
    ] {
        assert!(copy(&original, &Changes::from([(id, value.into())])).is_err());
    }
}
