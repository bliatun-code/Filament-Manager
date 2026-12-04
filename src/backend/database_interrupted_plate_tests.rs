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
