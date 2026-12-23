//! RFC 6184, single NAL and non-interleaved packetization modes. Only pass
//! complete AVC pictures to the desktop. A lost packet requires a fresh IDR.
use super::{Error, Result, MAX_BYTES};
use h264_reader::{nal::sps::SeqParameterSet, rbsp};

const START: &[u8] = &[0, 0, 0, 1];
const MAX_PARAMETERS: usize = 4096;
const MAX_SLICES: usize = 512;

#[derive(Debug)]
pub(super) struct Frame {
    pub pts: u32,
    pub key: bool,
    pub dimensions: (u32, u32),
    pub data: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Assembler {
    pub(super) payload_type: u8,
    seq: Option<u16>,
    ssrc: Option<u32>,
    timestamp: Option<u32>,
    sps: Vec<u8>,
    pps: Vec<u8>,
    dimensions: Option<(u32, u32)>,
    fragment: Vec<u8>,
    picture: Vec<u8>,
    key: bool,
    synced: bool,
    slices: usize,
}

fn dimensions(nal: &[u8]) -> Result<(u32, u32)> {
    if !(5..=MAX_PARAMETERS).contains(&nal.len()) {
        return Err(Error::Protocol);
    }
    let data = rbsp::decode_nal(nal).map_err(|_| Error::Protocol)?;
    let sps =
        SeqParameterSet::from_bits(rbsp::BitReader::new(&*data)).map_err(|_| Error::Protocol)?;
    let (width, height) = sps.pixel_dimensions().map_err(|_| Error::Protocol)?;
    if !(16..=4096).contains(&width)
        || !(16..=2304).contains(&height)
        || sps.pic_width_in_mbs_minus1 >= 256
        || sps.pic_height_in_map_units_minus1 >= 144
        || sps.max_num_ref_frames > 16
    {
        return Err(Error::Codec);
    }
    Ok((width, height))
}

fn nal_type(nal: &[u8]) -> Result<u8> {
    let header = *nal.first().ok_or(Error::Protocol)?;
    if header & 0x80 != 0 {
        return Err(Error::Protocol);
    }
    Ok(header & 31)
}

fn start_code(data: &[u8]) -> Option<usize> {
    data.windows(3).position(|window| window == [0, 0, 1])
}

/// The only wire representation accepted from a paired authority is our
/// Annex B subset. Parameter sets belong to the beginning of an IDR only.
pub(super) fn valid_sample(mut data: &[u8], key: bool, expected: (u32, u32)) -> bool {
    let prefix = if key { 2 } else { 0 };
    let mut count = 0;
    while !data.is_empty() {
        let Some(body) = data.strip_prefix(START) else {
            return false;
        };
        let end = match start_code(body) {
            Some(i) if i > 0 && body[i - 1] == 0 => i - 1,
            Some(_) => return false,
            None => body.len(),
        };
        let (nal, rest) = body.split_at(end);
        if nal.len() < 2 || count >= MAX_SLICES + prefix {
            return false;
        }
        let valid = match (key, count, nal_type(nal)) {
            (true, 0, Ok(7)) => dimensions(nal) == Ok(expected),
            (true, 1, Ok(8)) => nal.len() <= MAX_PARAMETERS,
            (true, 2.., Ok(5)) | (false, _, Ok(1)) => count > prefix || nal[1] & 0x80 != 0,
            _ => false,
        };
        if !valid {
            return false;
        }
        count += 1;
        data = rest;
    }
    count > prefix
}

impl Assembler {
    pub(super) fn parameter(&mut self, nal: &[u8]) -> Result<()> {
        if !(2..=MAX_PARAMETERS).contains(&nal.len()) || start_code(nal).is_some() {
            return Err(Error::Protocol);
        }
        match nal_type(nal)? {
            7 if nal != self.sps => {
                self.dimensions = Some(dimensions(nal)?);
                self.sps = nal.to_vec();
                self.synced = false;
            }
            8 if nal != self.pps => {
                self.pps = nal.to_vec();
                self.synced = false;
            }
            7 | 8 => {}
            _ => return Err(Error::Protocol),
        }
        Ok(())
    }

    fn lose_sync(&mut self) {
        self.synced = false;
        self.picture.clear();
        self.fragment.clear();
        self.slices = 0;
        self.key = false;
    }

    fn nal(&mut self, nal: &[u8]) -> Result<()> {
        let kind = nal_type(nal)?;
        match kind {
            7 | 8 => {
                if self.slices != 0 {
                    self.lose_sync();
                }
                return self.parameter(nal);
            }
            // No user metadata, filler, recovery messages or unrelated tracks.
            6 | 9..=12 => return Ok(()),
            1 | 5 if nal.len() > 1 => {}
            _ => return Err(Error::Protocol),
        }
        if self.slices == 0 {
            // first_mb_in_slice = 0 has a single leading one bit in Exp-Golomb.
            // After loss, a later slice of an IDR alone cannot restart decoding.
            if nal[1] & 0x80 == 0 {
                self.lose_sync();
                return Ok(());
            }
            self.key = kind == 5;
            if self.key {
                if self.sps.is_empty() || self.pps.is_empty() {
                    return Ok(());
                }
                for param in [&self.sps, &self.pps] {
                    self.picture.extend_from_slice(START);
                    self.picture.extend_from_slice(param);
                }
            } else if !self.synced {
                return Ok(());
            }
        }
        if self.key != (kind == 5)
            || self.slices >= MAX_SLICES
            || start_code(nal).is_some()
            || self.picture.len() + START.len() + nal.len() > MAX_BYTES
        {
            return Err(Error::Protocol);
        }
        self.slices += 1;
        self.picture.extend_from_slice(START);
        self.picture.extend_from_slice(nal);
        Ok(())
    }

    fn payload(&mut self, data: &[u8]) -> Result<()> {
        let kind = nal_type(data)?;
        if kind != 28 && !self.fragment.is_empty() {
            self.lose_sync();
        }
        match kind {
            24 => {
                let mut body = &data[1..];
                while body.len() >= 2 {
                    let len = usize::from(u16::from_be_bytes([body[0], body[1]]));
                    self.nal(body.get(2..2 + len).ok_or(Error::Protocol)?)?;
                    body = &body[2 + len..];
                }
                if !body.is_empty() || data.len() == 1 {
                    return Err(Error::Protocol);
                }
            }
            28 if data.len() > 2 => {
                let start = data[1] & 128 != 0;
                let end = data[1] & 64 != 0;
                let head = (data[0] & 0xe0) | (data[1] & 31);
                if start && end || data[1] & 32 != 0 {
                    return Err(Error::Protocol);
                }
                if start {
                    if !self.fragment.is_empty() {
                        self.lose_sync();
                    }
                    self.fragment.push(head);
                } else if self.fragment.first() != Some(&head) {
                    // Joining in the middle of a frame is normal.
                    self.lose_sync();
                    return Ok(());
                }
                if self.fragment.len() + data.len() - 2 > MAX_BYTES {
                    return Err(Error::Protocol);
                }
                self.fragment.extend_from_slice(&data[2..]);
                if end {
                    let nal = std::mem::take(&mut self.fragment);
                    self.nal(&nal)?;
                }
            }
            _ => self.nal(data)?,
        }
        Ok(())
    }

    pub(super) fn push(&mut self, packet: &[u8]) -> Result<Option<Frame>> {
        if packet.len() < 12 || packet[0] >> 6 != 2 {
            return Err(Error::Protocol);
        }
        if packet[1] & 127 != self.payload_type {
            return Ok(None);
        }
        let seq = u16::from_be_bytes([packet[2], packet[3]]);
        let pts = u32::from_be_bytes(packet[4..8].try_into().unwrap());
        let ssrc = u32::from_be_bytes(packet[8..12].try_into().unwrap());
        if self.ssrc.replace(ssrc).is_some_and(|old| ssrc != old) {
            return Err(Error::Protocol);
        }
        let mut offset = 12 + 4 * usize::from(packet[0] & 15);
        if packet[0] & 16 != 0 {
            let ext = packet.get(offset..offset + 4).ok_or(Error::Protocol)?;
            offset += 4 + 4 * usize::from(u16::from_be_bytes([ext[2], ext[3]]));
        }
        let mut end = packet.len();
        if packet[0] & 32 != 0 {
            let count = usize::from(packet[end - 1]);
            if count == 0 || count > end {
                return Err(Error::Protocol);
            }
            end -= count;
        }
        let body = packet.get(offset..end).ok_or(Error::Protocol)?;
        if self
            .seq
            .replace(seq)
            .is_some_and(|old| old.wrapping_add(1) != seq)
            || (self.timestamp.is_some_and(|old| old != pts)
                && (!self.picture.is_empty() || !self.fragment.is_empty()))
        {
            self.lose_sync();
        }
        self.timestamp = Some(pts);
        self.payload(body).map_err(|e| e.at(Error::H264))?;
        if packet[1] & 128 == 0 {
            return Ok(None);
        }
        if !self.fragment.is_empty() {
            self.lose_sync();
        }
        if self.picture.is_empty() {
            return Ok(None);
        }
        self.synced = true;
        self.slices = 0;
        Ok(Some(Frame {
            pts,
            dimensions: self.dimensions.ok_or(Error::Protocol)?,
            key: std::mem::take(&mut self.key),
            data: std::mem::take(&mut self.picture),
        }))
    }
}
