use super::*;

fn begin_print(db: &FilamentDatabase, run: i64, plan: &BambuPrintPlate, slots: &[i64]) -> String {
    let at = format!("2026-12-03T01:{run:02}:00Z");
    assert!(db
        .accept_live_plate_execution("p", RUN, run, Some(&at))
        .unwrap());
    let id = touch_at(db, &at);
    for slot in slots {
        observe_at(db, plan, *slot, Some(80), run, &at);
    }
    id
}

fn report_finish(db: &FilamentDatabase, minute: i64, reported_start: i64) -> InventoryResult<()> {
    let at = format!("2026-12-03T01:{minute:02}:45Z");
    let terminal = LivePlateTerminal {
        observation: LivePlateObservation {
            start_time: Some(reported_start),
            ..Default::default()
        },
        ..Default::default()
    };
    db.finish_live_usage_with_plate("p", RUN, Some(&at), true, Some(terminal))
}

#[test]
fn ten_subgram_reprints_deduct_four_grams_once_across_a_restart() {
    let path = std::env::temp_dir().join(format!("bfm-small-plates-{}.db", new_id()));
    let mut db = database(&path);
    let plan = plate(&[0.40]);
    for run in 1..=10 {
        let id = begin_print(&db, run, &plan, &[1]);
        if run == 5 {
            // The previous execution reports FINISH again while its reprint is running.
            report_finish(&db, run, run - 1).unwrap();
            assert!(db.live_usage_session_is_active("p", RUN).unwrap());
            assert_eq!(balance(&db, "a"), (98, -400));
        }
        report_finish(&db, run, run).unwrap();
        if run == 4 {
            assert_eq!(balance(&db, "a"), (98, -400));
            drop(db);
            db = FilamentDatabase::open(&path).unwrap();
        }
        report_finish(&db, run, run).unwrap();
        assert_eq!(session(&db, &id).0, Some(400));
        assert_eq!(allocation(&db, &id, "a").1, 400);
        assert_eq!(settlement(&db, &id)["estimated_mg"], 400);
        if run == 1 {
            let consumed = db.spool_ids_with_recorded_consumption().unwrap();
            assert!(consumed.contains("a"));
            assert!(!consumed.contains("b"));
        }
        let usage = db.get_printer_overview("p").unwrap().unwrap().usage;
        assert_eq!((usage.total_jobs, usage.successful_jobs), (run, run));
    }
    assert_eq!(balance(&db, "a"), (96, 0));
    assert_eq!(balance(&db, "b"), (100, 0));
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn moving_a_roll_keeps_its_fraction_until_an_actual_weighing() {
    use crate::backend::inventory_engine::{
        InventoryEngine, PrinterSlotOperationInput, WeightSource,
    };

    let path = std::env::temp_dir().join(format!("bfm-weighed-plate-{}.db", new_id()));
    let db = database(&path);
    db.update_spool_tare_weight("a", Some(100)).unwrap();
    begin_print(&db, 1, &plate(&[0.40]), &[1]);
    report_finish(&db, 1, 1).unwrap();
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_1", None, None, None, false)
        .unwrap();
    db.assign_spool_to_ams_slot("p", "p_ams_1_slot_3", Some("a"), None, None, false)
        .unwrap();
    assert_eq!(balance(&db, "a"), (100, 400));

    let third_slot = plate(&[0.0, 0.0, 0.40]);
    begin_print(&db, 2, &third_slot, &[3]);
    report_finish(&db, 2, 2).unwrap();
    assert_eq!(balance(&db, "a"), (99, -200));

    // A measured 199 g with 100 g tare confirms the displayed 99 g net.
    let engine = InventoryEngine::new(FilamentDatabase::open(&path).unwrap());
    engine
        .update_spool_weight("a", 199, None, WeightSource::Manual)
        .unwrap();
    assert_eq!(balance(&db, "a"), (99, 0));
    begin_print(&db, 3, &third_slot, &[3]);
    report_finish(&db, 3, 3).unwrap();
    assert_eq!(balance(&db, "a"), (99, 400));
    engine
        .operate_printer_slot(PrinterSlotOperationInput {
            printer_id: "p".into(),
            slot_id: "p_ams_1_slot_3".into(),
            expected_current_spool_id: Some("a".into()),
            target_spool_id: Some("a".into()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: Some(199),
        })
        .unwrap();
    assert_eq!(balance(&db, "a"), (99, 0));
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .total_jobs,
        3
    );
    drop(engine);
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn partial_ams_coverage_leaves_only_the_uncovered_fraction_for_the_next_print() {
    let db = tagged_database();
    let first = begin_print(&db, 1, &plate(&[1.40]), &[1]);
    let reading = correction(Some(&first), "a", Some(100), 99, "2026-12-03T01:01:20Z");
    assert!(db.apply_live_ams_inventory_correction(reading).unwrap());
    report_finish(&db, 1, 1).unwrap();
    assert_eq!(allocation(&db, &first, "a").1, 1400);
    let receipt = settlement(&db, &first);
    assert_eq!(receipt["covered_by_ams_g"], 1);
    assert_eq!(receipt["inventory_debited_g"], 0);
    assert_eq!(balance(&db, "a"), (99, 400));

    let repeated = correction(None, "a", Some(99), 99, "2026-12-03T01:01:50Z");
    assert!(!db.apply_live_ams_inventory_correction(repeated).unwrap());
    assert_eq!(balance(&db, "a"), (99, 400));

    let second = begin_print(&db, 2, &plate(&[0.40]), &[1]);
    report_finish(&db, 2, 2).unwrap();
    report_finish(&db, 2, 2).unwrap();
    assert_eq!(settlement(&db, &second)["inventory_debited_g"], 1);
    assert_eq!(allocation(&db, &second, "a").1, 400);
    assert_eq!(balance(&db, "a"), (98, -200));
    assert_eq!(balance(&db, "b"), (100, 0));
}

#[test]
fn an_equal_printer_slot_weighing_replaces_both_the_fraction_and_an_older_ams_discrepancy() {
    use crate::backend::inventory_engine::{InventoryEngine, PrinterSlotOperationInput};

    for weighed in [false, true] {
        let path = std::env::temp_dir().join(format!("bfm-weighed-rfid-{}.db", new_id()));
        let db = database(&path);
        db.update_spool_rfid_tag("a", Some("RFID-A"), None).unwrap();
        db.update_spool_tare_weight("a", Some(100)).unwrap();
        db.update_spool_weight("a", Some(800), Some(800)).unwrap();
        begin_print(&db, 1, &plate(&[0.40]), &[1]);
        report_finish(&db, 1, 1).unwrap();
        assert_eq!(balance(&db, "a"), (800, 400));

        let old_sample = correction(None, "a", Some(800), 490, "2026-12-03T01:10:20Z");
        assert!(!confirm_sample(&db, old_sample, None, None));
        if weighed {
            let engine = InventoryEngine::new(FilamentDatabase::open(&path).unwrap());
            engine
                .operate_printer_slot(PrinterSlotOperationInput {
                    printer_id: "p".into(),
                    slot_id: "p_ams_1_slot_1".into(),
                    expected_current_spool_id: Some("a".into()),
                    target_spool_id: Some("a".into()),
                    outgoing_measured_total_g: None,
                    incoming_measured_total_g: Some(900),
                })
                .unwrap();
            assert_eq!(balance(&db, "a"), (800, 0));
        }
        let scan = ("2026-12-03T01:10:30Z", "2026-12-03T01:10:40Z");
        let sample = correction(None, "a", Some(800), 490, scan.1);
        assert_eq!(
            confirm_sample(&db, sample, Some(scan), None),
            !weighed,
            "only a series uninterrupted by a scale measurement can confirm the 490 g estimate"
        );
        assert_eq!(
            db.get_printer_overview("p")
                .unwrap()
                .unwrap()
                .usage
                .total_jobs,
            1
        );
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}

#[test]
fn subgram_shares_on_two_feeders_accumulate_independently() {
    let db = database(Path::new(":memory:"));
    let plan = plate(&[0.40, 0.20]);
    for (run, expected_a, expected_b) in [
        (1, (100, 400), (100, 200)),
        (2, (99, -200), (100, 400)),
        (3, (99, 200), (99, -400)),
    ] {
        let id = begin_print(&db, run, &plan, &[1, 2]);
        report_finish(&db, run, run).unwrap();
        assert_eq!(session(&db, &id).0, Some(600));
        assert_eq!(allocation(&db, &id, "a").1, 400);
        assert_eq!(allocation(&db, &id, "b").1, 200);
        assert_eq!(balance(&db, "a"), expected_a);
        assert_eq!(balance(&db, "b"), expected_b);
    }
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .total_jobs,
        3
    );
}

#[test]
fn failed_finish_rolls_back_both_the_whole_gram_and_the_fraction_before_retry() {
    let db = database(Path::new(":memory:"));
    let plan = plate(&[0.40]);
    begin_print(&db, 1, &plan, &[1]);
    report_finish(&db, 1, 1).unwrap();
    let second = begin_print(&db, 2, &plan, &[1]);
    db.connection().execute_batch(
        "CREATE TRIGGER fail_terminal BEFORE UPDATE OF status ON printer_live_usage_sessions
         WHEN NEW.status = 'COMPLETED' BEGIN SELECT RAISE(ABORT, 'simulated terminal failure'); END"
    ).unwrap();
    assert!(report_finish(&db, 2, 2).is_err());
    assert!(db.live_usage_session_is_active("p", RUN).unwrap());
    assert_eq!(balance(&db, "a"), (100, 400));
    db.connection()
        .execute_batch("DROP TRIGGER fail_terminal")
        .unwrap();
    report_finish(&db, 2, 2).unwrap();
    report_finish(&db, 2, 2).unwrap();
    assert_eq!(balance(&db, "a"), (99, -200));
    assert_eq!(allocation(&db, &second, "a").1, 400);
    assert_eq!(settlement(&db, &second)["estimated_mg"], 400);
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .total_jobs,
        2
    );
}
