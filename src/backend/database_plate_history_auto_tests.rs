use super::*;
use crate::backend::database_printer_models::BambuLiveObservedStateRow;
use serde_json::json;

struct Reprint {
    db: FilamentDatabase,
    id: String,
    terminal: BambuLiveObservedStateRow,
}

fn reprint(old_layer: i64) -> Reprint {
    let db = database(Path::new(":memory:"));
    let conn = db.connection();
    db.set_project_capture(true).unwrap();
    let mut old = plate(&[60.0, 18.0]);
    old.content_sha256 = "a".repeat(64);
    let mut new = plate(&[57.31, 22.49]);
    new.content_sha256 = "b".repeat(64);
    new.file_name = "test.gcode.3mf".into();
    conn.execute(
        "INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,job_name,status,success,
         started_at,last_seen_at,finished_at,plate_usage_source,plate_evidence_json)
         VALUES('aborted','p','subtask:old','test','FAILED',0,datetime(?1,'-90 minutes'),
         datetime(?1,'-15 minutes'),datetime(?1,'-15 minutes'),'plate_progress',?2)",
        params![
            AT,
            json!({"plan":Plan::from_plate(&old),"file_usage_settled":true}).to_string()
        ],
    )
    .unwrap();
    let id = db
        .touch_live_usage_session(LiveUsageSessionInput {
            printer_id: "p",
            session_key: RUN,
            job_name: Some("test"),
            print_type: None,
            observed_at: Some(AT),
        })
        .unwrap();
    conn.execute(
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=?1 WHERE id=?2",
        params![
            json!({"execution":{"file":"plate_1.gcode","plate":1,"layers":400,"progress":99}})
                .to_string(),
            id
        ],
    )
    .unwrap();
    let mut event = json!({
        "progress_percent":0,"subtask_name":"test","subtask_id":"test",
        "job_details":{"gcode_file":"plate_1.gcode","plate_index":1,"total_layers":400,"current_layer":0,
            "tray_mapping":{"observed_at":AT,"source":"mapping","slots":[
                {"kind":"ams","ams_index":0,"tray_index":1},{"kind":"ams","ams_index":0,"tray_index":0}
            ]}}
    });
    conn.execute(
        "INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
        VALUES('start','p','LIVE_PRINT_STARTED',?1,datetime(?2))",
        params![event.to_string(), AT],
    )
    .unwrap();
    let mapping = BTreeMap::from([
        (1, "p_ams_1_slot_2".to_string()),
        (2, "p_ams_1_slot_1".to_string()),
    ]);
    db.observe_live_plate_usage(
        "p",
        RUN,
        LivePlateObservation {
            plate: Some(&old),
            current_layer: Some(old_layer),
            total_layers: Some(400),
            mapped_slots: mapping.clone(),
            ..Default::default()
        },
    )
    .unwrap();
    db.archive_project_plate("p", &new, None).unwrap();
    conn.execute(
        "UPDATE project_plate_archive SET captured_at=datetime(?1,'+2 seconds')",
        [AT],
    )
    .unwrap();
    for (i, spool) in [(1, "b"), (2, "a")] {
        let slot = &mapping[&i];
        let tag = format!("tag-{spool}");
        conn.execute("UPDATE filament_spools SET rfid_tag=?1,initial_weight_g=1000, purchase_price=295,
          purchase_currency='NOK',plate_rounding_remainder_mg=117,created_at=datetime(?2,'-3 days') WHERE id=?3",
          params![tag,AT,spool]).unwrap();
        // One spool was identified by an in-session weight change, the other
        // by a direct physical reading without any AMS change.
        if i == 1 {
            conn.execute("INSERT INTO printer_live_events(id,printer_id,event_type,payload_json,created_at)
                VALUES('weight','p','LIVE_AUTO_WEIGHT_SYNC',?1,datetime(?2))",params![
                json!({"source":"BAMBU_AMS","matched_inventory_mode":"exact_rfid","match_status":"clear_match",
                    "printer_id":"p","spool_id":spool,"slot_id":slot,"weight_observed_at":AT,
                    "tray_uuid":tag,"usage_session_key":RUN,"usage_recorded_grams":0}).to_string(),AT]).unwrap();
        }
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                plate: Some(&new),
                current_layer: Some(7),
                total_layers: Some(400),
                mapped_slots: mapping.clone(),
                feeder_slot: Some(slot),
                feeder_at: Some(AT),
                progress: Some((99, AT)),
                feeder_rfid: (i == 2).then_some(LiveFeederRfid {
                    tray_uuid: Some(&tag),
                    tag_uid: None,
                    observed_at: AT,
                    ambiguous: false,
                }),
                ..Default::default()
            },
        )
        .unwrap();
    }
    event["trays"] = json!([]);
    event["online"] = json!(true);
    event["mqtt_connected"] = json!(true);
    event["last_seen_at"] = json!("2026-12-03T00:31:01Z");
    event["gcode_state"] = json!("FINISH");
    event["progress_percent"] = json!(100);
    event["job_details"]["current_layer"] = json!(400);
    event["job_details"]["print_plate"] = json!(new);
    let terminal = serde_json::from_value(event).unwrap();
    Reprint { db, id, terminal }
}

impl Reprint {
    fn finish(&self) -> InventoryResult<()> {
        self.finish_at(END)
    }

    fn finish_at(&self, at: &str) -> InventoryResult<()> {
        let job = self.terminal.job_details.as_ref().unwrap();
        self.db.finish_live_usage_with_plate(
            "p",
            RUN,
            Some(at),
            true,
            Some(LivePlateTerminal {
                report: Some(&self.terminal),
                progress: Some((100, at)),
                observation: LivePlateObservation {
                    plate: job.print_plate.as_ref(),
                    reported_plate_index: Some(1),
                    current_layer: job.current_layer,
                    total_layers: job.total_layers,
                    observed_from_start: true,
                    ..Default::default()
                },
            }),
        )
    }

    fn assert_blocked(&self) {
        self.finish().unwrap();
        self.assert_unsettled();
    }

    fn assert_unsettled(&self) {
        assert!(self.db.project_run("p", &self.id).unwrap().is_none());
        let empty:bool=self.db.connection().query_row(
            "SELECT plate_usage_source IS NULL AND total_used_g=0 AND plate_estimated_mg IS NULL
             AND status='COMPLETED' AND json_extract(plate_evidence_json,'$.conflict')=1
             AND NOT EXISTS(SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=?1)
             FROM printer_live_usage_sessions WHERE id=?1",[&self.id],|r|r.get(0)).unwrap();
        assert!(empty);
        assert_eq!(balance(&self.db, "a"), (100, 117));
        assert_eq!(balance(&self.db, "b"), (100, 117));
    }
}

fn closed_reprint(seen: &str) -> Reprint {
    let mut job = reprint(0);
    job.db
        .finish_live_usage_with_plate("p", RUN, Some(END), true, None)
        .unwrap();
    job.terminal.last_seen_at = Some(seen.into());
    job.assert_unsettled();
    job
}

#[test]
fn delayed_finish_preserves_the_original_interval_and_books_history_only_once() {
    for at in [END, "2026-12-03T00:31:10Z", "2026-12-03T00:34:00Z"] {
        let job = closed_reprint(at);
        job.finish_at(at).unwrap();
        job.finish_at(at).unwrap();
        let Reprint { db, id, .. } = &job;
        assert_eq!(session(db, id), (Some(79_800), "plate".into(), 80));
        let end: String = db
            .connection()
            .query_row(
                "SELECT finished_at FROM printer_live_usage_sessions WHERE id=?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(end, END);
        let receipt = settlement(db, id);
        assert_eq!(receipt["accounting"], "history_only");
        assert_eq!(receipt["inventory_debited_g"], 0);
        assert_eq!(allocation(db, id, "a").1, 22_490);
        assert_eq!(allocation(db, id, "b").1, 57_310);
        assert_eq!(balance(db, "a"), (100, 117));
        assert_eq!(balance(db, "b"), (100, 117));
    }
}

#[test]
fn delayed_finish_requires_both_clocks_inside_the_original_three_minutes() {
    for (received, seen) in [
        ("2026-12-03T00:30:59.999Z", END),
        ("2026-12-03T00:34:00.001Z", "2026-12-03T00:34:00Z"),
        ("2026-12-03T00:31:10Z", "2026-12-03T00:34:00.001Z"),
        ("2026-12-03T00:31:10Z", "2026-12-03T00:30:59.999Z"),
    ] {
        let job = closed_reprint(seen);
        job.finish_at(received).unwrap();
        job.assert_unsettled();
    }
}

#[test]
fn delayed_finish_cannot_cross_another_run_on_the_same_printer() {
    let at = "2026-12-03T00:31:10Z";
    for still_running in [true, false] {
        let job = closed_reprint(at);
        let next = "subtask:other";
        job.db
            .touch_live_usage_session(LiveUsageSessionInput {
                printer_id: "p",
                session_key: next,
                job_name: Some("test"),
                print_type: None,
                observed_at: Some("2026-12-03T00:31:01Z"),
            })
            .unwrap();
        if !still_running {
            job.db
                .finish_live_usage_with_plate("p", next, Some("2026-12-03T00:31:05Z"), true, None)
                .unwrap();
        }
        job.finish_at(at).unwrap();
        job.assert_unsettled();
        assert_eq!(
            job.db.live_usage_session_is_active("p", next).unwrap(),
            still_running
        );
    }
}

#[test]
fn only_verified_reprint_reaches_local_linker_and_no_stock_changes_on_replay() {
    let job = reprint(0);
    let Reprint { db, id, .. } = &job;
    for table in [
        "filament_spools",
        "ams_slots",
        "settings",
        "spool_history_events",
    ] {
        for op in ["UPDATE", "DELETE", "INSERT"] {
            db.connection()
                .execute_batch(&format!(
                    "CREATE TRIGGER guard_{table}_{op} BEFORE {op} ON {table}
                BEGIN SELECT RAISE(ABORT,'no inventory writes'); END;"
                ))
                .unwrap();
        }
    }
    job.finish().unwrap();
    job.finish().unwrap();
    assert_eq!(session(db, id), (Some(79800), "plate".into(), 80));
    assert_eq!(allocation(db, id, "a").1, 22490);
    assert_eq!(allocation(db, id, "b").1, 57310);
    let receipt = settlement(db, id);
    assert_eq!(receipt["accounting"], "history_only");
    assert_eq!(receipt["inventory_debited_g"], 0);
    assert_eq!(
        receipt["conflict_resolution"]["superseded_sha256"],
        "a".repeat(64)
    );
    let jobs = db.recent_local_project_runs("p").unwrap();
    assert_eq!(jobs.iter().filter(|r| r.id == *id).count(), 1);
    let print = jobs.iter().find(|r| r.id == *id).unwrap();
    assert!(print.history_only && print.success && print.estimated == Some(true));
    assert_eq!(print.plate_digest, Some("b".repeat(64)));
    assert_eq!(print.grams, Some(79.8));
    assert!((print.cost.as_ref().unwrap()["NOK"] - 23.541).abs() < 1e-8);
    let shared = serde_json::to_value(db.project_run("p", id).unwrap().unwrap()).unwrap();
    assert!(shared.get("history_only").is_none() && shared.get("plate_digest").is_none());
    assert!(jobs.iter().any(|r| r.id == "aborted" && !r.success));
}

#[test]
fn refuse_unknown_conflicts_inventory_ambiguity_and_overlapping_sessions() {
    reprint(1).assert_blocked();
    for change in [
        "DELETE FROM printer_live_events WHERE id='start'",
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.subtask_id','other') WHERE id='start'",
        "UPDATE printer_live_events SET payload_json=json_set(payload_json,'$.usage_session_key','other') WHERE id='weight'",
        "DELETE FROM printer_live_events WHERE id='weight'",
        "UPDATE filament_spools SET rfid_tag='replacement' WHERE id='a'",
        "UPDATE filament_spools SET rfid_tag='tag-a' WHERE id='b'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_remove(plate_evidence_json,'$.superseded_plan') WHERE status='RUNNING'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeder_rfids.p_ams_1_slot_1.ambiguous',json('true')) WHERE status='RUNNING'",
        "DELETE FROM printer_live_usage_sessions WHERE id='aborted'",
        "UPDATE project_plate_archive SET captured_at='2026-11-01 01:00:00'",
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.weight_g',111.67)",
        "UPDATE printer_live_usage_sessions SET finished_at='2026-12-03T00:30:30Z' WHERE id='aborted'",
        "INSERT INTO project_plate_archive(printer_id,digest,plate,metadata,captured_at) SELECT printer_id,lower(hex(zeroblob(32))),plate,metadata,captured_at FROM project_plate_archive",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.feeders.p_ams_1_slot_2',json_array('b','extra')) WHERE status='RUNNING'",
    ] {
        let job = reprint(0);
        job.db.connection().execute_batch(change).unwrap();
        job.assert_blocked();
    }
}

#[test]
fn leave_existing_ams_usage_alone_even_when_total_is_zero() {
    let job = reprint(0);
    job.db
        .connection()
        .execute(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g)
        VALUES('part',?1,'a',1)",
            [&job.id],
        )
        .unwrap();
    job.finish().unwrap();
    assert!(job.db.project_run("p", &job.id).unwrap().is_none());
    let row: (i64, i64, Option<i64>) = job
        .db
        .connection()
        .query_row(
            "SELECT count(*),sum(used_g),sum(plate_added_mg) FROM printer_live_usage_session_spools
         WHERE session_id=?1",
            [&job.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, (1, 1, None));
}

#[test]
fn require_the_exact_terminal_job_and_completed_layer_count() {
    let mut job = reprint(0);
    job.terminal.gcode_state = Some("FAILED".into());
    job.assert_blocked();
    let mut job = reprint(0);
    job.terminal.subtask_id = Some("another".into());
    job.assert_blocked();
    let mut job = reprint(0);
    job.terminal.job_details.as_mut().unwrap().current_layer = Some(399);
    job.assert_blocked();
}

#[test]
fn reject_mid_print_remapping_even_when_original_slots_return() {
    let job = reprint(0);
    for index in [1, 2] {
        job.db
            .observe_live_plate_usage(
                "p",
                RUN,
                LivePlateObservation {
                    mapped_slots: BTreeMap::from([(1, format!("p_ams_1_slot_{index}"))]),
                    ..Default::default()
                },
            )
            .unwrap();
    }
    job.assert_blocked();
}

#[test]
fn audit_failure_rolls_back_status_and_usage_together() {
    let job = reprint(0);
    let conn = job.db.connection();
    conn.execute_batch("CREATE TRIGGER reject BEFORE INSERT ON printer_live_events BEGIN SELECT RAISE(ABORT,'failed'); END;").unwrap();
    assert!(job.finish().is_err());
    let counts: (i64, i64) = conn
        .query_row(
            "SELECT (SELECT count(*) FROM printer_live_usage_session_spools),
        (SELECT count(*) FROM printer_live_usage_sessions WHERE status='RUNNING')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (0, 1));
    conn.execute_batch("DROP TRIGGER reject;").unwrap();
    job.finish().unwrap();
    assert_eq!(settlement(&job.db, &job.id)["inventory_debited_g"], 0);
}
