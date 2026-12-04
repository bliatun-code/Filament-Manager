use super::make_inventory_spool;
use crate::backend::filament_database::{
    BambuLiveIntegrationRow, FilamentDatabase, ManualMasterInput,
};
use crate::bambu_live::plate_archive::parse_archive;
use crate::bambu_live::plate_lookup::PlateLookup;
use crate::bambu_live::PrinterObserver;
use crate::bambu_live_authority::capture_bambu_live_poll_batch;
use crate::bambu_live_observation::{
    default_offline_state, merge_idle_observation, merge_poll_payload,
};
use crate::credential_store::CredentialStore;
use serde_json::{json, Value};
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, ZipWriter};

const A2: &str = "replay_ams_1_slot_2";

fn offline_printer(
    spool_id: &str,
    rfid: &str,
    grams: i64,
) -> (tempfile::TempDir, FilamentDatabase, PrinterObserver) {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("offline.db").to_str().unwrap().to_owned();
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("replay", "Bambu Lab P1S", "Replay", 1, 4)
        .unwrap();
    let mut spool = make_inventory_spool(spool_id, Some(rfid)).spool;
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
    spool.current_weight_g = Some(grams);
    spool.remaining_g = Some(grams);
    db.insert_spool(&spool).unwrap();
    db.assign_spool_to_ams_slot("replay", A2, Some(spool_id), None, None, false)
        .unwrap();
    let config: BambuLiveIntegrationRow = serde_json::from_value(json!({"enabled":true})).unwrap();
    db.save_bambu_live_integration("replay", &config).unwrap();
    let (authority, credentials, mut entries) =
        capture_bambu_live_poll_batch(&path, &CredentialStore::in_memory())
            .unwrap()
            .unwrap();
    let observer = PrinterObserver {
        db_path: path,
        authority,
        credentials,
        entry: entries.pop().unwrap(),
    };
    (tmp, db, observer)
}

async fn replay(
    report: &Value,
    running: &Value,
    archive: &[u8],
    spool_id: &str,
    rfid: &str,
    grams: i64,
    tail: &[Value],
) {
    let (_tmp, db, mut observer) = offline_printer(spool_id, rfid, grams);
    let (_sender, mut stop) = tokio::sync::watch::channel(false);

    let mut state = default_offline_state();
    state.online = true;
    state.mqtt_connected = true;
    state.last_seen_at = Some(report["utc"].as_str().unwrap().to_owned());
    assert!(merge_poll_payload(&mut state, &report["payload"], None));
    assert_eq!(state.active_ams_index, Some(0));
    assert_eq!(state.active_tray_index, Some(1));
    let first = observer.save_report(state, &stop).unwrap().unwrap();
    observer.entry.config.observed_state = Some(first.clone());
    let details = first.job_details.as_ref().unwrap();
    assert_eq!(details.total_layers, Some(286));
    assert!(details.plate_index.is_none() && details.tray_mapping.is_none());
    let file = details.gcode_file.as_deref().unwrap();
    let plate = parse_archive(file, details.plate_index, details.total_layers, archive).unwrap();
    assert_eq!(plate.plate_index, 2);
    assert_eq!(plate.weight_g, 7.68);
    assert_eq!(plate.objects.len(), 3);
    assert!(plate.objects.iter().all(|obj| obj
        .name
        .as_deref()
        .unwrap_or_default()
        .to_lowercase()
        .contains("screw")));
    let used: Vec<_> = plate.filaments.iter().filter(|f| f.used_g > 0.0).collect();
    assert_eq!(used.len(), 1);
    assert_eq!(
        (used[0].filament_id, used[0].used_g, used[0].used_m),
        (2, 7.68, Some(3.07))
    );
    let mut lookup = PlateLookup::from_download(
        file,
        details.total_layers,
        tokio::spawn(async { Ok(plate) }),
    );
    tokio::task::yield_now().await;
    let mut enriched = first.clone();
    lookup
        .update(&mut enriched, Some(&first), &observer, &mut stop)
        .await;
    let preheated = observer.save_report(enriched, &stop).unwrap().unwrap();
    observer.entry.config.observed_state = Some(preheated.clone());
    assert_eq!(
        preheated
            .job_details
            .as_ref()
            .unwrap()
            .print_plate
            .as_ref()
            .unwrap()
            .plate_index,
        2
    );
    let mut hot = default_offline_state();
    hot.online = true;
    hot.mqtt_connected = true;
    hot.last_seen_at = Some(running["utc"].as_str().unwrap().to_owned());
    assert!(merge_poll_payload(
        &mut hot,
        &running["payload"],
        Some(&preheated)
    ));
    lookup
        .update(&mut hot, Some(&preheated), &observer, &mut stop)
        .await;
    observer.save_report(hot, &stop).unwrap().unwrap();
    let saved = db
        .get_bambu_live_integration("replay")
        .unwrap()
        .unwrap()
        .observed_state
        .unwrap();
    let tray = saved
        .trays
        .iter()
        .find(|t| t.ams_index == Some(0) && t.tray_index == 1)
        .unwrap();
    // Keep the private physical identity out of assertion diagnostics.
    assert!(tray.matched_inventory_spool_id.as_deref() == Some(spool_id));
    assert_eq!(tray.matched_inventory_mode.as_deref(), Some("exact_rfid"));
    assert_eq!(
        tray.file_filament.as_ref().unwrap().material.as_deref(),
        Some("ABS")
    );
    assert_eq!(
        saved
            .job_details
            .as_ref()
            .unwrap()
            .print_plate
            .as_ref()
            .unwrap()
            .plate_index,
        2
    );

    let overview = db.get_printer_overview("replay").unwrap().unwrap();
    assert!(overview
        .slots
        .iter()
        .filter(|s| s.slot_id != A2)
        .all(|s| s.spool_id.is_none()));
    assert!(overview
        .slots
        .iter()
        .any(|s| s.slot_id == A2 && s.spool_id.as_deref() == Some(spool_id)));
    assert_eq!(
        db.get_spool_by_id(spool_id).unwrap().unwrap().remaining_g,
        Some(grams)
    );
    let (evidence, charged): (String,i64) = db.connection().query_row(
        "SELECT plate_evidence_json, total_used_g FROM printer_live_usage_sessions WHERE printer_id='replay' AND status='RUNNING'",
        [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    let evidence: Value = serde_json::from_str(&evidence).unwrap();
    assert_eq!(evidence["plan"]["total_mg"], 7680);
    let feeders = evidence["feeders"].as_object().unwrap();
    assert!(feeders.len() == 1 && feeders.get(A2) == Some(&json!([spool_id])));
    assert_eq!(charged, 0);

    if tail.is_empty() {
        return;
    }
    let mut previous = saved;
    for sample in tail {
        observer.entry.config.observed_state = Some(previous.clone());
        let mut next = default_offline_state();
        next.online = true;
        next.mqtt_connected = true;
        next.last_seen_at = Some(sample["utc"].as_str().unwrap().to_owned());
        assert!(merge_poll_payload(
            &mut next,
            &sample["payload"],
            Some(&previous)
        ));
        let mut next = merge_idle_observation(Some(&previous), next);
        lookup
            .update(&mut next, Some(&previous), &observer, &mut stop)
            .await;
        previous = observer.save_report(next, &stop).unwrap().unwrap();
    }
    let conn = db.connection();
    let sessions: i64 = conn
        .query_row(
            "SELECT count(*) FROM printer_live_usage_sessions",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(sessions, 1, "one physical print must leave one session");
    let (used, estimate): (i64, i64) = conn.query_row(
        "SELECT total_used_g,plate_estimated_mg FROM printer_live_usage_sessions WHERE status='COMPLETED' AND success=1 AND plate_usage_source='plate'",
        [], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!((used, estimate), (8, 7680));
    let (entries, spool_grams, plate_mg): (i64, i64, i64) = conn.query_row(
        "SELECT count(*),sum(used_g),sum(plate_added_mg) FROM printer_live_usage_session_spools WHERE spool_id=?1",
        [spool_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!((entries, spool_grams, plate_mg), (1, 8, 7680));
    let charges: i64 = conn
        .query_row(
            "SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(charges, 1);
    assert_eq!(
        db.get_spool_by_id(spool_id).unwrap().unwrap().remaining_g,
        Some(grams - 8)
    );
}

fn two_plate_archive() -> Vec<u8> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    archive
        .start_file("Metadata/slice_info.config", options)
        .unwrap();
    archive.write_all(br##"<config>
      <plate><metadata key="index" value="1"/><metadata key="weight" value="60.43"/><filament id="3" type="PLA" tray_info_idx="GFA10" color="#FFFFFF" used_g="60.43" used_m="20.76"/></plate>
      <plate><metadata key="index" value="2"/><metadata key="weight" value="7.68"/><object name="screw.stl"/><object name="screw_base.stl"/><object name="screw_mount.stl"/><filament id="2" type="ABS" tray_info_idx="GFB00" color="#FFC72C" used_g="7.68" used_m="3.07"/></plate>
    </config>"##).unwrap();
    for (index, layers) in [(1, 445), (2, 286)] {
        archive
            .start_file(format!("Metadata/plate_{index}.gcode"), options)
            .unwrap();
        writeln!(
            archive,
            "; HEADER_BLOCK_START\n; total layer number: {layers}\n; HEADER_BLOCK_END"
        )
        .unwrap();
    }
    archive.finish().unwrap().into_inner()
}

#[tokio::test]
async fn local_tripod_without_plate_id_links_screw_plate_to_exact_ams_roll() {
    let tag = "ABCDABCDABCDABCDABCDABCDABCDABCD";
    let report = json!({"utc":"2026-12-03T02:14:27Z","payload":{"print":{
        "gcode_state":"RUNNING","print_type":"local","gcode_file":"tripod.gcode.3mf","subtask_name":"tripod.gcode.3mf",
        "project_id":"0","profile_id":"0","task_id":"0","subtask_id":"0","mc_percent":9,"mc_remaining_time":55,
        "layer_num":0,"total_layer_num":286,"nozzle_temper":139.97,
        "ams":{"tray_now":"1","tray_pre":"1","tray_tar":"1","tray_exist_bits":"f","tray_reading_bits":"0",
        "ams":[{"id":"0","tray":[{"id":"1","tray_uuid":tag,"tag_uid":"9000000000001111","tray_type":"ABS",
        "tray_info_idx":"GFB00","tray_id_name":"B00-Y1","tray_sub_brands":"ABS","tray_color":"FFC72CFF","remain":46,"tray_weight":"1000"}]}]},
        "vt_tray":{"id":"254","tray_type":"","tray_info_idx":"","tray_color":"FFFFFF00","tray_weight":"0","remain":0}
    }}});
    let mut running = report.clone();
    running["utc"] = json!("2026-12-03T02:16:52Z");
    let active = &mut running["payload"]["print"];
    active["layer_num"] = json!(1);
    active["mc_percent"] = json!(10);
    active["nozzle_temper"] = json!(260.56);
    let mut near_end = running.clone();
    near_end["utc"] = json!("2026-12-03T03:09:15Z");
    let status = &mut near_end["payload"]["print"];
    status["mc_percent"] = json!(95);
    status["mc_remaining_time"] = json!(2);
    status["layer_num"] = json!(259);
    status["ams"]["ams"][0]["tray"][0]["remain"] = json!(49);
    let mut finish = near_end.clone();
    finish["utc"] = json!("2026-12-03T03:12:34Z");
    let status = &mut finish["payload"]["print"];
    status["gcode_state"] = json!("FINISH");
    status["mc_percent"] = json!(100);
    status["mc_remaining_time"] = json!(0);
    status["layer_num"] = json!(286);
    status["ams"]["tray_now"] = json!("255");
    let mut duplicate = finish.clone();
    duplicate["utc"] = json!("2026-12-03T03:12:35Z");
    let tail = [
        near_end,
        json!({"utc":"2026-12-03T03:09:17Z","payload":{"print":{"nozzle_temper":270}}}),
        finish,
        duplicate,
    ];
    replay(
        &report,
        &running,
        &two_plate_archive(),
        "test-yellow-roll",
        tag,
        460,
        &tail,
    )
    .await;
}

/// The optional offline input records only this job and its already cached inventory binding.
#[tokio::test]
#[ignore = "requires a private, previously saved Tripod report, archive and matching inventory row"]
async fn saved_tripod_archive_and_actual_inventory_binding() {
    let input =
        std::fs::read(std::env::var_os("FM_TRIPOD_REPLAY_INPUT").expect("offline fixture path"))
            .unwrap();
    let input: Value = serde_json::from_slice(&input).unwrap();
    let archive = std::fs::read(input["archive_path"].as_str().unwrap()).unwrap();
    replay(
        &input["report"],
        &input["running"],
        &archive,
        input["spool_id"].as_str().unwrap(),
        input["rfid"].as_str().unwrap(),
        input["remaining_g"].as_i64().unwrap(),
        input["tail"].as_array().map_or(&[], Vec::as_slice),
    )
    .await;
}

#[test]
#[ignore = "requires the private, previously saved A2 reread observation sequence"]
fn saved_a2_reread_reaches_inventory_and_host_overview_once() {
    use crate::app_services::CompanionService;
    use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

    let path = std::env::var_os("FM_A2_REREAD_OBSERVATIONS").expect("offline observation fixture");
    let capture: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let rows = capture["obs"].as_array().unwrap();
    assert_eq!(rows.len(), 10);
    let clock = |row: &Value| {
        OffsetDateTime::parse(row["observert_utc"].as_str().unwrap(), &Rfc3339).unwrap()
    };
    // Keep the recorded intervals while replaying within the production freshness window.
    let end = clock(rows.last().unwrap());
    let anchor = OffsetDateTime::now_utc() - Duration::seconds(3);
    let roll = "fixture-roll";
    let tag = "fixture-rfid";
    let (_tmp, db, mut observer) = offline_printer(roll, tag, 480);
    let (_sender, stop) = tokio::sync::watch::channel(false);
    let host = CompanionService::new(observer.db_path.clone());
    let mut history = Vec::new();
    for row in rows {
        let at = (anchor - (end - clock(row))).format(&Rfc3339).unwrap();
        let busy = row["lesing_pågår"].as_bool().unwrap();
        let loaded = row["rull_tilstede"].as_bool().unwrap();
        let grams = row["AMS_g"].as_i64();
        assert_eq!(loaded, row["eksakt_rfid"].as_bool().unwrap());
        let tray = match grams {
            Some(g) => {
                json!({"id":"1","tray_uuid":tag,"tray_type":"ABS","tray_weight":1000,"remain":g/10})
            }
            None => json!({"id":"1"}),
        };
        // The capture records normalized tray values. Reconstruct the corresponding P1S
        // report fields with a synthetic identity, retaining order, mask transitions and time.
        let print = json!({"ams":{"tray_reading_bits":if busy{"2"}else{"0"},"ams":[{"id":"0","tray":[tray]}]}});
        let previous = observer.entry.config.observed_state.as_ref();
        let mut state = default_offline_state();
        state.online = true;
        state.mqtt_connected = true;
        state.last_seen_at = Some(at);
        assert!(merge_poll_payload(
            &mut state,
            &json!({"print":print}),
            previous
        ));
        let state = merge_idle_observation(previous, state);
        observer.entry.config.observed_state = observer.save_report(state, &stop).unwrap();
        assert!(observer.entry.config.observed_state.is_some());

        let overview = host.list_printer_overview().unwrap().remove(0);
        let slot = overview.slots.iter().find(|s| s.slot_id == A2).unwrap();
        assert_eq!(slot.spool_id.as_deref(), Some(roll));
        assert_eq!(slot.live_loaded, Some(loaded));
        assert_eq!(slot.live_remaining_grams, grams);
        let expected = if grams == Some(490) && !busy {
            490
        } else {
            480
        };
        assert_eq!(slot.spool_remaining_g, Some(expected));
        assert_eq!(
            db.get_spool_by_id(roll).unwrap().unwrap().current_weight_g,
            Some(expected)
        );
        assert_eq!(overview.usage.total_used_g, 0);
        history.push(expected);
    }
    assert_eq!(history, [480, 480, 480, 480, 480, 480, 480, 490, 490, 490]);
    let totals:(i64,i64,i64,i64,i64)=db.connection().query_row(
        "SELECT (SELECT count(*) FROM printer_live_usage_sessions),(SELECT count(*) FROM print_jobs),
            (SELECT count(*) FROM weight_readings WHERE source='BAMBU_AMS' AND grams=490),
            (SELECT count(*) FROM printer_live_events WHERE json_extract(payload_json,'$.reason')='confirmed_ams_discrepancy'
              AND json_extract(payload_json,'$.stock_delta_g')=10 AND json_extract(payload_json,'$.usage_recorded_grams')=0
              AND json_extract(payload_json,'$.rfid_read_started_at') IS NOT NULL
              AND json_extract(payload_json,'$.rfid_read_completed_at') IS NOT NULL),
            (SELECT count(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED')",
        [],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap();
    assert_eq!(totals, (0, 0, 1, 1, 0));
}
