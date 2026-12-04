-- Only a metadata-based placement of an untagged roll may be corrected without weighing.
CREATE TABLE bambu_estimated_slot_assignments (
    slot_id TEXT PRIMARY KEY NOT NULL REFERENCES ams_slots(id) ON DELETE CASCADE,
    spool_id TEXT NOT NULL REFERENCES filament_spools(id) ON DELETE CASCADE,
    estimated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Every explicit assignment supersedes the estimate, even when the user confirms the same roll.
CREATE TRIGGER forget_estimated_slot_assignment
AFTER UPDATE OF spool_id, rfid_override_tray_uuid ON ams_slots
BEGIN
    DELETE FROM bambu_estimated_slot_assignments WHERE slot_id = NEW.id;
END;

CREATE TRIGGER confirm_estimated_slot_rfid
AFTER UPDATE OF rfid_tag ON filament_spools
WHEN NULLIF(trim(NEW.rfid_tag), '') IS NOT NULL
BEGIN
    DELETE FROM bambu_estimated_slot_assignments WHERE spool_id = NEW.id;
END;
