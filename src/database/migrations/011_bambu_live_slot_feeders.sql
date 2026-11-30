CREATE TABLE bambu_live_slot_feeders (
    slot_id TEXT PRIMARY KEY NOT NULL REFERENCES ams_slots(id) ON DELETE CASCADE,
    spool_id TEXT NOT NULL REFERENCES filament_spools(id) ON DELETE CASCADE,
    job_key TEXT NOT NULL,
    last_fed_at TEXT NOT NULL,
    tray_uuid TEXT,
    tag_uid TEXT,
    held_at TEXT
);

-- Feeder evidence follows a single assignment, including manual moves and clears.
CREATE TRIGGER forget_bambu_live_slot_feeder
AFTER UPDATE OF spool_id ON ams_slots
WHEN OLD.spool_id IS NOT NEW.spool_id
BEGIN
    DELETE FROM bambu_live_slot_feeders WHERE slot_id = OLD.id;
END;
