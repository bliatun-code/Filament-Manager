use super::{make_inventory_spool, temp_db_path};
use crate::backend::filament_database::{
    BambuLiveObservedStateRow, FilamentDatabase, ManualMasterInput,
};
use crate::bambu_live_observation::{
    default_offline_state, merge_idle_observation, merge_poll_payload,
};
use crate::bambu_live_persistence::persist_observation;
use crate::bambu_live_sync::enrich_with_match_status;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const PRINTER: &str = "refill_printer";
const SOURCE: &str = "synthetic-source";
const BACKUP: &str = "synthetic-backup";
const NEW_ROLL: &str = "synthetic-replacement";
const SOURCE_TAG: &str = "A1000000000000000000000000000001";
const SOURCE_UID: &str = "0401020304050607";
const BACKUP_TAG: &str = "A1000000000000000000000000000002";
const NEW_TAG: &str = "A1000000000000000000000000000003";
const A2_HMS_ATTR: u32 = 0x07002100;
const AUTO_REFILL_HMS: u32 = 0x00030002;

fn loaded_tray(index: u8, tag: &str, percent: u8) -> Value {
    json!({
        "id": index.to_string(), "tray_uuid": tag, "remain": percent, "tray_weight": "1000",
        "tray_type": "PLA", "tray_sub_brands": "PLA Tough+", "tray_color": "FFFFFFFF",
        "tray_info_idx": "GFA10", "tray_id_name": "A10-W0"
    })
}

fn full_runout_report() -> Value {
    json!({"ams": {
        "tray_now": "2", "tray_exist_bits": "4",
        "ams": [{"id": "0", "tray": [{"id": "1"}, loaded_tray(2, BACKUP_TAG, 93)]}]
    }})
}

struct RefillPrinter {
    path: PathBuf,
    next_poll: OffsetDateTime,
}

impl RefillPrinter {
    fn new() -> Self {
        static NEXT_FIXTURE: AtomicUsize = AtomicUsize::new(0);
        let fixture_index = NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed);
        let printer = Self {
            path: temp_db_path(&format!("refill-{}-{fixture_index}", std::process::id())),
            next_poll: OffsetDateTime::now_utc() - Duration::seconds(20),
        };
        let db = printer.db();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams(PRINTER, "Bambu Lab P1S", "Synthetic", 1, 4)
            .unwrap();
        db.save_bambu_live_integration(
            PRINTER,
            &serde_json::from_value(json!({"enabled": true, "printer_serial": "synthetic"}))
                .unwrap(),
        )
        .unwrap();
        let master = |color_name: &str, hex: &str| {
            db.upsert_manual_master(ManualMasterInput {
                material: "PLA",
                filament_name: "PLA Tough+",
                color_name,
                hex_color: Some(hex),
                product_url: None,
                vendor: Some("Bambu"),
                default_weight: Some(1000),
            })
            .unwrap()
        };
        let white = master("White", "#FFFFFF");
        let green = master("Green", "#00FF00");
        for (id, tag, grams, master_id) in [
            (SOURCE, SOURCE_TAG, 10, &white),
            (BACKUP, BACKUP_TAG, 930, &white),
            (NEW_ROLL, NEW_TAG, 1000, &green),
        ] {
            let mut spool = make_inventory_spool(id, Some(tag)).spool;
            spool.master_id = master_id.clone();
            spool.current_weight_g = Some(grams);
            spool.remaining_g = Some(grams);
            db.insert_spool(&spool).unwrap();
        }
        printer
    }

    fn db(&self) -> FilamentDatabase {
        FilamentDatabase::open(&self.path).unwrap()
    }

    fn poll(&mut self, print: Value) -> BambuLiveObservedStateRow {
        // A new observer/connection on every poll exercises the durable observation path.
        let db = self.db();
        let entry = db.list_bambu_live_integrations().unwrap().pop().unwrap();
        let previous = entry.config.observed_state.as_ref();
        let mut raw = default_offline_state();
        raw.online = true;
        raw.mqtt_connected = true;
        raw.last_seen_at = Some(self.next_poll.format(&Rfc3339).unwrap());
        self.next_poll += Duration::seconds(1);
        assert!(merge_poll_payload(
            &mut raw,
            &json!({"print": print}),
            previous
        ));
        let merged = merge_idle_observation(previous, raw);
        let observed = enrich_with_match_status(&db, PRINTER, merged).unwrap();
        persist_observation(
            self.path.to_str().unwrap(),
            &entry,
            Some(observed.clone()),
            None,
            None,
            previous,
            Some(&observed),
        )
        .unwrap();
        observed
    }

    fn start(&mut self) {
        self.start_with_job("7841");
    }

    fn start_with_hms_baseline(&mut self) {
        self.start();
        self.poll(json!({"hms": [], "ams": {"tray_now": "1"}}));
    }

    fn start_earlier(&mut self, elapsed: Duration) {
        self.next_poll -= elapsed;
        // These rolls were already assigned at the start of the recorded job.
        let db = self.db();
        for (slot, id) in [(2, SOURCE), (3, BACKUP)] {
            db.assign_spool_to_ams_slot(
                PRINTER,
                &format!("{PRINTER}_ams_1_slot_{slot}"),
                Some(id),
                None,
                None,
                false,
            )
            .unwrap();
        }
        self.start();
    }

    fn print_for_twelve_minutes(&mut self) {
        for progress in 41..=46 {
            self.next_poll += Duration::minutes(2);
            self.poll(json!({"mc_percent": progress}));
        }
    }

    fn start_with_job(&mut self, job_id: &str) {
        let mut source = loaded_tray(1, SOURCE_TAG, 1);
        source["tag_uid"] = json!(SOURCE_UID);
        self.poll(json!({
            "gcode_state": "RUNNING", "subtask_id": job_id, "subtask_name": "synthetic-print",
            "mc_percent": 40, "mc_remaining_time": 29, "nozzle_temper": 220,
            "ams": {"tray_now": "1", "tray_reading_bits": "0000", "tray_exist_bits": "6", "ams": [{"id": "0", "tray": [
                source, loaded_tray(2, BACKUP_TAG, 93)
            ]}]}
        }));
        self.assert_slots(Some(SOURCE));
    }

    fn assert_slots(&self, source_slot: Option<&str>) {
        let db = self.db();
        let overview = db.get_printer_overview(PRINTER).unwrap().unwrap();
        for (index, expected) in [(2, source_slot), (3, Some(BACKUP))] {
            let slot = overview
                .slots
                .iter()
                .find(|slot| slot.ams_id.ends_with("_ams_1") && slot.slot_index == index)
                .unwrap();
            assert_eq!(slot.spool_id.as_deref(), expected, "slot {index}");
            if index == 3 {
                assert_eq!(slot.spool_remaining_g, Some(930));
            }
        }
        let spool = db.get_spool_by_id(SOURCE).unwrap().unwrap();
        assert_eq!(spool.rfid_tag.as_deref(), Some(SOURCE_TAG));
        assert_eq!(spool.remaining_g, Some(10));
        assert_eq!(
            spool.status,
            if source_slot == Some(SOURCE) {
                "ASSIGNED"
            } else {
                "IN_STOCK"
            }
        );
    }

    fn refill_events(&self) -> Vec<Value> {
        let db = self.db();
        let mut events = db
            .connection()
            .prepare(
                "SELECT payload_json FROM printer_live_events
             WHERE printer_id = ?1 AND event_type = 'LIVE_AMS_AUTO_REFILL_RETAINED'",
            )
            .unwrap();
        events
            .query_map([PRINTER], |row| row.get::<_, String>(0))
            .unwrap()
            .map(|row| serde_json::from_str(&row.unwrap()).unwrap())
            .collect()
    }
}

impl Drop for RefillPrinter {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[test]
fn two_petg_named_plates_keep_their_physical_rfid_spools_and_job_activity_clock() {
    const ABS: &str = "synthetic-abs";
    const ABS_TAG: &str = "A1000000000000000000000000000004";
    let mut printer = RefillPrinter::new();
    let db = printer.db();
    let mut config = db.list_bambu_live_integrations().unwrap().remove(0).config;
    config.tls_identity = Some(serde_json::from_value(json!({
        "trusted_spki_sha256":"fixture-key","observed_spki_sha256":"fixture-key",
        "trusted_certificate_sha256":"fixture-cert","observed_certificate_sha256":"fixture-cert",
        "trusted_at":"2026-01-01T00:00:00Z","observed_at":"2026-01-01T00:00:00Z"
    })).unwrap());
    db.save_bambu_live_integration(PRINTER, &config).unwrap();
    let mut spool = make_inventory_spool(ABS, Some(ABS_TAG)).spool;
    spool.master_id = db
        .upsert_manual_master(ManualMasterInput {
            material: "ABS",
            filament_name: "ABS",
            color_name: "Tangerine Yellow",
            hex_color: Some("#FFC72C"),
            product_url: None,
            vendor: Some("Bambu"),
            default_weight: Some(1000),
        })
        .unwrap();
    spool.current_weight_g = Some(750);
    spool.remaining_g = Some(750);
    db.insert_spool(&spool).unwrap();
    for (slot, id) in [(2, ABS), (3, BACKUP)] {
        db.assign_spool_to_ams_slot(
            PRINTER,
            &format!("{PRINTER}_ams_1_slot_{slot}"),
            Some(id),
            None,
            None,
            false,
        )
        .unwrap();
    }
    let service = crate::app_services::CompanionService::new(printer.path.to_str().unwrap());
    let mut last_activity = None;
    for (plate, tray, tag, id, material, profile, color) in [
        (1, 2, BACKUP_TAG, BACKUP, "PLA", "PLA Tough+", "White"),
        (2, 1, ABS_TAG, ABS, "ABS", "ABS", "Tangerine Yellow"),
    ] {
        let mut report = json!({
            "gcode_state":"RUNNING", "gcode_file":"/cache/Teams PETG.3mf", "subtask_name":"Teams PETG",
            "project_id":7, "subtask_id":700+plate, "gcode_start_time":1700000000+60*plate,
            "plate_idx":plate, "layer_num":1, "total_layer_num":50, "ams_mapping":[tray],
            "ams":{"tray_now":tray.to_string(), "tray_exist_bits":"6", "tray_reading_bits":"0",
                "ams":[{"id":"0","tray":[
                    {"id":"1","tray_uuid":ABS_TAG,"tray_type":"ABS","tray_sub_brands":"ABS","tray_color":"FFC72CFF"},
                    {"id":"2","tray_uuid":BACKUP_TAG,"tray_type":"PLA","tray_sub_brands":"PLA Tough+","tray_color":"FFFFFFFF"}
                ]}]}
        });
        if plate == 2 {
            report["mc_percent"] = json!(1);
            report["mc_remaining_time"] = json!(20);
        }
        let observed = printer.poll(report);
        let mapping = observed
            .job_details
            .as_ref()
            .unwrap()
            .tray_mapping
            .as_ref()
            .unwrap();
        assert_eq!(mapping.slots[0].tray_index, Some(tray));
        let view = service.list_printer_overview().unwrap().remove(0);
        let job = view.active_job.unwrap();
        assert_eq!(job.name.as_deref(), Some("Teams PETG"));
        assert_eq!(job.gcode_file.as_deref(), Some("Teams PETG.3mf"));
        assert_eq!(job.plate_index, Some(plate));
        let active = view
            .slots
            .iter()
            .find(|slot| slot.live_is_active == Some(true))
            .unwrap();
        assert_eq!(active.slot_index, tray + 1);
        assert_eq!(active.spool_id.as_deref(), Some(id));
        assert_eq!(active.live_tray_uuid.as_deref(), Some(tag));
        assert_eq!(active.live_matched_inventory_spool_id.as_deref(), Some(id));
        assert_eq!(active.spool_material.as_deref(), Some(material));
        assert_eq!(active.spool_filament_name.as_deref(), Some(profile));
        assert_eq!(active.spool_color_name.as_deref(), Some(color));
        assert_eq!(Some(&job.last_seen_at), observed.last_seen_at.as_ref());
        last_activity = observed.last_seen_at;
        if plate == 1 {
            printer.poll(json!({"gcode_state":"FINISH","mc_percent":100,"mc_remaining_time":0}));
            assert!(service.list_printer_overview().unwrap()[0]
                .active_job
                .is_none());
        }
    }
    printer.poll(json!({"layer_num":9}));
    let thermometer = printer.poll(json!({"nozzle_temper":215}));
    let view = service.list_printer_overview().unwrap().remove(0);
    let job = view.active_job.unwrap();
    assert_eq!(job.plate_index, Some(2));
    assert_eq!(job.current_layer, Some(9));
    assert_eq!(Some(job.last_seen_at), last_activity);
    assert_ne!(thermometer.last_seen_at, last_activity);
    for (slot, id, grams) in [(2, ABS, 750), (3, BACKUP, 930)] {
        let assignment = view
            .slots
            .iter()
            .find(|s| s.slot_id == format!("{PRINTER}_ams_1_slot_{slot}"))
            .unwrap();
        assert_eq!(assignment.spool_id.as_deref(), Some(id));
        assert_eq!(assignment.spool_remaining_g, Some(grams));
    }
    let booked: i64 = db
        .connection()
        .query_row("SELECT COUNT(*) FROM print_jobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(booked, 0);
}

#[test]
fn same_job_refill_keeps_the_ten_gram_source_until_manual_removal() {
    let mut printer = RefillPrinter::new();
    printer.start();
    let observed = printer.poll(full_runout_report());
    let outgoing = observed
        .trays
        .iter()
        .find(|tray| tray.tray_index == 1)
        .unwrap();
    assert!(!outgoing.loaded);
    assert_eq!(outgoing.tray_uuid, None);
    assert_eq!(outgoing.matched_inventory_spool_id, None);
    printer.assert_slots(Some(SOURCE));

    printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
    printer.poll(full_runout_report());
    printer.poll(
        json!({"ams": {"tray_exist_bits":"6","ams":[{"id":"0","tray":[
            {"id":"1","tag_uid":SOURCE_UID}
        ]}]}}),
    );
    printer.poll(full_runout_report());
    printer.poll(
        json!({"ams": {"tray_exist_bits": "6", "ams": [{"id": "0", "tray": [
            {"id": "1", "tray_type": "PLA", "tray_color": "000000FF"}
        ]}]}}),
    );
    printer.assert_slots(Some(SOURCE));

    printer
        .db()
        .assign_spool_to_ams_slot(
            PRINTER,
            "refill_printer_ams_1_slot_2",
            None,
            None,
            None,
            true,
        )
        .unwrap();
    printer.poll(full_runout_report());
    printer.assert_slots(None);
}

#[test]
fn refill_recognizes_separate_mask_and_feed_reports_in_either_order() {
    for mask_first in [true, false] {
        let mut printer = RefillPrinter::new();
        printer.start();
        let no_source = json!({"ams": {"tray_exist_bits": "4"}});
        let feed_backup = json!({"ams": {"tray_now": "2"}});
        if mask_first {
            printer.poll(no_source);
            printer.poll(json!({"ams":{"tray_now":"255"}}));
            printer.assert_slots(Some(SOURCE));
            printer.poll(feed_backup);
        } else {
            printer.poll(feed_backup);
            printer.poll(no_source);
        }
        // A later full idle report must honor the runout proved by the split deltas.
        printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
        printer.poll(full_runout_report());
        printer.assert_slots(Some(SOURCE));
    }
}

#[test]
fn different_rfid_in_held_slot_replaces_or_releases_the_source() {
    for (tag, expected) in [
        (NEW_TAG, Some(NEW_ROLL)),
        ("A1FFFFFFFFFFFFFFFFFFFFFFFFFFFFFF", None),
    ] {
        let mut printer = RefillPrinter::new();
        printer.start();
        printer.poll(full_runout_report());
        printer.assert_slots(Some(SOURCE));
        printer.poll(
            json!({"ams": {"tray_exist_bits": "6", "ams": [{"id": "0", "tray": [
                {"id": "1", "tray_uuid": tag}
            ]}]}}),
        );
        printer.assert_slots(expected);
    }
}

#[test]
fn idle_removal_of_a_ten_gram_roll_still_clears_its_slot() {
    let mut printer = RefillPrinter::new();
    printer.start();
    printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
    printer.poll(full_runout_report());
    printer.assert_slots(None);
}

#[test]
fn a_new_job_cannot_inherit_the_source_feed_from_the_previous_job() {
    let mut printer = RefillPrinter::new();
    printer.start();
    // The two prints have the same filename. No packet in the second job says A2 was feeding.
    printer.poll(
        json!({"gcode_state":"RUNNING", "subtask_id":"7842", "subtask_name":"synthetic-print"}),
    );
    printer.poll(full_runout_report());
    printer.poll(json!({"gcode_state":"IDLE", "nozzle_temper":25}));
    printer.assert_slots(None);
}

#[test]
fn named_local_print_with_zero_subtask_id_retains_the_ten_gram_source() {
    let mut printer = RefillPrinter::new();
    printer.start_with_job("0");
    printer.poll(full_runout_report());
    printer.poll(json!({"gcode_state":"IDLE","nozzle_temper":25}));
    printer.assert_slots(Some(SOURCE));
}

#[test]
fn switch_to_a_different_color_does_not_hold_the_disappearing_source() {
    let mut printer = RefillPrinter::new();
    printer.start();
    let mut green = loaded_tray(3, NEW_TAG, 100);
    green["tray_color"] = json!("00FF00FF");
    green["tray_id_name"] = json!("A10-G0");
    printer.poll(json!({"ams": {"tray_now":"3", "tray_exist_bits":"c",
        "ams":[{"id":"0","tray":[{"id":"1"},loaded_tray(2, BACKUP_TAG, 93), green]}]
    }}));
    printer.poll(json!({"gcode_state":"IDLE","nozzle_temper":25}));
    printer.assert_slots(None);
}

#[test]
fn repeated_empty_masks_do_not_extend_the_wait_for_a_new_feed() {
    let mut printer = RefillPrinter::new();
    printer.start_earlier(Duration::minutes(6));
    printer.poll(json!({"ams": {"tray_now": "255", "tray_exist_bits": "4",
        "ams": [{"id":"0", "tray":[{"id":"1"}, loaded_tray(2, BACKUP_TAG, 93)]}]
    }}));
    printer.assert_slots(Some(SOURCE));
    for elapsed_minutes in 1..=4 {
        printer.next_poll += Duration::minutes(1);
        printer.poll(json!({"mc_percent": 40, "ams":{"tray_exist_bits": "4"}}));
        if elapsed_minutes <= 2 {
            printer.assert_slots(Some(SOURCE));
        }
    }
    printer.assert_slots(None);
    printer.poll(full_runout_report());
    printer.assert_slots(None);
}

#[test]
fn steady_feed_can_run_out_after_twelve_minutes_without_tray_updates() {
    let mut printer = RefillPrinter::new();
    printer.start_earlier(Duration::minutes(13));
    printer.print_for_twelve_minutes();
    printer.poll(json!({"ams": {"ams": [{"id":"0","tray":[{"id":"1"}]}]}}));
    printer.assert_slots(Some(SOURCE));
    assert!(printer.refill_events().is_empty());
    printer.poll(json!({"ams": {"tray_exist_bits": "4"}}));
    printer.assert_slots(Some(SOURCE));
    printer.poll(json!({"ams": {"tray_now": "2"}}));
    printer.poll(full_runout_report());
    printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
    printer.assert_slots(Some(SOURCE));
    let events = printer.refill_events();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["slot_id"], "refill_printer_ams_1_slot_2");
    assert_eq!(events[0]["spool_id"], SOURCE);
    assert_eq!(
        events[0]["destination_slot_id"],
        "refill_printer_ams_1_slot_3"
    );
    assert_eq!(events[0]["destination_spool_id"], BACKUP);
    assert_eq!(events[0]["evidence"], "feeder_transition");
}

#[test]
fn repeated_backup_feed_cannot_turn_a_later_removal_into_a_refill() {
    let mut printer = RefillPrinter::new();
    printer.start_earlier(Duration::minutes(13));
    // A3 takes over while A2 is still present.
    printer.poll(json!({"ams": {"tray_now": "2", "tray_exist_bits": "6"}}));
    printer.print_for_twelve_minutes();
    printer.poll(json!({"ams": {"tray_now": "2"}}));
    printer.assert_slots(Some(SOURCE));
    printer.poll(full_runout_report());
    printer.assert_slots(None);
}

fn hms_with_id_only_source(attr: u32, code: u32) -> Value {
    json!({
        "hms": [{"attr": attr, "code": code}],
        "ams": {"ams": [{"id": "0", "tray": [{"id": "1"}]}]}
    })
}

#[test]
fn sparse_empty_report_cannot_release_a_roll_while_its_last_presence_bit_is_set() {
    let mut printer = RefillPrinter::new();
    printer.poll(json!({
        "gcode_state": "IDLE",
        "ams": {"tray_exist_bits":"f", "ams": [{"id":"0", "tray":[
            loaded_tray(1, SOURCE_TAG, 1), loaded_tray(2, BACKUP_TAG, 93)
        ]}]}
    }));
    printer.assert_slots(Some(SOURCE));

    let weak = printer.poll(json!({"ams":{"ams":[{"id":"0", "tray":[{"id":"1"}]}]}}));
    let source = weak.trays.iter().find(|tray| tray.tray_index == 1).unwrap();
    assert!(!source.loaded);
    assert!(source.observed_rfid_tag.is_none() && source.tray_uuid.is_none());
    assert!(source.remaining_grams.is_none() && source.last_weight_seen_at.is_none());
    assert_eq!(
        printer
            .db()
            .get_spool_by_id(SOURCE)
            .unwrap()
            .unwrap()
            .remaining_g,
        Some(10)
    );
    printer.assert_slots(Some(SOURCE));

    printer.poll(json!({"ams":{"tray_exist_bits":"d"}}));
    printer.assert_slots(None);
    printer.poll(json!({"ams":{"ams":[{"id":"0", "tray":[{"id":"2"}]}]}}));
    printer.assert_slots(None); // A3 remains assigned at 930 g.
    assert!(printer.refill_events().is_empty());
    let releases: i64 = printer
        .db()
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM printer_live_events WHERE event_type='LIVE_AUTO_SLOT_EMPTIED'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(releases, 1);
}

fn sparse_hot_print() -> Value {
    json!({
        "subtask_id":"5827","mc_remaining_time":167,"nozzle_temper":245,"hms":[],
        "ams":{"tray_now":"255","tray_exist_bits":"6","ams":[{"id":"0","tray":[
            loaded_tray(1, SOURCE_TAG, 1), loaded_tray(2, BACKUP_TAG, 93)
        ]}]}
    })
}

#[test]
fn sparse_p1_job_accepts_an_explicit_refill_or_an_observed_feeder_switch() {
    for hms in [true, false] {
        let mut printer = RefillPrinter::new();
        let initial = printer.poll(sparse_hot_print());
        assert_eq!(initial.gcode_state, None);
        printer.assert_slots(Some(SOURCE));
        if hms {
            printer.poll(hms_with_id_only_source(A2_HMS_ATTR, AUTO_REFILL_HMS));
        } else {
            printer.poll(json!({"ams":{"tray_now":"1"}}));
            printer.poll(full_runout_report());
        }
        printer.poll(json!({"gcode_state":"IDLE","ams":{"tray_exist_bits":"4"}}));
        printer.assert_slots(Some(SOURCE));
        let events = printer.refill_events();
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0]["evidence"],
            if hms {
                "hms_auto_refill"
            } else {
                "feeder_transition"
            }
        );
    }
}

#[test]
fn sparse_print_with_only_weight_and_presence_changes_does_not_prove_refill() {
    let mut printer = RefillPrinter::new();
    printer.poll(sparse_hot_print());
    printer.poll(json!({"mc_remaining_time":152,"ams":{"tray_exist_bits":"4",
        "ams":[{"id":"0","tray":[{"id":"1"},loaded_tray(2, BACKUP_TAG, 92)]}]}
    }));
    printer.poll(json!({"gcode_state":"IDLE","ams":{"tray_exist_bits":"4"}}));
    let source = printer.db().get_spool_by_id(SOURCE).unwrap().unwrap();
    assert_eq!(source.status, "IN_STOCK");
    assert_eq!(source.remaining_g, Some(10));
    assert!(printer.refill_events().is_empty());
}

#[test]
fn sparse_job_requires_current_print_evidence_to_act_on_a_refill_hms() {
    for invalid in ["cold", "idle", "preparing", "jobless", "stale"] {
        let mut printer = RefillPrinter::new();
        printer.next_poll -= Duration::minutes(4);
        let mut print = sparse_hot_print();
        match invalid {
            "cold" => print["nozzle_temper"] = json!(25),
            "idle" => print["print_type"] = json!("idle"),
            "preparing" => print["gcode_state"] = json!("PREPARE"),
            "jobless" => print["subtask_id"] = json!("0"),
            _ => {}
        }
        printer.poll(print);
        printer.assert_slots(Some(SOURCE));
        if invalid == "stale" {
            // The printer stays connected, but its temperature/progress samples expire.
            for _ in 0..2 {
                printer.next_poll += Duration::minutes(2);
                printer.poll(json!({"bed_temper":60}));
            }
        }
        printer.poll(hms_with_id_only_source(A2_HMS_ATTR, AUTO_REFILL_HMS));
        printer.poll(json!({"gcode_state":"IDLE","ams":{"tray_exist_bits":"4"}}));
        printer.assert_slots(None);
        assert!(printer.refill_events().is_empty(), "{invalid}");
    }
}

#[test]
fn explicit_ams_refill_confirms_the_source_without_a_mask_or_destination() {
    let mut printer = RefillPrinter::new();
    printer.start_with_hms_baseline();
    let refill = hms_with_id_only_source(A2_HMS_ATTR, AUTO_REFILL_HMS);
    printer.poll(refill.clone());
    printer.assert_slots(Some(SOURCE));
    printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
    for _ in 0..2 {
        printer.poll(refill.clone());
        printer.poll(json!({"ams": {"tray_exist_bits": "4"}}));
    }
    printer.assert_slots(Some(SOURCE));
    let events = printer.refill_events();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["slot_id"], "refill_printer_ams_1_slot_2");
    assert_eq!(events[0]["spool_id"], SOURCE);
    assert_eq!(events[0].get("destination_slot_id"), Some(&Value::Null));
    assert_eq!(events[0].get("destination_spool_id"), Some(&Value::Null));
    assert_eq!(events[0]["evidence"], "hms_auto_refill");
}

#[test]
fn source_specific_refill_hms_identifies_the_feeder_without_any_tray_now() {
    let mut printer = RefillPrinter::new();
    let before = printer.poll(json!({
        "gcode_state":"RUNNING","subtask_id":"2842","mc_percent":12,"nozzle_temper":220,"hms":[],
        "ams":{"tray_exist_bits":"6","ams":[{"id":"0","tray":[
            loaded_tray(1, SOURCE_TAG, 1), loaded_tray(2, BACKUP_TAG, 93)
        ]}]}
    }));
    assert_eq!(before.active_tray_index, None);
    printer.assert_slots(Some(SOURCE));

    let mut refill = hms_with_id_only_source(A2_HMS_ATTR, AUTO_REFILL_HMS);
    refill["ams"]["tray_exist_bits"] = json!("4");
    let after = printer.poll(refill);
    assert_eq!(after.active_tray_index, None);
    printer.poll(json!({"gcode_state":"IDLE","nozzle_temper":25,"ams":{"tray_exist_bits":"4"}}));
    printer.assert_slots(Some(SOURCE));
    let events = printer.refill_events();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["evidence"], "hms_auto_refill");
    assert_eq!(events[0]["spool_id"], SOURCE);
    assert_eq!(events[0].get("destination_slot_id"), Some(&Value::Null));
}

#[test]
fn runout_only_or_another_slots_hms_cannot_confirm_a2_refill() {
    for (attr, code) in [(A2_HMS_ATTR, 0x00030001), (0x07002000, AUTO_REFILL_HMS)] {
        let mut printer = RefillPrinter::new();
        printer.start_with_hms_baseline();
        printer.poll(hms_with_id_only_source(attr, code));
        printer.poll(
            json!({"gcode_state": "IDLE", "nozzle_temper": 25, "ams": {"tray_exist_bits": "4"}}),
        );
        printer.assert_slots(None);
        assert!(printer.refill_events().is_empty());
    }
}

#[test]
fn a_lingering_refill_hms_cannot_retain_a_replacement_in_a_later_job() {
    let mut printer = RefillPrinter::new();
    printer.start_with_hms_baseline();
    let refill = hms_with_id_only_source(A2_HMS_ATTR, AUTO_REFILL_HMS);
    printer.poll(refill.clone());
    printer.poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25}));
    printer.assert_slots(Some(SOURCE));
    let mut replacement = loaded_tray(1, NEW_TAG, 100);
    replacement["tray_color"] = json!("00FF00FF");
    replacement["tray_id_name"] = json!("A10-G0");
    printer.poll(json!({"ams":{"tray_exist_bits":"6","ams":[{"id":"0","tray":[replacement]}]}}));
    printer.assert_slots(Some(NEW_ROLL));
    printer.poll(json!({
        "gcode_state": "RUNNING", "subtask_id": "9002", "subtask_name": "second-print",
        "mc_percent": 30, "nozzle_temper": 220, "hms": [{"attr": A2_HMS_ATTR, "code": AUTO_REFILL_HMS}],
        "ams": {"tray_now": "1"}
    }));
    printer.poll(refill);
    printer
        .poll(json!({"gcode_state": "IDLE", "nozzle_temper": 25, "ams": {"tray_exist_bits": "4"}}));
    printer.assert_slots(None);
    assert_eq!(printer.refill_events().len(), 1);
}
