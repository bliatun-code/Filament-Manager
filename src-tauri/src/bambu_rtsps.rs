//! The library authority owns the pinned connection. Desktops receive only
//! bounded H.264 access units, without SDP, network addresses or credentials.
use super::{camera, PrinterObserver};
use crate::backend::database_bambu_live_settings::same_poll_binding;
use crate::backend::filament_database::FilamentDatabase;
use crate::bambu_live_observation::now_iso_string;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tokio::sync::watch;

#[path = "bambu_rtsps_control.rs"]
mod control;
#[path = "bambu_rtsps_h264.rs"]
mod h264;
#[path = "bambu_rtsps_rtcp.rs"]
mod rtcp;
#[cfg(test)]
#[path = "bambu_rtsps_tests.rs"]
mod tests;

const PORT: u16 = 322;
const MAX_BYTES: usize = 2 * 1024 * 1024;
// Paired desktops fetch a second of compressed frames per request.
const MAX_SAMPLES: usize = 60;
const IDLE: Duration = Duration::from_secs(3);
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(12);
const FRAME_TIMEOUT: Duration = Duration::from_secs(7);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Error {
    Unavailable,
    Auth,
    Disabled,
    Trust,
    Protocol,
    Describe,
    Sdp,
    Setup,
    Play,
    Rtp,
    H264,
    Codec,
}

impl Error {
    // Name the failed operation without forwarding a URI, server reply or credentials.
    fn at(self, stage: Self) -> Self {
        if self == Self::Protocol {
            stage
        } else {
            self
        }
    }

    pub(crate) fn status(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::Disabled => "disabled",
            Self::Auth => "camera_auth",
            Self::Trust => "camera_tls",
            Self::Describe => "camera_describe",
            Self::Sdp => "camera_sdp",
            Self::Setup => "camera_setup",
            Self::Play => "camera_play",
            Self::Rtp => "camera_rtp",
            Self::H264 => "camera_h264",
            Self::Codec => "camera_codec",
            Self::Protocol => "camera_format",
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

pub(crate) fn supported(model: &str) -> bool {
    let model = model.trim().to_ascii_uppercase();
    matches!(
        model.strip_prefix("BAMBU LAB ").unwrap_or(&model),
        "X1" | "X1C"
            | "X1 CARBON"
            | "X1E"
            | "P2S"
            | "P3C"
            | "X2D"
            | "H2D"
            | "H2D PRO"
            | "H2C"
            | "H2S"
            | "H3C"
    )
}

pub(crate) fn configured(
    db: &FilamentDatabase,
    printer: &str,
) -> std::result::Result<bool, String> {
    Ok(db
        .list_printers()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|p| p.id == printer && supported(&p.model)))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Video {
    width: u32,
    height: u32,
    cursor: String,
    frames: Vec<Sample>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    key: bool,
    pts: u32,
    data: String,
}

// Cursors select a position only within the already authorized feed.
// They never identify a printer, library or media binding.
fn position(s: &str) -> Option<(u64, u64)> {
    let (id, seq) = s.split_once('.')?;
    if id.len() != 16
        || seq.len() != 16
        || !id.bytes().chain(seq.bytes()).all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    Some((
        u64::from_str_radix(id, 16).ok()?,
        u64::from_str_radix(seq, 16).ok()?,
    ))
}

pub(crate) fn valid_cursor(s: &str) -> bool {
    s == "start" || position(s).is_some()
}

impl Video {
    // Also check a paired Host's response in native code before handing any
    // compressed data to the WebView. The first response needs an IDR.
    pub(crate) fn valid(&self, requested: Option<&str>) -> bool {
        let Some((id, last)) = position(&self.cursor) else {
            return false;
        };
        let n = self.frames.len();
        if !(1..=MAX_SAMPLES).contains(&n)
            || last < n as u64
            || !(16..=4096).contains(&self.width)
            || !(16..=2304).contains(&self.height)
            || (requested.is_none() && n != 1)
        {
            return false;
        }
        if requested.and_then(position) != Some((id, last - n as u64)) && !self.frames[0].key {
            return false;
        }
        let mut budget = MAX_BYTES;
        self.frames.iter().all(|sample| {
            if sample.data.len() > budget.div_ceil(3) * 4 {
                return false;
            }
            let Ok(bytes) = STANDARD.decode(&sample.data) else {
                return false;
            };
            if bytes.len() > budget
                || !h264::valid_sample(&bytes, sample.key, (self.width, self.height))
            {
                return false;
            }
            budget -= bytes.len();
            true
        })
    }
}

struct Captured {
    frame: h264::Frame,
    at: String,
    received: Instant,
}

#[derive(Default)]
struct Buffer {
    newest: u64,
    bytes: usize,
    pictures: VecDeque<Arc<Captured>>,
    closed: Option<Error>,
}

impl Buffer {
    fn push(&mut self, frame: h264::Frame) {
        if let Some(last) = self.pictures.back()
            && frame.dimensions != last.frame.dimensions
        {
            self.pictures.clear();
            self.bytes = 0;
        }
        self.bytes += frame.data.len();
        self.newest += 1;
        self.pictures.push_back(Arc::new(Captured {
            frame,
            at: now_iso_string(),
            received: Instant::now(),
        }));
        while self.pictures.len() > 120 || self.bytes > MAX_BYTES {
            self.bytes -= self.pictures.pop_front().unwrap().frame.data.len();
        }
    }

    fn select(
        &self,
        after: u64,
        continuous: bool,
        live: bool,
    ) -> Option<(u64, Vec<Arc<Captured>>)> {
        if after >= self.newest {
            return None;
        }
        let skipped = self.newest - self.pictures.len() as u64;
        let offset = after.saturating_sub(skipped) as usize;
        let start = if continuous
            && after >= skipped
            && self.pictures.get(offset)?.received.elapsed() < IDLE
        {
            offset
        } else {
            // New viewers and slow clients must rejoin at a complete keyframe.
            self.pictures
                .iter()
                .rposition(|f| f.frame.key && f.received.elapsed() < IDLE)
                .filter(|pos| *pos >= offset)?
        };
        let limit = if live { MAX_SAMPLES } else { 1 };
        let samples: Vec<_> = self
            .pictures
            .iter()
            .skip(start)
            .take(limit)
            .cloned()
            .collect();
        Some((skipped + (start + samples.len()) as u64, samples))
    }
}

// A short, shared playback window. The registry holds weak references only.
// A view leaving Live stops extending its lease, including on Client loss.
struct Feed {
    owner: PrinterObserver,
    id: u64,
    state: watch::Sender<Buffer>,
    live_until: Mutex<Option<Instant>>,
}

static FEEDS: Mutex<Vec<Weak<Feed>>> = Mutex::new(Vec::new());

impl Feed {
    fn matches(&self, other: &PrinterObserver) -> bool {
        self.owner.db_path == other.db_path
            && self.owner.authority == other.authority
            && self.owner.entry.printer_id == other.entry.printer_id
            && same_poll_binding(&self.owner.entry.config, &other.entry.config)
    }

    fn open(owner: &PrinterObserver, port: u16) -> Result<(Arc<Self>, watch::Receiver<Buffer>)> {
        let mut all = FEEDS.lock().map_err(|_| Error::Unavailable)?;
        all.retain(|weak| weak.strong_count() > 0);
        for feed in all.iter().filter_map(Weak::upgrade) {
            if feed.matches(owner) {
                let rx = feed.state.subscribe();
                if rx.borrow().closed.is_none() {
                    return Ok((feed, rx));
                }
            }
        }
        let reader = camera::READERS
            .try_acquire()
            .map_err(|_| Error::Unavailable)?;
        let (state, rx) = watch::channel(Buffer::default());
        let mut owner = owner.clone();
        owner.entry.config.observed_state = None;
        owner.entry.config.access_code = None;
        let feed = Arc::new(Self {
            owner,
            id: rand::random(),
            state,
            live_until: Mutex::new(None),
        });
        all.push(Arc::downgrade(&feed));
        let worker = feed.clone();
        tokio::spawn(async move {
            let _reader = reader;
            let result = tokio::select! {
                biased;
                _ = worker.idle() => Error::Unavailable,
                error = Box::pin(worker.run(port)) => error,
            };
            worker
                .state
                .send_modify(|state| state.closed = Some(result));
        });
        Ok((feed, rx))
    }

    async fn idle(&self) {
        loop {
            self.state.closed().await;
            let until = self.live_until.lock().ok().and_then(|t| *t);
            let Some(until) = until.filter(|t| *t > Instant::now()) else {
                return;
            };
            tokio::time::sleep_until(until.into()).await;
        }
    }

    async fn run(&self, port: u16) -> Error {
        let connection = tokio::time::timeout(
            RESPONSE_TIMEOUT,
            Box::pin(control::connect(&self.owner, port)),
        )
        .await;
        let mut camera = match connection {
            Ok(Ok(stream)) => stream,
            Ok(Err(err)) => return err,
            Err(_) => return Error::Unavailable,
        };
        loop {
            match tokio::time::timeout(FRAME_TIMEOUT, camera.next_frame()).await {
                Ok(Ok(frame)) => self.state.send_modify(|state| state.push(frame)),
                Ok(Err(err)) => return err.at(Error::Rtp),
                Err(_) => return Error::Unavailable,
            }
        }
    }
}

async fn receive(
    owner: &PrinterObserver,
    cursor: Option<&str>,
    port: u16,
) -> Result<(Video, String)> {
    let (feed, mut rx) = Feed::open(owner, port)?;
    let joined = rx.borrow().newest;
    let after = cursor
        .and_then(position)
        .filter(|(id, seq)| *id == feed.id && *seq <= joined);
    let live = cursor.is_some();
    if after.is_some() {
        // Batch adjacent pictures. A desktop needs only a few authenticated
        // requests per second even if the printer produces 30 frames per second.
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    loop {
        let (captured, closed) = {
            let state = rx.borrow_and_update();
            (
                state.select(after.map_or(joined, |(_, n)| n), after.is_some(), live),
                state.closed,
            )
        };
        if let Some((seq, pictures)) = captured {
            if live {
                *feed.live_until.lock().map_err(|_| Error::Unavailable)? =
                    Some(Instant::now() + IDLE);
            }
            let last = pictures.last().ok_or(Error::Protocol)?;
            let (width, height) = last.frame.dimensions;
            let frames = pictures
                .iter()
                .map(|f| Sample {
                    key: f.frame.key,
                    pts: f.frame.pts,
                    data: STANDARD.encode(&f.frame.data),
                })
                .collect();
            let video = Video {
                width,
                height,
                frames,
                cursor: format!("{:016x}.{seq:016x}", feed.id),
            };
            return Ok((video, last.at.clone()));
        }
        if let Some(error) = closed {
            return Err(error);
        }
        rx.changed().await.map_err(|_| Error::Unavailable)?;
    }
}

pub(crate) async fn read(owner: &PrinterObserver, cursor: Option<&str>) -> Result<(Video, String)> {
    tokio::time::timeout(RESPONSE_TIMEOUT, receive(owner, cursor, PORT))
        .await
        .map_err(|_| Error::Unavailable)?
}
