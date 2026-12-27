use super::*;
use crate::backend::database_printer_usage_sessions::LiveExecutionWitness;
use serde_json::json;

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

// Five physical rolls. A temporary inventory entry for the support roll was
// permanently removed after the user linked the same tag to its original entry.
fn registered_twice() -> (FilamentDatabase, String, BambuPrintPlate) {
    let (db, id, _) = missing();
    let conn = db.connection();
    let mut data = evidence(&db, &id);
    data["execution"]["layers"] = json!(625);
    data["execution"]["progress"] = json!(100);
    data["progress"] = json!([100, END]);
    data.as_object_mut()
        .unwrap()
        .remove("feeder_history_from_start");
    data["feeders"]["p_ams_34_slot_4"] = json!(["retired", "s4"]);
    data["first_feeder_at"]["p_ams_34_slot_4"] = json!({"retired":AT, "s4":READING});
    data["ams_net_decrease_g"] = json!({"s1":46,"s2":62,"s3":8,"retired":1,"s5":8});
    for (i, number) in [2, 1, 5, 3, 4].into_iter().enumerate() {
        let slot = format!("p_ams_34_slot_{number}");
        data["mapped_slots"][(i + 1).to_string()] = json!(slot);
        let spool = format!("s{number}");
        let tag = format!("tray-{number}");
        conn.execute(
            "UPDATE filament_spools SET rfid_tag=?1,created_at=datetime(?2,'-1 day') WHERE id=?3",
            params![tag, AT, spool],
        )
        .unwrap();
        let event = |roll: &str, kind: &str, at: &str, payload: serde_json::Value| {
            conn.execute("INSERT INTO printer_live_events(id, printer_id, event_type, created_at, payload_json)
                 VALUES(?1,'p',?2,datetime(?3),?4)",
                 params![format!("{roll}-{kind}"),kind,at,payload.to_string()]).unwrap();
        };
        for roll in [spool.as_str(), "retired"] {
            if roll == "retired" && number != 4 {
                continue;
            }
            let sync = if roll == "retired" {
                "2026-12-03T01:30:08+01:00"
            } else {
                NEXT_READING
            };
            event(
                roll,
                "LIVE_AUTO_WEIGHT_SYNC",
                sync,
                json!({
                    "source":"BAMBU_AMS","matched_inventory_mode":"exact_rfid","match_status":"clear_match",
                    "printer_id":"p","slot_id":slot,"spool_id":roll,"tray_uuid":tag,
                    "usage_session_key":RUN,"weight_observed_at":sync,"observed_at":sync
                }),
            );
            if number == 4 {
                // A slot match may precede the next physical feed by seconds.
                let at = if roll == "retired" {
                    AT
                } else {
                    "2026-12-03T00:30:18Z"
                };
                event(
                    roll,
                    "LIVE_AUTO_SLOT_MATCHED",
                    at,
                    json!({
                        "slot_id":slot,"spool_id":roll,"reason":"exact_rfid","observed_at":at,
                        "observed_tray_uuid":" TRAY-4 ","observed_tag_uid":"uid-4","rfid_tag":"uid-4"
                    }),
                );
            }
        }
    }
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=?1 WHERE id=?2",
        params![data.to_string(), id],
    )
    .unwrap();
    conn.execute_batch("UPDATE filament_spools SET initial_weight_g=250,current_weight_g=231,remaining_g=231 WHERE id='s4';
        INSERT INTO settings(key,value) VALUES ('bambu_ams_inventory_reading:s4','{\"grams\":231}');").unwrap();
    let mut file = plate(&[66.03, 46.14, 8.78, 7.15, 16.23]);
    file.weight_g = 144.34;
    file.file_name = "Boat v2.324.gcode.3mf".into();
    file.content_sha256 = "f".repeat(64);
    (db, id, file)
}

fn evidence(db: &FilamentDatabase, id: &str) -> serde_json::Value {
    let raw: String = db
        .connection()
        .query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

#[test]
fn backfill_reconciles_deleted_registration_only_in_the_usage_ledger() {
    let (db, id, file) = registered_twice();
    let before = evidence(&db, &id);
    assert_eq!(
        db.recent_project_runs("p").unwrap()[0].recovery_layers,
        Some(625)
    );
    db.assign_spool_to_ams_slot("p", "p_ams_34_slot_4", None, None, None, false)
        .unwrap();
    let conn = db.connection();
    for table in [
        "filament_spools",
        "ams_slots",
        "spool_history_events",
        "settings",
    ] {
        for op in ["INSERT", "UPDATE", "DELETE"] {
            conn.execute_batch(&format!(
                "CREATE TRIGGER unchanged_{table}_{op} BEFORE {op} ON {table}
                BEGIN SELECT RAISE(ABORT,'history touched inventory'); END;"
            ))
            .unwrap();
        }
    }
    assert!(db
        .record_missing_print_usage("p", &id, &file, 625, None)
        .unwrap());
    // Retries remain idempotent even once historical observations are pruned.
    conn.execute(
        "DELETE FROM printer_live_events WHERE event_type LIKE 'LIVE_AUTO_%'",
        [],
    )
    .unwrap();
    assert!(!db
        .record_missing_print_usage("p", &id, &file, 625, None)
        .unwrap());
    assert_eq!(session(&db, &id), (Some(144340), "plate".into(), 144));
    assert_eq!(settlement(&db, &id)["inventory_debited_g"], 0);
    let after = evidence(&db, &id);
    for key in [
        "feeders",
        "first_feeder_at",
        "mapped_slots",
        "ams_net_decrease_g",
        "feeder_history_from_start",
    ] {
        assert_eq!(before[key], after[key], "{key}");
    }
    assert_eq!(after["history_only"], true);
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM printer_live_usage_session_spools",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        5
    );
    for (i, mg) in [46143, 66035, 7151, 16231, 8780].into_iter().enumerate() {
        let roll = format!("s{}", i + 1);
        assert_eq!(allocation(&db, &id, &roll).1, mg);
        assert_eq!(
            balance(&db, &roll),
            (if roll == "s4" { 231 } else { 330 }, 117)
        );
    }
    let runs = db.recent_project_runs("p").unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].grams, Some(144.34));
    assert_eq!(runs[0].recovery_layers, None);
}

#[test]
fn complete_history_can_use_paired_slot_tags_even_after_soft_deletion() {
    let (db, id, file) = registered_twice();
    db.connection().execute_batch("
        UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeder_history_from_start',json('true'));
        DELETE FROM printer_live_events WHERE event_type='LIVE_AUTO_WEIGHT_SYNC';
        INSERT INTO filament_spools(id,master_id,rfid_tag,status,created_at,deleted_at)
          VALUES ('retired','master','tray-4','DELETED','2026-12-01','2026-12-03 00:30:10');
        UPDATE filament_spools SET rfid_tag=' UID-4 ' WHERE id='s4';
        UPDATE filament_spools SET rfid_tag=NULL WHERE id='s5';
    ").unwrap();
    assert_eq!(
        db.recent_project_runs("p").unwrap()[0].recovery_layers,
        Some(625)
    );
    assert!(db
        .record_missing_print_usage("p", &id, &file, 625, None)
        .unwrap());
    assert_eq!(allocation(&db, &id, "s4").1, 16231);
    assert_eq!(balance(&db, "s4"), (231, 117));
}

#[test]
fn keyed_sync_distinguishes_extra_registrations_from_unrelated_slot_changes() {
    let (db, id, file) = registered_twice();
    db.connection().execute_batch("
        UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,
            '$.feeders.p_ams_34_slot_4[2]','another-old-id',
            '$.first_feeder_at.p_ams_34_slot_4.another-old-id','2026-12-03T00:30:05Z');
        INSERT INTO printer_live_events
            SELECT 'another',printer_id,event_type,json_set(payload_json,'$.spool_id','another-old-id',
                '$.weight_observed_at','2026-12-03T00:30:13Z'),created_at
            FROM printer_live_events WHERE id='retired-LIVE_AUTO_WEIGHT_SYNC';
        INSERT INTO printer_live_events
            SELECT 'unrelated-'||id,printer_id,event_type,json_set(payload_json,'$.slot_id','p_ams_34_slot_7',
                '$.spool_id','unused-'||id,'$.observed_tray_uuid','unused-tag-'||id,
                '$.observed_tag_uid',null,'$.rfid_tag',null),created_at
            FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_MATCHED';
        INSERT INTO printer_live_events
            SELECT 'no-key',printer_id,'LIVE_AUTO_WEIGHT_REBASED',json_set(payload_json,'$.usage_session_key',null),created_at
            FROM printer_live_events WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC';
    ").unwrap();
    assert_eq!(
        db.recent_project_runs("p").unwrap()[0].recovery_layers,
        Some(625)
    );
    let mut wrong = file.clone();
    wrong.filaments[4].filament_id = 6;
    assert!(db
        .record_missing_print_usage("p", &id, &wrong, 625, None)
        .is_err());
    empty(&db);
    assert!(db
        .record_missing_print_usage("p", &id, &file, 625, None)
        .unwrap());
    assert_eq!(allocation(&db, &id, "s4").1, 16231);
    assert_eq!(balance(&db, "s4"), (231, 117));
}

fn rejects_change(change: &str) {
    let (db, id, file) = registered_twice();
    assert_eq!(
        db.recent_project_runs("p").unwrap()[0].recovery_layers,
        Some(625)
    );
    db.connection().execute_batch(change).unwrap();
    // Recheck on save even when the client had a previously valid preview.
    let result = db.record_missing_print_usage("p", &id, &file, 625, None);
    assert!(
        matches!(result, Err(InventoryError::InvalidOperation { .. })),
        "{change}: {result:?}"
    );
    assert!(
        db.recent_project_runs("p")
            .unwrap()
            .iter()
            .all(|run| run.recovery_layers.is_none()),
        "{change}"
    );
    empty(&db);
    assert_eq!(balance(&db, "s4"), (231, 117));
}

// The same refused estimate twice during the run, so cleanup would merge it.
fn refused_twice(db: &FilamentDatabase, tray: &str) {
    for (id, at) in [
        ("refused-1", "2026-12-03T00:30:25Z"),
        ("refused-2", "2026-12-03T00:30:26Z"),
    ] {
        db.connection()
            .execute(
                "INSERT INTO printer_live_events(id,printer_id,event_type,created_at,payload_json)
                 VALUES(?1,'p','LIVE_AUTO_WEIGHT_REJECTED',datetime(?2),?3)",
                params![
                    id,
                    at,
                    json!({
                        "source":"BAMBU_AMS","matched_inventory_mode":"exact_rfid","match_status":"clear_match",
                        "printer_id":"p","slot_id":"p_ams_34_slot_1","spool_id":"s1","tray_uuid":tray,
                        "usage_session_key":RUN,"reason":"drop_outlier","current_grams":330,
                        "remaining_grams":90,"weight_observed_at":at,"observed_at":at
                    })
                    .to_string()
                ],
            )
            .unwrap();
    }
}

fn refused(db: &FilamentDatabase) -> i64 {
    db.connection()
        .query_row(
            "SELECT COUNT(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_WEIGHT_REJECTED'",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn cleanup_keeps_refused_readings_until_the_run_is_settled() {
    let (db, id, file) = registered_twice();
    refused_twice(&db, "tray-1");
    assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 0);
    assert_eq!(refused(&db), 2);
    assert_eq!(
        db.recent_project_runs("p").unwrap()[0].recovery_layers,
        Some(625)
    );
    assert!(db
        .record_missing_print_usage("p", &id, &file, 625, None)
        .unwrap());
    assert!(db.clean_up_refused_weight_readings().unwrap() >= 1);
    assert!(refused(&db) < 2);
}

#[test]
fn cleanup_never_makes_a_contradicted_run_recoverable() {
    let (db, id, file) = registered_twice();
    refused_twice(&db, "another-roll");
    for _ in 0..2 {
        assert!(db.recent_project_runs("p").unwrap()[0]
            .recovery_layers
            .is_none());
        assert!(db
            .record_missing_print_usage("p", &id, &file, 625, None)
            .is_err());
        assert_eq!(db.clean_up_refused_weight_readings().unwrap(), 0);
    }
    assert_eq!(refused(&db), 2);
}

#[test]
fn missing_start_requires_complete_session_specific_feeding_proof() {
    for change in [
        "DELETE FROM printer_live_events WHERE id='retired-LIVE_AUTO_WEIGHT_SYNC'",
        "DELETE FROM printer_live_events WHERE id='s3-LIVE_AUTO_WEIGHT_SYNC'",
        "UPDATE printer_live_events SET event_type='LIVE_AUTO_WEIGHT_REJECTED' WHERE id='retired-LIVE_AUTO_WEIGHT_SYNC'",
        "UPDATE printer_live_events SET event_type='LIVE_AUTO_WEIGHT_REBASED' WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_remove(plate_evidence_json,'$.first_feeder_at.p_ams_34_slot_4.retired')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.first_feeder_at.p_ams_34_slot_1.s1','2026-12-03T00:29:59Z')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.execution.progress',89)",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.progress[0]',90)",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.mapped_slots.6','p_ams_34_slot_4')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeder_uncertainty',json('{\"p_ams_34_slot_4\":\"changed_during_print\"}'))",
        "INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,started_at,last_seen_at,status)
           VALUES ('other','p','other','2026-12-03 00:30:20','2026-12-03 00:30:20','RUNNING')",
    ] {
        rejects_change(change);
    }
    for field in [
        "'$.usage_session_key',null",
        "'$.usage_session_key','subtask:test#run2'",
        "'$.printer_id','different'",
        "'$.slot_id','p_ams_34_slot_7'",
        "'$.source','manual'",
        "'$.matched_inventory_mode','color'",
        "'$.match_status','ambiguous'",
        "'$.tray_uuid','00000000'",
        "'$.weight_observed_at','2026-12-03T00:30:19.999Z'",
        "'$.weight_observed_at','2026-12-03T00:31:00.001Z'",
        "'$.weight_observed_at','invalid'",
    ] {
        rejects_change(&format!("UPDATE printer_live_events SET payload_json=json_set(payload_json,{field}) WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC'"));
    }
}

#[test]
fn rfid_backfill_rejects_refills_conflicting_aliases_and_ambiguous_owners() {
    for change in [
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.tray_uuid','another-roll') WHERE id='retired-LIVE_AUTO_WEIGHT_SYNC'",
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.observed_tag_uid','other','$.rfid_tag','other') WHERE id='retired-LIVE_AUTO_SLOT_MATCHED'",
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.rfid_tag','other') WHERE id='s4-LIVE_AUTO_SLOT_MATCHED'",
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.tray_uuid','uid-4') WHERE id='s1-LIVE_AUTO_WEIGHT_SYNC'",
        "INSERT INTO printer_live_events SELECT 'conflict',printer_id,event_type,json_set(payload_json,'$.tray_uuid','other'),created_at FROM printer_live_events WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC'",
        "INSERT INTO printer_live_events SELECT 'unknown',printer_id,'LIVE_AUTO_SLOT_EMPTIED',
             json_set(payload_json,'$.reason','unknown_rfid_replacement','$.observed_tray_uuid','other','$.spool_id',null),created_at
             FROM printer_live_events WHERE id='s4-LIVE_AUTO_SLOT_MATCHED'",
        "INSERT INTO printer_live_events SELECT 'weak',printer_id,event_type,
             json_set(payload_json,'$.matched_inventory_mode','manual','$.tray_uuid','other'),created_at
             FROM printer_live_events WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC'",
        "INSERT INTO printer_live_events SELECT 'extra',printer_id,event_type,json_set(payload_json,'$.spool_id','third'),created_at FROM printer_live_events WHERE id='s4-LIVE_AUTO_SLOT_MATCHED'",
        "INSERT INTO printer_live_events SELECT 'unused',printer_id,event_type,json_set(payload_json,'$.slot_id','unused'),created_at FROM printer_live_events WHERE id='s4-LIVE_AUTO_SLOT_MATCHED'",
        "INSERT INTO printer_live_events SELECT 'extra',printer_id,event_type,json_set(payload_json,'$.slot_id','extra','$.spool_id','unknown','$.tray_uuid','new-tag'),created_at FROM printer_live_events WHERE id='s4-LIVE_AUTO_WEIGHT_SYNC'",
        "UPDATE filament_spools SET deleted_at=CURRENT_TIMESTAMP WHERE id='s4'",
        "UPDATE filament_spools SET created_at='2026-12-03 00:31:01' WHERE id='s4'",
        "UPDATE filament_spools SET rfid_tag='other' WHERE id='s4'",
        "UPDATE filament_spools SET rfid_tag=NULL WHERE id='s4'",
        "INSERT INTO filament_spools(id,master_id,rfid_tag,status,created_at) VALUES ('retired','master','tray-4','IN_STOCK','2026-12-01')",
        "INSERT INTO filament_spools(id,master_id,rfid_tag,status) VALUES ('other','master',' UID-4 ','IN_STOCK')",
        "INSERT INTO filament_spools(id,master_id,rfid_tag,status) VALUES ('other','master',' TRAY-4 ','IN_STOCK')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeder_history_from_start',json('true'));
         DELETE FROM printer_live_events WHERE json_extract(payload_json,'$.spool_id')='retired'",
    ] {
        rejects_change(change);
    }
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

fn linked_slice(
    db: &FilamentDatabase,
    id: &str,
    plate: &BambuPrintPlate,
    layers: i64,
    imported: i64,
) -> String {
    use crate::backend::database_project_library::{ProjectPatch, ProjectRequest};
    let project = "a".repeat(64);
    let file = RecoveryFile {
        layers,
        plate: plate.clone(),
    };
    let finished = db.recovery_job("p", id).unwrap().unwrap().finished;
    let patch = ProjectPatch {
        id: project.clone(),
        model: Some(json!({"project":{"digest":project,"filename":"Boat.3mf","plates":[{"index":1,"exportKey":project}]},"saved":1,"archived":false}).to_string()),
        preferences: Some(BTreeMap::from([
            (format!("plates:{project}:estimates"), json!({"version":1,"value":[{"index":1,"exportKey":project,"sliceDigest":plate.content_sha256}]}).to_string()),
            (format!("plates:{project}:round:2:1"), json!({"version":1,"value":[{"stage":"completed","run":{"id":id,"printerId":"p","finished":finished,"grams":null}}]}).to_string()),
        ])),
        usage_slice: Some(ProjectSlice {imported_at:imported,files:vec![file]}),
        ..Default::default()
    };
    db.project_library(&ProjectRequest::Save {
        entries: vec![patch],
    })
    .unwrap();
    project
}

#[test]
fn project_recovery_verifies_both_sources_and_projects_the_recorded_history_once() {
    use crate::backend::database_project_library::ProjectRequest;
    let (db, id, plate) = registered_twice();
    let project = linked_slice(&db, &id, &plate, 625, 123);
    let hash = &plate.content_sha256;
    let saved = db.saved_print_usage(&project, "p", &id).unwrap().unwrap();
    assert!(saved.compare_printer);
    assert!(db
        .saved_print_usage(&project, "other", &id)
        .unwrap()
        .is_none());
    assert!(db
        .saved_print_usage(&"c".repeat(64), "p", &id)
        .unwrap()
        .is_none());
    let mut other = saved.file.clone();
    other.plate.content_sha256 = "e".repeat(64);
    assert!(db
        .record_project_usage(&project, "p", &id, hash, Some(&other))
        .is_err());
    other = saved.file.clone();
    other.plate.filaments.swap(1, 2);
    let changed = other.plate.filaments[0].used_g;
    other.plate.filaments[0].used_g = other.plate.filaments[1].used_g;
    other.plate.filaments[1].used_g = changed;
    assert!(db
        .record_project_usage(&project, "p", &id, hash, Some(&other))
        .is_err());
    other = saved.file.clone();
    other.layers += 1;
    assert!(db
        .record_project_usage(&project, "p", &id, hash, Some(&other))
        .is_err());
    empty(&db);
    let conn = db.connection();
    conn.execute_batch(
        "CREATE TRIGGER no_inventory BEFORE UPDATE ON filament_spools
        BEGIN SELECT RAISE(ABORT,'double debit'); END;",
    )
    .unwrap();
    assert!(db
        .record_project_usage(&project, "p", &id, hash, Some(&saved.file))
        .unwrap());
    assert!(db.saved_print_usage(&project, "p", &id).unwrap().is_none());
    assert!(!db
        .record_missing_print_usage("p", &id, &plate, 625, None)
        .unwrap());
    assert_eq!(session(&db, &id), (Some(144340), "plate".into(), 144));
    assert_eq!(settlement(&db, &id)["inventory_debited_g"], 0);
    let result = db
        .project_library(&ProjectRequest::Changes { after: 0 })
        .unwrap();
    let (printer, run) = &result.run_usage[&id];
    assert_eq!(printer, "p");
    assert_eq!(run.grams, Some(144.34));
    assert!(run.recovery_layers.is_none());
    assert!(result.usage_supported);
    assert!(!serde_json::to_string(&result)
        .unwrap()
        .contains("usage_slice"));
}

#[test]
fn linked_print_outside_recent_jobs_still_supports_review_on_the_original_printer() {
    let (db, id, plate) = missing();
    let project = linked_slice(&db, &id, &plate, 240, 1);
    db.connection().execute_batch(
        "WITH RECURSIVE later(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM later WHERE n<151)
         INSERT INTO printer_live_usage_sessions
         (id, printer_id, session_key, started_at, last_seen_at, finished_at, status, success, source, job_name)
         SELECT 'later-'||n,'p','s-'||n,'2027-01-01','2027-01-02','2027-01-02','COMPLETED',1,'BAMBU_LIVE','Boat v2.324'
         FROM later;"
    ).unwrap();
    let recent = db.recent_project_runs("p").unwrap();
    assert_eq!(recent.len(), 150);
    assert!(recent.iter().all(|run| run.id != id));
    assert!(db.linked_print_run(&project, "q", &id).unwrap().is_none());
    assert!(db
        .linked_print_run(&project, "p", "later-1")
        .unwrap()
        .is_none());
    let run = db.linked_print_run(&project, "p", &id).unwrap().unwrap();
    assert_eq!(run.recovery_layers, Some(240));
    let saved = db.saved_print_usage(&project, "p", &id).unwrap().unwrap();
    assert!(!saved.compare_printer);
    assert!(db
        .record_reviewed_usage(Some(&project), "p", &id, &saved.file, None)
        .unwrap());
    assert_eq!(settlement(&db, &id)["inventory_debited_g"], 0);
    let refreshed = db.linked_print_run(&project, "p", &id).unwrap().unwrap();
    assert_eq!(refreshed.grams, Some(36.7));
    assert!(refreshed.recovery_layers.is_none());
}

#[test]
fn project_recovery_requires_review_for_a_late_slice_or_another_job() {
    for late in [false, true] {
        let (db, id, plate) = missing();
        let project = linked_slice(&db, &id, &plate, 240, if late { i64::MAX } else { 1 });
        if !late {
            db.track_live_execution(
                LiveUsageSessionInput {
                    printer_id: "p",
                    session_key: "later",
                    job_name: Some("Boat v2.324"),
                    print_type: None,
                    observed_at: Some("2026-12-03T01:12:00Z"),
                },
                LiveExecutionWitness::default(),
            )
            .unwrap();
        }
        let saved = db.saved_print_usage(&project, "p", &id).unwrap().unwrap();
        assert!(!saved.compare_printer);
        let hash = &plate.content_sha256;
        assert!(db
            .record_project_usage(&project, "p", &id, hash, Some(&saved.file))
            .is_err());
        empty(&db);
        assert!(db
            .record_project_usage(&project, "p", &id, hash, None)
            .unwrap());
        assert_eq!(settlement(&db, &id)["inventory_debited_g"], 0);
    }
}

#[test]
fn project_recovery_rechecks_links_and_invalidates_stale_or_forged_receipts() {
    use crate::backend::database_project_library::{ProjectPatch, ProjectRequest};
    let (db, id, plate) = missing();
    let project = linked_slice(&db, &id, &plate, 240, 1);
    let original = db
        .saved_print_usage(&project, "p", &id)
        .unwrap()
        .unwrap()
        .file;
    let conn = db.connection();
    let raw: String = conn
        .query_row("SELECT preferences FROM project_library", [], |r| r.get(0))
        .unwrap();
    for replacement in ["unlinked", "other printer", "wrong finish", "wrong plate"] {
        let changed = match replacement {
            "unlinked" => raw.replace(&id, "no-longer-linked"),
            "other printer" => raw.replace(r#"\"printerId\":\"p\""#, r#"\"printerId\":\"q\""#),
            "wrong finish" => raw.replace("2026-", "2020-"),
            _ => raw.replace("round:2:1", "round:2:2"),
        };
        assert_ne!(raw, changed);
        conn.execute("UPDATE project_library SET preferences=?1", [changed])
            .unwrap();
        assert!(db.linked_print_run(&project, "p", &id).unwrap().is_none());
        assert!(db
            .record_reviewed_usage(Some(&project), "p", &id, &original, None)
            .is_err());
        empty(&db);
        assert!(db
            .record_project_usage(&project, "p", &id, &plate.content_sha256, Some(&original))
            .is_err());
    }
    conn.execute("UPDATE project_library SET preferences=?1", [raw])
        .unwrap();
    assert!(db.saved_print_usage(&project, "p", &id).unwrap().is_some());
    let forged = json!({"op":"save","entries":[{"id":project,"usage_slice":{"imported_at":1,"files":[original]}}]});
    assert!(serde_json::from_value::<ProjectRequest>(forged).is_err());
    let model = json!({"project":{"digest":project,"filename":"Changed.3mf","plates":[{"index":1,"exportKey":"b".repeat(64)}]},"saved":3,"archived":false});
    db.project_library(&ProjectRequest::Save {
        entries: vec![ProjectPatch {
            id: project.clone(),
            expected: 1,
            model: Some(model.to_string()),
            ..Default::default()
        }],
    })
    .unwrap();
    assert!(db.saved_print_usage(&project, "p", &id).unwrap().is_none());
    assert!(conn
        .query_row("SELECT usage_slice IS NULL FROM project_library", [], |r| r
            .get::<_, bool>(0))
        .unwrap());
    empty(&db);
}
