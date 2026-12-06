use super::make_inventory_spool;
use crate::backend::database_printer_models::{BambuLiveFileFilament, BambuLiveObservedStateRow};
use crate::backend::filament_database::{FilamentDatabase, ManualMasterInput};
use crate::backend::inventory_engine::{InventoryEngine, PrinterSlotOperationInput};
use crate::bambu_live::PrinterObserver;
use crate::bambu_live_authority::capture_bambu_live_poll_batch;
use crate::bambu_live_observation::now_iso_string;
use crate::bambu_live_observation::{default_offline_state, merge_poll_payload};
use crate::bambu_live_sync::enrich_with_match_status;
use crate::credential_store::CredentialStore;
use serde_json::json;

const SLOT: &str = "p_ams_1_slot_4";

// Report shape and palette from the P1S Benchy, using synthetic job and roll identities.
fn mint_ams_report() -> serde_json::Value {
    json!({
        "tray_now":"3","tray_exist_bits":"f","tray_reading_bits":"0",
        "ams":[{"id":"0","tray":[{"id":"3","tray_uuid":"00000000000000000000000000000000",
        "tag_uid":"0000000000000000","tray_info_idx":"P0000a01","tray_type":"PLA","tray_color":"0EE2A0FF",
        "tray_sub_brands":"","tray_id_name":"","remain":-1,"tray_weight":"0"}]}]
    })
}

struct Fixture {
    _temp: tempfile::TempDir,
    db: FilamentDatabase,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let db = FilamentDatabase::open(temp.path().join("library.db")).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "Bambu Lab P1S", "Test printer", 1, 4)
            .unwrap();
        Self { _temp: temp, db }
    }

    fn spool(&self, id: &str, color: &str, hex: &str, remaining: Option<i64>) {
        let mut spool = make_inventory_spool(id, None).spool;
        spool.master_id = self
            .db
            .upsert_manual_master(ManualMasterInput {
                material: "PLA",
                filament_name: "PLA-Matte",
                color_name: color,
                hex_color: Some(hex),
                product_url: None,
                vendor: Some("eSUN"),
                default_weight: Some(1000),
            })
            .unwrap();
        spool.remaining_g = remaining;
        spool.current_weight_g = remaining;
        self.db.insert_spool(&spool).unwrap();
    }

    fn assigned(&self) -> Option<String> {
        self.db
            .get_printer_overview("p")
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.slot_id == SLOT)
            .unwrap()
            .spool_id
    }

    fn observer(&self) -> PrinterObserver {
        let path = self
            ._temp
            .path()
            .join("library.db")
            .to_string_lossy()
            .into_owned();
        if self.db.list_bambu_live_integrations().unwrap().is_empty() {
            let config = serde_json::from_value(
                json!({"enabled":true,"host":"test.invalid","printer_serial":"TEST"}),
            )
            .unwrap();
            self.db.save_bambu_live_integration("p", &config).unwrap();
        }
        let (authority, credentials, mut entries) =
            capture_bambu_live_poll_batch(&path, &CredentialStore::in_memory())
                .unwrap()
                .unwrap();
        PrinterObserver {
            db_path: path,
            authority,
            credentials,
            entry: entries.pop().unwrap(),
        }
    }

    fn observe(&self, file_profile: bool) -> BambuLiveObservedStateRow {
        let mut state = default_offline_state();
        state.last_seen_at = Some(now_iso_string());
        state.online = true;
        state.mqtt_connected = true;
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print": {"ams": mint_ams_report()}}),
            None
        ));
        let tray = &mut state.trays[0];
        assert!(tray.last_identity_seen_at.is_none());
        if file_profile {
            tray.file_filament = Some(BambuLiveFileFilament {
                profile: Some("eSUN PLA Matte @Bambu Lab P1S 0.4 nozzle".into()),
                vendor: Some("eSUN".into()),
                material: Some("PLA".into()),
                color_hex: Some("#0EE2A0".into()),
            });
        }
        enrich_with_match_status(&self.db, "p", state).unwrap()
    }
}

#[test]
fn delayed_plate_identifies_mint_and_a_replayed_halfway_stop_charges_six_grams_once() {
    benchy_with_delayed_plate(false);
}

#[test]
fn active_benchy_replaces_an_older_charcoal_assignment_and_charges_only_mint() {
    benchy_with_delayed_plate(true);
}

#[test]
fn sd_benchy_halfway_failure_and_trailing_zero_do_not_open_or_charge_another_run() {
    use crate::bambu_live::plate_lookup::bind_file_filaments;
    use crate::bambu_live_observation::{annotate_capture_poll_metadata, merge_idle_observation};
    use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

    const FILE: &str = "Original_3DBenchy_3Dprintconcept.3mf";
    const A2: &str = "p_ams_1_slot_2";
    let f = Fixture::new();
    f.spool("khaki", "Light Khaki", "#C6C0A8", Some(409));
    f.db.assign_spool_to_ams_slot("p", A2, Some("khaki"), None, None, false)
        .unwrap();
    let mut observer = f.observer();
    let (_sender, stop) = tokio::sync::watch::channel(false);
    let now = OffsetDateTime::now_utc();
    let report = |observer: &mut PrinterObserver, ago, print, first: bool, plate: bool| {
        let at = (now - Duration::seconds(ago)).format(&Rfc3339).unwrap();
        let previous = observer
            .entry
            .config
            .observed_state
            .as_ref()
            .filter(|_| !first);
        let mut state = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some(at.clone()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print":print}),
            previous
        ));
        let mut state = merge_idle_observation(previous, state);
        annotate_capture_poll_metadata(&mut state, 1, Some(&at), Some(&at), 0);
        let capture = &mut state.raw_payload_json.as_mut().unwrap()["_bfm_capture"];
        capture["first_subscription_snapshot"] = json!(first);
        capture["job_report_at"] = json!(at);
        if plate {
            state.job_details.as_mut().unwrap().print_plate = Some(serde_json::from_value(json!({
                "file_name":FILE,"content_sha256":"khaki-benchy-slice","plate_index":1,"weight_g":11.39,
                "objects":[],"filaments":[{"filament_id":2,"material":"PLA","profile_id":"P0000a01",
                "profile_name":"eSUN PLA Matte @Bambu Lab P1S 0.4 nozzle","vendor":"eSUN","color":"#B6B094","used_g":11.39}]
            })).unwrap());
        }
        bind_file_filaments(&mut state, previous);
        observer.entry.config.observed_state =
            Some(observer.save_report(state, &stop).unwrap().unwrap());
    };
    let start = json!({"command":"push_status","gcode_state":"RUNNING","subtask_id":"0",
        "gcode_file":FILE,"print_type":"local","mc_percent":0,"mc_remaining_time":41,
        "layer_num":0,"total_layer_num":240,"ams":{"tray_now":"1","tray_exist_bits":"f",
        "ams":[{"id":"0","tray":[{"id":"1","tray_type":"PLA","tray_info_idx":"P0000a01",
        "tray_color":"B6B094FF","tray_uuid":"","tag_uid":"","remain":-1}]}]}});
    report(&mut observer, 180, start.clone(), true, true);
    report(
        &mut observer,
        40,
        json!({"mc_percent":50,"mc_remaining_time":20,"layer_num":77,
        "nozzle_temper":215,"ams":{"tray_now":"1"}}),
        false,
        false,
    );
    report(
        &mut observer,
        30,
        json!({"command":"push_status","gcode_state":"FAILED"}),
        false,
        false,
    );

    let ledger = || {
        f.db.connection().query_row(
        "SELECT (SELECT count(*) FROM printer_live_usage_sessions),
                (SELECT count(*) FROM printer_live_usage_sessions WHERE finished_at IS NULL),
                (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PRINT_STARTED'),
                (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'),
                (SELECT count(*) FROM printer_live_usage_session_spools)",
        [], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?))
    ).unwrap()
    };
    let settled = || {
        let row: (String,String,i64,i64,i64,i64) = f.db.connection().query_row(
            "SELECT j.id,j.plate_usage_source,j.plate_estimated_mg,j.total_used_g,s.plate_added_mg,s.used_g
             FROM printer_live_usage_sessions j JOIN printer_live_usage_session_spools s ON s.session_id=j.id
             WHERE j.status='FAILED' AND j.success=0 AND s.spool_id='khaki'",
            [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))
        ).unwrap();
        assert_eq!(
            (row.1.as_str(), row.2, row.3, row.4, row.5),
            ("plate_progress", 5695, 6, 5695, 6)
        );
        assert_eq!(
            f.db.get_spool_by_id("khaki").unwrap().unwrap().remaining_g,
            Some(403)
        );
        row.0
    };
    let first_id = settled();
    assert_eq!(ledger(), (1, 0, 1, 1, 1));
    let reset = json!({"command":"push_status","mc_percent":0});
    report(&mut observer, 28, reset.clone(), false, false);
    assert_eq!(ledger(), (1, 0, 1, 1, 1), "anonymous reset after FAILED");
    let mut reopened = f.observer();
    report(&mut reopened, 20, reset.clone(), true, false);
    report(&mut reopened, 15, reset, false, false);
    assert_eq!(
        ledger(),
        (1, 0, 1, 1, 1),
        "repeated reset on a fresh subscription"
    );
    report(&mut reopened, 4, start, false, false);
    assert_eq!(
        ledger(),
        (2, 1, 2, 1, 1),
        "a witnessed restart of the same file is a new run"
    );
    assert_eq!(settled(), first_id);
}

fn benchy_with_delayed_plate(stale_charcoal: bool) {
    use crate::bambu_live::plate_lookup::bind_file_filaments;

    let f = Fixture::new();
    f.spool("mint", "Mint Green", "#69C296", Some(626));
    f.spool("khaki", "Light Khaki", "#C6C0A8", Some(420));
    f.spool("peach", "Peach Pink", "#EEB9B3", Some(645));
    if stale_charcoal {
        f.spool("charcoal", "Matte Charcoal", "#000000", Some(490));
        f.db.connection()
            .execute(
                "UPDATE filament_spools SET rfid_tag='charcoal-tag' WHERE id='charcoal'",
                [],
            )
            .unwrap();
        f.db.assign_spool_to_ams_slot("p", SLOT, Some("charcoal"), None, None, false)
            .unwrap();
        f.db.connection()
            .execute(
                "UPDATE ams_slots SET last_seen_at=datetime('now','-1 day') WHERE id=?1",
                [SLOT],
            )
            .unwrap();
    }
    let mut observer = f.observer();
    let path = observer.db_path.clone();
    let (_sender, stop) = tokio::sync::watch::channel(false);
    let save = |observer: &mut PrinterObserver, state| {
        observer.entry.config.observed_state = observer.save_report(state, &stop).unwrap();
        assert!(observer.entry.config.observed_state.is_some());
    };
    let packet = |print, previous: Option<&BambuLiveObservedStateRow>| {
        let mut state = BambuLiveObservedStateRow {
            online: true,
            mqtt_connected: true,
            last_seen_at: Some(now_iso_string()),
            ..default_offline_state()
        };
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print":print}),
            previous
        ));
        state
    };
    let first = packet(
        json!({"subtask_id":"9100","gcode_state":"RUNNING","mc_percent":50,
        "gcode_file":"boat.3mf","nozzle_temper":215,"ams":mint_ams_report()}),
        None,
    );
    assert!(first.trays[0].file_filament.is_none());
    save(&mut observer, first);
    assert_eq!(
        f.assigned().as_deref(),
        stale_charcoal.then_some("charcoal")
    );
    if stale_charcoal {
        let evidence: String = f.db.connection().query_row(
            "SELECT plate_evidence_json FROM printer_live_usage_sessions WHERE finished_at IS NULL", [], |r|r.get(0)).unwrap();
        assert!(
            !evidence.contains("charcoal"),
            "Unconfirmed A4 must wait for the profile"
        );
    }

    let previous = observer.entry.config.observed_state.as_ref();
    let mut file_ready = previous.unwrap().clone();
    assert!(file_ready
        .job_details
        .as_ref()
        .unwrap()
        .tray_mapping
        .is_none());
    file_ready.job_details.as_mut().unwrap().print_plate = Some(serde_json::from_value(json!({
        "file_name":"boat.3mf","content_sha256":"synthetic-archive","plate_index":1,"weight_g":11.39,
        "objects":[],"filaments":[{"filament_id":1,"material":"PLA","profile_id":"P0000a01",
        "profile_name":"eSUN PLA Matte @Bambu Lab P1S 0.4 nozzle","vendor":"eSUN","color":"#0EE2A0","used_g":11.39}]
    })).unwrap());
    bind_file_filaments(&mut file_ready, previous);
    assert_eq!(
        file_ready.trays[0]
            .file_filament
            .as_ref()
            .unwrap()
            .vendor
            .as_deref(),
        Some("eSUN")
    );
    let observed_plate = file_ready.job_details.as_ref().unwrap().print_plate.clone();
    save(&mut observer, file_ready);
    assert_eq!(f.assigned().as_deref(), Some("mint"));
    assert_eq!(
        f.db.get_spool_by_id("mint").unwrap().unwrap().remaining_g,
        Some(626)
    );

    for _ in 0..2 {
        let previous = observer.entry.config.observed_state.as_ref();
        // P1S may reset the progress and feeder in its terminal report.
        let mut stopped = packet(
            json!({"subtask_id":"9100","gcode_state":"STOPPED","mc_percent":0,"ams":{"tray_now":"255"}}),
            previous,
        );
        bind_file_filaments(&mut stopped, previous);
        save(&mut observer, stopped);
        assert_eq!(
            f.db.get_spool_by_id("mint").unwrap().unwrap().remaining_g,
            Some(620)
        );
    }
    let ledger: (i64, i64, i64, String) = f.db.connection().query_row(
        "SELECT COUNT(*), total_used_g, plate_estimated_mg, plate_usage_source FROM printer_live_usage_sessions WHERE printer_id='p' AND status='FAILED'",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
    assert_eq!(ledger, (1, 6, 5695, "plate_progress".into()));
    if stale_charcoal {
        assert_eq!(
            f.db.get_spool_by_id("charcoal")
                .unwrap()
                .unwrap()
                .remaining_g,
            Some(490)
        );
        let events: i64 = f.db.connection().query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_METADATA_MATCHED'
             AND json_extract(payload_json,'$.previous_spool_id')='charcoal'",[],|r|r.get(0)).unwrap();
        assert_eq!(events, 1);
        // A person can correct the estimate without a scale. A later run using the
        // same palette must preserve that choice even when the file still ranks Mint first.
        let previous = observer.entry.config.observed_state.as_ref();
        let present = packet(
            json!({"gcode_state":"IDLE","ams":mint_ams_report()}),
            previous,
        );
        save(&mut observer, present);
        let engine = InventoryEngine::new(FilamentDatabase::open(&path).unwrap());
        engine
            .operate_printer_slot(PrinterSlotOperationInput {
                printer_id: "p".into(),
                slot_id: SLOT.into(),
                expected_current_spool_id: Some("mint".into()),
                target_spool_id: Some("charcoal".into()),
                outgoing_measured_total_g: None,
                incoming_measured_total_g: None,
            })
            .unwrap();
        let slot =
            f.db.get_printer_overview("p")
                .unwrap()
                .unwrap()
                .slots
                .into_iter()
                .find(|s| s.slot_id == SLOT)
                .unwrap();
        assert_eq!(slot.rfid_override_color_hex.as_deref(), Some("#0EE2A0"));
        assert!(slot.rfid_override_tray_uuid.is_none());
        let mut next = packet(
            json!({"subtask_id":"9200", "gcode_file":"boat.3mf",
            "gcode_state":"RUNNING", "mc_percent":15, "nozzle_temper":214, "ams":mint_ams_report()}),
            None,
        );
        next.job_details.as_mut().unwrap().print_plate = observed_plate;
        bind_file_filaments(&mut next, None);
        assert!(
            crate::bambu_live::plate_lookup::active_plate_confirms_profile(&next, &next.trays[0])
        );
        assert!(!crate::bambu_live_matching::configured_roll_conflicts(
            &next.trays[0],
            &slot
        ));
        save(&mut observer, next);
        assert_eq!(f.assigned().as_deref(), Some("charcoal"));
        assert_eq!(
            f.db.get_spool_by_id("charcoal")
                .unwrap()
                .unwrap()
                .remaining_g,
            Some(490)
        );
    }
    for (id, grams) in [("khaki", 420), ("peach", 645)] {
        assert_eq!(
            f.db.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(grams)
        );
    }
}

#[test]
fn mint_green_auto_placement_needs_profile_and_keeps_manual_replace() {
    let f = Fixture::new();
    f.spool("mint", "Mint Green", "#69C296", Some(626));
    f.spool("khaki", "Light Khaki", "#C6C0A8", Some(420));
    f.spool("peach", "Peach Pink", "#EEB9B3", Some(645));
    let weak = f.observe(false);
    assert_eq!(weak.trays[0].candidate_spool_ids, ["mint"]);
    assert!(f.assigned().is_none());
    let actual = f.observe(true);
    assert_eq!(
        actual.trays[0].candidate_spool_ids,
        ["mint", "khaki", "peach"]
    );
    assert_eq!(
        actual.trays[0].matched_inventory_mode.as_deref(),
        Some("ranked_metadata")
    );
    assert_eq!(f.assigned().as_deref(), Some("mint"));
    assert_eq!(
        f.db.get_spool_by_id("mint").unwrap().unwrap().remaining_g,
        Some(626)
    );
    assert_eq!(
        f.observe(true).trays[0]
            .matched_inventory_spool_id
            .as_deref(),
        Some("mint")
    );
    let no_file = f.observe(false);
    assert_eq!(
        no_file.trays[0].matched_inventory_mode.as_deref(),
        Some("configured_metadata")
    );
    assert_eq!(
        no_file.trays[0].matched_inventory_spool_id.as_deref(),
        Some("mint")
    );
    let can_correct = || {
        f.db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .slots
            .iter()
            .find(|s| s.slot_id == SLOT)
            .unwrap()
            .live_can_correct_estimated_assignment
    };
    assert!(can_correct());
    let engine =
        InventoryEngine::new(FilamentDatabase::open(f._temp.path().join("library.db")).unwrap());
    let replace = |previous: &str, target: Option<&str>| {
        engine.operate_printer_slot(PrinterSlotOperationInput {
            printer_id: "p".into(),
            slot_id: SLOT.into(),
            expected_current_spool_id: Some(previous.into()),
            target_spool_id: target.map(str::to_string),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: None,
        })
    };
    assert!(replace("changed-elsewhere", Some("peach")).is_err());
    replace("mint", Some("peach"))
        .expect("manual correction of an estimated assignment needs no scales");
    assert!(!can_correct());
    assert_eq!(
        f.observe(true).trays[0].candidate_spool_ids,
        ["mint", "khaki"]
    );
    f.observe(false);
    assert_eq!(f.assigned().as_deref(), Some("peach"));
    replace("peach", Some("khaki")).expect("a deliberate roll can be replaced without weighing");
    assert_eq!(f.assigned().as_deref(), Some("khaki"));
    replace("khaki", None).expect("an untagged roll can be removed without weighing");
    assert!(f.assigned().is_none());
    for (id, grams) in [("mint", 626), ("peach", 645)] {
        assert_eq!(
            f.db.get_spool_by_id(id).unwrap().unwrap().remaining_g,
            Some(grams)
        );
    }
    let count:i64=f.db.connection().query_row("SELECT COUNT(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_METADATA_MATCHED'",[],|r|r.get(0)).unwrap();
    assert_eq!(count, 1);
    let weights: i64 =
        f.db.connection()
            .query_row("SELECT COUNT(*) FROM weight_readings", [], |r| r.get(0))
            .unwrap();
    assert_eq!(weights, 0);
}

#[test]
fn registering_rfid_on_an_estimate_restores_regular_replacement() {
    let f = Fixture::new();
    f.spool("mint", "Mint Green", "#69C296", Some(626));
    f.spool("other", "Peach Pink", "#EEB9B3", Some(645));
    f.observe(true);
    f.db.connection()
        .execute(
            "UPDATE filament_spools SET rfid_tag='registered-test' WHERE id='mint'",
            [],
        )
        .unwrap();
    let engine =
        InventoryEngine::new(FilamentDatabase::open(f._temp.path().join("library.db")).unwrap());
    engine
        .operate_printer_slot(PrinterSlotOperationInput {
            printer_id: "p".into(),
            slot_id: SLOT.into(),
            expected_current_spool_id: Some("mint".into()),
            target_spool_id: Some("other".into()),
            outgoing_measured_total_g: None,
            incoming_measured_total_g: None,
        })
        .unwrap();
    assert_eq!(f.assigned().as_deref(), Some("other"));
    let corrected: i64 = f.db.connection().query_row(
        "SELECT COUNT(*) FROM printer_live_events WHERE event_type='LIVE_ESTIMATED_SLOT_CORRECTED'",[],|r|r.get(0)
    ).unwrap();
    assert_eq!(corrected, 0);
}

#[test]
fn an_unregistered_physical_tag_releases_the_previous_estimated_spool() {
    let f = Fixture::new();
    f.spool("mint", "Mint Green", "#69C296", Some(626));
    let mut state = f.observe(true);
    let fresh = now_iso_string();
    state.trays[0].observed_rfid_tag = Some("new-physical-tag".into());
    state.trays[0].last_identity_seen_at = Some(fresh);
    state.fresh_rfid_trays.insert((0, 3));
    enrich_with_match_status(&f.db, "p", state).unwrap();
    let slot =
        f.db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.slot_id == SLOT)
            .unwrap();
    assert!(slot.spool_id.is_none());
    assert!(!slot.live_can_correct_estimated_assignment);
}

#[test]
fn identical_rolls_choose_only_a_single_documented_started_roll() {
    for (name, a, b, usage, expected) in [
        ("two unused", Some(1000), Some(1000), false, None),
        (
            "one documented lower fill",
            Some(1000),
            Some(626),
            false,
            Some("b"),
        ),
        (
            "recorded consumption without weight",
            Some(1000),
            None,
            true,
            Some("b"),
        ),
        ("two started", Some(880), Some(626), false, None),
        ("unknown weights", None, None, false, None),
        ("no evidence on either", Some(1000), None, false, None),
    ] {
        let f = Fixture::new();
        f.spool("a", "Mint Green", "#69C296", a);
        f.spool("b", "Mint Green", "#69C296", b);
        if usage {
            f.db.insert_print_job("p", "b", Some("synthetic plate"), 12, true)
                .unwrap();
        }
        let state = f.observe(true);
        assert_eq!(f.assigned().as_deref(), expected, "{name}");
        assert_eq!(state.trays[0].candidate_spool_ids.len(), 2, "{name}");
        if expected.is_some() {
            assert_eq!(state.trays[0].candidate_spool_ids[0], "b", "{name}");
        } else {
            assert_eq!(
                state.trays[0].match_status.as_deref(),
                Some("ambiguous"),
                "{name}"
            );
        }
    }
}

#[test]
fn similar_distinct_greens_remain_suggestions_even_if_one_is_open() {
    let f = Fixture::new();
    f.spool("opened", "Mint Green", "#69C296", Some(626));
    f.spool("new", "Mint Frost", "#6CC598", Some(1000));
    let state = f.observe(true);
    assert!(f.assigned().is_none());
    assert_eq!(state.trays[0].match_status.as_deref(), Some("ambiguous"));
    assert_eq!(state.trays[0].candidate_spool_ids.len(), 2);
}

#[test]
fn a_partial_replacement_cannot_reuse_the_previous_metadata_clock() {
    use crate::bambu_live_observation::physical_tray_metadata_seen_at;
    let mut state = default_offline_state();
    state.online = true;
    state.mqtt_connected = true;
    state.last_seen_at = Some(now_iso_string());
    let tray = |report| json!({"print":{"ams":{"ams":[{"id":"0","tray":[report]}]}}});
    merge_poll_payload(
        &mut state,
        &tray(json!({"id":"3","tray_type":"PLA","tray_color":"0EE2A0FF"})),
        None,
    );
    assert!(physical_tray_metadata_seen_at(&state, &state.trays[0]).is_some());
    merge_poll_payload(
        &mut state,
        &tray(json!({"id":"3","tray_color":"FFFF00FF"})),
        None,
    );
    assert!(physical_tray_metadata_seen_at(&state, &state.trays[0]).is_none());
}

#[test]
fn file_color_disagreement_cannot_clear_a_manually_assigned_registered_roll() {
    let mut slot = super::make_slot();
    slot.spool_rfid_tag = Some("registered-synthetic".into());
    let mut tray = super::make_tray();
    tray.observed_rfid_tag = None;
    tray.tray_uuid = None;
    tray.color_hex = Some("#0EE2A0".into());
    assert!(
        !crate::bambu_live_usage::should_auto_clear_live_color_replacement(
            &tray,
            Some("#000000"),
            &slot
        )
    );
}

#[test]
fn registered_physical_tag_replaces_a_conflicting_legacy_override_without_weighing() {
    let f = Fixture::new();
    f.spool("chosen", "Charcoal", "#000000", Some(490));
    f.spool("other", "White", "#FFFFFF", Some(600));
    let db = f.db.connection();
    db.execute("UPDATE filament_master_list SET vendor='Bambu' WHERE id IN (SELECT master_id FROM filament_spools)", []).unwrap();
    db.execute(
        "UPDATE filament_spools SET rfid_tag=? WHERE id='chosen'",
        ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    )
    .unwrap();
    let uuid = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    let short_tag = "1111111111111111";
    db.execute(
        "UPDATE filament_spools SET rfid_tag=? WHERE id='other'",
        [uuid],
    )
    .unwrap();
    f.db.assign_spool_to_ams_slot(
        "p",
        SLOT,
        Some("chosen"),
        Some(short_tag),
        Some("#0EE2A0"),
        false,
    )
    .unwrap();
    let mut report = mint_ams_report();
    let slot = &mut report["ams"][0]["tray"][0];
    slot["tray_uuid"] = json!(uuid);
    slot["tag_uid"] = json!(short_tag);
    slot["remain"] = json!(30);
    slot["tray_weight"] = json!(1000);
    let mut state = default_offline_state();
    state.online = true;
    state.mqtt_connected = true;
    state.last_seen_at = Some(now_iso_string());
    assert!(merge_poll_payload(
        &mut state,
        &json!({"print":{"ams":report}}),
        None
    ));
    let state = enrich_with_match_status(&f.db, "p", state).unwrap();
    assert_eq!(
        state.trays[0].matched_inventory_spool_id.as_deref(),
        Some("other")
    );
    assert_eq!(f.assigned().as_deref(), Some("other"));
    assert_eq!(
        f.db.get_spool_by_id("chosen").unwrap().unwrap().remaining_g,
        Some(490)
    );
    assert_eq!(
        f.db.get_spool_by_id("other").unwrap().unwrap().remaining_g,
        Some(600)
    );
}

#[path = "bambu_live_idle_profile_tests.rs"]
mod idle_profile_tests;

#[test]
fn a3_reopens_with_an_unknown_tag_and_waits_for_a_real_report_before_releasing_the_manual_roll() {
    use crate::bambu_live_observation::merge_idle_observation;
    let f = Fixture::new();
    let slot = "p_ams_1_slot_3";
    f.spool("charcoal", "Charcoal", "#232323", Some(824));
    f.spool("white", "White", "#FFFFFF", Some(611));
    let registered = "F0DE1234ABCD0001";
    f.db.assign_spool_to_ams_slot(
        "p",
        slot,
        Some("charcoal"),
        Some(registered),
        Some("#FFFFFF"),
        false,
    )
    .unwrap();
    // Anchor the reports to the manual assignment even if setup crosses a wall-clock second.
    let (assigned_at, before_assignment): (String, String) = f.db.connection().query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', last_seen_at),
                strftime('%Y-%m-%dT%H:%M:%SZ', last_seen_at, '-1 second') FROM ams_slots WHERE id=?1",
        [slot], |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    let observe_at =
        |packet: serde_json::Value, previous: Option<&BambuLiveObservedStateRow>, at: &str| {
            let mut state = default_offline_state();
            state.online = true;
            state.mqtt_connected = true;
            state.last_seen_at = Some(at.to_owned());
            assert!(merge_poll_payload(
                &mut state,
                &json!({"print":packet}),
                previous
            ));
            merge_idle_observation(previous, state)
        };
    let load = |uuid: &str, tag: &str| {
        json!({"gcode_state":"IDLE","ams":{"ams":[{"id":"0",
        "tray":[{"id":"2","tray_uuid":uuid,"tag_uid":tag,"tray_color":"FFFFFFFF","tray_type":"PLA"}]}]}})
    };
    let observe = |packet, previous: Option<&BambuLiveObservedStateRow>| {
        observe_at(packet, previous, &assigned_at)
    };
    let prior = observe(load("physical-white", registered), None);
    let cached: BambuLiveObservedStateRow =
        serde_json::from_value(serde_json::to_value(&prior).unwrap()).unwrap();
    let current = || {
        f.db.get_printer_overview("p")
            .unwrap()
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.slot_id == slot)
            .unwrap()
            .spool_id
    };
    // A genuine tag buffered before the manual choice must also leave that choice in place.
    let delayed = observe_at(load("physical-white", registered), None, &before_assignment);
    enrich_with_match_status(&f.db, "p", delayed).unwrap();
    assert_eq!(current().as_deref(), Some("charcoal"));
    // A restored snapshot, a same-second temperature delta and a weight-only delta must
    // all leave an existing choice alone until the printer actually supplies the tag.
    for packet in [
        json!({"nozzle_temper":22}),
        json!({"ams":{"ams":[{"id":"0","tray":[{"id":"2","remain":61,"tray_weight":1000}]}]}}),
    ] {
        let report = observe(packet, Some(&cached));
        enrich_with_match_status(&f.db, "p", report).unwrap();
        assert_eq!(current().as_deref(), Some("charcoal"));
    }
    // The P1S can publish the actual tag during a read and only its cleared busy mask
    // afterwards. Registration eligibility must not depend on receiving a usable weight.
    let mut busy = load("physical-white", registered);
    busy["ams"]["tray_reading_bits"] = json!("4");
    let busy = enrich_with_match_status(&f.db, "p", observe(busy, Some(&cached))).unwrap();
    assert_eq!(current().as_deref(), Some("charcoal"));
    let unknown = enrich_with_match_status(
        &f.db,
        "p",
        observe(json!({"ams":{"tray_reading_bits":"0"}}), Some(&busy)),
    )
    .unwrap();
    assert!(current().is_none());
    assert_eq!(
        unknown.trays[0].match_status.as_deref(),
        Some("unknown_rfid")
    );
    enrich_with_match_status(
        &f.db,
        "p",
        observe(load("physical-white", registered), Some(&unknown)),
    )
    .unwrap();
    assert!(current().is_none());
    assert_eq!(f.db.connection().query_row("SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'", [],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(
        f.db.connection()
            .query_row("SELECT count(*) FROM weight_readings", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        f.db.connection()
            .query_row(
                "SELECT count(*) FROM printer_live_usage_sessions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
    // The registration operation writes the chosen alias to the physical roll.
    f.db.update_spool_rfid_tag("white", Some(" f0de1234abcd0001 "), Some(&assigned_at))
        .unwrap();
    let known = enrich_with_match_status(
        &f.db,
        "p",
        observe(load("physical-white", registered), Some(&unknown)),
    )
    .unwrap();
    assert_eq!(
        known.trays[0].matched_inventory_mode.as_deref(),
        Some("exact_rfid")
    );
    assert_eq!(current().as_deref(), Some("white"));
    assert_eq!(
        f.db.get_spool_by_id("white").unwrap().unwrap().remaining_g,
        Some(611)
    );
    assert_eq!(
        f.db.get_spool_by_id("charcoal")
            .unwrap()
            .unwrap()
            .remaining_g,
        Some(824)
    );
}

#[test]
fn conflicting_rfid_aliases_or_the_same_tag_in_two_slots_cannot_move_inventory() {
    let f = Fixture::new();
    f.spool("old", "Charcoal", "#232323", Some(824));
    f.spool("one", "White", "#FFFFFF", Some(611));
    f.spool("two", "White", "#FFFFFF", Some(612));
    for (id, tag) in [("one", "known-one"), ("two", "known-two")] {
        f.db.update_spool_rfid_tag(id, Some(tag), None).unwrap();
    }
    f.db.assign_spool_to_ams_slot("p", SLOT, Some("old"), None, None, false)
        .unwrap();
    for trays in [
        json!([{"id":"3","tray_uuid":"known-one","tag_uid":"known-two"}]),
        json!([{"id":"2","tray_uuid":"known-one"},{"id":"3","tag_uid":"KNOWN-ONE"}]),
    ] {
        let mut state = default_offline_state();
        state.online = true;
        state.mqtt_connected = true;
        state.last_seen_at = Some(now_iso_string());
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print":{"ams":{"ams":[{"id":"0","tray":trays}]}}}),
            None
        ));
        let state = enrich_with_match_status(&f.db, "p", state).unwrap();
        assert!(state
            .trays
            .iter()
            .all(|t| t.match_status.as_deref() == Some("ambiguous")));
        assert_eq!(f.assigned().as_deref(), Some("old"));
    }
}
