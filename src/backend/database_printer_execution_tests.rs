use super::*;
use crate::backend::bambu_print_plate::{BambuPrintPlate, BambuPrintPlateFilament};
use crate::backend::database_plate_usage::{LivePlateObservation, LivePlateTerminal};
const OLD: &str = "2026-12-03T02:52:56Z";
const TAIL: &str = "2026-12-03T03:11:55Z";
const DONE: &str = "2026-12-03T03:12:34Z";
const IDLE: &str = "2026-12-03T15:31:40Z";
const NEW: &str = "2026-12-03T15:31:45Z";
const HOT: &str = "2026-12-03T15:33:32Z";
const END: &str = "2026-12-03T16:11:00Z";
const ANON: &str = LIVE_USAGE_PROVISIONAL_SESSION_KEY;
const ZERO: &str = "subtask:0";

fn db() -> FilamentDatabase {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
        .unwrap();
    db.connection().execute_batch("INSERT INTO filament_master_list (id,material,filament_name,color_name,vendor) VALUES('m','PLA','Test','Test','Test');
        INSERT INTO filament_spools(id,master_id,status,current_weight_g,remaining_g) VALUES('tripod','m','IN_STOCK',100,100),('benchy','m','IN_STOCK',100,100);").unwrap();
    for (slot, roll) in [(2, "tripod"), (4, "benchy")] {
        db.assign_spool_to_ams_slot(
            "p",
            &format!("p_ams_1_slot_{slot}"),
            Some(roll),
            None,
            None,
            false,
        )
        .unwrap()
    }
    db
}

fn input<'a>(key: &'a str, name: Option<&'a str>, at: &'a str) -> LiveUsageSessionInput<'a> {
    LiveUsageSessionInput {
        printer_id: "p",
        session_key: key,
        job_name: name,
        print_type: Some("local"),
        observed_at: Some(at),
    }
}

fn witness<'a>(name: &'a str, layers: i64, percent: i64, at: &'a str) -> LiveExecutionWitness<'a> {
    LiveExecutionWitness {
        file_name: Some(name),
        total_layers: Some(layers),
        progress: Some((percent, at)),
        at_start: percent == 0,
        ..Default::default()
    }
}

fn plan(
    db: &FilamentDatabase,
    key: &str,
    num: i64,
    grams: f64,
    layers: i64,
    slot: Option<&str>,
    progress: (i64, &str),
) {
    let p = BambuPrintPlate {
        file_name: if num == 2 { "Tripod.3mf" } else { "Benchy.3mf" }.into(),
        content_sha256: format!("digest-{num}"),
        plate_index: num,
        prediction_seconds: None,
        weight_g: grams,
        objects: vec![],
        filaments: vec![BambuPrintPlateFilament {
            filament_id: 1,
            used_g: grams,
            used_m: None,
            material: None,
            color: None,
            vendor: None,
            profile_name: None,
            profile_id: None,
        }],
    };
    db.observe_live_plate_usage(
        "p",
        key,
        LivePlateObservation {
            plate: Some(&p),
            reported_plate_index: Some(num),
            total_layers: Some(layers),
            feeder_slot: slot,
            progress: Some(progress),
            ..Default::default()
        },
    )
    .unwrap();
}

fn finish(db: &FilamentDatabase, k: &str, at: &str) {
    db.finish_live_usage_with_plate("p", k, Some(at), true, Some(LivePlateTerminal::default()))
        .unwrap()
}

#[test]
fn orphan_with_legacy_zero_subtask_and_tripod_tail_cannot_supply_the_next_benchy_plate() {
    let db = db();
    db.touch_live_usage_session(input(ZERO, Some("Tripod.3mf"), OLD))
        .unwrap();
    plan(&db, ZERO, 2, 7.68, 286, Some("p_ams_1_slot_2"), (99, TAIL));
    let orphan = db
        .touch_live_usage_session(input(ANON, None, TAIL))
        .unwrap();
    plan(&db, ANON, 2, 7.68, 286, None, (99, TAIL));
    finish(&db, ZERO, DONE);
    let mut start = witness("Benchy.3mf", 240, 0, NEW);
    start.boundary_at = Some(IDLE);
    let run = db
        .track_live_execution(input(ZERO, Some("Benchy.3mf"), NEW), start)
        .unwrap()
        .unwrap();
    assert_ne!(orphan, run.id);
    plan(&db, &run.session_key, 1, 11.39, 240, None, (0, NEW));
    let hot = db
        .track_live_execution(input(ANON, None, HOT), witness("Benchy.3mf", 240, 5, HOT))
        .unwrap()
        .unwrap();
    assert_eq!(hot.id, run.id);
    plan(
        &db,
        &hot.session_key,
        1,
        11.39,
        240,
        Some("p_ams_1_slot_4"),
        (5, HOT),
    );
    finish(&db, &hot.session_key, END);
    finish(&db, &hot.session_key, END);
    let duplicate_exists: bool = db
        .connection()
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM printer_live_usage_sessions WHERE id=?1)",
            [orphan],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!duplicate_exists);
    let stats = db.list_printer_overview().unwrap().remove(0).usage;
    assert_eq!(
        (stats.total_jobs, stats.successful_jobs, stats.failed_jobs),
        (2, 2, 0)
    );
    let new:(String,i64,i64)=db.connection().query_row("SELECT started_at,total_used_g,plate_estimated_mg FROM printer_live_usage_sessions WHERE id=?1",[run.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!(new, (NEW.into(), 11, 11390));
    assert_eq!(
        db.get_spool_by_id("benchy").unwrap().unwrap().remaining_g,
        Some(89)
    );
    assert_eq!(
        db.get_spool_by_id("tripod").unwrap().unwrap().remaining_g,
        Some(92)
    );
    let settlements: i64 = db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM printer_live_events WHERE event_type='LIVE_PLATE_USAGE_SETTLED'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(settlements, 2);
    // Removing the old anonymous duplicate left a gap in the retained run keys.
    let after = "2026-12-03T16:14:30Z";
    let mut later = witness("Benchy.3mf", 240, 0, after);
    later.boundary_at = Some(END);
    let rerun = db
        .track_live_execution(input(ANON, None, after), later)
        .unwrap()
        .unwrap();
    assert_ne!(rerun.session_key, hot.session_key);
}

#[test]
fn real_subtask_can_promote_then_go_anonymous_without_opening_a_second_row() {
    let db = db();
    let first = db
        .track_live_execution(input(ANON, None, OLD), witness("One.3mf", 100, 0, OLD))
        .unwrap()
        .unwrap();
    let later = "2026-12-03T02:53:15Z";
    let named = db
        .track_live_execution(
            input("subtask:37", Some("One.3mf"), later),
            witness("One.3mf", 100, 12, later),
        )
        .unwrap()
        .unwrap();
    assert_eq!(first.id, named.id);
    assert_eq!(named.session_key, "subtask:37");
    let anon = "2026-12-03T02:54:45Z";
    let same = db
        .track_live_execution(input(ZERO, None, anon), witness("One.3mf", 100, 16, anon))
        .unwrap()
        .unwrap();
    assert_eq!(same.id, named.id);
    assert_eq!(same.session_key, named.session_key);
    let found = db
        .current_live_execution(
            input(ANON, None, "2026-12-03T02:55:33Z"),
            Default::default(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(found.id, same.id);
    assert_eq!(
        db.connection()
            .query_row(
                "SELECT last_seen_at FROM printer_live_usage_sessions WHERE id=?1",
                [found.id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
        anon
    );
}

#[test]
fn long_pause_is_not_new_work_but_a_witnessed_restart_of_the_same_file_is() {
    let db = db();
    let first = db
        .track_live_execution(
            input(ANON, Some("One.3mf"), OLD),
            witness("One.3mf", 100, 30, OLD),
        )
        .unwrap()
        .unwrap();
    let mut paused = witness("One.3mf", 100, 30, TAIL);
    paused.paused = true;
    assert_eq!(
        db.track_live_execution(input(ANON, None, TAIL), paused)
            .unwrap()
            .unwrap()
            .id,
        first.id
    );
    let mut resume = witness("One.3mf", 100, 31, IDLE);
    assert_eq!(
        db.track_live_execution(input(ZERO, None, IDLE), resume)
            .unwrap()
            .unwrap()
            .id,
        first.id
    );
    resume.progress = Some((0, NEW));
    resume.at_start = true;
    resume.boundary_at = Some(IDLE);
    let next = db
        .track_live_execution(input(ANON, Some("One.3mf"), NEW), resume)
        .unwrap()
        .unwrap();
    assert_ne!(next.id, first.id);
    let delayed = db
        .track_live_execution(input(ANON, None, TAIL), witness("One.3mf", 100, 30, TAIL))
        .unwrap();
    assert!(delayed.is_none());
    assert!(db
        .current_live_execution(input(ANON, None, TAIL), Default::default())
        .unwrap()
        .is_none());
}

#[test]
fn closed_execution_replay_and_late_metadata_do_not_open_or_mutate_another_job() {
    let db = db();
    let mut original = witness("One.3mf", 100, 99, OLD);
    original.start_time = Some(40);
    let first = db
        .track_live_execution(input(ZERO, None, OLD), original)
        .unwrap()
        .unwrap();
    plan(&db, &first.session_key, 1, 3.0, 100, None, (99, OLD));
    finish(&db, &first.session_key, DONE);
    assert!(db
        .track_live_execution(input(ZERO, None, NEW), original)
        .unwrap()
        .is_none());
    let mut restart = witness("Two.3mf", 200, 0, NEW);
    restart.start_time = Some(50);
    let second = db
        .track_live_execution(input(ZERO, None, NEW), restart)
        .unwrap()
        .unwrap();
    assert_ne!(second.id, first.id);
    assert!(db
        .current_live_execution(input(ZERO, None, HOT), original)
        .unwrap()
        .is_none());
    assert!(db
        .track_live_execution(input(ZERO, None, HOT), original)
        .unwrap()
        .is_none());
}

#[test]
fn legacy_zero_and_canonical_reprint_keys_share_an_accounted_terminal_tail() {
    use crate::backend::database_printer_usage_sessions::LiveUsageRecentCompletedSessionInput;
    let db = db();
    for (key, idx) in [(ANON, 0), (ZERO, 1)] {
        let checked = db.touch_live_usage_session(input(key, None, OLD)).unwrap();
        let exact_key: String = db
            .connection()
            .query_row(
                "SELECT session_key FROM printer_live_usage_sessions WHERE id=?1",
                [checked],
                |r| r.get(0),
            )
            .unwrap();
        finish(&db, &exact_key, DONE);
        let recent = |lookup| {
            db.live_usage_session_recently_completed_successfully(
                LiveUsageRecentCompletedSessionInput {
                    printer_id: "p",
                    session_key: lookup,
                    observed_at: Some("2026-12-03T03:12:59Z"),
                    max_age_seconds: 180,
                },
            )
            .unwrap()
        };
        assert!(recent(if idx == 0 {
            "subtask:0"
        } else {
            "active-print#run4"
        }));
        assert!(!recent("subtask:105"));
    }
}

#[test]
fn reconnecting_during_warmup_and_reading_an_older_plan_cannot_invent_a_new_run() {
    let db = db();
    let first = db
        .track_live_execution(input(ANON, None, OLD), witness("One.3mf", 120, 0, OLD))
        .unwrap()
        .unwrap();
    let again = db
        .track_live_execution(input(ZERO, None, IDLE), witness("One.3mf", 120, 0, IDLE))
        .unwrap()
        .unwrap();
    assert_eq!(first.id, again.id);
    let different = witness("Two.3mf", 240, 0, NEW);
    let next = db
        .track_live_execution(input(ZERO, None, NEW), different)
        .unwrap()
        .unwrap();
    assert_ne!(first.id, next.id);
    assert!(db
        .current_live_execution(input(ANON, None, HOT), witness("One.3mf", 120, 0, OLD))
        .unwrap()
        .is_none());
}

#[test]
fn legacy_touch_cannot_promote_an_unidentified_planned_plate_into_another_file() {
    let db = db();
    let before = db
        .touch_live_usage_session(input(ANON, None, TAIL))
        .unwrap();
    plan(&db, ANON, 2, 7.68, 286, None, (99, TAIL));
    let following = db
        .touch_live_usage_session(input("subtask:37", Some("Benchy.3mf"), DONE))
        .unwrap();
    assert_ne!(before, following);
    let stale_plan:Option<i64>=db.connection().query_row(
        "SELECT json_extract(plate_evidence_json, '$.plan.total_mg') FROM printer_live_usage_sessions WHERE id=?1",
        [following], |r|r.get(0),
    ).unwrap();
    assert!(stale_plan.is_none());
}

#[test]
fn cloud_terminal_alias_without_execution_evidence_cannot_lend_its_name_to_a_different_plate() {
    let db = db();
    let first = db
        .touch_live_usage_session(input("subtask:37", Some("Hinge"), OLD))
        .unwrap();
    let mut terminal = LiveExecutionWitness {
        terminal: true,
        ..Default::default()
    };
    let lookup = || input("subtask:38", Some("Hinge"), DONE);
    assert_eq!(
        db.current_live_execution(lookup(), terminal)
            .unwrap()
            .unwrap()
            .id,
        first
    );
    terminal.file_name = Some("Hinge.3mf");
    assert!(db
        .current_live_execution(lookup(), terminal)
        .unwrap()
        .is_none());
    terminal.file_name = None;
    terminal.start_time = Some(123);
    assert!(db
        .current_live_execution(lookup(), terminal)
        .unwrap()
        .is_none());
}
