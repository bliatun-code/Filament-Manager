use super::*;
use crate::backend::bambu_print_plate::BambuPrintPlateFilament;
use crate::backend::database_printer_usage_sessions::{LiveUsageDeltaInput, LiveUsageSessionInput};
use std::path::Path;

#[path = "database_interrupted_plate_tests.rs"]
mod interrupted;
#[path = "database_plate_history_tests.rs"]
mod missing_usage;
#[path = "database_plate_history_auto_tests.rs"]
mod recovered_reprint;
#[path = "database_plate_usage_rounding_tests.rs"]
mod rounding;

const RUN: &str = "subtask:test";
const AT: &str = "2026-12-03T00:30:00Z";
const END: &str = "2026-12-03T00:31:00Z";

fn database(path: &Path) -> FilamentDatabase {
    let db = FilamentDatabase::open(path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
        .unwrap();
    db.connection()
        .execute_batch(
            "INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor)
         VALUES ('master','PLA','Test','Test','Test');
         INSERT INTO filament_spools (id,master_id,status,current_weight_g,remaining_g)
         VALUES ('a','master','IN_STOCK',100,100),('b','master','IN_STOCK',100,100);",
        )
        .unwrap();
    for (slot, spool) in [(1, "a"), (2, "b")] {
        db.assign_spool_to_ams_slot(
            "p",
            &format!("p_ams_1_slot_{slot}"),
            Some(spool),
            None,
            None,
            false,
        )
        .unwrap();
    }
    db
}

fn touch(db: &FilamentDatabase) -> String {
    touch_at(db, AT)
}

fn touch_at(db: &FilamentDatabase, observed_at: &str) -> String {
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: "p",
        session_key: RUN,
        job_name: None,
        print_type: None,
        observed_at: Some(observed_at),
    })
    .unwrap()
}

fn plate(weights: &[f64]) -> BambuPrintPlate {
    BambuPrintPlate {
        file_name: "test.3mf".into(),
        content_sha256: "digest".into(),
        plate_index: 1,
        weight_g: weights.iter().sum(),
        prediction_seconds: None,
        objects: vec![],
        filaments: weights
            .iter()
            .enumerate()
            .map(|(i, w)| BambuPrintPlateFilament {
                filament_id: i as i64 + 1,
                used_g: *w,
                material: None,
                profile_id: None,
                profile_name: None,
                vendor: None,
                color: None,
                used_m: None,
            })
            .collect(),
    }
}

fn observe(
    db: &FilamentDatabase,
    plan: &BambuPrintPlate,
    slot: i64,
    progress: Option<i64>,
    start: i64,
) {
    observe_at(db, plan, slot, progress, start, AT);
}

fn observe_at(
    db: &FilamentDatabase,
    plan: &BambuPrintPlate,
    slot: i64,
    progress: Option<i64>,
    start: i64,
    at: &str,
) {
    let mapped_slots = plan
        .filaments
        .iter()
        .map(|f| (f.filament_id, format!("p_ams_1_slot_{}", f.filament_id)))
        .collect();
    db.observe_live_plate_usage(
        "p",
        RUN,
        LivePlateObservation {
            session_id: None,
            plate: Some(plan),
            reported_plate_index: Some(plan.plate_index),
            total_layers: None,
            mapped_slots,
            feeder_slot: Some(&format!("p_ams_1_slot_{slot}")),
            feeder_at: Some(at),
            feeder_identity: LiveFeederIdentity::Confirmed,
            progress: progress.map(|p| (p, at)),
            start_time: Some(start),
            ..Default::default()
        },
    )
    .unwrap();
}

fn finish(db: &FilamentDatabase, when: &str, success: bool) -> InventoryResult<()> {
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(when),
        success,
        Some(LivePlateTerminal::default()),
    )
}

fn session(db: &FilamentDatabase, id: &str) -> (Option<i64>, String, i64) {
    db.connection().query_row(
        "SELECT plate_estimated_mg,plate_usage_source,total_used_g FROM printer_live_usage_sessions WHERE id=?1",[id],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap()
}

fn weight(db: &FilamentDatabase, spool: &str) -> i64 {
    db.get_spool_by_id(spool)
        .unwrap()
        .unwrap()
        .remaining_g
        .unwrap()
}

fn balance(db: &FilamentDatabase, spool: &str) -> (i64, i64) {
    let remainder = db
        .connection()
        .query_row(
            "SELECT plate_rounding_remainder_mg FROM filament_spools WHERE id = ?1",
            [spool],
            |row| row.get(0),
        )
        .unwrap();
    (weight(db, spool), remainder)
}

#[test]
fn corrected_plate_evidence_cannot_charge_a_previous_estimate() {
    for first_index in [None, Some(1)] {
        let db = database(Path::new(":memory:"));
        let id = touch(&db);
        let plan = plate(&[60.43]);
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                plate: Some(&plan),
                reported_plate_index: first_index,
                total_layers: Some(445),
                feeder_slot: Some("p_ams_1_slot_2"),
                ..Default::default()
            },
        )
        .unwrap();
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                reported_plate_index: first_index.map(|_| 2),
                total_layers: Some(286),
                ..Default::default()
            },
        )
        .unwrap();
        finish(&db, END, true).unwrap();
        let booked: (Option<i64>, Option<String>, i64) = db.connection().query_row(
        "SELECT plate_estimated_mg,plate_usage_source,total_used_g FROM printer_live_usage_sessions WHERE id=?1",
        [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
        assert_eq!(booked, (None, None, 0));
        assert_eq!(weight(&db, "b"), 100);
    }
}

fn measured(db: &FilamentDatabase, g: i64) {
    db.record_live_usage_delta(LiveUsageDeltaInput {
        printer_id: "p",
        session_key: RUN,
        job_name: None,
        print_type: None,
        spool_id: "a",
        used_grams: g,
        observed_at: Some(AT),
        defer_initial_delta: false,
    })
    .unwrap();
    db.update_spool_weight("a", Some(100 - g), Some(100 - g))
        .unwrap();
}

#[test]
fn interrupted_plate_keeps_exact_mg_after_restart_and_finalizes_only_once() {
    let path = std::env::temp_dir().join(format!("bfm-plate-{}.db", new_id()));
    let db = database(&path);
    let id = touch(&db);
    observe(&db, &plate(&[11.39]), 1, Some(50), 1);
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    finish(&db, END, false).unwrap();
    finish(&db, END, false).unwrap();
    assert_eq!(session(&db, &id), (Some(5695), "plate_progress".into(), 6));
    assert_eq!(weight(&db, "a"), 94);
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .failed_jobs,
        1
    );
    assert!(!db
        .accept_live_plate_execution("p", RUN, 1, Some(END))
        .unwrap());
    assert!(db
        .accept_live_plate_execution("p", RUN, 2, Some(END))
        .unwrap());
    let second = touch(&db);
    assert_ne!(second, id);
    observe(&db, &plate(&[11.39]), 1, Some(5), 2);
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 83);
    assert_eq!(session(&db, &second), (Some(11390), "plate".into(), 11));
    drop(db);
    let _ = std::fs::remove_file(path);
}

#[test]
fn interrupted_zero_unknown_stale_and_weight_measurements_remain_distinct() {
    for (percent, when, recorded, expected, source) in [
        (Some(0), END, 0, Some(0), "plate_progress"),
        (None, END, 0, None, "unknown"),
        (Some(50), "2026-12-03T02:00:00Z", 0, None, "unknown"),
        (Some(50), END, 4, None, "observed_weight"),
    ] {
        let db = database(Path::new(":memory:"));
        let id = touch(&db);
        observe(&db, &plate(&[11.39]), 1, percent, 1);
        if recorded > 0 {
            measured(&db, recorded);
        }
        finish(&db, when, false).unwrap();
        assert_eq!(session(&db, &id), (expected, source.into(), recorded));
        assert_eq!(weight(&db, "a"), 100 - recorded);
    }
}

#[test]
fn completed_plate_adds_only_uncovered_grams_and_rolls_back_late_failure() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    observe(&db, &plate(&[11.39]), 1, Some(75), 1);
    measured(&db, 4);
    db.connection().execute_batch("CREATE TRIGGER test_abort_settlement BEFORE UPDATE OF status ON printer_live_usage_sessions BEGIN SELECT RAISE(ABORT,'failure'); END;").unwrap();
    assert!(finish(&db, END, true).is_err());
    assert_eq!(weight(&db, "a"), 96);
    assert!(db.live_usage_session_is_active("p", RUN).unwrap());
    db.connection()
        .execute_batch("DROP TRIGGER test_abort_settlement;")
        .unwrap();
    finish(&db, END, true).unwrap();
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 89);
    let part:(i64,i64)=db.connection().query_row("SELECT used_g,plate_added_mg FROM printer_live_usage_session_spools WHERE session_id=?1",[&id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(part, (11, 7390));
}

#[test]
fn completed_multiple_feeders_follow_filament_mapping() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[4.0, 7.39]);
    observe(&db, &plan, 1, Some(50), 1);
    observe(&db, &plan, 2, Some(50), 1);
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id).0, Some(11390));
    assert_eq!((weight(&db, "a"), weight(&db, "b")), (96, 93));
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .total_jobs,
        1
    );
}

#[test]
fn unknown_feeder_records_job_once_without_deducting_an_available_spool() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    observe(&db, &plate(&[11.39]), 4, Some(50), 1);
    finish(&db, END, true).unwrap();
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id), (Some(11390), "plate".into(), 11));
    assert_eq!((weight(&db, "a"), weight(&db, "b")), (100, 100));
}

#[test]
fn unallocated_plate_is_counted_once_in_period_and_late_measured_usage_covers_the_estimate() {
    use crate::backend::database_printer_usage_sessions::LiveUsageRecentCompletedDeltaInput;
    use crate::backend::statistics::{StatisticsEngine, StatisticsPeriod};
    let path = std::env::temp_dir().join(format!("bfm-plate-report-{}.db", new_id()));
    let db = database(&path);
    let id = touch(&db);
    observe(&db, &plate(&[11.39]), 4, Some(50), 1);
    measured(&db, 2);
    // A likely end can precede the first explicit FINISH packet.
    db.finish_live_usage_session("p", RUN, Some(AT), true)
        .unwrap();
    finish(&db, END, true).unwrap();
    assert_eq!(
        session(&db, &id),
        (Some(11390), "plate_with_observed_weight".into(), 11)
    );
    db.record_recent_completed_live_usage_delta(LiveUsageRecentCompletedDeltaInput {
        printer_id: "p",
        session_key: Some(RUN),
        spool_id: "a",
        used_grams: 3,
        observed_at: Some(END),
        max_age_seconds: 600,
    })
    .unwrap()
    .unwrap();
    assert_eq!(session(&db, &id).2, 11);
    let report = StatisticsEngine::open(&path)
        .unwrap()
        .period_report(&StatisticsPeriod {
            start_at_utc: "2026-12-03T00:00:00Z".into(),
            end_at_utc: "2026-12-04T00:00:00Z".into(),
        })
        .unwrap();
    assert_eq!(
        (
            report.total_jobs,
            report.total_used_g,
            report.owned_used_g,
            report.borrowed_in_used_g
        ),
        (1, 11, 5, 0)
    );
    assert_eq!(
        (
            report.printer_usage[0].total_jobs,
            report.printer_usage[0].total_used_g
        ),
        (1, 11)
    );
    drop(db);
    let _ = std::fs::remove_file(path);
}

#[test]
fn late_terminal_of_prior_execution_cannot_charge_or_close_the_next_reprint() {
    let db = database(Path::new(":memory:"));
    touch(&db);
    observe(&db, &plate(&[11.39]), 1, Some(50), 100);
    assert!(db
        .accept_live_plate_execution("p", RUN, 200, Some(END))
        .unwrap());
    let id = touch(&db);
    observe(&db, &plate(&[5.7]), 1, Some(50), 200);
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(END),
        true,
        Some(LivePlateTerminal {
            observation: LivePlateObservation {
                start_time: Some(100),
                ..Default::default()
            },
            progress: None,
            report: None,
        }),
    )
    .unwrap();
    assert!(db.live_usage_session_is_active("p", RUN).unwrap());
    assert_eq!(weight(&db, "a"), 100);
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id), (Some(5700), "plate".into(), 6));
}

#[test]
fn two_different_rolls_observed_in_the_same_slot_are_not_charged_the_entire_plate() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[11.39]);
    observe(&db, &plan, 1, Some(10), 1);
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", Some("b"), None, None, false)
        .unwrap();
    observe(&db, &plan, 1, Some(80), 1);
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id).0, Some(11390));
    assert_eq!((weight(&db, "a"), weight(&db, "b")), (100, 100));
}

#[test]
fn correcting_an_unbooked_current_feeder_updates_only_the_matching_open_run() {
    for (estimated_at, recorded, expected) in [
        (AT, 0, (100, 89)),
        ("2026-12-02T00:01:00Z", 0, (100, 100)),
        (AT, 3, (97, 100)),
    ] {
        let db = database(Path::new(":memory:"));
        touch(&db);
        let plan = plate(&[11.39]);
        observe(&db, &plan, 1, Some(50), 100);
        if recorded > 0 {
            measured(&db, recorded);
        }
        db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", Some("b"), None, None, false)
            .unwrap();
        db.with_write_transaction(|db| {
            correct_open_plate_feeder(
                db.connection(),
                "p",
                "p_ams_1_slot_1",
                "a",
                "b",
                estimated_at,
            )
        })
        .unwrap();
        assert_eq!((weight(&db, "a"), weight(&db, "b")), (100 - recorded, 100));
        finish(&db, END, true).unwrap();
        assert_eq!((weight(&db, "a"), weight(&db, "b")), expected);
    }
}

#[test]
fn legacy_reconnect_waits_for_changed_progress_after_the_closed_execution() {
    let db = database(Path::new(":memory:"));
    touch(&db);
    observe(&db, &plate(&[11.39]), 1, Some(50), 1);
    finish(&db, END, false).unwrap();
    let newer = "2026-12-03T00:32:00Z";
    assert!(!db.live_plate_progress_can_reopen("p", RUN, None).unwrap());
    assert!(!db
        .live_plate_progress_can_reopen("p", RUN, Some((50, newer)))
        .unwrap());
    assert!(!db
        .live_plate_progress_can_reopen("p", RUN, Some((2, AT)))
        .unwrap());
    assert!(db
        .live_plate_progress_can_reopen("p", RUN, Some((2, newer)))
        .unwrap());
    assert!(db
        .live_plate_progress_can_reopen("p", "subtask:another", None)
        .unwrap());
}

const READING: &str = "2026-12-03T00:30:20Z";
const NEXT_READING: &str = "2026-12-03T00:30:40Z";
const POST_FINISH: &str = "2026-12-03T00:32:00Z";

fn tagged_database() -> FilamentDatabase {
    let db = database(Path::new(":memory:"));
    for (roll, tag) in [("a", "RFID-A"), ("b", "RFID-B")] {
        db.update_spool_rfid_tag(roll, Some(tag), None).unwrap();
    }
    db
}

fn correction<'a>(
    id: Option<&'a str>,
    roll: &'a str,
    before: Option<i64>,
    after: i64,
    at: &'a str,
) -> LiveAmsInventoryCorrection<'a> {
    let (slot, tag) = if roll == "a" {
        ("p_ams_1_slot_1", "RFID-A")
    } else {
        ("p_ams_1_slot_2", "RFID-B")
    };
    LiveAmsInventoryCorrection {
        printer_id: "p",
        slot_id: slot,
        spool_id: roll,
        matched_rfid: tag,
        previous_g: before,
        observed_g: after,
        observed_at: at,
        session_id: id,
    }
}

fn allocation(db: &FilamentDatabase, id: &str, spool: &str) -> (i64, i64) {
    db.connection()
        .query_row(
            "SELECT used_g, plate_added_mg FROM printer_live_usage_session_spools
        WHERE session_id=?1 AND spool_id=?2",
            params![id, spool],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
}

fn settlement(db: &FilamentDatabase, id: &str) -> serde_json::Value {
    let (n, json): (i64,String) = db.connection().query_row("SELECT COUNT(*), payload_json FROM printer_live_events
        WHERE event_type='LIVE_PLATE_USAGE_SETTLED' AND json_extract(payload_json,'$.session_id')=?1",
        [id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(n, 1);
    serde_json::from_str(&json).unwrap()
}

#[test]
fn file_usage_remains_exact_when_signed_ams_adjustments_cover_part_all_or_none_of_the_plate() {
    for (first, second, success, exact, stock, debit) in [
        (95, 95, true, 7680, 92, 3),
        (80, 80, true, 7680, 80, 0),
        (80, 97, true, 7680, 92, 5),
        (105, 105, true, 7680, 97, 8),
        (95, 95, false, 3840, 95, 0),
        (98, 98, false, 3840, 96, 2),
    ] {
        let db = tagged_database();
        let id = touch(&db);
        // The first physical feeder and inventory change may precede the FTPS file.
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                feeder_slot: Some("p_ams_1_slot_1"),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(db
            .apply_live_ams_inventory_correction(correction(
                Some(&id),
                "a",
                Some(100),
                first,
                READING
            ))
            .unwrap());
        assert_eq!(
            db.apply_live_ams_inventory_correction(correction(
                None,
                "a",
                Some(first),
                second,
                NEXT_READING
            ))
            .unwrap(),
            first != second
        );
        assert_eq!(
            db.connection()
                .query_row(
                    "SELECT total_used_g FROM printer_live_usage_sessions WHERE id=?1",
                    [&id],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        observe(&db, &plate(&[7.68]), 1, Some(50), 1);
        finish(&db, END, success).unwrap();
        finish(&db, END, success).unwrap();
        let used = whole_grams(exact);
        assert_eq!(
            session(&db, &id),
            (
                Some(exact),
                if success { "plate" } else { "plate_progress" }.into(),
                used
            )
        );
        assert_eq!(allocation(&db, &id, "a"), (used, exact));
        assert_eq!(weight(&db, "a"), stock);
        let event = settlement(&db, &id);
        assert_eq!(event["inventory_debited_g"], debit);
        assert_eq!(event["attributed_job_g"], used);
        assert_eq!(event["unallocated_g"], 0);
        assert!(!db
            .apply_live_ams_inventory_correction(correction(
                None,
                "a",
                Some(stock),
                second,
                POST_FINISH
            ))
            .unwrap());
        assert_eq!(weight(&db, "a"), stock);
        assert_eq!(allocation(&db, &id, "a"), (used, exact));
    }
}

#[test]
fn corrections_only_cover_the_matching_feeder_and_never_open_a_job() {
    let db = tagged_database();
    assert!(db
        .apply_live_ams_inventory_correction(correction(None, "b", Some(100), 80, AT))
        .unwrap());
    assert_eq!(
        db.connection()
            .query_row(
                "SELECT COUNT(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
    let id = touch(&db);
    let plan = plate(&[4., 7.39]);
    observe(&db, &plan, 1, Some(50), 1);
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "b", Some(80), 75, READING))
        .unwrap());
    // B only starts feeding after its correction. A's surplus cannot cover B's 7 g.
    observe(&db, &plan, 2, Some(50), 1);
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(100), 90, READING))
        .unwrap());
    assert!(db.live_session_has_ams_coverage("p", RUN, "a").unwrap());
    assert!(!db.live_session_has_ams_coverage("p", RUN, "b").unwrap());
    finish(&db, END, true).unwrap();
    assert!(!db.live_session_has_ams_coverage("p", RUN, "a").unwrap());
    assert_eq!(allocation(&db, &id, "a"), (4, 4000));
    assert_eq!(allocation(&db, &id, "b"), (7, 7390));
    assert_eq!((weight(&db, "a"), weight(&db, "b")), (90, 68));
}

#[test]
fn unknown_baseline_swap_stale_or_duplicate_tag_cannot_offset_another_spool() {
    let db = tagged_database();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    db.update_spool_weight("a", None, None).unwrap();
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", None, 80, READING))
        .unwrap());
    assert!(!db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(80), 60, AT))
        .unwrap());
    db.update_spool_rfid_tag("b", Some("rfid-a"), None).unwrap();
    assert!(!db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(80), 70, NEXT_READING))
        .unwrap());
    db.update_spool_rfid_tag("b", Some("RFID-B"), None).unwrap();
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", Some("b"), None, None, false)
        .unwrap();
    assert!(!db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(80), 70, NEXT_READING))
        .unwrap());
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    finish(&db, END, true).unwrap();
    assert_eq!(session(&db, &id), (Some(7680), "plate".into(), 8));
    assert_eq!(settlement(&db, &id)["unallocated_g"], 8);
    assert_eq!((weight(&db, "a"), weight(&db, "b")), (80, 100));
}

#[test]
fn closed_file_usage_stays_fixed_after_a_new_inventory_reading_or_legacy_delta() {
    use crate::backend::database_printer_usage_sessions::LiveUsageRecentCompletedDeltaInput;
    let path = std::env::temp_dir().join(format!("bfm-ams-receipt-{}.db", new_id()));
    let db = database(&path);
    db.update_spool_rfid_tag("a", Some("RFID-A"), None).unwrap();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    assert!(!db
        .apply_live_ams_inventory_correction(correction(None, "a", Some(100), 100, READING))
        .unwrap());
    finish(&db, END, true).unwrap();
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    assert!(!db
        .apply_live_ams_inventory_correction(correction(None, "a", Some(92), 100, POST_FINISH))
        .unwrap());
    assert!(db
        .apply_live_ams_inventory_correction(correction(
            None,
            "a",
            Some(92),
            89,
            "2026-12-03T00:33:00Z"
        ))
        .unwrap());
    assert!(db
        .record_recent_completed_live_usage_delta(LiveUsageRecentCompletedDeltaInput {
            printer_id: "p",
            session_key: Some(RUN),
            spool_id: "a",
            used_grams: 3,
            observed_at: Some(POST_FINISH),
            max_age_seconds: 600,
        })
        .unwrap()
        .is_none());
    assert_eq!(session(&db, &id), (Some(7680), "plate".into(), 8));
    assert_eq!(allocation(&db, &id, "a"), (8, 7680));
    assert_eq!(weight(&db, "a"), 89);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn physical_weight_and_ams_credit_roll_back_together() {
    let db = tagged_database();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    db.connection().execute_batch("CREATE TRIGGER test_abort_credit BEFORE UPDATE OF plate_evidence_json ON printer_live_usage_sessions
        BEGIN SELECT RAISE(ABORT,'interrupted'); END;").unwrap();
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(100), 95, READING))
        .is_err());
    assert_eq!(weight(&db, "a"), 100);
    db.connection()
        .execute_batch("DROP TRIGGER test_abort_credit")
        .unwrap();
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(100), 95, READING))
        .unwrap());
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 92);
}

#[test]
fn legacy_open_usage_remains_identifiable_and_new_ams_coverage_is_not_debited_twice() {
    let db = tagged_database();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    measured(&db, 2);
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(98), 95, READING))
        .unwrap());
    finish(&db, END, true).unwrap();
    assert_eq!(
        session(&db, &id),
        (Some(7680), "plate_with_observed_weight".into(), 8)
    );
    assert_eq!(allocation(&db, &id, "a"), (8, 5680));
    assert_eq!(weight(&db, "a"), 92);
    let e = settlement(&db, &id);
    assert_eq!(e["accounting"], "legacy_recorded_weight");
    assert_eq!(e["observed_used_g"], 2);
    assert_eq!(e["covered_by_ams_g"], 3);
    assert_eq!(e["inventory_debited_g"], 3);
    // A later AMS estimate can update inventory without rewriting the historical ledger.
    assert!(db
        .apply_live_ams_inventory_correction(correction(None, "a", Some(92), 91, POST_FINISH))
        .unwrap());
    assert_eq!(weight(&db, "a"), 91);
    assert_eq!(allocation(&db, &id, "a"), (8, 5680));
    assert_eq!(settlement(&db, &id), e);
}

#[test]
fn without_a_slicer_plan_a_confirmed_job_closes_with_unknown_usage_after_an_inventory_change() {
    let db = tagged_database();
    let id = touch(&db);
    db.observe_live_plate_usage(
        "p",
        RUN,
        LivePlateObservation {
            feeder_slot: Some("p_ams_1_slot_1"),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(db
        .apply_live_ams_inventory_correction(correction(Some(&id), "a", Some(100), 80, READING))
        .unwrap());
    finish(&db, END, true).unwrap();
    let result: (i64, Option<i64>, i64, i64) = db
        .connection()
        .query_row(
            "SELECT success,plate_estimated_mg,total_used_g,
            (SELECT COUNT(*) FROM printer_live_usage_session_spools WHERE session_id=?1)
         FROM printer_live_usage_sessions WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(result, (1, None, 0, 0));
    assert_eq!(weight(&db, "a"), 80);
}

#[test]
fn an_unweighed_roll_can_still_receive_the_complete_file_usage_without_an_inventory_debit() {
    let db = tagged_database();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    db.update_spool_weight("a", None, None).unwrap();
    finish(&db, END, true).unwrap();
    assert_eq!(allocation(&db, &id, "a"), (8, 7680));
    assert!(db
        .get_spool_by_id("a")
        .unwrap()
        .unwrap()
        .remaining_g
        .is_none());
    let e = settlement(&db, &id);
    assert_eq!(e["attributed_job_g"], 8);
    assert_eq!(e["inventory_debited_g"], 0);
    assert_eq!(e["unallocated_g"], 0);
}

#[test]
fn a_fresh_inventory_correction_cannot_attach_to_an_old_open_job_or_create_another_one() {
    let db = tagged_database();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(75), 1);
    let next_day = "2026-12-04T00:31:00Z";
    assert!(db
        .apply_live_ams_inventory_correction(correction(None, "a", Some(100), 80, next_day))
        .unwrap());
    let raw: String = db
        .connection()
        .query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE id=?1",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(decode(Some(&raw)).unwrap().ams_net_decrease_g.is_empty());
    assert_eq!(
        db.connection()
            .query_row(
                "SELECT count(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn a_rejected_ams_sample_is_never_retried_on_a_job_change_but_a_new_measurement_can_be_used() {
    let db = tagged_database();
    let idle = correction(None, "a", Some(100), 80, AT);
    assert!(db.claim_live_ams_sample(&idle).unwrap());
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(50), 1);
    let carried = correction(Some(&id), "a", Some(100), 80, AT);
    assert!(!db.claim_live_ams_sample(&carried).unwrap());
    assert_eq!(weight(&db, "a"), 100);
    let fresh = correction(Some(&id), "a", Some(100), 80, READING);
    assert!(db.claim_live_ams_sample(&fresh).unwrap());
    assert!(!db.apply_live_ams_inventory_correction(carried).unwrap());
    assert!(db.apply_live_ams_inventory_correction(fresh).unwrap());
    assert_eq!(weight(&db, "a"), 80);
    assert!(!db
        .claim_live_ams_sample(&correction(Some(&id), "a", Some(80), 80, READING))
        .unwrap());
    finish(&db, END, true).unwrap();
    assert_eq!(allocation(&db, &id, "a"), (8, 7680));
    assert_eq!(weight(&db, "a"), 80);
}

fn confirm_sample(
    db: &FilamentDatabase,
    weight: LiveAmsInventoryCorrection<'_>,
    scan: Option<(&str, &str)>,
    key: Option<&str>,
) -> bool {
    assert!(db.claim_live_ams_sample(&weight).unwrap());
    db.confirm_live_ams_discrepancy(&weight, scan, key, 1000)
        .unwrap()
}

#[test]
fn falling_ams_above_stock_debits_only_new_lows_and_covers_the_plate_once() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(330), Some(330)).unwrap();
    let id = touch(&db);
    observe(&db, &plate(&[6.35]), 1, Some(15), 1);
    for (second, grams, expected) in [
        (5, 340, None),
        (10, 337, Some(327)),
        (15, 337, None),
        (20, 339, None),
        (25, 337, None),
        (30, 333, Some(323)),
        (35, 405, None),
        (40, 340, None),
        (45, 333, None),
    ] {
        let at = format!("2026-12-03T00:30:{second:02}Z");
        let input = correction(Some(&id), "a", Some(weight(&db, "a")), grams, &at);
        // The printer can update this feeder just after switching to another tool.
        assert!(!confirm_sample(
            &db,
            input,
            None,
            (second != 30).then_some(RUN)
        ));
        assert_eq!(db.apply_live_ams_relative_drop(&input).unwrap(), expected);
        assert!(db.apply_live_ams_relative_drop(&input).unwrap().is_none());
        assert!(!db.claim_live_ams_sample(&input).unwrap());
    }
    assert_eq!(balance(&db, "a"), (323, 0));
    finish(&db, END, true).unwrap();
    assert_eq!(balance(&db, "a"), (323, 0));
    assert_eq!(allocation(&db, &id, "a"), (6, 6350));
    assert_eq!(settlement(&db, &id)["inventory_debited_g"], 0);
    assert_eq!(settlement(&db, &id)["covered_by_ams_g"], 6);
}

#[test]
fn relative_ams_drop_requires_a_confirmed_feeder_and_a_continuous_balance() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(330), Some(330)).unwrap();
    let id = touch(&db);
    observe(&db, &plate(&[0.0, 2.0]), 2, Some(20), 1);
    let attempt = |previous, grams, at| {
        let input = correction(Some(&id), "a", Some(previous), grams, at);
        assert!(!confirm_sample(&db, input, None, Some(RUN)));
        assert!(db.apply_live_ams_relative_drop(&input).unwrap().is_none());
    };
    attempt(330, 340, READING);
    attempt(330, 338, "2026-12-03T00:30:24Z");
    observe(&db, &plate(&[0.0, 2.0]), 1, Some(30), 1);
    attempt(330, 337, "2026-12-03T00:30:26Z");
    db.update_spool_weight("a", Some(329), Some(329)).unwrap();
    attempt(329, 333, "2026-12-03T00:30:32Z");
    finish(&db, END, true).unwrap();
    attempt(329, 332, POST_FINISH);
    assert_eq!(balance(&db, "a"), (329, 0));
}

#[test]
fn persistent_ams_discrepancy_spans_an_accounted_plate_and_does_not_charge_the_next_job_twice() {
    let path = std::env::temp_dir().join(format!("fm-ams-proof-{}.db", new_id()));
    let db = database(&path);
    db.update_spool_rfid_tag("a", Some("RFID-A"), None).unwrap();
    db.update_spool_weight("a", Some(800), Some(800)).unwrap();
    let first = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(90), 1);
    assert!(!confirm_sample(
        &db,
        correction(Some(&first), "a", Some(800), 490, READING),
        None,
        Some(RUN)
    ));
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 792);
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    let second = db
        .touch_live_usage_session(LiveUsageSessionInput {
            printer_id: "p",
            session_key: RUN,
            job_name: None,
            print_type: None,
            observed_at: Some(POST_FINISH),
        })
        .unwrap();
    observe(&db, &plate(&[7.68]), 1, None, 2);
    let fresh = correction(Some(&second), "a", Some(792), 490, "2026-12-03T00:32:20Z");
    assert!(confirm_sample(&db, fresh, None, Some(RUN)));
    assert!(db.apply_live_ams_inventory_correction(fresh).unwrap());
    assert_eq!(weight(&db, "a"), 490);
    finish(&db, "2026-12-03T00:33:00Z", true).unwrap();
    assert_eq!(weight(&db, "a"), 482);
    assert_eq!(allocation(&db, &first, "a"), (8, 7680));
    assert_eq!(allocation(&db, &second, "a"), (8, 7680));
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn persistent_ams_discrepancy_accepts_three_spaced_samples_in_both_directions() {
    for (initial, grams) in [(800, 490), (200, 490)] {
        let db = tagged_database();
        db.update_spool_weight("a", Some(initial), Some(initial))
            .unwrap();
        for (at, w, accept) in [
            (AT, grams, false),
            ("2026-12-03T00:30:03Z", grams, false),
            ("2026-12-03T00:35:00Z", grams - 10, false),
            ("2026-12-03T00:40:00Z", grams, true),
        ] {
            let sample = correction(None, "a", Some(initial), w, at);
            assert_eq!(confirm_sample(&db, sample, None, None), accept);
            if accept {
                assert!(db.apply_live_ams_inventory_correction(sample).unwrap())
            }
        }
        assert_eq!(weight(&db, "a"), grams);
        let sessions: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(sessions, 0);
    }
}

#[test]
fn persistent_ams_discrepancy_requires_separate_physical_reads_and_resets_on_manual_weight() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(800), Some(800)).unwrap();
    let cycle = (AT, "2026-12-03T00:30:06Z");
    assert!(!confirm_sample(
        &db,
        correction(None, "a", Some(800), 490, "2026-12-03T00:30:03Z"),
        Some(cycle),
        None
    ));
    assert!(!confirm_sample(
        &db,
        correction(None, "a", Some(800), 490, READING),
        Some(cycle),
        None
    ));
    db.update_spool_weight("a", Some(800), Some(800)).unwrap();
    let independent = (READING, NEXT_READING);
    assert!(!confirm_sample(
        &db,
        correction(None, "a", Some(800), 490, NEXT_READING),
        Some(independent),
        None
    ));
    let later = ("2026-12-03T00:30:45Z", END);
    let fresh = correction(None, "a", Some(800), 480, END);
    assert!(confirm_sample(&db, fresh, Some(later), None));
    assert!(db.apply_live_ams_inventory_correction(fresh).unwrap());
    assert_eq!(weight(&db, "a"), 480);
}

#[test]
fn persistent_ams_discrepancy_only_an_independent_scan_can_reverse_a_small_plate_debit() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(490), Some(490)).unwrap();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(90), 1);
    let baseline = correction(Some(&id), "a", Some(490), 490, READING);
    assert!(!confirm_sample(&db, baseline, None, Some(RUN)));
    assert!(!db.apply_live_ams_inventory_correction(baseline).unwrap());
    finish(&db, END, true).unwrap();
    for at in [
        "2026-12-03T00:35:20Z",
        "2026-12-03T00:40:20Z",
        "2026-12-03T00:45:20Z",
    ] {
        assert!(!confirm_sample(
            &db,
            correction(None, "a", Some(482), 490, at),
            None,
            None
        ));
    }
    assert_eq!(weight(&db, "a"), 482);
    let scan = ("2026-12-03T00:46:00Z", "2026-12-03T00:46:10Z");
    let fresh = correction(None, "a", Some(482), 490, scan.1);
    assert!(confirm_sample(&db, fresh, Some(scan), None));
    assert!(db.apply_live_ams_inventory_correction(fresh).unwrap());
    assert_eq!(weight(&db, "a"), 490);
    assert_eq!(allocation(&db, &id, "a"), (8, 7680));
}

#[test]
fn persistent_ams_discrepancy_resets_on_unstable_expired_or_reassigned_series() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(800), Some(800)).unwrap();
    for (at, g, start) in [
        (AT, 490, None),
        (NEXT_READING, 560, Some(READING)),
        (END, 490, Some(NEXT_READING)),
        ("2026-12-11T00:30:20Z", 490, Some("2026-12-11T00:30:10Z")),
    ] {
        assert!(!confirm_sample(
            &db,
            correction(None, "a", Some(800), g, at),
            start.map(|s| (s, at)),
            None
        ));
    }
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", None, None, None, false)
        .unwrap();
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", Some("a"), None, None, false)
        .unwrap();
    let scan = ("2026-12-11T00:30:40Z", "2026-12-11T00:31:00Z");
    assert!(!confirm_sample(
        &db,
        correction(None, "a", Some(800), 490, scan.1),
        Some(scan),
        None
    ));
    assert_eq!(weight(&db, "a"), 800);
}

#[test]
fn persistent_ams_discrepancy_considers_only_runs_where_this_roll_fed() {
    let db = tagged_database();
    db.update_spool_weight("b", Some(800), Some(800)).unwrap();
    touch(&db);
    observe(&db, &plate(&[7.68]), 1, None, 1);
    assert!(!confirm_sample(
        &db,
        correction(None, "b", Some(800), 490, READING),
        None,
        Some(RUN)
    ));
    finish(&db, END, true).unwrap();
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: "p",
        session_key: RUN,
        job_name: None,
        print_type: None,
        observed_at: Some(POST_FINISH),
    })
    .unwrap();
    observe(&db, &plate(&[7.68]), 1, None, 2);
    assert!(!confirm_sample(
        &db,
        correction(None, "b", Some(800), 490, "2026-12-03T00:32:20Z"),
        None,
        Some(RUN)
    ));
    assert_eq!(weight(&db, "b"), 800);
}

#[test]
fn persistent_ams_discrepancy_survives_status_updates_and_rolled_back_manual_writes() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(800), Some(800)).unwrap();
    let prior = correction(None, "a", Some(800), 490, AT);
    assert!(!confirm_sample(&db, prior, None, None));
    db.update_spool_status("a", "ASSIGNED").unwrap();
    db.connection()
        .execute_batch(
            "CREATE TRIGGER fail_weigh BEFORE UPDATE OF current_weight_g ON filament_spools
        BEGIN SELECT RAISE(ABORT,'simulated manual write failure'); END;",
        )
        .unwrap();
    assert!(db.update_spool_weight("a", Some(510), Some(510)).is_err());
    db.connection()
        .execute_batch("DROP TRIGGER fail_weigh")
        .unwrap();
    let fresh = correction(None, "a", Some(800), 490, NEXT_READING);
    assert!(confirm_sample(
        &db,
        fresh,
        Some((READING, NEXT_READING)),
        None
    ));
    assert!(db.apply_live_ams_inventory_correction(fresh).unwrap());
    assert_eq!(weight(&db, "a"), 490);
}

#[test]
fn persistent_ams_discrepancy_requires_consistent_nominal_capacity_after_small_file_debits() {
    let db = tagged_database();
    db.update_spool_weight("a", Some(490), Some(490)).unwrap();
    let id = touch(&db);
    observe(&db, &plate(&[7.68]), 1, Some(90), 1);
    let initial = correction(Some(&id), "a", Some(490), 490, AT);
    assert!(!confirm_sample(&db, initial, None, Some(RUN)));
    assert!(!db.apply_live_ams_inventory_correction(initial).unwrap());
    finish(&db, END, true).unwrap();
    let fresh = correction(None, "a", Some(482), 490, POST_FINISH);
    assert!(db.claim_live_ams_sample(&fresh).unwrap());
    assert!(!db
        .confirm_live_ams_discrepancy(&fresh, Some((END, POST_FINISH)), None, 500)
        .unwrap());
    assert_eq!(weight(&db, "a"), 482);
}

#[test]
fn neutral_ams_baseline_confirms_a_small_change_in_either_direction_only_after_an_independent_reread(
) {
    let separate = Some((READING, NEXT_READING));
    for (grams, scan, accept) in [
        (490, separate, true),
        (470, separate, true),
        (490, None, false),
        (470, None, false),
        (510, separate, false),
        (450, separate, false),
        (490, Some((AT, NEXT_READING)), false),
    ] {
        let db = tagged_database();
        db.update_spool_weight("a", Some(480), Some(480)).unwrap();
        let initial = correction(None, "a", Some(480), 480, AT);
        assert!(!confirm_sample(&db, initial, None, None));
        assert!(!db.apply_live_ams_inventory_correction(initial).unwrap());
        let next = correction(None, "a", Some(480), grams, NEXT_READING);
        assert_eq!(
            confirm_sample(&db, next, scan, None),
            accept,
            "observed {grams}, scan {scan:?}"
        );
        if accept {
            assert!(db.apply_live_ams_inventory_correction(next).unwrap());
            assert_eq!(weight(&db, "a"), grams);
        } else {
            assert_eq!(weight(&db, "a"), 480);
        }
        let sessions: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(sessions, 0);
    }
}

#[test]
fn contradictory_feeder_only_blocks_the_changed_spools_share_after_reopen() {
    let path = std::env::temp_dir().join(format!("bfm-plate-switch-{}.db", new_id()));
    let db = database(&path);
    let id = touch(&db);
    let plan = plate(&[4.0, 7.39]);
    observe(&db, &plan, 1, Some(20), 1);
    observe(&db, &plan, 2, Some(30), 1);
    let report = |db: &FilamentDatabase, identity| {
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                feeder_slot: Some("p_ams_1_slot_1"),
                feeder_identity: identity,
                ..Default::default()
            },
        )
        .unwrap()
    };
    report(
        &db,
        LiveFeederIdentity::Contradicted {
            spool_id: "a",
            observed_at: END,
            actual_spool_id: None,
        },
    );
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    // Ordinary updates and the reappearance of the original roll cannot erase an actual switch.
    report(&db, LiveFeederIdentity::ConfiguredOnly);
    report(&db, LiveFeederIdentity::Confirmed);
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 100);
    assert_eq!(weight(&db, "b"), 93);
    assert_eq!(session(&db, &id), (Some(11390), "plate".into(), 11));
    assert_eq!(settlement(&db, &id)["unallocated_g"], 4);
    drop(db);
    let _ = std::fs::remove_file(path);
}

#[test]
fn early_configured_charcoal_then_verified_mint_is_one_physical_feeder() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[11.39]);
    let report = |identity| {
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                plate: Some(&plan),
                feeder_slot: Some("p_ams_1_slot_1"),
                feeder_identity: identity,
                ..Default::default()
            },
        )
        .unwrap()
    };
    report(LiveFeederIdentity::ConfiguredOnly);
    report(LiveFeederIdentity::Contradicted {
        spool_id: "a",
        observed_at: AT,
        actual_spool_id: None,
    });
    report(LiveFeederIdentity::ConfiguredOnly);
    // Mint is physically identified and assigned after the delayed file arrives.
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", Some("b"), None, None, false)
        .unwrap();
    report(LiveFeederIdentity::Confirmed);
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 100);
    assert_eq!(weight(&db, "b"), 89);
    assert_eq!(settlement(&db, &id)["unallocated_g"], 0);
}

#[test]
fn a_different_exact_rfid_is_physical_evidence_even_if_the_old_assignment_is_retained() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[11.39]);
    for identity in [
        LiveFeederIdentity::ConfiguredOnly,
        LiveFeederIdentity::Contradicted {
            spool_id: "a",
            observed_at: AT,
            actual_spool_id: Some("b"),
        },
        LiveFeederIdentity::Identified("a"),
    ] {
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                plate: Some(&plan),
                feeder_slot: Some("p_ams_1_slot_1"),
                feeder_identity: identity,
                ..Default::default()
            },
        )
        .unwrap();
    }
    finish(&db, END, true).unwrap();
    assert_eq!(weight(&db, "a"), 100);
    assert_eq!(weight(&db, "b"), 100);
    assert_eq!(settlement(&db, &id)["unallocated_g"], 11);
}

#[path = "database_plate_rfid_tests.rs"]
mod late_rfid;
