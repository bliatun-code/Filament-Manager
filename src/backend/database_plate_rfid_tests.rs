use super::*;
use crate::backend::catalog_spool_batches::{CatalogAmsAssignment, CatalogSpoolBatchInput};
use crate::backend::purchase_receipt_metadata::PurchaseReceiptMetadata;
use serde_json::json;

fn tag() -> LiveFeederRfid<'static> {
    LiveFeederRfid {
        tray_uuid: Some("tray-white"),
        tag_uid: Some("uid-white"),
        observed_at: AT,
        ambiguous: false,
    }
}

fn feed(db: &FilamentDatabase, plan: &BambuPrintPlate, slot: i64, tag: Option<LiveFeederRfid<'_>>) {
    db.observe_live_plate_usage(
        "p",
        RUN,
        LivePlateObservation {
            plate: Some(plan),
            feeder_slot: Some(&format!("p_ams_1_slot_{slot}")),
            feeder_at: Some(AT),
            feeder_identity: LiveFeederIdentity::ConfiguredOnly,
            feeder_rfid: tag,
            mapped_slots: plan
                .filaments
                .iter()
                .map(|f| (f.filament_id, format!("p_ams_1_slot_{}", f.filament_id)))
                .collect(),
            progress: Some((50, AT)),
            ..Default::default()
        },
    )
    .unwrap();
}

fn white() -> BambuPrintPlate {
    let mut plan = plate(&[2.51]);
    plan.file_name = "Marvin.3mf".into();
    plan.filaments[0].filament_id = 3;
    plan
}

fn booked(db: &FilamentDatabase, session: &str) -> (i64, i64, i64) {
    db.connection()
        .query_row(
            "SELECT COUNT(*),coalesce(sum(used_g),0),coalesce(sum(plate_added_mg),0)
        FROM printer_live_usage_session_spools WHERE session_id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
}

fn price(db: &FilamentDatabase, id: &str) {
    db.update_spool_purchase_metadata(
        id,
        &PurchaseReceiptMetadata {
            purchase_price: Some(299.),
            purchase_currency: Some("NOK".into()),
            ..Default::default()
        },
    )
    .unwrap();
}

#[test]
fn late_registration_prices_the_original_job_without_changing_ams_weight_or_usage() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    feed(&db, &white(), 3, Some(tag()));
    finish(&db, END, true).unwrap();
    let run = || db.project_run("p", &id).unwrap().unwrap();
    assert_eq!(booked(&db, &id), (0, 0, 0));
    assert_eq!(run().grams, Some(2.51));
    assert!(run().cost.is_none());
    let now: String = db
        .connection()
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })
        .unwrap();
    db.save_bambu_live_integration("p",&serde_json::from_value(json!({"enabled":true,"observed_state":{
        "online":true,"mqtt_connected":true,"trays":[{"tray_index":2,"loaded":true,"tray_uuid":"TRAY-WHITE",
        "observed_rfid_tag":"UID-WHITE","last_identity_seen_at":now,"last_weight_seen_at":now,
        "remaining_percent":83,"remaining_grams":830,"tray_weight_g":1000}]}})).unwrap()).unwrap();
    let request = CatalogSpoolBatchInput {
        batch_id: "new-white".into(),
        ams_assignment: Some(CatalogAmsAssignment {
            printer_id: "p".into(),
            slot_id: "p_ams_1_slot_3".into(),
            rfid_tag: "UID-WHITE".into(),
            observed_at: now,
        }),
        master_ids: vec!["master".into()],
        initial_weight_g: 1000,
        ownership_type: "OWNED".into(),
        owner_name: None,
        owner_contact: None,
        ownership_note: None,
        location: None,
    };
    let receipt = db.create_catalog_spool_batch(request.clone()).unwrap();
    let spool = &receipt.spool_ids[0];
    assert_eq!(booked(&db, &id), (1, 3, 2510));
    assert!(run().cost.is_none());
    price(&db, spool);
    assert_eq!(db.create_catalog_spool_batch(request).unwrap(), receipt);
    db.update_spool_rfid_tag(spool, Some("tray-white"), Some(END))
        .unwrap();
    assert_eq!(balance(&db, spool), (830, 0));
    assert_eq!(booked(&db, &id), (1, 3, 2510));
    assert_eq!(session(&db, &id), (Some(2510), "plate".into(), 3));
    assert_eq!(run().grams, Some(2.51));
    assert!((run().cost.unwrap()["NOK"] - 0.75049).abs() < 1e-9);
    assert_eq!(db.connection().query_row("SELECT count(*) FROM printer_live_events WHERE
        event_type='LIVE_PLATE_RFID_LINKED' AND json_extract(payload_json,'$.inventory_debited_g')=0",
        [],|r|r.get::<_,i64>(0)).unwrap(),1);
}

#[test]
fn late_rfid_requires_positive_unique_fresh_consistent_physical_evidence() {
    for reason in [
        "old job",
        "zero",
        "stale",
        "future",
        "ambiguous",
        "swap",
        "duplicate",
        "other slot",
        "wrong tag",
        "wrong mapping",
    ] {
        let db = database(Path::new(":memory:"));
        let id = touch(&db);
        let mut observed = tag();
        let mut plan = white();
        match reason {
            "zero" => {
                observed.tray_uuid = Some("0");
                observed.tag_uid = Some("0000");
            }
            "stale" => observed.observed_at = "2026-12-03T00:29:59Z",
            "future" => observed.observed_at = END,
            "ambiguous" => observed.ambiguous = true,
            "duplicate" => db
                .update_spool_rfid_tag("b", Some("uid-white"), None)
                .unwrap(),
            "wrong mapping" => plan.filaments[0].filament_id = 4,
            "other slot" => plan = plate(&[0., 0., 1., 1.]),
            _ => (),
        }
        feed(&db, &plan, 3, (reason != "old job").then_some(observed));
        if reason == "swap" {
            feed(
                &db,
                &plan,
                3,
                Some(LiveFeederRfid {
                    tag_uid: Some("other"),
                    ..tag()
                }),
            );
        }
        if reason == "other slot" {
            feed(&db, &plan, 4, Some(observed));
        }
        finish(&db, END, true).unwrap();
        let rfid = if reason == "wrong tag" {
            "some-other-tag"
        } else {
            "tray-white"
        };
        db.update_spool_rfid_tag("a", Some(rfid), None).unwrap();
        assert_eq!(booked(&db, &id), (0, 0, 0), "{reason}");
        assert_eq!(balance(&db, "a"), (100, 0));
    }
}

#[test]
fn existing_roll_receives_only_its_unallocated_fraction_and_preserves_rounding() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    let plan = plate(&[0.62, 0., 2.51]);
    observe(&db, &plan, 1, None, 1);
    feed(&db, &plan, 3, Some(tag()));
    finish(&db, END, true).unwrap();
    assert_eq!(booked(&db, &id), (1, 1, 620));
    let original = balance(&db, "a");
    db.connection()
        .execute(
            "UPDATE filament_spools SET plate_rounding_remainder_mg=235 WHERE id='b'",
            [],
        )
        .unwrap();
    db.update_spool_rfid_tag("b", Some("  TRAY-white  "), None)
        .unwrap();
    assert_eq!(booked(&db, &id), (2, 3, 3130));
    assert_eq!(balance(&db, "a"), original);
    assert_eq!(balance(&db, "b"), (100, 235));
    assert_eq!(db.project_run("p", &id).unwrap().unwrap().grams, Some(3.13));
}

#[test]
fn an_audit_failure_rolls_back_rfid_and_link_together() {
    let db = database(Path::new(":memory:"));
    let id = touch(&db);
    feed(&db, &white(), 3, Some(tag()));
    finish(&db, END, false).unwrap();
    db.connection()
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON printer_live_events
      WHEN NEW.event_type='LIVE_PLATE_RFID_LINKED' BEGIN SELECT RAISE(ABORT,'test'); END;",
        )
        .unwrap();
    assert!(db
        .update_spool_rfid_tag("a", Some("uid-white"), None)
        .is_err());
    assert!(db.get_spool_by_id("a").unwrap().unwrap().rfid_tag.is_none());
    assert_eq!(booked(&db, &id), (0, 0, 0));
    db.connection()
        .execute_batch("DROP TRIGGER refuse")
        .unwrap();
    db.update_spool_rfid_tag("a", Some("uid-white"), None)
        .unwrap();
    assert_eq!(booked(&db, &id), (1, 1, 1255));
    assert_eq!(balance(&db, "a"), (100, 0));
}

#[test]
fn repeated_file_after_restart_links_only_matching_runs_and_preserves_period_mass() {
    use crate::backend::statistics::{StatisticsEngine, StatisticsPeriod};
    let path = std::env::temp_dir().join(format!("fm-late-rfid-{}.db", new_id()));
    let db = database(&path);
    let mut ids = vec![];
    for (i, uid) in ["white", "green", "white"].into_iter().enumerate() {
        let at = format!("2026-12-03T0{i}:01:00Z");
        let end = format!("2026-12-03T0{i}:11:00Z");
        let id = db
            .touch_live_usage_session(LiveUsageSessionInput {
                printer_id: "p",
                session_key: RUN,
                job_name: Some("Test"),
                print_type: None,
                observed_at: Some(&at),
            })
            .unwrap();
        db.observe_live_plate_usage(
            "p",
            RUN,
            LivePlateObservation {
                session_id: Some(&id),
                plate: Some(&white()),
                feeder_slot: Some("p_ams_1_slot_3"),
                feeder_at: Some(&at),
                feeder_identity: LiveFeederIdentity::ConfiguredOnly,
                feeder_rfid: Some(LiveFeederRfid {
                    observed_at: &at,
                    tag_uid: Some(uid),
                    tray_uuid: None,
                    ambiguous: false,
                }),
                ..Default::default()
            },
        )
        .unwrap();
        finish(&db, &end, true).unwrap();
        ids.push(id);
    }
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    let report = || {
        StatisticsEngine::open(&path)
            .unwrap()
            .period_report(&StatisticsPeriod {
                start_at_utc: "2026-12-03T00:00:00Z".into(),
                end_at_utc: "2026-12-04T00:00:00Z".into(),
            })
            .unwrap()
    };
    assert_eq!(report().total_used_g, 8);
    db.connection()
        .execute(
            "UPDATE filament_spools SET initial_weight_g=1000 WHERE id='a'",
            [],
        )
        .unwrap();
    price(&db, "a");
    db.update_spool_rfid_tag("a", Some("WHITE"), None).unwrap();
    assert_eq!(booked(&db, &ids[0]), (1, 3, 2510));
    assert_eq!(booked(&db, &ids[1]), (0, 0, 0));
    assert_eq!(booked(&db, &ids[2]), (1, 3, 2510));
    let result = report();
    assert_eq!(
        (result.total_jobs, result.total_used_g, result.owned_used_g),
        (3, 8, 5)
    );
    let costs = result.value_cost.unwrap().material_cost;
    assert_eq!(costs.coverage.valued_rows, 2);
    assert!((costs.totals[0].amount - 1.50098).abs() < 1e-8);
    assert_eq!(balance(&db, "a"), (100, 0));
    drop(db);
    std::fs::remove_file(path).unwrap();
}

#[path = "database_legacy_rfid_tests.rs"]
mod legacy;
#[path = "database_plate_rfid_window_tests.rs"]
mod window;
