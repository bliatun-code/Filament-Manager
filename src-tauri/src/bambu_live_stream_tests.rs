use super::*;
use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
use crate::bambu_live::start_subscription;
use crate::bambu_live_authority::capture_bambu_live_poll_batch;
use crate::credential_store::CredentialStore;
use serde_json::json;
use std::sync::Arc;
use tokio::sync::{mpsc, Semaphore};

const TOPIC: &str = "device/TEST/report";

#[test]
fn feeder_warmup_accepts_split_reports_and_expires_at_subscription_or_execution_boundaries() {
    let at = |seconds| {
        (OffsetDateTime::UNIX_EPOCH + time::Duration::seconds(seconds))
            .format(&Rfc3339)
            .unwrap()
    };
    let deliver = |stream: &mut PendingReports,
                   previous: Option<&BambuLiveObservedStateRow>,
                   second: i64,
                   print: Value| {
        if let Some(next) = stream.merge(&json!({"print": print}), &at(second), previous) {
            stream.queue(next);
        }
        stream.take().unwrap()
    };
    let marker = |s: &BambuLiveObservedStateRow| {
        s.raw_payload_json.as_ref().unwrap()["_bfm_observed_fields"]["feeder_warmup_at"].clone()
    };
    let mut stream = PendingReports::new();
    let start = deliver(
        &mut stream,
        None,
        0,
        json!({"subtask_id":"11","gcode_state":"RUNNING"}),
    );
    let progress = deliver(&mut stream, Some(&start), 1, json!({"mc_percent":0}));
    assert!(marker(&progress).is_null());
    let warmup = deliver(&mut stream, Some(&progress), 2, json!({"layer_num":0}));
    assert_eq!(marker(&warmup), at(0));
    let printing = deliver(
        &mut stream,
        Some(&warmup),
        15,
        json!({"mc_percent":12,"layer_num":5}),
    );
    assert_eq!(marker(&printing), at(0));

    // Even a one-second disconnect could hide the feeding slot of the last layer.
    let mut reconnected = PendingReports::new();
    let cold_abort = deliver(
        &mut reconnected,
        Some(&printing),
        16,
        json!({"gcode_state":"FAILED"}),
    );
    assert!(marker(&cold_abort).is_null());

    let abort = deliver(
        &mut stream,
        Some(&printing),
        20,
        json!({"gcode_state":"FAILED","mc_percent":12}),
    );
    assert_eq!(marker(&abort), at(0));
    let mid_print = deliver(
        &mut stream,
        Some(&abort),
        30,
        json!({
            "subtask_id":"12","gcode_state":"RUNNING","mc_percent":55,"layer_num":0
        }),
    );
    assert!(marker(&mid_print).is_null());

    let mut quiet = PendingReports::new();
    let last = deliver(
        &mut quiet,
        None,
        0,
        json!({"gcode_state":"RUNNING","mc_percent":0,"layer_num":0}),
    );
    assert_eq!(marker(&last), at(0));
    let late = deliver(
        &mut quiet,
        Some(&last),
        181,
        json!({"gcode_state":"FAILED"}),
    );
    assert!(marker(&late).is_null());
}

#[test]
fn reconnected_blank_profile_keeps_first_clear_and_only_the_current_raw_confirmation() {
    use crate::bambu_live_observation::{current_blank_profile_at, has_blank_profile};
    let now = OffsetDateTime::now_utc();
    let clock = |ago| {
        (now - time::Duration::seconds(ago))
            .format(&Rfc3339)
            .unwrap()
    };
    let first = clock(1800);
    let packet = json!({"print":{"ams":{"tray_exist_bits":"f","ams":[{"id":"0","tray":[
        {"id":"2","tray_info_idx":"","tray_sub_brands":"","tray_type":"","tray_color":"FFFFFF00","tray_uuid":"","tag_uid":"0000"}
    ]}]}}});
    let mut initial = PendingReports::new();
    let s = initial.merge(&packet, &first, None).unwrap();
    assert!(has_blank_profile(&s, &s.trays[0]));
    assert_eq!(current_blank_profile_at(&s, &s.trays[0]), None);
    let saved = serde_json::from_value(serde_json::to_value(s).unwrap()).unwrap();
    let temp = json!({"print":{"nozzle_temper":21}});
    let mut connection = PendingReports::new();
    let heartbeat = connection.merge(&temp, &clock(30), Some(&saved)).unwrap();
    assert!(heartbeat.fresh_blank_profile_trays.is_empty());
    connection.queue(heartbeat);
    let seen = connection.take().unwrap();
    let confirmed = clock(20);
    let confirmation = connection.merge(&packet, &confirmed, Some(&seen)).unwrap();
    connection.queue(confirmation);
    let active = connection.take().unwrap();
    assert_eq!(
        current_blank_profile_at(&active, &active.trays[0]),
        Some((first.as_str(), confirmed.as_str()))
    );
    let mut probe = PendingReports::new();
    let repeated = probe.merge(&packet, &clock(9), Some(&active)).unwrap();
    probe.queue(repeated);
    let newest = clock(6);
    assert!(probe.merge(&packet, &newest, Some(&active)).is_none());
    assert!(probe.merge(&temp, &clock(2), Some(&active)).is_none());
    let batch = probe.take().unwrap();
    assert_eq!(
        current_blank_profile_at(&batch, &batch.trays[0]),
        Some((first.as_str(), newest.as_str()))
    );
    assert!(probe.merge(&temp, &clock(1), Some(&batch)).is_none());
    let heartbeat = probe.take().unwrap();
    assert!(has_blank_profile(&heartbeat, &heartbeat.trays[0]));
    assert_eq!(
        current_blank_profile_at(&heartbeat, &heartbeat.trays[0]),
        None
    );
}

fn frame(header: u8, topic: &str, print: Value) -> Vec<u8> {
    let mut body = Vec::from((topic.len() as u16).to_be_bytes());
    body.extend_from_slice(topic.as_bytes());
    body.extend(serde_json::to_vec(&json!({"print": print})).unwrap());
    let mut packet = vec![header];
    let mut remaining = body.len();
    loop {
        let byte = (remaining % 128) as u8;
        remaining /= 128;
        if remaining == 0 {
            packet.push(byte);
            break;
        }
        packet.push(byte | 128);
    }
    packet.extend(body);
    packet
}

fn printer() -> (tempfile::TempDir, PrinterObserver) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("printer.db").to_string_lossy().into_owned();
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.connection()
        .execute(
            "INSERT INTO printers (id, model, name) VALUES ('p', 'Bambu Lab P1S', 'Test')",
            [],
        )
        .unwrap();
    let config: BambuLiveIntegrationRow = serde_json::from_value(json!({
        "enabled": true, "host": "test.invalid", "printer_serial": "TEST",
    }))
    .unwrap();
    db.save_bambu_live_integration("p", &config).unwrap();
    let (authority, credentials, mut entries) =
        capture_bambu_live_poll_batch(&path, &CredentialStore::in_memory())
            .unwrap()
            .unwrap();
    (
        dir,
        PrinterObserver {
            db_path: path,
            authority,
            credentials,
            entry: entries.pop().unwrap(),
        },
    )
}

#[tokio::test]
async fn partial_frame_survives_cancelled_read_and_adjacent_frames() {
    let (mut peer, mut rx) = tokio::io::duplex(4096);
    let mut reader = MqttReader::new();
    let frames = [frame(0x30, TOPIC, json!({"mc_percent": 44})), vec![0xd0, 0]].concat();
    peer.write_all(&frames[..4]).await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(5), reader.next(&mut rx))
            .await
            .is_err()
    );
    peer.write_all(&frames[4..]).await.unwrap();
    let (header, payload) = reader.next(&mut rx).await.unwrap();
    assert_eq!(
        live_report(header, &payload, TOPIC).unwrap().unwrap()["print"]["mc_percent"],
        44
    );
    assert_eq!(reader.next(&mut rx).await.unwrap(), (0xd0, vec![]));
    let mut unsafe_len = [0x30, 0x81, 0x80, 0x40].as_slice();
    assert!(reader
        .next(&mut unsafe_len)
        .await
        .unwrap_err()
        .contains("1 MiB"));
}

#[tokio::test]
async fn streams_release_handshake_slots_and_cancel_queued_connections() {
    let permits = Arc::new(Semaphore::new(2));
    let release = Arc::new(Semaphore::new(0));
    let (stop, cancel) = watch::channel(false);
    let (ready, mut events) = mpsc::unbounded_channel();
    let mut workers = Vec::new();
    for _ in 0..5 {
        let (permits, release, ready, mut cancel) = (
            permits.clone(),
            release.clone(),
            ready.clone(),
            cancel.clone(),
        );
        workers.push(tokio::spawn(async move {
            let connected = start_subscription(&permits, &mut cancel, async {
                ready.send("connecting").unwrap();
                release.acquire().await.unwrap().forget();
            })
            .await;
            if connected.is_some() {
                ready.send("open").unwrap();
                cancel.changed().await.unwrap();
            }
        }));
    }
    assert_eq!(events.recv().await, Some("connecting"));
    assert_eq!(events.recv().await, Some("connecting"));
    assert!(events.try_recv().is_err());
    release.add_permits(1);
    assert_eq!(events.recv().await, Some("open"));
    assert_eq!(events.recv().await, Some("connecting"));
    release.add_permits(3);
    let mut open = 1;
    while open < 4 {
        if events.recv().await == Some("open") {
            open += 1;
        }
    }
    // Four established streams coexist despite the two-attempt cap.
    stop.send(true).unwrap();
    for worker in workers {
        tokio::time::timeout(Duration::from_secs(1), worker)
            .await
            .unwrap()
            .unwrap();
    }
}

#[test]
fn batched_progress_keeps_ams_coverage_until_finish_without_redating_telemetry() {
    use crate::bambu_live::tests::four_slot_rfid_delta_fixture;
    use crate::bambu_live_sync::enrich_with_match_status;

    let (db, _) = four_slot_rfid_delta_fixture();
    let printer = "printer_delta";
    let roll = "synthetic-roll-1";
    db.update_spool_weight(roll, Some(460), Some(460)).unwrap();
    let now = OffsetDateTime::now_utc();
    let at = |ago| {
        (now - time::Duration::seconds(ago))
            .format(&Rfc3339)
            .unwrap()
    };
    let ams = |percent| {
        json!({"tray_now":"1","ams":[{"id":"0","tray":[{
            "id":"1","tray_uuid":"synthetic-rfid-1","tray_type":"PLA","tray_weight":1000,"remain":percent
        }]}]})
    };
    let mut batch = PendingReports::new();
    let start = batch
        .merge(
            &json!({"print":{
                "gcode_state":"RUNNING","subtask_id":"31","mc_percent":2,"gcode_file":"test.3mf",
                "plate_idx":2,"ams":ams(46)
            }}),
            &at(350),
            None,
        )
        .unwrap();
    batch.queue(start);
    let mut start = batch.take().unwrap();
    start.job_details.as_mut().unwrap().print_plate = Some(
        serde_json::from_value(json!({
            "file_name":"test.3mf","content_sha256":"fixture","plate_index":2,
            "weight_g":7.68,"objects":[],"filaments":[{"filament_id":1,"used_g":7.68}]
        }))
        .unwrap(),
    );
    let mut last = enrich_with_match_status(&db, printer, start).unwrap();
    let seen = || {
        db.connection().query_row(
        "SELECT last_seen_at FROM printer_live_usage_sessions WHERE session_key='subtask:31'",
        [], |row| row.get::<_, String>(0)
    ).unwrap()
    };
    for (ago, percent) in [(270, 20), (185, 45), (100, 75)] {
        assert!(batch
            .merge(
                &json!({"print":{"mc_percent":percent}}),
                &at(ago),
                Some(&last)
            )
            .is_none());
        assert!(batch
            .merge(
                &json!({"print":{"nozzle_temper":219}}),
                &at(ago - 4),
                Some(&last)
            )
            .is_none());
        last = enrich_with_match_status(&db, printer, batch.take().unwrap()).unwrap();
        assert_eq!(seen(), at(ago));
    }
    let weight = batch
        .merge(&json!({"print":{"ams":ams(45)}}), &at(85), Some(&last))
        .unwrap();
    batch.queue(weight);
    last = enrich_with_match_status(&db, printer, batch.take().unwrap()).unwrap();
    assert_eq!(seen(), at(100));
    let finish = batch
        .merge(
            &json!({"print":{"gcode_state":"FINISH","mc_percent":100,"mc_remaining_time":0}}),
            &at(60),
            Some(&last),
        )
        .unwrap();
    batch.queue(finish);
    last = enrich_with_match_status(&db, printer, batch.take().unwrap()).unwrap();
    let settled: (i64,i64) = db.connection().query_row(
        "SELECT json_extract(payload_json,'$.covered_by_ams_g'),json_extract(payload_json,'$.inventory_debited_g')
         FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'", [], |r| Ok((r.get(0)?,r.get(1)?))
    ).unwrap();
    assert_eq!(settled, (8, 0));
    assert_eq!(
        db.get_spool_by_id(roll).unwrap().unwrap().remaining_g,
        Some(450)
    );

    let mut reconnected = PendingReports::new();
    let temperature = reconnected
        .merge(
            &json!({"print":{"nozzle_temper":215}}),
            &at(30),
            Some(&last),
        )
        .unwrap();
    reconnected.queue(temperature);
    let fresh = reconnected.take().unwrap();
    assert!(fresh.raw_payload_json.as_ref().unwrap()["_bfm_capture"]["job_report_at"].is_null());
    enrich_with_match_status(&db, printer, fresh).unwrap();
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
fn stream_coalesces_telemetry_and_preserves_usage_evidence_before_metadata() {
    let mut batch = PendingReports::new();
    let at = "2026-12-02T11:00:00Z";
    let stale = super::super::default_offline_state();
    let initial = batch.merge(&json!({"print":{"gcode_state":"RUNNING","subtask_id":"20","layer_num":1,"ams":{"tray_now":1}}}), at, Some(&stale)).unwrap();
    batch.queue(initial);
    let initial = batch.take().unwrap();
    assert!(batch
        .merge(
            &json!({"print":{"ams":{"tray_now":1},"nozzle_temper":203}}),
            at,
            Some(&initial)
        )
        .is_none());
    assert!(batch
        .merge(&json!({"print":{"layer_num":2}}), at, Some(&initial))
        .is_none());
    let pending = batch.take().unwrap();
    assert!(!pending.job_details_only);
    assert_eq!(pending.job_details.as_ref().unwrap().current_layer, Some(2));
    assert_eq!(
        pending.raw_payload_json.as_ref().unwrap()["_bfm_capture"]["supported_message_count"],
        2
    );
    assert!(batch
        .merge(&json!({"print":{"layer_num":3}}), at, Some(&pending))
        .is_none());
    assert!(batch.take().unwrap().job_details_only);

    // A fresh socket must drop even a recent online baseline.
    let mut another = PendingReports::new();
    let thermal = another
        .merge(&json!({"print":{"nozzle_temper":201}}), at, Some(&initial))
        .unwrap();
    assert_eq!(thermal.active_tray_index, None);
    assert!(thermal.job_details.is_none());
    assert!(thermal.subtask_id.is_none());
}

#[tokio::test]
async fn consecutive_job_and_feeder_edges_reach_sqlite_in_wire_order() {
    let (_temp, mut observer) = printer();
    let (mut peer, socket) = tokio::io::duplex(16384);
    let (stop, mut cancelled) = watch::channel(false);
    for packet in [
        frame(0x31, TOPIC, json!({"gcode_state":"FAILED"})),
        frame(0x38, TOPIC, json!({"gcode_state":"FAILED"})),
        frame(0x30, "device/OTHER/report", json!({"gcode_state":"FAILED"})),
        frame(
            0x30,
            TOPIC,
            json!({"gcode_state":"RUNNING","subtask_id":"a","ams":{"tray_now":0}}),
        ),
        frame(0x30, TOPIC, json!({"ams":{"tray_now":1}})),
        frame(
            0x30,
            TOPIC,
            json!({"gcode_state":"FAILED","subtask_id":"a"}),
        ),
        frame(
            0x30,
            TOPIC,
            json!({"gcode_state":"RUNNING","subtask_id":"b","ams":{"tray_now":2}}),
        ),
    ] {
        peer.write_all(&packet).await.unwrap();
    }
    drop(peer);
    let closed = read_reports(
        &mut observer,
        socket,
        MqttReader::new(),
        &mut cancelled,
        PING_INTERVAL,
    )
    .await
    .unwrap_err();
    assert!(closed.contains("closed"));
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let mut stmt = db.connection().prepare("SELECT event_type, payload_json FROM printer_live_events WHERE event_type IN ('LIVE_PRINT_STARTED','LIVE_PRINT_FINISHED','LIVE_ACTIVE_TRAY_CHANGED') ORDER BY rowid").unwrap();
    let events: Vec<(String, Value)> = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .unwrap()
        .map(|r| {
            let (ty, payload) = r.unwrap();
            (ty, serde_json::from_str(&payload).unwrap())
        })
        .collect();
    assert_eq!(
        events.iter().map(|(e, _)| e.as_str()).collect::<Vec<_>>(),
        [
            "LIVE_PRINT_STARTED",
            "LIVE_ACTIVE_TRAY_CHANGED",
            "LIVE_ACTIVE_TRAY_CHANGED",
            "LIVE_PRINT_FINISHED",
            "LIVE_PRINT_STARTED",
            "LIVE_ACTIVE_TRAY_CHANGED"
        ]
    );
    assert_eq!(events[2].1["active_tray_index"], 1);
    assert_eq!(events[5].1["active_tray_index"], 2);
    assert_eq!(
        db.get_bambu_live_integration("p")
            .unwrap()
            .unwrap()
            .observed_state
            .unwrap()
            .subtask_id
            .as_deref(),
        Some("b")
    );

    // An idle socket returns immediately on shutdown even with a partial frame.
    let (mut peer, socket) = tokio::io::duplex(128);
    peer.write_all(&[0x30, 20, 0]).await.unwrap();
    let reader = read_reports(
        &mut observer,
        socket,
        MqttReader::new(),
        &mut cancelled,
        PING_INTERVAL,
    );
    let trigger = async {
        tokio::task::yield_now().await;
        stop.send(true).unwrap();
    };
    let (closed, ()) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(1), reader),
        trigger
    );
    closed.unwrap().unwrap();
}

#[tokio::test]
async fn configuration_change_rejects_buffered_data_before_inventory_work() {
    let (_temp, mut observer) = printer();
    let db = FilamentDatabase::open(&observer.db_path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "CLIENT".into();
    settings.host_base_url = Some("https://different.invalid".into());
    db.save_library_sync_settings(&settings).unwrap();
    let (mut peer, socket) = tokio::io::duplex(4096);
    peer.write_all(&frame(
        0x30,
        TOPIC,
        json!({"gcode_state":"RUNNING","subtask_id":"123"}),
    ))
    .await
    .unwrap();
    let (_stop, mut cancelled) = watch::channel(false);
    read_reports(
        &mut observer,
        socket,
        MqttReader::new(),
        &mut cancelled,
        PING_INTERVAL,
    )
    .await
    .unwrap();
    assert!(db
        .get_bambu_live_integration("p")
        .unwrap()
        .unwrap()
        .observed_state
        .is_none());
    let events: i64 = db
        .connection()
        .query_row("SELECT COUNT(*) FROM printer_live_events", [], |r| r.get(0))
        .unwrap();
    assert_eq!(events, 0);
}

#[tokio::test]
async fn report_arriving_before_suback_is_delivered_first_after_success() {
    let a = frame(0x30, TOPIC, json!({"mc_percent":5}));
    let b = frame(0x30, TOPIC, json!({"mc_percent":6}));
    let bytes = [a.clone(), vec![0x90, 3, 0, 1, 0], b].concat();
    let mut input = bytes.as_slice();
    let mut reader = MqttReader::new();
    reader.await_subscription(&mut input).await.unwrap();
    for progress in [5, 6] {
        let (header, payload) = reader.next(&mut input).await.unwrap();
        assert_eq!(
            live_report(header, &payload, TOPIC).unwrap().unwrap()["print"]["mc_percent"],
            progress
        );
    }
    let bytes = [a, vec![0x90, 3, 0, 1, 0x80]].concat();
    assert!(MqttReader::new()
        .await_subscription(&mut bytes.as_slice())
        .await
        .is_err());
}

#[tokio::test]
async fn silent_printer_answers_keepalive_then_times_out_without_fake_telemetry() {
    use tokio::io::AsyncReadExt;
    let (_dir, mut observer) = printer();
    let (mut peer, socket) = tokio::io::duplex(128);
    let (_stop, mut cancel) = watch::channel(false);
    let monitor = read_reports(
        &mut observer,
        socket,
        MqttReader::new(),
        &mut cancel,
        Duration::from_millis(30),
    );
    let printer_pings = async {
        let mut packet = [0; 2];
        peer.read_exact(&mut packet).await.unwrap();
        assert_eq!(packet, [0xc0, 0]);
        peer.write_all(&[0xd0, 0]).await.unwrap();
        peer.read_exact(&mut packet).await.unwrap();
        assert_eq!(packet, [0xc0, 0]);
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(monitor, printer_pings)
    })
    .await
    .unwrap();
    assert!(result.unwrap_err().contains("keepalive"));
    assert!(observer.entry.config.observed_state.is_none());
}

#[tokio::test]
async fn completed_plate_download_is_saved_during_a_quiet_subscription_without_advancing_telemetry()
{
    let (_temp, mut observer) = printer();
    let (_tx, mut stop) = watch::channel(false);
    let at = "2026-12-03T00:14:48Z";
    let mut live = default_offline_state();
    live.online = true;
    live.mqtt_connected = true;
    live.last_seen_at = Some(at.to_owned());
    assert!(merge_poll_payload(
        &mut live,
        &json!({"print":{
            "gcode_state":"RUNNING", "gcode_file":"boat.3mf", "subtask_id":"99", "mc_percent":20
        }}),
        None
    ));
    observer.entry.config.observed_state = Some(live);
    let mut batch = PendingReports::new();
    let plate = serde_json::from_value(json!({"file_name":"boat.3mf", "content_sha256":"abc",
        "plate_index":1, "weight_g":11.39, "objects":[], "filaments":[]}))
    .unwrap();
    batch.plate_lookup = crate::bambu_live::plate_lookup::PlateLookup::from_download(
        "boat.3mf",
        None,
        tokio::spawn(async move { Ok(plate) }),
    );
    tokio::task::yield_now().await;
    assert!(batch.flush(&mut observer, &mut stop).await.unwrap());
    let observed = observer.entry.config.observed_state.as_ref().unwrap();
    assert_eq!(observed.last_seen_at.as_deref(), Some(at));
    assert_eq!(
        observed
            .job_details
            .as_ref()
            .unwrap()
            .print_plate
            .as_ref()
            .unwrap()
            .weight_g,
        11.39
    );
    assert!(!batch.plate_lookup.has_result());
}

#[tokio::test]
async fn same_filename_reprint_cannot_collect_the_prior_executions_completed_download() {
    let (_temp, observer) = printer();
    let (_tx, mut stop) = watch::channel(false);
    let mut batch = PendingReports::new();
    let old = batch.merge(
        &json!({"print":{"gcode_state":"RUNNING","subtask_id":"0",
                         "gcode_file":"boat.3mf","mc_percent":67,"layer_num":120,"total_layer_num":240}}),
        "2026-12-03T15:00:00Z",None).unwrap();
    batch.queue(old);
    let old = batch.take().unwrap();
    let mut new = batch.merge(
        &json!({"print":{"gcode_state":"RUNNING","subtask_id":"0",
                          "gcode_file":"boat.3mf","mc_percent":0,"layer_num":0,"total_layer_num":240}}),
        "2026-12-03T15:00:15Z",Some(&old)).expect("the physical restart flushes immediately");
    // Stop after the first status of the reprint. A pending download from the old run
    // must neither be accepted now nor become its terminal estimate.
    new.gcode_state = Some("STOPPED".into());
    let wrong = serde_json::from_value(json!({"file_name":"boat.3mf","content_sha256":"old-slice",
        "plate_index":1,"weight_g":7.68,"objects":[],"filaments":[]}))
    .unwrap();
    let mut lookup = crate::bambu_live::plate_lookup::PlateLookup::from_download(
        "boat.3mf",
        Some(240),
        tokio::spawn(async move { Ok(wrong) }),
    );
    lookup
        .update(&mut new, Some(&old), &observer, &mut stop)
        .await;
    assert!(new.job_details.unwrap().print_plate.is_none());
}

#[tokio::test]
async fn later_layer_report_invalidates_an_inflight_plate_selection() {
    let (_temp, observer) = printer();
    let (_tx, mut cancel) = watch::channel(false);
    let mut batch = PendingReports::new();
    let first = batch
        .merge(
            &json!({"print":{"gcode_state":"RUNNING","gcode_file":"all.3mf","mc_percent":9}}),
            "2026-12-03T02:14:27Z",
            None,
        )
        .unwrap();
    batch.queue(first);
    let first = batch.take().unwrap();
    let mut next = batch
        .merge(
            &json!({"print":{"total_layer_num":286}}),
            "2026-12-03T02:14:28Z",
            Some(&first),
        )
        .expect("new layer count must trigger an immediate lookup");
    assert_eq!(next.job_details.as_ref().unwrap().total_layers, Some(286));
    assert_eq!(
        next.job_details.as_ref().unwrap().gcode_file.as_deref(),
        Some("all.3mf")
    );

    // The original download is already complete when the new evidence arrives.
    // A terminal report makes any accidentally retained result visible immediately.
    next.gcode_state = Some("FINISH".into());
    let stale = serde_json::from_value(json!({"file_name":"all.3mf", "content_sha256":"digest",
        "plate_index":1, "weight_g":60.43, "objects":[], "filaments":[]}))
    .unwrap();
    let mut lookup = crate::bambu_live::plate_lookup::PlateLookup::from_download(
        "all.3mf",
        None,
        tokio::spawn(async move { Ok(stale) }),
    );
    lookup
        .update(&mut next, Some(&first), &observer, &mut cancel)
        .await;
    assert!(next.job_details.unwrap().print_plate.is_none());
}

#[tokio::test]
async fn late_explicit_index_confirms_or_replaces_the_layer_match() {
    let (_temp, observer) = printer();
    for reported_index in [1, 2] {
        let (_stop, mut cancel) = watch::channel(true);
        let mut running = default_offline_state();
        running.online = true;
        running.mqtt_connected = true;
        running.last_seen_at = Some("2026-12-03T02:16:52Z".into());
        assert!(merge_poll_payload(
            &mut running,
            &json!({"print":{
                "gcode_state":"RUNNING", "gcode_file":"all.3mf", "total_layer_num":286, "mc_percent":10,
            }}),
            None
        ));
        running.job_details.as_mut().unwrap().print_plate = Some(
            serde_json::from_value(json!({
                "file_name":"all.3mf","content_sha256":"digest","plate_index":2,
                "weight_g":7.68, "objects":[], "filaments":[]
            }))
            .unwrap(),
        );
        let mut next = running.clone();
        assert!(merge_poll_payload(
            &mut next,
            &json!({"print":{"plate_idx":reported_index}}),
            Some(&running)
        ));
        let mut lookup = crate::bambu_live::plate_lookup::PlateLookup::from_download(
            "all.3mf",
            Some(286),
            tokio::spawn(std::future::pending()),
        );
        lookup
            .update(&mut next, Some(&running), &observer, &mut cancel)
            .await;
        let job = next.job_details.unwrap();
        assert_eq!(job.plate_index, Some(reported_index));
        assert_eq!(
            job.print_plate.map(|p| p.weight_g),
            (reported_index == 2).then_some(7.68)
        );
    }
}

#[tokio::test]
async fn aborted_print_collects_pending_ftps_estimate_before_closing_the_job() {
    use crate::bambu_live::plate_lookup::PlateLookup;
    use crate::bambu_live_observation::is_live_print_running;
    let (_temp, observer) = printer();
    let (_stop, mut cancel) = watch::channel(false);
    let mut running = default_offline_state();
    running.online = true;
    running.mqtt_connected = true;
    running.last_seen_at = Some("2026-12-03T00:14:00Z".into());
    assert!(merge_poll_payload(
        &mut running,
        &json!({"print":{"gcode_state":"RUNNING", "gcode_file":"boat.3mf", "subtask_id":"99", "mc_percent":50, "nozzle_temper":210}}),
        None
    ));
    let mut aborted = running.clone();
    aborted.last_seen_at = Some("2026-12-03T00:15:00Z".into());
    assert!(merge_poll_payload(
        &mut aborted,
        &json!({"print":{"gcode_state":"ABORTED"}}),
        Some(&running)
    ));
    assert!(!is_live_print_running(&aborted));
    let (release, download) = tokio::sync::oneshot::channel();
    let mut lookup = PlateLookup::from_download(
        "boat.3mf",
        None,
        tokio::spawn(async move { download.await.map_err(|_| "download closed".to_owned()) }),
    );
    let plate = serde_json::from_value(json!({"file_name":"boat.3mf", "content_sha256":"abc",
        "plate_index":1, "weight_g":11.39, "objects":[], "filaments":[]}))
    .unwrap();
    {
        let closing = lookup.update(&mut aborted, Some(&running), &observer, &mut cancel);
        tokio::pin!(closing);
        tokio::select! {
            biased;
            () = &mut closing => panic!("closed the aborted job before its pending plate read"),
            () = std::future::ready(()) => {}
        }
        release.send(plate).unwrap();
        closing.await;
    }
    assert_eq!(
        aborted.job_details.unwrap().print_plate.unwrap().weight_g,
        11.39
    );
}

#[path = "bambu_live_startup_feeder_tests.rs"]
mod startup_feeder_tests;

#[test]
fn full_finish_survives_a_temperature_delta_only_as_model_evidence() {
    fn deliver(
        batch: &mut PendingReports,
        previous: Option<&BambuLiveObservedStateRow>,
        packet: Value,
        at: &str,
    ) -> BambuLiveObservedStateRow {
        if let Some(next) = batch.merge(&json!({"print":packet}), at, previous) {
            batch.queue(next);
        }
        batch.take().unwrap()
    }
    let mut batch = PendingReports::new();
    let name = "Fixture_Mount_Pair";
    let full = json!({"command":"push_status","gcode_state":"FINISH","mc_percent":100,"mc_remaining_time":0,
        "subtask_id":"1000000042","subtask_name":name,"gcode_file":"","layer_num":60,"total_layer_num":60});
    let finish = deliver(&mut batch, None, full, "2026-12-07T03:00:01Z");
    let heartbeat = json!({"command":"push_status","bed_temper":25.0});
    let quiet = deliver(
        &mut batch,
        Some(&finish),
        heartbeat.clone(),
        "2026-12-07T03:00:21Z",
    );
    assert_eq!(quiet.gcode_state, None);
    assert_eq!(quiet.progress_percent, None);
    assert_eq!(quiet.subtask_name.as_deref(), Some(name));
    let raw = quiet.raw_payload_json.as_ref().unwrap();
    assert_eq!(
        raw["_bfm_completed_model"]["file"],
        "Fixture_Mount_Pair.3mf"
    );
    assert_eq!(raw["_bfm_completed_model"]["layers"], 60);
    let change = deliver(
        &mut batch,
        Some(&quiet),
        json!({"gcode_state":"PREPARE","mc_percent":0,"subtask_name":name}),
        "2026-12-07T03:01:00Z",
    );
    assert!(change
        .raw_payload_json
        .as_ref()
        .unwrap()
        .get("_bfm_completed_model")
        .is_none());
    // A fresh subscription with a name or a timestamp alone cannot certify a success.
    let mut missing_finish = PendingReports::new();
    let name_only = deliver(
        &mut missing_finish,
        None,
        json!({"subtask_name":name,"subtask_id":"1000000042","bed_temper":25.0}),
        "2026-12-07T03:02:00Z",
    );
    assert!(name_only
        .raw_payload_json
        .as_ref()
        .unwrap()
        .get("_bfm_completed_model")
        .is_none());
}
