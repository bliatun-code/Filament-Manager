use super::*;

#[test]
fn camera_protocols_are_disjoint() {
    for name in [
        "X1", "X1C", "X1E", "P2S", "P3C", "X2D", "H2D", "H2D Pro", "H2S", "H2C", "H3C",
    ] {
        assert!(supported(name) && supported(&format!("Bambu Lab {name}")));
        assert!(!camera::supports_jpeg_camera(name));
    }
    for name in ["A2L", "P1S", "P1P", "A1", "A1 mini", "Custom P3C", ""] {
        assert!(!supported(name));
    }
}

use crate::bambu_live::plate_ftps::tests::{acceptor, printer};
use http_auth::{PasswordClient, PasswordParams};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

fn sample(i: usize) -> Vec<u8> {
    let frames: serde_json::Value =
        serde_json::from_str(include_str!("../../test_fixtures/bambu_camera_h264.json")).unwrap();
    STANDARD
        .decode(frames["frames"][i]["data"].as_str().unwrap())
        .unwrap()
}

fn packet(seq: u16, pts: u32, marker: bool, nal: &[u8]) -> Vec<u8> {
    let mut out = vec![0x80, 96 | if marker { 128 } else { 0 }];
    out.extend(seq.to_be_bytes());
    out.extend(pts.to_be_bytes());
    out.extend(0x10101010u32.to_be_bytes());
    out.extend(nal);
    out
}

// The synthetic IDR starts with a 16-byte SPS and a 4-byte PPS.
fn key_packets(seq: u16, pts: u32) -> Vec<Vec<u8>> {
    let data = sample(0);
    let mut stap = vec![24, 0, 16];
    stap.extend(&data[4..20]);
    stap.extend([0, 4]);
    stap.extend(&data[24..28]);
    let mut first = vec![0x7c, 0x85];
    let mut last = vec![0x7c, 0x45];
    first.extend(&data[33..100]);
    last.extend(&data[100..]);
    vec![
        packet(seq, pts, false, &stap),
        packet(seq.wrapping_add(1), pts, false, &first),
        packet(seq.wrapping_add(2), pts, true, &last),
    ]
}

#[test]
fn reassembles_fragmented_idr_then_resyncs_only_after_a_complete_picture() {
    let mut parser = h264::Assembler::default();
    parser.payload_type = 96;
    let pts = u32::MAX - 8000;
    let packets = key_packets(u16::MAX - 1, pts);
    for bytes in &packets[0..2] {
        assert!(parser.push(bytes).unwrap().is_none());
    }
    let frame = parser.push(&packets[2]).unwrap().unwrap();
    assert!(frame.key);
    assert_eq!(frame.pts, pts);
    assert_eq!(frame.dimensions, (96, 64));
    assert_eq!(frame.data, sample(0));
    assert!(h264::valid_sample(&frame.data, true, (96, 64)));

    // Include padding, one CSRC and a header extension.
    let mut extended = packet(1, 999, true, &[]);
    extended[0] |= 0x31;
    extended.extend([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    extended.extend(&sample(1)[4..]);
    extended.extend([0, 2]);
    let next = parser.push(&extended).unwrap().unwrap();
    assert!(!next.key);
    assert_eq!(next.data, sample(1));
    assert!(h264::valid_sample(&next.data, false, (96, 64)));

    assert!(parser
        .push(&packet(3, 9999, true, &sample(2)[4..]))
        .unwrap()
        .is_none());
    let damaged = key_packets(4, 18999);
    assert!(parser.push(&damaged[0]).unwrap().is_none());
    assert!(parser.push(&damaged[2]).unwrap().is_none());
    assert!(parser
        .push(&packet(7, 27999, true, &sample(1)[4..]))
        .unwrap()
        .is_none());
    assert!(
        parser
            .push(&packet(8, 36999, true, &sample(0)[32..]))
            .unwrap()
            .unwrap()
            .key
    );
}

#[test]
fn rejects_malformed_rtp_format_changes_and_embedded_start_codes() {
    let mut parser = h264::Assembler::default();
    parser.payload_type = 96;
    for bytes in [
        vec![],
        vec![0; 12],
        packet(0, 0, true, &[24, 0, 9, 0]),
        packet(1, 0, true, &[0x7c, 0xc5, 1]),
        packet(2, 0, true, &[0xe5, 1]),
        packet(3, 0, true, &[7, 0, 1, 2, 3]),
        packet(4, 0, true, &[8, 0, 0, 1, 5]),
    ] {
        assert!(parser.push(&bytes).is_err());
    }
    let mut bad = packet(5, 0, true, &[1, 2]);
    bad[8] = 99;
    assert!(parser.push(&bad).is_err());
    let mut extra = sample(0);
    extra.extend([0, 0, 1, 6, 1]);
    for invalid in [vec![], sample(1), extra, sample(0)[..28].to_vec()] {
        assert!(!h264::valid_sample(&invalid, true, (96, 64)));
    }
    assert!(!h264::valid_sample(&sample(0), true, (4096, 64)));
    assert!(!h264::valid_sample(&sample(0), false, (96, 64)));
}

#[test]
fn bounded_window_discards_old_frames_and_requires_a_new_key_after_an_overrun() {
    let mut buf = Buffer::default();
    let picture = |key: bool, n: usize| h264::Frame {
        key,
        pts: 0,
        dimensions: (96, 64),
        data: vec![0; n],
    };
    buf.push(picture(true, MAX_BYTES));
    buf.push(picture(false, 1));
    assert_eq!(buf.bytes, 1);
    assert!(buf.select(0, true, true).is_none());
    assert!(buf.select(1, true, true).is_some());
    for _ in 0..130 {
        buf.push(picture(false, 1));
    }
    assert_eq!(buf.pictures.len(), 120);
    buf.push(picture(true, 12));
    for _ in 0..MAX_SAMPLES + 1 {
        buf.push(picture(false, 1));
    }
    assert_eq!(buf.select(0, true, true).unwrap().1.len(), MAX_SAMPLES);
    assert_eq!(buf.select(0, false, false).unwrap().1.len(), 1);
    assert!(buf.select(buf.newest, false, false).is_none());
    let mut larger = picture(true, 1);
    larger.dimensions = (1920, 1080);
    buf.push(larger);
    assert_eq!(buf.pictures.len(), 1);
}

fn fixture() -> (tempfile::TempDir, PrinterObserver) {
    let (dir, mut owner) = printer();
    let db = FilamentDatabase::open(&owner.db_path).unwrap();
    db.upsert_printer_with_ams("fixture", "Bambu Lab P3C", "Test", 1, 7)
        .unwrap();
    owner.entry.config.media_enabled = true;
    db.save_bambu_live_integration("fixture", &owner.entry.config)
        .unwrap();
    (dir, owner)
}

const CHALLENGE: &str =
    r#"Digest realm="LIVE555 Streaming Media", nonce="1234567890abcdef0123456789abcdef""#;
type Server = BufReader<tokio_rustls::server::TlsStream<tokio::net::TcpStream>>;

async fn expect(socket: &mut Server, seq: u32, method: &str, uri: &str) -> String {
    let mut text = String::new();
    while !text.ends_with("\r\n\r\n") {
        assert_ne!(socket.read_line(&mut text).await.unwrap(), 0);
    }
    assert!(text.starts_with(&format!("{method} {uri} RTSP/1.0\r\n")));
    assert!(!text.contains("fixture-only"));
    assert!(text.lines().any(|s| s == format!("CSeq: {seq}")));
    if seq == 1 {
        assert!(!text.contains("Authorization:"));
    } else {
        let auth = PasswordClient::try_from(CHALLENGE)
            .unwrap()
            .respond(&PasswordParams {
                username: "bblp",
                password: "fixture-only",
                method,
                uri,
                body: Some(&[]),
            })
            .unwrap();
        assert!(text.lines().any(|s| s == format!("Authorization: {auth}")));
    }
    text
}

async fn send(socket: &mut Server, bytes: &[u8]) {
    socket.write_all(bytes).await.unwrap();
    socket.flush().await.unwrap();
}

async fn interleaved(socket: &mut Server, channel: u8, data: &[u8]) {
    let mut wire = vec![b'$', channel];
    wire.extend((data.len() as u16).to_be_bytes());
    wire.extend(data);
    send(socket, &wire).await;
}

async fn challenge(listener: TcpListener) -> (Server, String) {
    let uri = format!(
        "rtsps://{}/streaming/live/1",
        listener.local_addr().unwrap()
    );
    let (tcp, _) = listener.accept().await.unwrap();
    let mut socket = BufReader::new(acceptor(false).accept(tcp).await.unwrap());
    expect(&mut socket, 1, "DESCRIBE", &uri).await;
    send(
        &mut socket,
        format!("RTSP/1.0 401 Unauthorized\r\nCSeq: 1\r\nWWW-Authenticate: {CHALLENGE}\r\n\r\n")
            .as_bytes(),
    )
    .await;
    (socket, uri)
}

async fn until_play(listener: TcpListener) -> Server {
    let (mut socket, uri) = challenge(listener).await;
    let request = expect(&mut socket, 2, "DESCRIBE", &uri).await;
    assert!(request.contains("Accept: application/sdp"));
    let sdp="v=0\r\na=control:*\r\nm=audio 0 RTP/AVP 0\r\na=control:audio\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;sprop-parameter-sets=Z0LACoxoYkm4CGgIPCIRqA==,aM48gA==\r\na=control:track1\r\n";
    send(&mut socket,format!("RTSP/1.0 200 OK\r\nCSeq: 2\r\nContent-Base: rtsp://ignored.invalid/\r\nContent-Length: {}\r\n\r\n{sdp}",sdp.len()).as_bytes()).await;
    let request = expect(&mut socket, 3, "SETUP", &format!("{uri}/track1")).await;
    assert!(request.contains("Transport: RTP/AVP/TCP;unicast;interleaved=0-1"));
    send(&mut socket,b"RTSP/1.0 200 OK\r\nCSeq: 3\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\nSession: abc123;timeout=60\r\n\r\n").await;
    let request = expect(&mut socket, 4, "PLAY", &uri).await;
    assert!(request.contains("Session: abc123\r\n"));
    socket
}

const PLAY_OK: &[u8] = b"RTSP/1.0 200 OK\r\nCSeq: 4\r\nSession: abc123\r\n\r\n";

async fn send_early_sender_report(socket: &mut Server) {
    // Model the P3C's 44-byte RTCP packet on channel 1 before PLAY 200.
    let mut sr = vec![0x80, 200, 0, 6, 16, 16, 16, 16];
    sr.resize(28, 0);
    sr.extend([
        0x81, 202, 0, 3, 16, 16, 16, 16, 1, 2, b'f', b'm', 0, 0, 0, 0,
    ]);
    interleaved(socket, 1, &sr).await;
}

async fn play(listener: TcpListener) -> Server {
    let mut socket = until_play(listener).await;
    send(&mut socket, PLAY_OK).await;
    socket
}

#[tokio::test]
async fn p3c_accepts_sender_report_before_play_and_preserves_early_video_in_order() {
    let (_dir, owner) = fixture();
    for early in [0, 3, 4] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut socket = until_play(listener).await;
            send_early_sender_report(&mut socket).await;
            let data = sample(0);
            let fragments = key_packets(2, 0);
            let video = [
                packet(1, 0, false, &data[4..20]),
                packet(2, 0, false, &data[24..28]),
                fragments[1].clone(),
                fragments[2].clone(),
            ];
            for raw in &video[..early] {
                interleaved(&mut socket, 0, raw).await;
            }
            send(&mut socket, PLAY_OK).await;
            for raw in &video[early..] {
                interleaved(&mut socket, 0, raw).await;
            }
        });
        let mut camera = control::connect(&owner, port).await.unwrap();
        let frame = camera.next_frame().await.unwrap();
        assert!(frame.key && h264::valid_sample(&frame.data, true, frame.dimensions));
        assert_eq!(frame.data, sample(0));
        server.await.unwrap();
    }
}

#[tokio::test]
async fn early_video_cannot_bypass_play_auth_or_session_checks() {
    let (_dir, owner) = fixture();
    for (reply, error) in [
        ("RTSP/1.0 403 Forbidden\r\nCSeq: 4\r\n\r\n", Error::Auth),
        (
            "RTSP/1.0 200 OK\r\nCSeq: 4\r\nSession: wrong\r\n\r\n",
            Error::Play,
        ),
        (
            "RTSP/1.0 200 OK\r\nCSeq: 3\r\nSession: abc123\r\n\r\n",
            Error::Play,
        ),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut socket = until_play(listener).await;
            for raw in key_packets(1, 0) {
                interleaved(&mut socket, 0, &raw).await;
            }
            send(&mut socket, reply.as_bytes()).await;
        });
        assert_eq!(control::connect(&owner, port).await.err(), Some(error));
        server.await.unwrap();
    }
}

#[tokio::test]
async fn pinned_login_and_one_live_connection_serve_multiple_viewers_and_stop_when_idle() {
    let (_dir, owner) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (go, ready) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let mut socket = play(listener).await;
        for raw in key_packets(1, 0) {
            interleaved(&mut socket, 0, &raw).await;
        }
        ready.await.unwrap();
        let mut sr = vec![0x80, 200, 0, 6, 16, 16, 16, 16];
        sr.resize(28, 0);
        interleaved(&mut socket, 1, &sr).await;
        let mut rr = [0u8; 52];
        socket.read_exact(&mut rr).await.unwrap();
        assert_eq!(&rr[..8], &[b'$', 1, 0, 48, 0x81, 201, 0, 7]);
        assert_eq!(&rr[12..16], &sr[4..8]);
        assert_eq!(&rr[36..40], &[0x81, 202, 0, 3]);
        for i in 1..=2 {
            interleaved(
                &mut socket,
                0,
                &packet(3 + i, i as u32 * 9000, true, &sample(i as usize)[4..]),
            )
            .await;
        }
        assert!(socket.read_u8().await.is_err());
    });
    let (live, still) = tokio::join!(
        receive(&owner, Some("start"), port),
        receive(&owner, None, port)
    );
    let (key, _) = live.unwrap();
    let (still, _) = still.unwrap();
    assert_eq!(key.cursor, still.cursor);
    assert!(key.valid(Some("start")) && still.valid(None));
    assert_eq!(STANDARD.decode(&key.frames[0].data).unwrap(), sample(0));
    let json = serde_json::to_string(&key).unwrap();
    for forbidden in ["127.0.0.1", "fixture", "rtsp", "nonce", "bblp"] {
        assert!(!json.contains(forbidden));
    }
    go.send(()).unwrap();
    let (next, _) = receive(&owner, Some(&key.cursor), port).await.unwrap();
    assert!(next.valid(Some(&key.cursor)));
    assert!(!next.valid(None) && !next.valid(Some("start")));
    assert_eq!(next.frames.len(), 2);
    assert_eq!(next.frames[1].pts, 18000);
    assert_eq!(STANDARD.decode(&next.frames[0].data).unwrap(), sample(1));
    tokio::time::timeout(IDLE + Duration::from_secs(4), server)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn wrong_certificate_and_revoked_permission_prevent_login() {
    let (_dir, mut owner) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        if let Ok(mut wrong) = acceptor(true).accept(tcp).await {
            assert!(wrong.read_u8().await.is_err());
        }
    });
    assert!(matches!(
        control::connect(&owner, port).await,
        Err(Error::Trust)
    ));
    server.await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    owner.entry.config.media_enabled = false;
    FilamentDatabase::open(&owner.db_path)
        .unwrap()
        .save_bambu_live_integration("fixture", &owner.entry.config)
        .unwrap();
    owner.entry.config.media_enabled = true; // stale observer
    let server = tokio::spawn(async move {
        let (mut socket, _) = challenge(listener).await;
        assert!(socket.read_u8().await.is_err());
    });
    assert!(matches!(
        control::connect(&owner, port).await,
        Err(Error::Disabled)
    ));
    server.await.unwrap();
}

#[tokio::test]
async fn paired_host_route_rechecks_the_device_after_waiting_for_video() {
    use crate::{
        bambu_live_authority::capture_bambu_live_poll_batch, companion_routes::build_router,
        companion_session::build_authenticated_session_response,
        companion_state::CompanionApiState, state::TrustedLanCompanionRuntime,
    };
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let (_dir, mut owner) = fixture();
    let db = FilamentDatabase::open(&owner.db_path).unwrap();
    let mut settings = db.get_library_sync_settings().unwrap();
    settings.mode = "HOST".into();
    let library = db.save_library_sync_settings(&settings).unwrap();
    owner.authority = capture_bambu_live_poll_batch(&owner.db_path, &owner.credentials)
        .unwrap()
        .unwrap()
        .0;
    let runtime = TrustedLanCompanionRuntime::new(4278)
        .with_selected_interface("Test", "127.0.0.1")
        .with_enabled(true);
    runtime.mark_running();
    let state = CompanionApiState::new(owner.db_path.clone(), runtime, owner.credentials.clone());
    let token = crate::companion_session::random_hex_token(32);
    let device = db
        .create_trusted_lan_paired_browser(
            Some("Test"),
            &crate::security::hash_secret(&token),
            None,
        )
        .unwrap();
    let paired = build_authenticated_session_response(
        &state.sessions,
        &owner.db_path,
        Some(device.id.clone()),
        Some(&token),
        None,
    )
    .unwrap();
    let cookies: Vec<_> = paired
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|c| c.to_str().unwrap().split(';').next().unwrap())
        .collect();
    let router = build_router(state);
    let get = |cursor: &str, cookie: &str| {
        let req=Request::builder()
            .uri(format!("/api/v1/library/printer-media?kind=camera&printer_id=fixture&library_id={}&camera_cursor={cursor}",library.library_id))
            .header("host","127.0.0.1:4278").header("cookie",cookie).body(Body::empty()).unwrap();
        router.clone().oneshot(req)
    };
    assert_eq!(
        get("start", cookies[0]).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let both = cookies.join("; ");
    assert_eq!(
        get("broken", &both).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );

    // Warm a real TLS feed on an ephemeral loopback port. The route must
    // reuse the exact authority and binding, without a second camera login.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (feed, _receiver) = Feed::open(&owner, port).unwrap();
    let mut socket = until_play(listener).await;
    send_early_sender_report(&mut socket).await;
    send(&mut socket, PLAY_OK).await;
    let wait_for_viewer = || async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while feed.state.receiver_count() < 2 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("media route should reuse the live feed");
    };
    let (response, _) = tokio::join!(get("start", &both), async {
        wait_for_viewer().await;
        for raw in key_packets(1, 0) {
            interleaved(&mut socket, 0, &raw).await;
        }
    });
    let response = response.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), 16384).await.unwrap();
    let mut json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(json["data_url"].is_null());
    let video: Video = serde_json::from_value(json["video"].take()).unwrap();
    assert!(video.valid(Some("start")));
    assert_eq!(STANDARD.decode(&video.frames[0].data).unwrap(), sample(0));

    let (denied, _) = tokio::join!(get(&video.cursor, &both), async {
        wait_for_viewer().await;
        db.revoke_trusted_lan_paired_browser(&device.id).unwrap();
        interleaved(&mut socket, 0, &packet(4, 9000, true, &sample(1)[4..])).await;
    });
    assert_eq!(denied.unwrap().status(), StatusCode::FORBIDDEN);
}

#[test]
fn a_missing_first_slice_cannot_start_a_new_video_or_reach_a_client() {
    let mut decoder = h264::Assembler::default();
    decoder.payload_type = 96;
    let key = key_packets(10, 0);
    assert!(decoder.push(&key[0]).unwrap().is_none());
    let mut partial = sample(0);
    partial[33] &= 127;
    assert!(decoder
        .push(&packet(12, 0, true, &partial[32..]))
        .unwrap()
        .is_none());
    assert!(!h264::valid_sample(&partial, true, (96, 64)));
    assert!(decoder
        .push(&packet(13, 9000, true, &sample(1)[4..]))
        .unwrap()
        .is_none());
    assert!(
        decoder
            .push(&packet(14, 18000, true, &sample(0)[32..]))
            .unwrap()
            .unwrap()
            .key
    );
}

#[tokio::test]
async fn denied_digest_login_returns_a_safe_status_without_repeated_password_attempts() {
    let (_dir, owner) = fixture();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (mut socket, uri) = challenge(listener).await;
        expect(&mut socket, 2, "DESCRIBE", &uri).await;
        send(
            &mut socket,
            format!(
                "RTSP/1.0 401 Unauthorized\r\nCSeq: 2\r\nWWW-Authenticate: {CHALLENGE}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await;
        assert!(socket.read_u8().await.is_err());
    });
    assert!(matches!(
        control::connect(&owner, port).await,
        Err(Error::Auth)
    ));
    server.await.unwrap();
}
