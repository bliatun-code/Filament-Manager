-- Job-scoped slicer evidence survives partial MQTT reports and Host restarts.
ALTER TABLE printer_live_usage_sessions ADD COLUMN plate_evidence_json TEXT;
ALTER TABLE printer_live_usage_sessions ADD COLUMN plate_estimated_mg INTEGER;
ALTER TABLE printer_live_usage_sessions ADD COLUMN plate_usage_source TEXT;
ALTER TABLE printer_live_usage_session_spools ADD COLUMN plate_added_mg INTEGER;

CREATE INDEX printer_live_closed_execution ON printer_live_usage_sessions(
    printer_id, json_extract(plate_evidence_json, '$.start_time')
) WHERE finished_at IS NOT NULL;
