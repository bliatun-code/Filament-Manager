-- The authority collects once, even when no project view or client is open.
CREATE TABLE project_capture_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

CREATE TABLE project_plate_archive (
    printer_id TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
    digest TEXT NOT NULL CHECK (length(digest) = 64),
    plate INTEGER NOT NULL CHECK (plate > 0),
    metadata TEXT NOT NULL CHECK (json_valid(metadata)),
    picture BLOB CHECK (length(picture) BETWEEN 1 AND 2097152),
    captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (printer_id, digest, plate)
);
