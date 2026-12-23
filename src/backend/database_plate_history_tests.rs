use super::*;
use crate::backend::database_printer_usage_sessions::LiveExecutionWitness;

fn missing() -> (FilamentDatabase, String, BambuPrintPlate) {
    let db = FilamentDatabase::open(Path::new(":memory:")).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "Bambu Lab P3C", "Test", 1, 7)
        .unwrap();
    db.connection().execute("INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor) VALUES('master','PLA','Test','Test','Test')",[]).unwrap();
    let slot = |i| format!("p_ams_34_slot_{i}");
    for s in 1..=5 {
        let spool = format!("s{s}");
        db.connection().execute("INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g,plate_rounding_remainder_mg) VALUES (?1,'master','IN_STOCK',330,330,117)",[&spool]).unwrap();
        db.assign_spool_to_ams_slot("p", &slot(s), Some(&spool), None, None, false)
            .unwrap();
    }
    let id = db
        .track_live_execution(
            LiveUsageSessionInput {
                printer_id: "p",
                session_key: RUN,
                job_name: Some("Boat v2.324"),
                print_type: None,
                observed_at: Some(AT),
            },
            LiveExecutionWitness {
                file_name: Some("plate_1.gcode"),
                plate: Some(1),
                total_layers: Some(240),
                at_start: true,
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap()
        .id;
    for slot_num in [4, 5, 4, 3, 1, 2, 5] {
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                session_id: Some(&id),
                reported_plate_index: Some(1),
                total_layers: Some(240),
                mapped_slots: (1..=5).map(|n| (n, slot(6 - n))).collect(),
                feeder_slot: Some(&slot(slot_num)),
                feeder_at: Some(AT),
                observed_from_start: true,
                ..Default::default()
            },
        )
        .unwrap();
    }
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(END),
        true,
        Some(LivePlateTerminal {
            observation: LivePlateObservation {
                session_id: Some(&id),
                observed_from_start: true,
                ..Default::default()
            },
            ..Default::default()
        }),
    )
    .unwrap();
    let mut file = plate(&[6.35, 15.61, 3.89, 5.52, 5.33]);
    file.file_name = "Boat v2.324.gcode.3mf".into();
    file.content_sha256 = "f".repeat(64);
    (db, id, file)
}

fn empty(db: &FilamentDatabase) {
    let entries: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_usage_session_spools",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(entries, 0);
}

#[test]
fn backfill_uses_original_feeders_and_never_debits_again() {
    let (db, id, file) = missing();
    let overview = || db.get_printer_overview("p").unwrap().unwrap().usage;
    assert_eq!(overview().total_jobs, 0);
    let runs = db.recent_project_runs("p").unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].recovery_layers, Some(240));
    db.assign_spool_to_ams_slot("p", "p_ams_34_slot_5", None, None, None, false)
        .unwrap();
    db.connection().execute("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.ams_net_decrease_g.s1',6)",[]).unwrap();
    assert!(db
        .record_missing_print_usage("p", &id, &file, 240, None)
        .unwrap());
    assert!(!db
        .record_missing_print_usage("p", &id, &file, 240, None)
        .unwrap());
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id), (Some(36700), "plate".into(), 37));
    let usage = overview();
    assert_eq!(
        (usage.total_jobs, usage.successful_jobs, usage.total_used_g),
        (1, 1, 37)
    );
    let mut total = 0;
    for (i, mg) in [5330, 5520, 3890, 15610, 6350].into_iter().enumerate() {
        let spool = format!("s{}", i + 1);
        assert_eq!(balance(&db, &spool), (330, 117));
        let (grams, estimated) = allocation(&db, &id, &spool);
        assert_eq!(estimated, mg);
        total += grams;
    }
    assert_eq!(total, 37);
    let receipt = settlement(&db, &id);
    assert_eq!(receipt["inventory_debited_g"], 0);
    assert_eq!(receipt["accounting"], "history_only");
    let runs = db.recent_project_runs("p").unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].grams, Some(36.7));
    assert_eq!(runs[0].file, None);
    assert_eq!(runs[0].recovery_layers, None);
    let evidence = db
        .connection()
        .query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE id=?1",
            [&id],
            |r| r.get::<_, String>(0),
        )
        .unwrap();
    assert_eq!(decode(Some(&evidence)).unwrap().ams_net_decrease_g["s1"], 6);
    let mut other = file;
    other.content_sha256 = "a".repeat(64);
    assert!(db
        .record_missing_print_usage("p", &id, &other, 240, None)
        .is_err());
}

#[test]
fn backfill_rejects_mismatches_and_rolls_back_partial_or_failed_writes() {
    let (db, id, file) = missing();
    for (printer, session, layers) in [
        ("other", id.as_str(), 240),
        ("p", "other", 240),
        ("p", &id, 241),
    ] {
        assert!(db
            .record_missing_print_usage(printer, session, &file, layers, None)
            .is_err());
    }
    for name in [
        "Boat.gcode.3mf",
        "../Boat v2.324.gcode.3mf",
        "Boat v2.324.3mf.tmp",
    ] {
        let mut other = file.clone();
        other.file_name = name.into();
        assert!(db
            .record_missing_print_usage("p", &id, &other, 240, None)
            .is_err());
    }
    let mut other = file.clone();
    other.plate_index = 2;
    assert!(db
        .record_missing_print_usage("p", &id, &other, 240, None)
        .is_err());
    db.connection().execute_batch("CREATE TRIGGER fail_backfill BEFORE INSERT ON printer_live_usage_session_spools WHEN NEW.spool_id='s4' BEGIN SELECT RAISE(ABORT,'test exception'); END;").unwrap();
    let err = db
        .record_missing_print_usage("p", &id, &file, 240, None)
        .unwrap_err();
    assert!(matches!(err, InventoryError::Db(_)));
    empty(&db);
    db.connection()
        .execute_batch("DROP TRIGGER fail_backfill")
        .unwrap();
    assert!(db
        .record_missing_print_usage("p", &id, &file, 240, None)
        .unwrap());
}

#[test]
fn backfill_rejects_incomplete_spool_evidence_or_previously_accounted_prints() {
    for change in [
        "UPDATE printer_live_usage_sessions SET success=0,status='FAILED'",
        "UPDATE printer_live_usage_sessions SET success=NULL,status='RUNNING',finished_at=NULL",
        "UPDATE printer_live_usage_sessions SET total_used_g=1",
        "UPDATE printer_live_usage_sessions SET job_name='../Boat v2.324'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.execution.file','plate_2.gcode')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.file_usage_settled',json('true'))",
        "UPDATE filament_spools SET deleted_at=CURRENT_TIMESTAMP WHERE id='s4'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_remove(plate_evidence_json,'$.mapped_slots.5')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeders.p_ams_34_slot_1',json('[\"s1\",\"s3\"]'))",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.conflict',json('true'))",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_remove(plate_evidence_json,'$.feeder_history_from_start')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeder_uncertainty',json('{\"p_ams_34_slot_1\":\"configured_only\"}'))",
        "INSERT INTO printer_live_usage_session_spools (id,session_id,spool_id,used_g) SELECT 'old',id,'s5',1 FROM printer_live_usage_sessions",
    ] {
        let (db,id,file)=missing();
        db.connection().execute_batch(change).unwrap();
        assert!(db.recent_project_runs("p").unwrap().iter().all(|run| run.recovery_layers.is_none()),"{change}");
        assert!(db.record_missing_print_usage("p",&id,&file,240,None).is_err(),"{change}");
        if !change.starts_with("INSERT"){empty(&db);}
    }
}
