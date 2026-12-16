//! RTP/AVP over the negotiated interleaved TCP channel. Reply to matching
//! sender reports with RR + SDES (RFC 3550). Never send a host or device name.
use std::time::{Duration, Instant};

pub(super) struct Feedback {
    id: u32,
    started: Instant,
    source: Option<u32>,
    highest: u32,
    first: u32,
    received: u32,
    transit: Option<u32>,
    jitter: f64,
    last: Option<Instant>,
}

impl Feedback {
    pub(super) fn new() -> Self {
        Self {
            id: rand::random(),
            started: Instant::now(),
            source: None,
            highest: 0,
            first: 0,
            received: 0,
            transit: None,
            jitter: 0.0,
            last: None,
        }
    }

    pub(super) fn received(&mut self, packet: &[u8]) {
        let Some(head) = packet.get(..12) else { return };
        let seq = u16::from_be_bytes([head[2], head[3]]);
        let pts = u32::from_be_bytes(head[4..8].try_into().unwrap());
        let sender = u32::from_be_bytes(head[8..12].try_into().unwrap());
        if self.source.is_none() {
            self.source = Some(sender);
            self.first = seq.into();
            self.highest = seq.into();
        } else if self.source == Some(sender) {
            self.highest = self
                .highest
                .wrapping_add(u32::from(seq.wrapping_sub(self.highest as u16)));
        } else {
            return;
        }
        self.received = self.received.saturating_add(1);
        let delta = ((self.started.elapsed().as_micros() * 9 / 100) as u32).wrapping_sub(pts);
        if let Some(previous) = self.transit.replace(delta) {
            let variation = (delta.wrapping_sub(previous) as i32).unsigned_abs();
            self.jitter += (f64::from(variation) - self.jitter) / 16.;
        }
    }

    pub(super) fn sender_report(&mut self, packet: &[u8]) -> Option<Vec<u8>> {
        let source = self.source?;
        if packet.len() < 28
            || packet[0] >> 6 != 2
            || packet[1] != 200
            || !(28..=packet.len())
                .contains(&((usize::from(u16::from_be_bytes([packet[2], packet[3]])) + 1) * 4))
            || packet[4..8] != source.to_be_bytes()
            || self
                .last
                .is_some_and(|at| at.elapsed() < Duration::from_secs(2))
        {
            return None;
        }
        self.last = Some(Instant::now());
        let lost = self
            .highest
            .saturating_sub(self.first)
            .saturating_add(1)
            .saturating_sub(self.received)
            .min(0x7fffff);
        let mut out = vec![b'$', 1, 0, 48, 0x81, 201, 0, 7];
        for n in [self.id, source, lost, self.highest, self.jitter as u32] {
            out.extend(n.to_be_bytes());
        }
        out.extend(&packet[10..14]); // middle 32 bits of SR NTP timestamp
        out.extend([0; 4]); // immediate reply
        out.extend([0x81, 202, 0, 3]);
        out.extend(self.id.to_be_bytes());
        out.extend([1, 2, b'f', b'm', 0, 0, 0, 0]);
        Some(out)
    }
}
