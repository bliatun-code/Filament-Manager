use super::*;

fn allocated_mg(db: &FilamentDatabase, id: &str) -> Vec<(String, i64)> {
    db.connection()
        .prepare(
            "SELECT spool_id, plate_added_mg FROM printer_live_usage_session_spools
             WHERE session_id = ?1 ORDER BY spool_id",
        )
        .unwrap()
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn abort_after_both_colors_scales_the_two_planned_weights_once() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[22.48, 27.63]);
    for slot in [1, 2, 1, 2] {
        observe(&db, &plan, slot, Some(50), 1);
    }
    finish(&db, END, false).unwrap();
    finish(&db, END, false).unwrap();

    assert_eq!(
        session(&db, &id),
        (Some(25_055), "plate_progress".into(), 25)
    );
    assert_eq!(
        allocated_mg(&db, &id),
        [("a".into(), 11_240), ("b".into(), 13_815)]
    );
    assert_eq!(balance(&db, "a"), (89, 240));
    assert_eq!(balance(&db, "b"), (86, -185));
    assert_eq!(settlement(&db, &id)["unallocated_mg"], 0);
    assert_eq!(
        db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .usage
            .failed_jobs,
        1
    );
}

#[test]
fn late_join_with_one_observed_color_keeps_the_estimate_unallocated() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    observe(&db, &plate(&[5.34, 3.49]), 1, Some(55), 1);
    finish(&db, END, false).unwrap();

    assert_eq!(session(&db, &id).0, Some(4_857));
    assert!(allocated_mg(&db, &id).is_empty());
    assert_eq!(balance(&db, "a"), (100, 0));
    assert_eq!(balance(&db, "b"), (100, 0));
}

#[test]
fn the_only_feeding_roll_cannot_exceed_its_full_plate_share() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    observe(&db, &plate(&[5.34, 3.49]), 1, Some(80), 1);
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(END),
        false,
        Some(LivePlateTerminal {
            observation: LivePlateObservation {
                observed_from_start: true,
                ..Default::default()
            },
            ..Default::default()
        }),
    )
    .unwrap();

    let (job_mg, _, _) = session(&db, &id);
    assert_eq!(job_mg, Some(7_064));
    assert_eq!(allocated_mg(&db, &id), [("a".into(), 5_340)]);
    assert_eq!(balance(&db, "a"), (95, 340));
    assert_eq!(balance(&db, "b"), (100, 0));
    let receipt = settlement(&db, &id);
    assert_eq!(receipt["unallocated_mg"], 1_724);
    assert_eq!(receipt["unallocated_g"], 2);
}

#[test]
fn two_observed_colors_of_three_do_not_consume_the_missing_colors_share() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[4.0, 6.0, 10.0]);
    for slot in [1, 2] {
        observe(&db, &plan, slot, Some(50), 1);
    }
    finish(&db, END, false).unwrap();

    assert_eq!(session(&db, &id).0, Some(10_000));
    assert!(allocated_mg(&db, &id).is_empty());
}

#[test]
fn interrupted_two_color_print_requires_distinct_mapped_slots_for_both_colors() {
    for second_mapping in [None, Some("p_ams_1_slot_1")] {
        let db = database(Path::new(":memory:"));
        let id = touch(&db);
        let plan = plate(&[4.0, 6.0]);
        let mut mapping = BTreeMap::from([(1, "p_ams_1_slot_1".into())]);
        if let Some(slot) = second_mapping {
            mapping.insert(2, slot.into());
        }
        for slot in ["p_ams_1_slot_1", "p_ams_1_slot_2"] {
            db.observe_live_plate_usage(
                "p",
                RUN,
                LivePlateObservation {
                    plate: Some(&plan),
                    mapped_slots: mapping.clone(),
                    feeder_slot: Some(slot),
                    feeder_identity: LiveFeederIdentity::Confirmed,
                    progress: Some((50, AT)),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        finish(&db, END, false).unwrap();
        assert_eq!(session(&db, &id).0, Some(5_000));
        assert!(allocated_mg(&db, &id).is_empty());
    }
}

#[test]
fn abort_after_both_slots_fed_charges_only_the_confirmed_spools_share() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[22.48, 27.63]);
    observe(&db, &plan, 1, Some(50), 1);
    db.observe_live_plate_usage(
        "p",
        RUN,
        LivePlateObservation {
            feeder_slot: Some("p_ams_1_slot_2"),
            feeder_identity: LiveFeederIdentity::ConfiguredOnly,
            ..Default::default()
        },
    )
    .unwrap();
    finish(&db, END, false).unwrap();

    assert_eq!(session(&db, &id).0, Some(25_055));
    assert_eq!(allocated_mg(&db, &id), [("a".into(), 11_240)]);
    assert_eq!(balance(&db, "a"), (89, 240));
    assert_eq!(balance(&db, "b"), (100, 0));
    assert_eq!(settlement(&db, &id)["unallocated_mg"], 13_815);
}

fn single_slot(plan: &BambuPrintPlate) -> LivePlateObservation<'_> {
    LivePlateObservation {
        plate: Some(plan),
        observed_from_start: true,
        mapped_slots: (1..=3).map(|id| (id, "p_ams_1_slot_1".into())).collect(),
        feeder_slot: Some("p_ams_1_slot_1"),
        feeder_at: Some(AT),
        feeder_identity: LiveFeederIdentity::Confirmed,
        progress: Some((10, AT)),
        ..Default::default()
    }
}

fn interrupt(db: &FilamentDatabase, observed_from_start: bool) {
    db.finish_live_usage_with_plate(
        "p",
        RUN,
        Some(END),
        false,
        Some(LivePlateTerminal {
            observation: LivePlateObservation {
                observed_from_start,
                ..Default::default()
            },
            progress: Some((10, END)),
            ..Default::default()
        }),
    )
    .unwrap();
}

#[test]
fn three_colors_printed_on_one_roll_keep_the_estimate_and_respect_the_ams_reading() {
    for (ams_drop, debit, expected) in [(7, 0, (302, 0)), (0, 9, (300, 258))] {
        let db = tagged_database();
        db.connection()
            .execute(
                "UPDATE filament_spools SET initial_weight_g=1000, current_weight_g=309,
                 remaining_g=309, purchase_price=349, purchase_currency='NOK' WHERE id='a'",
                [],
            )
            .unwrap();
        let id = touch(&db);
        let plan = plate(&[60.10, 23.59, 8.89]);
        db.observe_live_plate_usage("p", RUN, single_slot(&plan))
            .unwrap();
        if ams_drop > 0 {
            let sample = correction(Some(&id), "a", Some(309), 309 - ams_drop, READING);
            assert!(db.apply_live_ams_inventory_correction(sample).unwrap());
            assert_eq!(balance(&db, "a"), (302, 0));
        }

        for _ in 0..2 {
            interrupt(&db, true);
            assert_eq!(session(&db, &id), (Some(9258), "plate_progress".into(), 9));
            assert_eq!(allocated_mg(&db, &id), [("a".into(), 9258)]);
            assert_eq!(allocation(&db, &id, "a"), (9, 9258));
            assert_eq!(balance(&db, "a"), expected);
            assert_eq!(balance(&db, "b"), (100, 0));
        }
        let receipt = settlement(&db, &id);
        assert_eq!(receipt["covered_by_ams_g"], ams_drop);
        assert_eq!(receipt["inventory_debited_g"], debit);
        assert_eq!(receipt["unallocated_mg"], 0);
        let run = db.project_run("p", &id).unwrap().unwrap();
        assert!(!run.success);
        assert_eq!(run.grams, Some(9.258));
        assert!((run.cost.unwrap()["NOK"] - 3.231042).abs() < 1e-9);
    }
}

#[test]
fn collapsed_color_mapping_requires_one_unambiguous_roll_and_complete_feed_history() {
    for reason in [
        "late join",
        "partial map",
        "no feed",
        "configured only",
        "ambiguous tag",
        "other slot",
        "refill",
        "contradiction",
    ] {
        let db = tagged_database();
        let id = touch(&db);
        let plan = plate(&[60.10, 23.59, 8.89]);
        let mut input = single_slot(&plan);
        match reason {
            "late join" => input.observed_from_start = false,
            "partial map" => {
                input.mapped_slots.remove(&3);
            }
            "no feed" => input.feeder_slot = None,
            "configured only" => input.feeder_identity = LiveFeederIdentity::ConfiguredOnly,
            "ambiguous tag" => {
                input.feeder_rfid = Some(LiveFeederRfid {
                    tray_uuid: Some("RFID-A"),
                    tag_uid: None,
                    observed_at: AT,
                    ambiguous: true,
                })
            }
            _ => (),
        }
        db.observe_live_plate_usage("p", RUN, input).unwrap();
        if matches!(reason, "other slot" | "refill" | "contradiction") {
            let mut next = single_slot(&plan);
            match reason {
                "other slot" => next.feeder_slot = Some("p_ams_1_slot_2"),
                "refill" => next.feeder_identity = LiveFeederIdentity::Identified("b"),
                _ => {
                    next.feeder_identity = LiveFeederIdentity::Contradicted {
                        spool_id: "a",
                        observed_at: READING,
                        actual_spool_id: None,
                    }
                }
            }
            db.observe_live_plate_usage("p", RUN, next).unwrap();
        }

        interrupt(&db, reason != "late join");
        assert_eq!(settlement(&db, &id)["unallocated_mg"], 9258, "{reason}");
        assert!(allocated_mg(&db, &id).is_empty(), "{reason}");
        assert_eq!(balance(&db, "a"), (100, 0));
        assert_eq!(balance(&db, "b"), (100, 0));
    }
}

#[test]
fn abort_caps_the_roll_at_the_combined_share_and_keeps_an_unfed_slot_unused() {
    let db = tagged_database();
    let id = touch(&db);
    let plate = plate(&[2.0, 1.0, 47.0]);
    let mut sample = single_slot(&plate);
    sample.mapped_slots.insert(3, "p_ams_1_slot_2".into());
    db.observe_live_plate_usage("p", RUN, sample).unwrap();
    interrupt(&db, true);
    assert_eq!(allocated_mg(&db, &id), [("a".into(), 3000)]);
    assert_eq!(settlement(&db, &id)["unallocated_mg"], 2000);
    assert_eq!(balance(&db, "a"), (97, 0));
    assert_eq!(balance(&db, "b"), (100, 0));
}

#[test]
fn a_new_incomplete_map_cannot_fall_back_to_a_previous_shared_slot() {
    for (unresolved, late_archive) in [(false, false), (true, false), (false, true), (true, true)] {
        let db = tagged_database();
        let id = touch(&db);
        let plan = plate(&[60.10, 23.59, 8.89]);
        let sample = || LivePlateObservation {
            plate: (!late_archive).then_some(&plan),
            ..single_slot(&plan)
        };
        db.observe_live_plate_usage("p", RUN, sample()).unwrap();
        let mut next = sample();
        next.mapping_reported = true;
        next.mapped_slots.remove(&3);
        if unresolved {
            next.mapped_slots.clear();
        }
        db.observe_live_plate_usage("p", RUN, next).unwrap();
        if late_archive {
            db.observe_live_plate_usage(
                "p",
                RUN,
                LivePlateObservation {
                    plate: Some(&plan),
                    observed_from_start: true,
                    ..Default::default()
                },
            )
            .unwrap();
        }
        interrupt(&db, true);
        assert_eq!(session(&db, &id).0, Some(9258));
        assert!(allocated_mg(&db, &id).is_empty());
        assert_eq!(balance(&db, "a"), (100, 0));
    }
}

#[test]
fn only_the_exact_local_failed_archive_can_identify_an_interrupted_attempt() {
    let db = tagged_database();
    db.set_project_capture(true).unwrap();
    let id = touch(&db);
    let mut plan = plate(&[60.10, 23.59, 8.89]);
    plan.content_sha256 = "a".repeat(64);
    db.archive_project_plate("p", &plan, None).unwrap();
    db.observe_live_plate_usage("p", RUN, single_slot(&plan))
        .unwrap();
    db.connection().execute("UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(
        plate_evidence_json,'$.execution',json_object('plate',1,'file','plate_1.gcode')) WHERE id=?1",[&id]).unwrap();
    interrupt(&db, true);
    let read = || db.recent_local_project_runs("p").unwrap().remove(0);
    let run = read();
    assert_eq!(run.failed_plate_digest.as_ref(), Some(&plan.content_sha256));
    assert!(!run.success && run.plate_digest.is_none());
    assert!(db
        .project_run("p", &id)
        .unwrap()
        .unwrap()
        .failed_plate_digest
        .is_none());
    assert!(db
        .recent_project_runs("p")
        .unwrap()
        .remove(0)
        .failed_plate_digest
        .is_none());
    for sql in [
        "UPDATE printer_live_usage_sessions SET source='manual'",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_remove(plate_evidence_json,'$.feeder_history_from_start')",
        "UPDATE printer_live_usage_sessions SET plate_evidence_json=json_set(plate_evidence_json,'$.history_only',json('true'))",
        "UPDATE printer_live_usage_session_spools SET plate_added_mg=9000",
        "UPDATE printer_live_usage_session_spools SET spool_id='b'",
        "UPDATE project_plate_archive SET metadata=json_set(metadata,'$.weight_g',88.28)",
        "DELETE FROM project_plate_archive",
    ] {
        db.connection().execute_batch(&format!("SAVEPOINT check_weak; {sql};")).unwrap();
        assert!(read().failed_plate_digest.is_none(),"{sql}");
        db.connection().execute_batch("ROLLBACK TO check_weak; RELEASE check_weak").unwrap();
    }
}
