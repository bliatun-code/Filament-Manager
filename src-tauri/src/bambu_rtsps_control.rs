//! Read-only RTSP/1.0 over an already trusted TLS connection. No redirection,
//! alternate hosts, UDP ports, firmware URLs, shell commands or plaintext RTSP.
use super::{h264::Assembler, Error, Result};
use crate::bambu_live::{database_work, plate_ftps::Pinned, CredentialKey, PrinterObserver};
use base64::{engine::general_purpose::STANDARD, Engine};
use http_auth::{PasswordClient, PasswordParams};
use std::{collections::VecDeque, io::Write, net::SocketAddr};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use zeroize::Zeroizing;

type Stream = BufReader<TlsStream<TcpStream>>;
const PATH: &str = "/streaming/live/1";
const MAX_HEADERS: usize = 16 * 1024;
const MAX_SDP: usize = 64 * 1024;
const MAX_EARLY_PACKETS: usize = 512;
const MAX_EARLY_BYTES: usize = 1024 * 1024;

type Packets = VecDeque<(u8, Vec<u8>)>;

async fn read_packet(
    reader: &mut (impl AsyncBufRead + Unpin),
    buf: &mut Vec<u8>,
    budget: usize,
) -> Result<u8> {
    let mut header = [0; 4];
    reader
        .read_exact(&mut header)
        .await
        .map_err(|_| Error::Unavailable)?;
    let [b'$', channel @ 0..=1, high, low] = header else {
        return Err(Error::Protocol);
    };
    let size = usize::from(u16::from_be_bytes([high, low]));
    if size < 4 || size > budget {
        return Err(Error::Protocol);
    }
    buf.resize(size, 0);
    reader
        .read_exact(buf)
        .await
        .map_err(|_| Error::Unavailable)?;
    Ok(channel)
}

// The P3C can send an RTCP sender report before the PLAY status line. Read
// only complete frames on the negotiated channels. Keep wire order, but do
// not process or acknowledge any media until PLAY and its session validate.
async fn before_play_reply(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<Packets> {
    let mut packets = Packets::new();
    let mut remaining = MAX_EARLY_BYTES;
    while reader
        .fill_buf()
        .await
        .map_err(|_| Error::Unavailable)?
        .first()
        == Some(&b'$')
    {
        if packets.len() >= MAX_EARLY_PACKETS {
            return Err(Error::Protocol);
        }
        let mut buf = Vec::new();
        let channel = read_packet(reader, &mut buf, remaining).await?;
        remaining -= buf.len();
        packets.push_back((channel, buf));
    }
    Ok(packets)
}

#[derive(Default)]
struct Reply {
    status: u16,
    session: Option<String>,
    transport: Option<String>,
    challenge: Option<String>,
    body: String,
    pending: Packets,
}

fn single<T>(dest: &mut Option<T>, value: T) -> Result<()> {
    if dest.replace(value).is_some() {
        return Err(Error::Protocol);
    }
    Ok(())
}

async fn reply(reader: &mut (impl AsyncBufRead + Unpin), expected: u32) -> Result<Reply> {
    let mut result = Reply::default();
    let mut line = Vec::new();
    let mut remaining = MAX_HEADERS;
    let mut sequence = None;
    let mut length = None;
    loop {
        line.clear();
        let bytes = (&mut *reader)
            .take(remaining as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| Error::Unavailable)?;
        remaining -= bytes;
        let text = std::str::from_utf8(&line)
            .ok()
            .and_then(|s| s.strip_suffix("\r\n"))
            .ok_or(Error::Protocol)?;
        if text.is_empty() {
            break;
        }
        if text.chars().any(|c| c.is_control() && c != '\t') {
            return Err(Error::Protocol);
        }
        if result.status == 0 {
            let mut parts = text.split_ascii_whitespace();
            if parts.next() != Some("RTSP/1.0") {
                return Err(Error::Protocol);
            }
            result.status = parts
                .next()
                .and_then(|s| s.parse().ok())
                .filter(|n| *n >= 100)
                .ok_or(Error::Protocol)?;
            continue;
        }
        let (name, value) = text.split_once(':').ok_or(Error::Protocol)?;
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "cseq" => single(
                &mut sequence,
                value.parse::<u32>().map_err(|_| Error::Protocol)?,
            )?,
            "content-length" => single(
                &mut length,
                value.parse::<usize>().map_err(|_| Error::Protocol)?,
            )?,
            "www-authenticate"
                if value
                    .split_ascii_whitespace()
                    .next()
                    .is_some_and(|s| s.eq_ignore_ascii_case("digest")) =>
            {
                single(&mut result.challenge, value.to_owned())?
            }
            "session" => {
                let sid = value.split(';').next().unwrap_or_default().trim();
                if !token(sid) {
                    return Err(Error::Protocol);
                }
                single(&mut result.session, sid.to_owned())?;
            }
            "transport" => single(&mut result.transport, value.to_ascii_lowercase())?,
            "transfer-encoding" => return Err(Error::Protocol),
            _ => {}
        }
    }
    let size = length.unwrap_or(0);
    if sequence != Some(expected) || size > MAX_SDP {
        return Err(Error::Protocol);
    }
    let mut body = vec![0; size];
    reader
        .read_exact(&mut body)
        .await
        .map_err(|_| Error::Unavailable)?;
    result.body = String::from_utf8(body).map_err(|_| Error::Protocol)?;
    Ok(result)
}

fn token(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && !matches!(s, "." | "..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.=".contains(&b))
}

fn track_uri(base: &str, control: &str) -> Result<String> {
    // Even an absolute SDP control may only select one track at the pinned endpoint.
    let path = control
        .strip_prefix(base)
        .or_else(|| control.strip_prefix(&base.replacen("rtsps:", "rtsp:", 1)))
        .or_else(|| control.strip_prefix(PATH))
        .and_then(|s| s.strip_prefix('/'))
        .unwrap_or(control);
    if !token(path) {
        return Err(Error::Protocol);
    }
    Ok(format!("{base}/{path}"))
}

fn video_track(sdp: &str, base: &str) -> Result<(String, Assembler)> {
    let mut lines = sdp.lines().map(str::trim).peekable();
    while let Some(line) = lines.next() {
        let Some(video) = line.strip_prefix("m=video ") else {
            continue;
        };
        let mut parts = video.split_ascii_whitespace();
        if !matches!(parts.nth(1), Some("RTP/AVP" | "RTP/AVP/TCP")) {
            continue;
        }
        let payloads: Vec<_> = parts.collect();
        let mut control = None;
        let mut codec = None;
        let mut formats = Vec::new();
        while lines.peek().is_some_and(|l| !l.starts_with("m=")) {
            let line = lines.next().unwrap();
            if let Some(id) = line.strip_prefix("a=control:") {
                single(&mut control, id.trim())?;
            } else if let Some((pt, desc)) = line
                .strip_prefix("a=rtpmap:")
                .and_then(|s| s.split_once(' '))
            {
                if desc.trim().eq_ignore_ascii_case("H264/90000") && payloads.contains(&pt) {
                    codec = Some(pt);
                }
            } else if let Some(fmt) = line.strip_prefix("a=fmtp:") {
                formats.push(fmt);
            }
        }
        let Some(pt) = codec else { continue };
        let mut assembler = Assembler::default();
        assembler.payload_type = pt
            .parse::<u8>()
            .ok()
            .filter(|n| *n <= 127)
            .ok_or(Error::Protocol)?;
        for fmt in formats {
            let Some((index, values)) = fmt.split_once(' ') else {
                continue;
            };
            if index != pt {
                continue;
            }
            for pair in values.split(';') {
                let Some((key, value)) = pair.trim().split_once('=') else {
                    continue;
                };
                if key.eq_ignore_ascii_case("packetization-mode")
                    && !matches!(value.trim(), "0" | "1")
                {
                    return Err(Error::Codec);
                }
                if key.eq_ignore_ascii_case("sprop-parameter-sets") {
                    for param in value.split(',') {
                        let nal = STANDARD.decode(param.trim()).map_err(|_| Error::Protocol)?;
                        assembler.parameter(&nal)?;
                    }
                }
            }
        }
        return Ok((track_uri(base, control.ok_or(Error::Protocol)?)?, assembler));
    }
    Err(Error::Codec)
}

struct Control {
    stream: Stream,
    seq: u32,
    digest: Option<PasswordClient>,
}

impl Control {
    // Queue each authenticated request in rustls while the media binding and
    // credential gate are held. Flush only after releasing the database gate.
    async fn request(
        mut self,
        owner: &PrinterObserver,
        method: &'static str,
        uri: &str,
        fields: &str,
    ) -> Result<(Self, Reply)> {
        for attempt in 0..2 {
            self.seq += 1;
            let head = format!(
                "{method} {uri} RTSP/1.0\r\nCSeq: {}\r\nUser-Agent: FilamentManager\r\n{fields}",
                self.seq
            );
            if self.digest.is_some() {
                let owner = owner.clone();
                let uri = uri.to_owned();
                self = database_work(move || {
                    owner
                        .with_media_binding(|db, config| {
                            if !super::configured(db, &owner.entry.printer_id)? {
                                return Err("Camera model changed".into());
                            }
                            let id = config
                                .access_code_binding_id
                                .as_deref()
                                .ok_or("Missing camera binding")?;
                            let key = CredentialKey::bambu_access_code(&owner.entry.printer_id, id)
                                .map_err(|_| "Invalid camera binding")?;
                            let secret = owner
                                .credentials
                                .get(&key)
                                .map_err(|_| "Credential unavailable")?
                                .ok_or("Credential unavailable")?;
                            let password =
                                secret.expose_utf8().map_err(|_| "Invalid credential")?;
                            let auth = Zeroizing::new(
                                self.digest
                                    .as_mut()
                                    .ok_or("Missing challenge")?
                                    .respond(&PasswordParams {
                                        username: "bblp",
                                        password,
                                        uri: &uri,
                                        method,
                                        body: Some(&[]),
                                    })
                                    .map_err(|_| "Invalid challenge")?,
                            );
                            if auth.chars().any(char::is_control) || !auth.starts_with("Digest ") {
                                return Err("Invalid authorization".into());
                            }
                            let mut out = self.stream.get_mut().get_mut().1.writer();
                            write!(out, "{head}Authorization: {}\r\n\r\n", *auth)
                                .map_err(|_| "Camera login failed")?;
                            Ok(self)
                        })?
                        .ok_or_else(|| "Camera binding changed".into())
                })
                .await
                .map_err(|_| Error::Disabled)?;
            } else {
                self.stream
                    .write_all(format!("{head}\r\n").as_bytes())
                    .await
                    .map_err(|_| Error::Unavailable)?;
            }
            self.stream.flush().await.map_err(|_| Error::Unavailable)?;
            let pending = if method == "PLAY" {
                before_play_reply(&mut self.stream).await?
            } else {
                Packets::new()
            };
            let mut response = reply(&mut self.stream, self.seq).await?;
            response.pending = pending;
            match response.status {
                200 => return Ok((self, response)),
                401 if attempt == 0 && self.digest.is_none() => {
                    let challenge = response.challenge.as_deref().ok_or(Error::Auth)?;
                    self.digest =
                        Some(PasswordClient::try_from(challenge).map_err(|_| Error::Auth)?);
                }
                401 | 403 => return Err(Error::Auth),
                _ => return Err(Error::Protocol),
            }
        }
        Err(Error::Auth)
    }
}

pub(super) struct Camera {
    stream: Stream,
    pending: Packets,
    assembler: Assembler,
    feedback: super::rtcp::Feedback,
}

pub(super) async fn connect(owner: &PrinterObserver, port: u16) -> Result<Camera> {
    let host = owner.entry.config.host.as_deref().ok_or(Error::Disabled)?;
    let pin = Pinned::new(owner).map_err(|_| Error::Disabled)?;
    let tcp = TcpStream::connect((host, port))
        .await
        .map_err(|_| Error::Unavailable)?;
    let address: SocketAddr = tcp.peer_addr().map_err(|_| Error::Unavailable)?;
    let base = format!("rtsps://{address}{PATH}");
    let stream = pin.wrap(tcp).await.map_err(|_| Error::Trust)?;
    let control = Control {
        stream: BufReader::new(stream),
        digest: None,
        seq: 0,
    };
    let (control, desc) = control
        .request(owner, "DESCRIBE", &base, "Accept: application/sdp\r\n")
        .await
        .map_err(|e| e.at(Error::Describe))?;
    let (video, assembler) = video_track(&desc.body, &base).map_err(|e| e.at(Error::Sdp))?;
    let (control, setup) = control
        .request(
            owner,
            "SETUP",
            &video,
            "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n",
        )
        .await
        .map_err(|e| e.at(Error::Setup))?;
    let transport = setup.transport.as_deref().ok_or(Error::Setup)?;
    if !transport.starts_with("rtp/avp/tcp;")
        || !transport.split(';').any(|s| s.trim() == "interleaved=0-1")
    {
        return Err(Error::Setup);
    }
    let session = setup.session.ok_or(Error::Setup)?;
    let (control, play) = control
        .request(
            owner,
            "PLAY",
            &base,
            &format!("Session: {session}\r\nRange: npt=0.000-\r\n"),
        )
        .await
        .map_err(|e| e.at(Error::Play))?;
    if play.session.is_some_and(|id| id != session) {
        return Err(Error::Play);
    }
    Ok(Camera {
        stream: control.stream,
        pending: play.pending,
        assembler,
        feedback: super::rtcp::Feedback::new(),
    })
}

impl Camera {
    pub(super) async fn next_frame(&mut self) -> Result<super::h264::Frame> {
        let mut buf = Vec::new();
        for _ in 0..8192 {
            let channel = if let Some((channel, data)) = self.pending.pop_front() {
                buf = data;
                channel
            } else {
                read_packet(&mut self.stream, &mut buf, u16::MAX.into()).await?
            };
            match channel {
                0 => {
                    let frame = self.assembler.push(&buf)?;
                    if buf[1] & 127 == self.assembler.payload_type {
                        self.feedback.received(&buf);
                    }
                    if let Some(frame) = frame {
                        return Ok(frame);
                    }
                }
                1 => {
                    if let Some(report) = self.feedback.sender_report(&buf) {
                        self.stream
                            .write_all(&report)
                            .await
                            .map_err(|_| Error::Unavailable)?;
                        self.stream.flush().await.map_err(|_| Error::Unavailable)?;
                    }
                }
                _ => return Err(Error::Protocol),
            }
        }
        Err(Error::Protocol)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_a_local_h264_track_on_the_fixed_pinned_endpoint() {
        let base = "rtsps://127.0.0.1:322/streaming/live/1";
        let sdp = |track: &str| {
            format!(
                "v=0\r\nm=video 0 RTP/AVP 100\r\na=rtpmap:100 H264/90000\r\na=control:{track}\r\n"
            )
        };
        let expected = format!("{base}/trackID=1");
        for track in [
            "trackID=1",
            "/streaming/live/1/trackID=1",
            &expected,
            "rtsp://127.0.0.1:322/streaming/live/1/trackID=1",
        ] {
            assert_eq!(video_track(&sdp(track), base).unwrap().0, expected);
        }
        for track in [
            "",
            "..",
            "../other",
            "/track1",
            "track?x=1",
            "track1\r\nx: y\r\na=control:track2",
            "rtsps://other.invalid:322/streaming/live/1/track1",
            "rtsps://127.0.0.1:554/streaming/live/1/track1",
        ] {
            assert!(video_track(&sdp(track), base).is_err());
        }
        assert!(matches!(
            video_track(&sdp("track1").replace("H264", "H265"), base),
            Err(Error::Codec)
        ));
        assert!(matches!(
            video_track(
                &(sdp("track1") + "a=fmtp:100 packetization-mode=2\r\n"),
                base
            ),
            Err(Error::Codec)
        ));
    }

    #[tokio::test]
    async fn early_packets_are_bounded_and_do_not_consume_the_rtsp_reply() {
        // Force every header and body across read boundaries.
        let bytes = b"$\x01\x00\x04\x80\xc8\n$RTSP/1.0 200 OK\r\nCSeq: 4\r\n\r\n";
        let mut split = BufReader::with_capacity(1, &bytes[..]);
        let packets = before_play_reply(&mut split).await.unwrap();
        assert_eq!(packets[0], (1, vec![0x80, 200, b'\n', b'$']));
        assert_eq!(reply(&mut split, 4).await.unwrap().status, 200);
        assert!(reply(&mut &bytes[..], 4).await.is_err());
        let mut largest = vec![b'$', 0, 255, 255];
        largest.resize(4 + u16::MAX as usize, 0);
        for wire in [
            largest.repeat(MAX_EARLY_BYTES / u16::MAX as usize + 1),
            bytes[..8].repeat(MAX_EARLY_PACKETS + 1),
            b"$\x02\x00\x04xxxx".to_vec(),
            b"$\x00\x00\x00".to_vec(),
        ] {
            assert_eq!(
                before_play_reply(&mut &wire[..]).await,
                Err(Error::Protocol)
            );
        }
        for truncated in [&bytes[..3], &bytes[..7]] {
            assert_eq!(
                before_play_reply(&mut &truncated[..]).await,
                Err(Error::Unavailable)
            );
        }
    }

    #[tokio::test]
    async fn rejects_ambiguous_or_unbounded_replies_before_reading_the_stream() {
        for value in [
            "CSeq: 2",
            "CSeq: 1\r\nCSeq: 1",
            "Session: ../../bad",
            "Content-Length: 65537",
            "Content-Length: 0\r\nContent-Length: 1",
            "Transfer-Encoding: chunked",
            &format!("X-Large: {}", "x".repeat(MAX_HEADERS)),
        ] {
            let response = format!("RTSP/1.0 200 OK\r\nCSeq: 1\r\n{value}\r\n\r\n");
            assert!(matches!(
                reply(&mut response.as_bytes(), 1).await,
                Err(Error::Protocol)
            ));
        }
        let mut stream = &b"RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Length: 3\r\n\r\nsdp$"[..];
        assert_eq!(reply(&mut stream, 1).await.unwrap().body, "sdp");
        assert_eq!(stream, b"$");
    }
}
