-- Local concurrency markers, regenerated on restore or recreation of a printer.
CREATE TABLE printer_trust_versions (
  printer_id TEXT PRIMARY KEY NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  version BLOB NOT NULL DEFAULT (randomblob(16)) CHECK (typeof(version) = 'blob' AND length(version) = 16)
) WITHOUT ROWID;

INSERT INTO printer_trust_versions (printer_id) SELECT id FROM printers;

CREATE TRIGGER printer_trust_insert AFTER INSERT ON printers BEGIN
  INSERT OR REPLACE INTO printer_trust_versions (printer_id) VALUES (NEW.id);
END;

-- A layout write also updates the printer row when only its AMS capacity changes.
CREATE TRIGGER printer_trust_layout AFTER UPDATE OF model, name ON printers BEGIN
  UPDATE printer_trust_versions SET version = randomblob(16) WHERE printer_id = NEW.id;
END;

-- Slot assignments can change independently while a layout edit is outstanding.
CREATE TRIGGER printer_trust_assignment
AFTER UPDATE OF spool_id, rfid_override_tray_uuid, rfid_override_color_hex, live_cache_cleared_at ON ams_slots
WHEN OLD.spool_id IS NOT NEW.spool_id
  OR OLD.rfid_override_tray_uuid IS NOT NEW.rfid_override_tray_uuid
  OR OLD.rfid_override_color_hex IS NOT NEW.rfid_override_color_hex
  OR OLD.live_cache_cleared_at IS NOT NEW.live_cache_cleared_at
BEGIN
  UPDATE printer_trust_versions SET version = randomblob(16)
  WHERE printer_id = (SELECT printer_id FROM ams_units WHERE id = NEW.ams_id);
END;
