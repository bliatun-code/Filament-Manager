use super::{
    annotate_capture_poll_metadata, default_offline_state, merge_idle_observation,
    merge_poll_payload, PrinterObserver,
};
use crate::backend::filament_database::BambuLiveObservedStateRow;
use crate::bambu_mqtt::{live_report, MqttReader};
use serde_json::Value;
use std::time::Duration;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::watch;
use tokio::time::Instant;

const UPDATE_INTERVAL: Duration = Duration::from_secs(20);
pub(super) const PING_INTERVAL: Duration = Duration::from_secs(15);

// Firmware can publish the phase, layer and percentage in separate packets.
// Keep the earliest contributing clock, so nothing from before a job's start
// can attest that its entire feeder history was observed.
fn record_feeder_warmup(state: &mut BambuLiveObservedStateRow) {
    use crate::bambu_live_observation::{observed_field_is_fresh, parse_flexible_timestamp};
    if state.progress_percent != Some(0)
        || state.job_details.as_ref().and_then(|job| job.current_layer) != Some(0)
        || !matches!(
            state.gcode_state.as_deref(),
            Some("PREPARE" | "PREPARING" | "RUNNING" | "SLICING")
        )
    {
        return;
    }
    let clocks = [
        "gcode_state_at",
        "progress_percent_at",
        "job_details/current_layer",
    ];
    if !clocks.iter().all(|key| observed_field_is_fresh(state, key)) {
        return;
    }
    let Some(fields) = state
        .raw_payload_json
        .as_mut()
        .and_then(|raw| raw.get_mut("_bfm_observed_fields"))
    else {
        return;
    };
    let earliest = clocks
        .iter()
        .filter_map(|key| {
            let raw = fields.pointer(&format!("/{key}"))?.as_str()?;
            Some((parse_flexible_timestamp(Some(raw))?, raw))
        })
        .min();
    if let Some((at, raw)) = earliest
        && parse_flexible_timestamp(fields["execution_boundary_at"].as_str())
            .is_none_or(|end| at > end)
    {
        fields["feeder_warmup_at"] = Value::from(raw.to_owned());
    }
}

fn run_or_spool_changed(a: &BambuLiveObservedStateRow, b: &BambuLiveObservedStateRow) -> bool {
    use crate::bambu_live_observation::is_live_print_running;
    let details_changed = match (&a.job_details, &b.job_details) {
        (Some(x), Some(y)) => {
            x.gcode_start_time != y.gcode_start_time
                || x.plate_index != y.plate_index
                || (y.plate_index.is_none() && x.total_layers != y.total_layers)
                || x.task_id != y.task_id
                || x.subtask_id != y.subtask_id
                || x.job_id != y.job_id
                || x.gcode_file != y.gcode_file
                || x.tray_mapping.as_ref().map(|m| (m.source, &m.slots))
                    != y.tray_mapping.as_ref().map(|m| (m.source, &m.slots))
        }
        (None, None) => false,
        _ => true,
    };
    crate::bambu_live_observation::explicit_execution_change(b, a)
        || a.online != b.online
        || a.gcode_state != b.gcode_state
        || a.job_state_code != b.job_state_code
        || a.subtask_name != b.subtask_name
        || a.subtask_id != b.subtask_id
        || details_changed
        || is_live_print_running(a) != is_live_print_running(b)
        || a.active_ams_index != b.active_ams_index
        || a.active_tray_index != b.active_tray_index
        || a.ams_status_code != b.ams_status_code
        || a.print_error_code != b.print_error_code
        || a.ams_reading_bits != b.ams_reading_bits
        || a.ams_exist_bits != b.ams_exist_bits
        || [
            "/_bfm_observed_fields/rfid_read_busy",
            "/_bfm_observed_fields/rfid_read_cycles",
            "/_bfm_observed_fields/refill_hms_events",
        ]
        .iter()
        .any(|path| {
            a.raw_payload_json.as_ref().and_then(|j| j.pointer(path))
                != b.raw_payload_json.as_ref().and_then(|j| j.pointer(path))
        })
        || a.trays.len() != b.trays.len()
        || a.trays.iter().zip(&b.trays).any(|(x, y)| {
            x.ams_index != y.ams_index
                || x.tray_index != y.tray_index
                || x.loaded != y.loaded
                || x.tray_uuid != y.tray_uuid
                || x.observed_rfid_tag != y.observed_rfid_tag
                || x.chip_id != y.chip_id
                || x.color_hex != y.color_hex
                || x.tray_info_idx != y.tray_info_idx
                || x.filament_type != y.filament_type
                || x.filament_name != y.filament_name
                || x.remaining_percent != y.remaining_percent
                || x.remaining_grams != y.remaining_grams
        })
}

// Process every report in wire order. Keep the latest telemetry in memory and
// flush it before a job/feeder transition, so accounting sees the old job's last
// values before the next spool or execution takes its place.
struct PendingReports {
    plate_lookup: super::plate_lookup::PlateLookup,
    raw: Option<BambuLiveObservedStateRow>,
    first_snapshot: bool,
    count: i64,
    first: Option<String>,
    last_job_report_at: Option<String>,
    started: Instant,
}

impl PendingReports {
    fn new() -> Self {
        Self {
            plate_lookup: Default::default(),
            raw: None,
            first_snapshot: true,
            count: 0,
            first: None,
            last_job_report_at: None,
            started: Instant::now(),
        }
    }

    fn merge(
        &mut self,
        message: &Value,
        at: &str,
        last: Option<&BambuLiveObservedStateRow>,
    ) -> Option<BambuLiveObservedStateRow> {
        // Restarts and reconnects interrupt continuity even if the last saved
        // snapshot still said online. Only use evidence from this subscription.
        let previous = self
            .raw
            .as_ref()
            .or(if self.first_snapshot { None } else { last });
        let mut next = default_offline_state();
        next.online = true;
        next.mqtt_connected = true;
        next.last_seen_at = Some(at.to_owned());
        if previous.is_none()
            && let Some(saved) = last
        {
            crate::bambu_live_observation::carry_blank_profile_intervals(saved, &mut next);
        }
        if !merge_poll_payload(&mut next, message, previous) {
            return None;
        }
        let mut next = merge_idle_observation(previous, next);
        super::plate_preview::observe_reported_completion(&mut next, previous, message, at);
        record_feeder_warmup(&mut next);
        if previous.is_none_or(|old| run_or_spool_changed(old, &next)) {
            Some(next)
        } else {
            self.queue(next);
            None
        }
    }

    fn queue(&mut self, mut next: BambuLiveObservedStateRow) {
        if self.count == 0 {
            self.first = next.last_seen_at.clone();
            self.started = Instant::now();
        }
        // Each state begins with the current wire packet and only inherits field clocks.
        // A temperature packet may follow a progress report before this batch is flushed.
        if !next.job_details_only
            && next
                .raw_payload_json
                .as_ref()
                .is_some_and(crate::bambu_live_observation::contains_job_report)
        {
            self.last_job_report_at.clone_from(&next.last_seen_at);
        }
        if let Some(queued) = self.raw.as_ref() {
            next.job_details_only &= queued.job_details_only;
            next.fresh_rfid_trays.extend(&queued.fresh_rfid_trays);
            for (position, at) in &queued.fresh_blank_profile_trays {
                next.fresh_blank_profile_trays
                    .entry(*position)
                    .or_insert_with(|| at.clone());
            }
        }
        self.count += 1;
        self.raw = Some(next);
    }

    fn take(&mut self) -> Option<BambuLiveObservedStateRow> {
        let mut next = self.raw.take()?;
        let last = next.last_seen_at.clone();
        annotate_capture_poll_metadata(
            &mut next,
            self.count,
            self.first.as_deref(),
            last.as_deref(),
            self.started.elapsed().as_millis() as i64,
        );
        if let Some(meta) = next
            .raw_payload_json
            .as_mut()
            .and_then(|v| v.get_mut("_bfm_capture"))
            .and_then(Value::as_object_mut)
        {
            meta.insert(
                "snapshot_kind".into(),
                Value::from("persistent_mqtt_subscription"),
            );
            meta.insert(
                "first_subscription_snapshot".into(),
                Value::from(self.first_snapshot),
            );
            meta.insert(
                "job_report_at".into(),
                Value::from(self.last_job_report_at.take()),
            );
            meta.remove("burst_settle_ms");
            meta.remove("poll_timeout_secs");
        }
        self.first_snapshot = false;
        self.count = 0;
        Some(next)
    }

    async fn flush(
        &mut self,
        observer: &mut PrinterObserver,
        stop: &mut watch::Receiver<bool>,
    ) -> Result<bool, String> {
        let previous = observer.entry.config.observed_state.as_ref();
        let (mut raw, file_only) = match (self.take(), previous) {
            (Some(raw), _) => (raw, false),
            (None, Some(old)) if self.plate_lookup.has_result() => (old.clone(), true),
            _ => return Ok(true),
        };
        self.plate_lookup
            .update(&mut raw, previous, observer, stop)
            .await;
        if super::subscription_cancelled(stop) {
            return Ok(false);
        }
        if file_only && raw.job_details.as_ref() == previous.and_then(|p| p.job_details.as_ref()) {
            return Ok(true);
        }
        if file_only {
            raw.fresh_rfid_trays.clear();
            raw.fresh_blank_profile_trays.clear();
        }
        if file_only
            && let Some(meta) = raw
                .raw_payload_json
                .as_mut()
                .and_then(|raw| raw.get_mut("_bfm_capture"))
        {
            // The downloaded plate can enrich the open job without replaying the last MQTT batch.
            meta["job_report_at"] = Value::Null;
            meta["file_only"] = Value::Bool(true);
        }
        let ctx = observer.clone();
        let cancelled = stop.clone();
        let write = super::database_work(move || ctx.save_report(raw, &cancelled));
        let next = tokio::select! {
            biased;
            _ = stop.changed() => return Ok(false),
            result = write => result?,
        };
        if next.is_none() {
            return Ok(false);
        }
        observer.entry.config.observed_state = next;
        Ok(true)
    }
}

pub(super) async fn read_reports(
    observer: &mut PrinterObserver,
    stream: impl AsyncRead + AsyncWrite + Unpin,
    mut reader: MqttReader,
    stop: &mut watch::Receiver<bool>,
    ping_interval: Duration,
) -> Result<(), String> {
    if super::subscription_cancelled(stop) {
        return Ok(());
    }
    let (mut rx, mut tx) = tokio::io::split(stream);
    let topic = format!(
        "device/{}/report",
        observer
            .entry
            .config
            .printer_serial
            .as_deref()
            .unwrap_or("")
            .trim()
    );
    // Keep MQTT alive while SQLite is busy or a very short print ends before
    // its FTPS download finishes. Only the consumer mutates a printer, in wire order.
    let (reports, mut received) = tokio::sync::mpsc::channel(256);
    let mut wire_stop = stop.clone();
    let status_request = crate::bambu_mqtt::build_status_request(
        observer
            .entry
            .config
            .printer_serial
            .as_deref()
            .unwrap_or_default()
            .trim(),
    );
    let pump = async {
        let mut next_ping = Instant::now() + ping_interval;
        let mut awaiting_pong = false;
        let mut seen_running = false;
        let error = loop {
            tokio::select! {
                biased;
                _ = wire_stop.changed() => break "subscription stopped".into(),
                _ = tokio::time::sleep_until(next_ping) => {
                    if awaiting_pong { break "MQTT keepalive response timed out".into(); }
                    let ping = async { tx.write_all(&[0xc0, 0]).await?; tx.flush().await };
                    if !matches!(tokio::time::timeout(Duration::from_secs(3), ping).await, Ok(Ok(()))) {
                        break "failed to send MQTT keepalive".into();
                    }
                    awaiting_pong = true;
                    next_ping = Instant::now() + ping_interval;
                }
                packet = reader.next(&mut rx) => {
                    let (header, payload) = match packet {
                        Ok(packet) => packet,
                        Err(error) => break error,
                    };
                    if header == 0xd0 && payload.is_empty() { awaiting_pong = false; continue; }
                    let message = match live_report(header, &payload, &topic) {
                        Ok(Some(message)) => message,
                        Ok(None) => continue,
                        Err(error) => break error,
                    };
                    // A reprint can reuse the same file. The printer may then send
                    // only the phase change, with the filename absent from its delta.
                    let print = message.get("print").unwrap_or(&message);
                    match print.get("gcode_state").and_then(Value::as_str) {
                        Some("RUNNING") if !seen_running => {
                            seen_running = true;
                            if print.get("gcode_file").and_then(Value::as_str).is_none_or(str::is_empty) {
                                let request = async { tx.write_all(&status_request).await?; tx.flush().await };
                                let _ = tokio::time::timeout(Duration::from_secs(3), request).await;
                            }
                        }
                        phase if matches!(phase,Some("FINISH" | "FINISHED" | "IDLE")) || crate::bambu_live_observation::is_aborted_print_phase(phase) => seen_running = false,
                        _ => {}
                    }
                    let at = match OffsetDateTime::now_utc().format(&Rfc3339) {
                        Ok(at) => at,
                        Err(error) => break error.to_string(),
                    };
                    if reports.try_send(Ok((at,message))).is_err() {
                        break "MQTT report queue is full or closed".into();
                    }
                }
            }
        };
        let _ = reports.send(Err(error)).await;
    };
    let consume = async {
        let mut batch = PendingReports::new();
        let mut next_flush = Instant::now() + UPDATE_INTERVAL;
        let error = loop {
            tokio::select! {
                biased;
                _ = stop.changed() => return Ok(()),
                _ = tokio::time::sleep_until(next_flush) => {
                    if !batch.flush(observer, stop).await? { return Ok(()); }
                    next_flush = Instant::now() + UPDATE_INTERVAL;
                }
                packet = received.recv() => {
                    let (at, message) = match packet {
                        Some(Ok(data)) => data,
                        Some(Err(error)) => break error,
                        None => break "MQTT subscription closed".into(),
                    };
                    if let Some(next) = batch.merge(&message, &at, observer.entry.config.observed_state.as_ref()) {
                        if !batch.flush(observer, stop).await? { return Ok(()); }
                        batch.queue(next);
                        if !batch.flush(observer, stop).await? { return Ok(()); }
                    }
                }
            }
        };
        batch.flush(observer, stop).await?;
        Err(error)
    };
    tokio::pin!(consume);
    tokio::select! {
        result = &mut consume => result,
        _ = pump => consume.await,
    }
}

#[cfg(test)]
#[path = "bambu_live_stream_tests.rs"]
mod tests;
