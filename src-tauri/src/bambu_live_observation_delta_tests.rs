use super::*;

const FIRST: &str = "2026-11-30T15:00:00Z";
const EMPTY: &str = "2026-11-30T15:00:20Z";
const LATER: &str = "2026-11-30T15:00:40Z";

fn poll() -> BambuLiveObservedStateRow {
    BambuLiveObservedStateRow {
        online: true,
        mqtt_connected: true,
        ..default_offline_state()
    }
}

fn receive(
    state: &mut BambuLiveObservedStateRow,
    previous: Option<&BambuLiveObservedStateRow>,
    at: &str,
    print: Value,
) {
    state.last_seen_at = Some(at.to_owned());
    assert!(merge_poll_payload(
        state,
        &json!({"print": print}),
        previous
    ));
}

#[test]
fn closed_job_fields_stay_hidden_on_refresh_and_restart_despite_new_mqtt_reports() {
    use crate::backend::database_printer_usage_sessions::LiveUsageSessionInput;
    use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
    use crate::bambu_live_sync::printer_display_integrations;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("printer.db");
    let db = FilamentDatabase::open(&path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p1s", "Bambu Lab P1S", "Test printer", 1, 4)
        .unwrap();
    let session = LiveUsageSessionInput {
        printer_id: "p1s",
        session_key: "subtask:1",
        job_name: Some("Completed plate"),
        print_type: Some("cloud"),
        observed_at: Some("2026-12-02T13:04:24+01:00"),
    };
    db.touch_live_usage_session(session).unwrap();
    let mut job = poll();
    receive(
        &mut job,
        None,
        "2026-12-02T13:04:24+01:00",
        json!({"gcode_state":"PREPARE","print_type":"cloud"}),
    );
    receive(
        &mut job,
        None,
        "2026-12-02T14:03:27+01:00",
        json!({"mc_percent":92}),
    );
    receive(
        &mut job,
        None,
        "2026-12-02T14:05:22+01:00",
        json!({"mc_remaining_time":2}),
    );
    db.finish_live_usage_session("p1s", "subtask:1", Some("2026-12-02T14:10:26+01:00"), true)
        .unwrap();
    let mut delta = poll();
    receive(
        &mut delta,
        Some(&job),
        "2026-12-02T22:42:47+01:00",
        json!({"command":"push_status","nozzle_temper":25.84}),
    );
    let merged = merge_idle_observation(Some(&job), delta);
    assert_eq!(merged.gcode_state.as_deref(), Some("PREPARE"));
    let mut config: BambuLiveIntegrationRow =
        serde_json::from_value(json!({"enabled":true})).unwrap();
    config.observed_state = Some(merged.clone());
    db.save_bambu_live_integration("p1s", &config).unwrap();
    let display = |db: &FilamentDatabase| {
        db.with_read_transaction(printer_display_integrations)
            .unwrap()
            .remove(0)
            .config
            .observed_state
            .unwrap()
    };
    let assert_closed = |db: &FilamentDatabase| {
        let observed = display(db);
        assert_eq!(
            (
                observed.gcode_state,
                observed.progress_percent,
                observed.remaining_minutes
            ),
            (None, None, None)
        );
        assert!(observed.online && observed.mqtt_connected);
        assert_eq!(observed.nozzle_temp_c, Some(25.84));
        assert_eq!(observed.last_seen_at, merged.last_seen_at);
    };
    assert_closed(&db);
    drop(db);
    let db = FilamentDatabase::open(&path).unwrap();
    assert_closed(&db);
    assert_eq!(
        db.list_bambu_live_integrations().unwrap()[0]
            .config
            .observed_state
            .as_ref(),
        Some(&merged)
    );

    // A new job can report just its phase first, before it creates a usage session.
    let mut previous = merged;
    for (phase, at) in [
        ("RUNNING", "2026-12-02T23:00:00+01:00"),
        ("PAUSE", "2026-12-02T23:01:00+01:00"),
    ] {
        let mut delta = poll();
        receive(
            &mut delta,
            Some(&previous),
            at,
            json!({"gcode_state":phase}),
        );
        previous = merge_idle_observation(Some(&previous), delta);
        config.observed_state = Some(previous.clone());
        db.save_bambu_live_integration("p1s", &config).unwrap();
        let observed = display(&db);
        assert_eq!(observed.gcode_state.as_deref(), Some(phase));
        assert_eq!(
            (observed.progress_percent, observed.remaining_minutes),
            (None, None)
        );
    }

    // Rolling over a session can close the previous job and open its successor at the same instant.
    db.touch_live_usage_session(LiveUsageSessionInput {
        printer_id: "p1s",
        session_key: "subtask:2",
        job_name: None,
        print_type: None,
        observed_at: Some("2026-12-02T23:01:00+01:00"),
    })
    .unwrap();
    assert_eq!(db.last_closed_print_at_if_idle("p1s").unwrap(), None);
    assert_eq!(display(&db).gcode_state.as_deref(), Some("PAUSE"));
}

#[test]
fn running_and_paused_job_evidence_survives_unrelated_deltas_between_updates() {
    for phase in ["RUNNING", "PAUSE"] {
        let mut job = poll();
        receive(
            &mut job,
            None,
            FIRST,
            json!({"gcode_state":phase,"mc_percent":42,"mc_remaining_time":17}),
        );
        let mut delta = poll();
        receive(
            &mut delta,
            Some(&job),
            "2026-11-30T15:20:00Z",
            json!({"hms":[]}),
        );
        let mut shown = merge_idle_observation(Some(&job), delta);
        hide_finished_job_fields(&mut shown, "2026-11-30T14:00:00Z");
        assert_eq!(shown.gcode_state.as_deref(), Some(phase));
        assert_eq!(
            (shown.progress_percent, shown.remaining_minutes),
            (Some(42), Some(17))
        );
    }
}

#[test]
fn a_late_progress_report_cannot_revive_a_terminal_job() {
    let mut job = poll();
    receive(&mut job, None, FIRST, json!({"gcode_state":"FINISH"}));
    receive(&mut job, None, LATER, json!({"mc_percent":100}));
    hide_finished_job_fields(&mut job, EMPTY);
    assert_eq!(job.gcode_state.as_deref(), Some("FINISH"));
}

fn initial_trays() -> BambuLiveObservedStateRow {
    let mut state = poll();
    receive(
        &mut state,
        None,
        FIRST,
        json!({"ams": {"ams": [
            {"id": "0", "tray": [
                {"id": "1", "tag_uid": "SOURCE", "tray_uuid": "SOURCE_UUID", "chip_id": "CHIP", "tray_weight": "1000", "remain": 1},
                {"id": "2", "tag_uid": "BACKUP", "tray_weight": "1000", "remain": 93}
            ]},
            {"id": "1", "tray": [{"id": "1", "tag_uid": "SECOND_UNIT"}]}
        ]}}),
    );
    state
}

fn tray(state: &BambuLiveObservedStateRow, unit: i64, slot: i64) -> &BambuLiveObservedTrayRow {
    state
        .trays
        .iter()
        .find(|row| row.ams_index == Some(unit) && row.tray_index == slot)
        .unwrap()
}

#[test]
fn global_mask_only_clears_the_source_and_preserves_other_rfids_and_timestamps() {
    let previous = initial_trays();
    let mut next = poll();
    // Unit 1/slot 2 is bit 5. Unit 0/slot 3 is bit 2.
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams": {"tray_exist_bits": "24"}}),
    );
    // A sparse array later in this burst reports only the other AMS.
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams": {"ams": [{"id":"1","tray":[{"id":"1","tray_type":"PLA"}]}]}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    assert_eq!(next.trays.len(), 3);
    let source = tray(&next, 0, 1);
    assert!(!source.loaded);
    assert!(
        source.observed_rfid_tag.is_none()
            && source.tray_uuid.is_none()
            && source.chip_id.is_none()
    );
    assert!(source.remaining_grams.is_none() && source.last_weight_seen_at.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, source), Some(EMPTY));
    assert_eq!(source.empty_observation_count, Some(1));
    let backup = tray(&next, 0, 2);
    assert_eq!(backup.observed_rfid_tag.as_deref(), Some("BACKUP"));
    assert_eq!(backup.remaining_grams, Some(930));
    assert_eq!(backup.last_identity_seen_at.as_deref(), Some(FIRST));
    assert_eq!(backup.last_weight_seen_at.as_deref(), Some(FIRST));
    assert_eq!(
        tray(&next, 1, 1).observed_rfid_tag.as_deref(),
        Some("SECOND_UNIT")
    );

    let mut heartbeat = poll();
    receive(&mut heartbeat, Some(&next), LATER, json!({"bed_temper":40}));
    let heartbeat = merge_idle_observation(Some(&next), heartbeat);
    let silent = merge_idle_observation(Some(&heartbeat), poll());
    for state in [&heartbeat, &silent] {
        let source = tray(state, 0, 1);
        assert_eq!(source.empty_observation_count, Some(1));
        assert_eq!(confirmed_tray_absence_at(state, source), Some(EMPTY));
        assert_eq!(source.last_empty_seen_at.as_deref(), Some(EMPTY));
    }
}

#[test]
fn unit_mask_only_applies_to_that_unit_and_overrides_its_packed_bits() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams": {"ams": [{"id":"1","tray_exist_bits":"0"}]}}),
    );
    assert_eq!(tray(&next, 0, 1).remaining_grams, Some(10));
    assert_eq!(
        confirmed_tray_absence_at(&next, tray(&next, 1, 1)),
        Some(EMPTY)
    );

    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams": {
            "tray_exist_bits":"20","ams":[{"id":"0","tray_exist_bits":"6"}]
        }}),
    );
    assert_eq!(
        tray(&next, 0, 1).observed_rfid_tag.as_deref(),
        Some("SOURCE")
    );
    let reloaded = tray(&next, 1, 1);
    assert!(reloaded.loaded);
    assert!(reloaded.observed_rfid_tag.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, reloaded), None);
}

#[test]
fn remove_and_reinsert_within_one_poll_does_not_restore_previous_identity() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams":{"tray_exist_bits":"26"}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    let reloaded = tray(&next, 0, 1);
    assert!(reloaded.loaded);
    assert!(reloaded.observed_rfid_tag.is_none() && reloaded.remaining_grams.is_none());
    assert_eq!(confirmed_tray_absence_at(&next, reloaded), None);
}

#[test]
fn id_only_and_invalid_masks_cannot_confirm_a_runout() {
    let previous = initial_trays();
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"bad mask", "ams":[{"id":"0","tray":[{"id":"1"}]}]}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    let source = tray(&next, 0, 1);
    assert!(!source.loaded);
    assert_eq!(confirmed_tray_absence_at(&next, source), None);
    assert_eq!(first_unloaded_at(&next, source), Some(EMPTY));
    let mut confirmation = poll();
    receive(
        &mut confirmation,
        Some(&next),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    let source = tray(&confirmation, 0, 1);
    assert_eq!(first_unloaded_at(&confirmation, source), Some(EMPTY));
    assert_eq!(
        confirmed_tray_absence_at(&confirmation, source),
        Some(LATER)
    );
}

#[test]
fn confirmed_absence_keeps_its_first_time_until_positive_presence() {
    let previous = initial_trays();
    let mut first = poll();
    receive(
        &mut first,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    let first = merge_idle_observation(Some(&previous), first);
    let mut repeat = poll();
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    assert_eq!(
        confirmed_tray_absence_at(&repeat, tray(&repeat, 0, 1)),
        Some(EMPTY)
    );
    assert_eq!(
        tray(&repeat, 0, 1).last_empty_seen_at.as_deref(),
        Some(LATER)
    );
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"26"}}),
    );
    receive(
        &mut repeat,
        Some(&first),
        LATER,
        json!({"ams":{"tray_exist_bits":"24"}}),
    );
    assert_eq!(
        confirmed_tray_absence_at(&repeat, tray(&repeat, 0, 1)),
        Some(LATER)
    );
}

#[test]
fn feeder_handover_survives_neutral_and_repeated_reports_but_stops_at_job_and_external_boundaries()
{
    let mut previous = poll();
    receive(
        &mut previous,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"1","ams":{"tray_now":"1"}}),
    );
    let mut next = poll();
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_now":"255", "tray_tar":"2"}}),
    );
    assert_eq!(observed_feeder_handover(&next), None);
    receive(
        &mut next,
        Some(&previous),
        EMPTY,
        json!({"ams":{"tray_now":"2"}}),
    );
    receive(
        &mut next,
        Some(&previous),
        LATER,
        json!({"ams":{"tray_now":"2"}}),
    );
    let next = merge_idle_observation(Some(&previous), next);
    assert_eq!(observed_feeder_handover(&next), Some((1, 2, EMPTY)));

    let mut heartbeat = poll();
    receive(&mut heartbeat, Some(&next), LATER, json!({"bed_temper":40}));
    let heartbeat = merge_idle_observation(Some(&next), heartbeat);
    assert_eq!(observed_feeder_handover(&heartbeat), Some((1, 2, EMPTY)));

    for boundary in [
        json!({"ams":{"tray_now":"254"}}),
        json!({"gcode_state":"IDLE"}),
        json!({"subtask_id":"2"}),
    ] {
        let mut after_boundary = poll();
        receive(&mut after_boundary, Some(&heartbeat), LATER, boundary);
        receive(
            &mut after_boundary,
            Some(&heartbeat),
            LATER,
            json!({"gcode_state":"RUNNING", "ams":{"tray_now":"3"}}),
        );
        assert_eq!(observed_feeder_handover(&after_boundary), None);
    }
}

#[test]
fn first_tray_after_an_unobserved_period_starts_a_new_feeder_history() {
    let mut previous = poll();
    receive(
        &mut previous,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_name":"repeat","ams":{"tray_now":"1"}}),
    );
    for (connected, at) in [(false, EMPTY), (true, "2026-11-30T16:00:00Z")] {
        previous.mqtt_connected = connected;
        let mut next = poll();
        receive(
            &mut next,
            Some(&previous),
            at,
            json!({"gcode_state":"RUNNING","subtask_name":"repeat","ams":{"tray_now":"2"}}),
        );
        let next = merge_idle_observation(Some(&previous), next);
        assert_eq!(observed_feeder_handover(&next), None);
    }
}

#[test]
fn weak_reports_use_the_last_effective_mask_for_their_own_ams_unit() {
    let mut baseline = initial_trays();
    receive(
        &mut baseline,
        None,
        FIRST,
        json!({"ams":{
            "tray_exist_bits":"06", "ams":[{"id":"1","tray_exist_bits":"2"}]
        }}),
    );
    let mut weak = poll();
    receive(
        &mut weak,
        Some(&baseline),
        EMPTY,
        json!({"ams":{
            "tray_exist_bits":"unknown", "ams":[{"id":"1","tray":[{"id":"1"}]}]
        }}),
    );
    let weak = merge_idle_observation(Some(&baseline), weak);
    let row = tray(&weak, 1, 1);
    assert!(!row.loaded && row.observed_rfid_tag.is_none());
    assert_eq!(last_reported_tray_presence(&weak, row), Some(true));
    assert_eq!(
        last_reported_tray_presence(&weak, tray(&weak, 0, 1)),
        Some(true)
    );

    let mut cleared = poll();
    receive(
        &mut cleared,
        Some(&weak),
        LATER,
        json!({"ams":{"tray_exist_bits":"06"}}),
    );
    assert_eq!(
        last_reported_tray_presence(&cleared, tray(&cleared, 1, 1)),
        Some(false)
    );
    assert_eq!(
        last_reported_tray_presence(&cleared, tray(&cleared, 0, 1)),
        Some(true)
    );
    let unknown = initial_trays();
    assert_eq!(
        last_reported_tray_presence(&unknown, tray(&unknown, 0, 1)),
        None
    );
}

#[test]
fn hms_auto_refill_requires_a_new_slot_specific_notification_in_the_same_job() {
    let switched = json!({"attr":0x07002100_u32,"code":0x00030002_u32});
    let waiting = json!({"attr":0x07002100_u32,"code":0x00030001_u32});
    let other = json!({"attr":0x07012200_u32,"code":0x00030002_u32});
    let mut baseline = poll();
    receive(
        &mut baseline,
        None,
        FIRST,
        json!({"gcode_state":"RUNNING","subtask_id":"1","hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&baseline, 1), None);

    let mut next = poll();
    receive(
        &mut next,
        Some(&baseline),
        EMPTY,
        json!({"hms":[waiting, other]}),
    );
    assert_eq!(observed_auto_refill_at(&next, 1), None);
    assert_eq!(observed_auto_refill_at(&next, 6), Some(EMPTY));
    receive(&mut next, Some(&baseline), EMPTY, json!({"hms":[switched]}));
    receive(&mut next, Some(&baseline), LATER, json!({"hms":[switched]}));
    assert_eq!(observed_auto_refill_at(&next, 1), Some(EMPTY));
    let next = merge_idle_observation(Some(&baseline), next);

    let mut newest = poll();
    receive(
        &mut newest,
        Some(&next),
        LATER,
        json!({"subtask_id":"new","hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&newest, 1), None);
    receive(&mut newest, Some(&next), LATER, json!({"hms":[switched]}));
    assert_eq!(observed_auto_refill_at(&newest, 1), None);

    let mut reconnected = poll();
    receive(
        &mut reconnected,
        Some(&next),
        "2026-11-30T16:00:00Z",
        json!({"hms":[switched]}),
    );
    assert_eq!(observed_auto_refill_at(&reconnected, 1), None);
}
