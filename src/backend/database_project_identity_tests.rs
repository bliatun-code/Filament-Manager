use super::*;
use crate::backend::bambu_print_plate::{BambuPrintPlateFilament, BambuPrintPlateObject};
use serde_json::json;

fn picture(color: u8, transparent: bool, shift: usize) -> Vec<u8> {
    let mut data = Vec::new();
    for y in 0usize..64 {
        for x in 0usize..64 {
            let filled = x.abs_diff(31 + shift) + y.abs_diff(31) < 24;
            data.extend(if filled {
                [color, 100, 40, 255]
            } else if transparent {
                [0, 0, 0, 0]
            } else {
                [30, 30, 30, 255]
            });
        }
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 64, 64);
    encoder.set_color(png::ColorType::Rgba);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&data)
        .unwrap();
    png
}

fn archive() -> BambuPrintPlate {
    BambuPrintPlate {
        file_name: "Desk lamp.3mf".into(),
        content_sha256: "a".repeat(64),
        plate_index: 1,
        prediction_seconds: Some(123),
        weight_g: 2.61,
        objects: ["shade.stl", "foot.stl"]
            .into_iter()
            .map(|name| BambuPrintPlateObject {
                name: Some(name.into()),
                id: Some(name[..1].into()),
            })
            .collect(),
        filaments: vec![BambuPrintPlateFilament {
            filament_id: 1,
            material: Some("PLA".into()),
            profile_id: Some("GFA00".into()),
            profile_name: None,
            vendor: Some("Bambu Lab".into()),
            color: Some("#ABCDEF".into()),
            used_g: 2.61,
            used_m: None,
        }],
    }
}

fn source() -> MakerWorldIdentity {
    MakerWorldIdentity {
        model: "USabcd3456".into(),
        region: Some("US".into()),
        profile: "123".into(),
    }
}

#[test]
fn design_uses_the_region_and_model_and_sorted_object_multiset_not_the_slice_or_local_ids() {
    let first = archive();
    let green = picture(10, true, 0);
    let white = picture(220, true, 0);
    let keys = |plate: &BambuPrintPlate, design: Option<MakerWorldIdentity>, png: &[u8]| {
        let mut metadata = json!(plate);
        metadata["makerworld"] = json!(design);
        let found = read(
            &metadata.to_string(),
            Some(png),
            &plate.content_sha256,
            plate.plate_index,
        )
        .unwrap();
        (found.model, found.preview)
    };
    let expected = keys(&first, Some(source()), &green);
    assert!(expected.0.is_some() && expected.1.is_some());
    let mut second = first.clone();
    second.content_sha256 = "b".repeat(64);
    second.objects.reverse();
    second.objects[0].id = Some("new".into());
    second.weight_g = 2.51;
    second.filaments[0].used_g = 2.51;
    let mut next = source();
    next.profile = "456".into();
    assert_eq!(keys(&second, Some(next.clone()), &white), expected);
    assert_eq!(keys(&first, None, &green), (None, expected.1.clone()));
    next.region = Some("CN".into());
    assert_ne!(keys(&second, Some(next), &green).0, expected.0);
    assert_ne!(
        keys(&second, Some(source()), &picture(220, true, 1)).1,
        expected.1
    );
    second.file_name = "Another.3mf".into();
    let renamed = keys(&second, Some(source()), &green);
    assert_eq!(renamed.0, expected.0);
    assert_ne!(renamed.1, expected.1);
    second = first.clone();
    second.objects.push(second.objects[0].clone());
    assert_ne!(keys(&second, Some(source()), &green).0, expected.0);
    assert_ne!(keys(&second, Some(source()), &green).1, expected.1);
    second = first.clone();
    second.plate_index = 2;
    assert_ne!(keys(&second, Some(source()), &green).0, expected.0);
    assert_ne!(keys(&second, Some(source()), &green).1, expected.1);
    for name in [
        None,
        Some("part_1.stl"),
        Some("foo/bar"),
        Some("123.STL"),
        Some(""),
    ] {
        second.objects[0].name = name.map(str::to_owned);
        assert_eq!(keys(&second, Some(source()), &green), (None, None));
    }
}

#[test]
fn preview_rejects_blank_or_damaged_png_and_keeps_opaque_images_exact() {
    let picture_a = picture(10, false, 0);
    let picture_b = picture(50, false, 0);
    assert!(preview(&picture_a).is_some());
    assert_ne!(preview(&picture_a), preview(&picture_b));
    assert_eq!(preview(&picture_a[..picture_a.len() / 2]), None);
    assert_eq!(preview(&picture(10, true, 100)), None);
    assert_eq!(preview(&picture(10, false, 100)), None);
    assert_eq!(preview(b"not a PNG"), None);
    for model in ["", "US00000000", "bad/path", "X"] {
        assert!(design_id(&MakerWorldIdentity {
            model: model.into(),
            ..source()
        })
        .is_none());
    }
}

#[test]
fn keys_are_bound_to_settled_local_history_and_never_projected_to_unscoped_reads() {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "P1S", "Desk", 1, 4)
        .unwrap();
    db.set_project_capture(true).unwrap();
    let file = archive();
    let proof = json!({"execution":{"plate":1,"file":"Desk lamp.3mf"},
        "plan":{"plate":1,"total_mg":2610,"sha256":file.content_sha256,"filament_mg":{"1":2610}},
        "file_usage_settled":true});
    db.connection().execute("INSERT INTO printer_live_usage_sessions
        (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,plate_evidence_json,
         total_used_g,plate_usage_source,plate_estimated_mg)
        VALUES ('job','p','one','2026-01-01','2026-01-02','2026-01-02','COMPLETED',1,?1,3,'plate',2610)",
        [proof.to_string()]).unwrap();
    let local = || db.recent_local_project_runs("p").unwrap().remove(0);
    assert!(local().model_key.is_none());
    db.archive_project_design("p", &file, Some(&picture(90, true, 0)), Some(&source()))
        .unwrap();
    let first = local();
    for key in [&first.model_key, &first.preview_key] {
        assert!(key
            .as_deref()
            .is_some_and(crate::backend::database_project_library::digest));
    }
    let json = serde_json::to_string(&first).unwrap();
    assert!(!json.contains("USabcd3456") && !json.contains("shade.stl"));
    for shared in [
        db.recent_project_runs("p").unwrap().remove(0),
        db.project_run("p", "job").unwrap().unwrap(),
    ] {
        let json = serde_json::to_value(shared).unwrap();
        for field in ["model_key", "preview_key", "standard_cost"] {
            assert!(json.get(field).is_none());
        }
    }
    for update in [
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.plate_index',2)",
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.content_sha256','bad')",
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.weight_g',2.51)",
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.file_name','other.3mf')",
        "UPDATE printer_live_usage_sessions SET status='FAILED',success=0",
        "UPDATE printer_live_usage_sessions SET plate_estimated_mg=2500",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.file_usage_settled',0)",
    ] {
        db.connection().execute_batch(&format!("SAVEPOINT unverified; {update}")).unwrap();
        let job = local();
        assert!(job.model_key.is_none() && job.preview_key.is_none() && job.standard_cost.is_none(), "{update}");
        db.connection().execute_batch("ROLLBACK TO unverified; RELEASE unverified").unwrap();
    }
    db.connection().execute_batch("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.conflict',1)").unwrap();
    assert!(db.recent_local_project_runs("p").unwrap().is_empty());
}
