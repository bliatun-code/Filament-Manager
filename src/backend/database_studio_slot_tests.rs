use super::*;

const SLOT: &str = "p_ams_1_slot_3";
const SECOND: &str = "p_ams_1_slot_2";
const ORANGE: &str = "#F85E0B";

fn fixture() -> (FilamentDatabase, String) {
    let db = FilamentDatabase::open(":memory:").unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
        .unwrap();
    let conn = db.connection();
    conn.execute_batch(
        "INSERT INTO inventory_locations(id,name,type) VALUES ('shelf','Shelf','SHELF');
         INSERT INTO filament_master_list(id,vendor,material,filament_name,color_name) VALUES
           ('out','eSUN','PLA','Studio fixture Silk','Copper'),('in','eSUN','PLA','Studio fixture Marble','Grey');
         INSERT INTO filament_spools(id,master_id,status,remaining_g,current_weight_g,home_location_id,location_id)
         VALUES ('old','out','IN_STOCK',943,943,'shelf','shelf'),
                ('new','in','IN_STOCK',712,712,'shelf','shelf');"
    ).unwrap();
    db.assign_spool_to_ams_slot("p", SLOT, Some("old"), None, None, false)
        .unwrap();
    conn.execute(
        "UPDATE ams_slots SET last_seen_at=datetime('now','-2 minutes') WHERE id=?1",
        [SLOT],
    )
    .unwrap();
    let at = conn
        .query_row(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 seconds')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    (db, at)
}

fn change(db: &FilamentDatabase, expected: Option<&str>, at: &str, next: StudioSlotChange) -> bool {
    db.reconcile_studio_slot("p", SLOT, expected, at, ORANGE, |_, _| Ok(next))
        .unwrap()
}

fn target() -> StudioSlotChange {
    StudioSlotChange::Assign("new".into())
}

fn outcomes(db: &FilamentDatabase) -> (Option<String>, i64, i64, i64, i64) {
    db.connection()
        .query_row(
            "SELECT spool_id,(SELECT COUNT(*) FROM bambu_estimated_slot_assignments),
         (SELECT COUNT(*) FROM printer_live_events),(SELECT COUNT(*) FROM print_jobs),
         (SELECT COUNT(*) FROM spool_history_events) FROM ams_slots WHERE id=?1",
            [SLOT],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap()
}

#[test]
fn proven_change_releases_home_and_assigns_an_estimate_without_grams_or_jobs() {
    let (db, at) = fixture();
    assert!(!change(&db, None, &at, target()));
    assert!(!change(&db, Some("old"), &at, StudioSlotChange::Keep));
    assert!(change(&db, Some("old"), &at, target()));
    assert!(!change(&db, Some("old"), &at, StudioSlotChange::Clear));
    assert!(!change(&db, Some("new"), &at, StudioSlotChange::Clear));
    assert_eq!(outcomes(&db), (Some("new".into()), 1, 1, 0, 0));
    let outgoing = db.get_spool_by_id("old").unwrap().unwrap();
    let incoming = db.get_spool_by_id("new").unwrap().unwrap();
    assert_eq!(outgoing.status, "IN_STOCK");
    assert_eq!(outgoing.location_id.as_deref(), Some("shelf"));
    assert_eq!(incoming.status, "ASSIGNED");
    assert_eq!(
        (outgoing.remaining_g, outgoing.current_weight_g),
        (Some(943), Some(943))
    );
    assert_eq!(
        (incoming.remaining_g, incoming.current_weight_g),
        (Some(712), Some(712))
    );
    let sessions: i64 = db
        .connection()
        .query_row(
            "SELECT count(*) FROM printer_live_usage_sessions",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(sessions, 0);
}

#[test]
fn clear_is_atomic_and_empty_slot_accepts_a_newer_valid_target() {
    let (db, at) = fixture();
    assert!(change(&db, Some("old"), &at, StudioSlotChange::Clear));
    assert_eq!(outcomes(&db), (None, 0, 1, 0, 0));
    assert!(!change(&db, None, &at, target()));
    let fresh: String = db
        .connection()
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(change(&db, None, &fresh, target()));
    assert_eq!(outcomes(&db), (Some("new".into()), 1, 2, 0, 0));
    let old = db.get_spool_by_id("old").unwrap().unwrap();
    assert_eq!(
        (old.remaining_g, old.status.as_str()),
        (Some(943), "IN_STOCK")
    );
}

#[test]
fn blank_profile_releases_an_untagged_manual_palette_once_and_preserves_both_balances() {
    let (db, at) = fixture();
    db.connection()
        .execute(
            "UPDATE ams_slots SET rfid_override_color_hex='#D3C5A3' WHERE id=?1",
            [SLOT],
        )
        .unwrap();
    let clear = |expected| {
        db.clear_blank_studio_slot("p", SLOT, expected, &at, &at)
            .unwrap()
    };
    assert!(!clear("new"));
    assert!(clear("old"));
    assert!(!clear("old"));
    assert_eq!(outcomes(&db), (None, 0, 1, 0, 0));
    let old = db.get_spool_by_id("old").unwrap().unwrap();
    assert_eq!(old.location_id.as_deref(), Some("shelf"));
    assert_eq!(old.status, "IN_STOCK");
    assert_eq!(
        (old.remaining_g, old.current_weight_g),
        (Some(943), Some(943))
    );
    let event: String = db.connection().query_row(
        "SELECT payload_json FROM printer_live_events WHERE printer_id='p' AND event_type='LIVE_AUTO_SLOT_EMPTIED'", [],
        |row| row.get(0),
    ).unwrap();
    let payload: serde_json::Value = serde_json::from_str(&event).unwrap();
    assert_eq!(payload["reason"], "blank_studio_profile");
    assert_eq!(payload["slot_id"], SLOT);
    assert_eq!(payload["previous_spool_id"], "old");
    assert_eq!(payload["observed_at"], at);
    assert_eq!(payload["blank_profile_since"], at);
    assert_eq!(payload["weight_preserved"], true);
    // Reassignment of even the exact same roll wins over the previous blank interval.
    db.assign_spool_to_ams_slot("p", SLOT, Some("old"), None, None, false)
        .unwrap();
    assert!(!clear("old"));
    assert_eq!(outcomes(&db), (Some("old".into()), 0, 1, 0, 0));
}

#[test]
fn a_new_confirmation_of_a_long_blank_can_only_release_an_older_assignment() {
    let (db, recent) = fixture();
    let conn = db.connection();
    let first: String = conn
        .query_row("SELECT datetime('now','-75 minutes')", [], |r| r.get(0))
        .unwrap();
    let clear = |since, confirmed_at| {
        db.clear_blank_studio_slot("p", SLOT, "old", since, confirmed_at)
            .unwrap()
    };
    // This assignment happened after the blank period started.
    assert!(!clear(&first, &recent));
    conn.execute(
        "UPDATE ams_slots SET last_seen_at=datetime('now','-2 hours') WHERE id=?1",
        [SLOT],
    )
    .unwrap();
    assert!(!clear(&first, &first)); // Loading the old observation cannot authorize release.
    assert!(!clear(&recent, &first)); // An inverted interval is invalid.
    assert!(clear(&first, &recent));
    assert_eq!(outcomes(&db), (None, 0, 1, 0, 0));
    let (stored, since, confirmed): (String,String,String) = conn.query_row(
        "SELECT s.last_seen_at,json_extract(e.payload_json,'$.blank_profile_since'),json_extract(e.payload_json,'$.observed_at')
         FROM ams_slots s JOIN printer_live_events e ON json_extract(e.payload_json,'$.slot_id')=s.id WHERE s.id=?1",
        [SLOT], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).unwrap();
    assert_eq!(
        (stored.as_str(), since.as_str(), confirmed.as_str()),
        (recent.as_str(), first.as_str(), recent.as_str())
    );
}

#[test]
fn audit_failure_rolls_back_both_locations_and_the_estimate() {
    let (db, at) = fixture();
    db.connection()
        .execute_batch(
            "CREATE TEMP TRIGGER fail_studio_event BEFORE INSERT ON printer_live_events
           BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;",
        )
        .unwrap();
    let failed = db.reconcile_studio_slot("p", SLOT, Some("old"), &at, ORANGE, |_, _| Ok(target()));
    assert!(failed.is_err());
    assert_eq!(outcomes(&db), (Some("old".into()), 0, 0, 0, 0));
    let incoming = db.get_spool_by_id("new").unwrap().unwrap();
    assert_eq!(incoming.status, "IN_STOCK");
    assert_eq!(incoming.location_id.as_deref(), Some("shelf"));
    assert_eq!(incoming.remaining_g, Some(712));
    assert_eq!(
        db.get_spool_by_id("old").unwrap().unwrap().status,
        "ASSIGNED"
    );
}

#[test]
fn current_manual_selection_and_newer_clear_or_assignment_win() {
    let (db, at) = fixture();
    for guard in [
        "rfid_override_color_hex='f85e0bFF'",
        "rfid_override_tray_uuid='manual RFID choice'",
        "last_seen_at=datetime('now')",
        "live_cache_cleared_at=datetime('now')",
    ] {
        let conn = db.connection();
        conn.execute(&format!("UPDATE ams_slots SET {guard} WHERE id=?1"), [SLOT])
            .unwrap();
        assert!(!change(&db, Some("old"), &at, target()), "{guard}");
        if !guard.starts_with("rfid_override_color_hex") {
            assert!(
                !db.clear_blank_studio_slot("p", SLOT, "old", &at, &at)
                    .unwrap(),
                "{guard}"
            );
        }
        conn.execute("UPDATE ams_slots SET rfid_override_color_hex=NULL,rfid_override_tray_uuid=NULL,last_seen_at=datetime('now','-2 minutes'),live_cache_cleared_at=NULL WHERE id=?1",[SLOT]).unwrap();
    }
    for at in ["2001-01-01T00:00:00Z", "2099-01-01T00:00:00Z", "invalid"] {
        assert!(!change(&db, Some("old"), at, target()));
        assert!(!db
            .clear_blank_studio_slot("p", SLOT, "old", at, at)
            .unwrap());
    }
    db.connection()
        .execute(
            "UPDATE ams_slots SET rfid_override_color_hex='#CCCCCC' WHERE id=?1",
            [SLOT],
        )
        .unwrap();
    assert!(change(&db, Some("old"), &at, target()));
}

#[test]
fn known_rfid_job_hold_and_loan_protect_the_existing_slot() {
    let (db, at) = fixture();
    for (setup,undo) in [
        ("UPDATE filament_spools SET rfid_tag='physical-tag' WHERE id='old'","UPDATE filament_spools SET rfid_tag=NULL WHERE id='old'"),
        ("UPDATE filament_spools SET ownership_type='BORROWED_IN' WHERE id='old'","UPDATE filament_spools SET ownership_type='OWNED' WHERE id='old'"),
        ("INSERT INTO spool_loans(id,spool_id,borrower_name,grams_out) VALUES ('l','old','Fixture',0)","DELETE FROM spool_loans"),
        ("INSERT INTO printer_live_usage_sessions(id,printer_id,session_key,started_at,last_seen_at,status) VALUES ('run','p','s',datetime('now'),datetime('now'),'RUNNING')","DELETE FROM printer_live_usage_sessions"),
        ("INSERT INTO bambu_live_slot_feeders(slot_id,spool_id,job_key,last_fed_at,held_at) VALUES('p_ams_1_slot_3','old','j',datetime('now'),datetime('now'))","DELETE FROM bambu_live_slot_feeders")
    ] {
        db.connection().execute_batch(setup).unwrap();
        assert!(!change(&db,Some("old"),&at,StudioSlotChange::Clear),"{setup}");
        assert!(!change(&db,Some("old"),&at,target()),"{setup}");
        assert!(!db.clear_blank_studio_slot("p",SLOT,"old",&at,&at).unwrap(), "{setup}");
        db.connection().execute_batch(undo).unwrap();
    }
    assert_eq!(outcomes(&db), (Some("old".into()), 0, 0, 0, 0));
}

#[test]
fn impossible_destination_never_evicts_the_current_spool() {
    let (db, at) = fixture();
    for (field, value, original) in [
        ("status", "LOST", "IN_STOCK"),
        ("ownership_type", "BORROWED_IN", "OWNED"),
        ("rfid_tag", "registered", ""),
        ("remaining_g", "0", "712"),
    ] {
        let sql = format!("UPDATE filament_spools SET {field}=?1 WHERE id='new'");
        db.connection().execute(&sql, [value]).unwrap();
        assert!(!change(&db, Some("old"), &at, target()), "{field}");
        db.connection().execute(&sql, [original]).unwrap();
    }
    db.connection().execute("INSERT INTO spool_loans(id,spool_id,borrower_name,grams_out) VALUES('l','new','Fixture',1)",[]).unwrap();
    assert!(!change(&db, Some("old"), &at, target()));
    db.connection()
        .execute("DELETE FROM spool_loans", [])
        .unwrap();
    db.assign_spool_to_ams_slot("p", SECOND, Some("new"), None, None, false)
        .unwrap();
    assert!(!change(&db, Some("old"), &at, target()));
    assert_eq!(outcomes(&db), (Some("old".into()), 0, 0, 0, 0));
}
