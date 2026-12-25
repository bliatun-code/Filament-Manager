use super::super::tls_identity_tests::{certificate_der, server_config, TEST_PRINTER_SERIAL};
use super::*;
use crate::backend::filament_database::{BambuLiveIntegrationRow, FilamentDatabase};
use crate::bambu_live_authority::capture_bambu_live_poll_batch;
use crate::credential_store::{CredentialStore, SecretValue};
use tokio::{io::AsyncWrite, net::TcpListener};
use tokio_rustls::TlsAcceptor;

pub(in crate::bambu_live) fn printer() -> (tempfile::TempDir, PrinterObserver) {
    let temp = tempfile::tempdir().unwrap();
    let db_path = temp.path().join("ftps.db").to_string_lossy().into_owned();
    let db = FilamentDatabase::open(&db_path).unwrap();
    db.apply_schema().unwrap();
    db.upsert_printer_with_ams("fixture", "Bambu Lab P1S", "Test", 1, 4)
        .unwrap();
    let id = identity_from_leaf_der(&certificate_der()).unwrap();
    let binding_id = "0123456789abcdeffedcba9876543210";
    let cfg:BambuLiveIntegrationRow=serde_json::from_value(serde_json::json!({
        "enabled":true, "host":"127.0.0.1","printer_serial":TEST_PRINTER_SERIAL,
        "access_code_configured":true,"access_code_binding_id":binding_id,
        "tls_identity":{"trusted_spki_sha256":id.spki_sha256,"observed_spki_sha256":id.spki_sha256,
        "trusted_certificate_sha256":id.certificate_sha256,"observed_certificate_sha256":id.certificate_sha256,"trusted_at":"2026-01-01T00:00:00Z","observed_at":"2026-01-01T00:00:00Z"}
    })).unwrap();
    db.save_bambu_live_integration("fixture", &cfg).unwrap();
    let (authority, credentials, mut entries) =
        capture_bambu_live_poll_batch(&db_path, &CredentialStore::in_memory())
            .unwrap()
            .unwrap();
    credentials
        .set(
            &CredentialKey::bambu_access_code("fixture", binding_id).unwrap(),
            &SecretValue::from_utf8("fixture-only".into()),
        )
        .unwrap();
    (
        temp,
        PrinterObserver {
            db_path,
            authority,
            credentials,
            entry: entries.remove(0),
        },
    )
}

pub(in crate::bambu_live) fn acceptor(changed_subject: bool) -> TlsAcceptor {
    let mut cert = certificate_der();
    if changed_subject {
        let serial = TEST_PRINTER_SERIAL.as_bytes();
        let pos = cert
            .windows(serial.len())
            .rposition(|s| s == serial)
            .unwrap();
        cert[pos + serial.len() - 1] = b'9';
    }
    TlsAcceptor::from(Arc::new(server_config(cert)))
}

async fn send<W: AsyncWrite + Unpin>(socket: &mut W, s: &[u8]) {
    socket.write_all(s).await.unwrap();
    socket.flush().await.unwrap();
}

pub(in crate::bambu_live) async fn fixture_server(
    listener: TcpListener,
    bad_control: bool,
    bad_data: bool,
    body: &[u8],
    size: usize,
) -> Vec<String> {
    let (tcp, _) = listener.accept().await.unwrap();
    let control_tls = acceptor(bad_control);
    let Ok(stream) = control_tls.accept(tcp).await else {
        return Vec::new();
    };
    let mut socket = BufReader::new(stream);
    send(socket.get_mut(), b"220 fixture\r\n").await;
    let mut transcript = Vec::new();
    let passive = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let data_port = passive.local_addr().unwrap().port();
    loop {
        let mut line = String::new();
        if socket.read_line(&mut line).await.unwrap_or(0) == 0 {
            break;
        }
        let line = line.trim_end().to_owned();
        transcript.push(line.clone());
        let response = match line.as_str() {
            "USER bblp" => "331 need pass\r\n".into(),
            "PASS fixture-only" => "230 ok\r\n".into(),
            "PBSZ 0" | "PROT P" | "TYPE I" => "200 ok\r\n".into(),
            "SIZE /cache/Boat.3mf" => format!("213 {size}\r\n"),
            "SIZE /cache/Boat v2.324.3mf" | "SIZE /Boat v2.324.3mf" => "550 missing\r\n".into(),
            "SIZE /cache/Boat v2.324.gcode.3mf" => format!("213 {size}\r\n"),
            "EPSV" => "500 unsupported\r\n".into(),
            "PASV" => format!(
                "227 Passive (192,0,2,45,{},{})\r\n",
                data_port >> 8,
                data_port & 255
            ),
            "RETR /cache/Boat.3mf" | "RETR /cache/Boat v2.324.gcode.3mf" => {
                send(socket.get_mut(), b"150 opening\r\n").await;
                let (tcp, _) = passive.accept().await.unwrap();
                let data_tls = if bad_data {
                    acceptor(true)
                } else {
                    control_tls.clone()
                };
                if let Ok(mut data) = data_tls.accept(tcp).await {
                    send(&mut data, body).await;
                    let _ = data.shutdown().await;
                }
                let _ = socket.get_mut().write_all(b"226 done\r\n").await;
                let _ = socket.get_mut().flush().await;
                break;
            }
            _ => panic!("unexpected printer command"),
        };
        send(socket.get_mut(), response.as_bytes()).await;
    }
    transcript
}

#[tokio::test]
async fn inferred_task_checks_only_exact_paths_and_validates_layers_over_pinned_ftps() {
    let (_dir, observer) = printer();
    let (_tx, stop) = watch::channel(false);
    for (inferred, layers, accepted) in [(true, 240, true), (true, 239, false), (false, 240, false)]
    {
        let req = PlateRequest {
            name: "Boat v2.324.3mf".into(),
            index: Some(1),
            total_layers: Some(layers),
            inferred,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let data = super::super::plate_archive::tests::sliced_example();
        let (result, transcript) = timeout(Duration::from_secs(10), async {
            tokio::join!(
                fetch_archive_at(&observer, &req, stop.clone(), port, false),
                fixture_server(listener, false, false, &data, data.len())
            )
        })
        .await
        .unwrap();
        assert_eq!(result.is_ok(), accepted, "{result:?}");
        if let Ok((plate, _)) = result {
            assert_eq!(plate.file_name, "Boat v2.324.gcode.3mf");
            assert_eq!(plate.weight_g, 11.39);
            assert!(req.matches(&plate));
        }
        let paths: Vec<_> = transcript
            .iter()
            .filter(|cmd| cmd.starts_with("SIZE ") || cmd.starts_with("RETR "))
            .map(String::as_str)
            .collect();
        let mut expected = vec!["SIZE /cache/Boat v2.324.3mf", "SIZE /Boat v2.324.3mf"];
        if inferred {
            expected.extend([
                "SIZE /cache/Boat v2.324.gcode.3mf",
                "RETR /cache/Boat v2.324.gcode.3mf",
            ]);
        }
        assert_eq!(paths, expected);
    }
}

#[tokio::test]
async fn protected_ftps_reads_only_the_requested_file_and_rejects_other_channel_identities_or_short_transfers(
) {
    let (_dir, observer) = printer();
    let (_tx, stop) = watch::channel(false);
    for (wrong_control, wrong_data, size, ok) in [
        (false, false, 3, true),
        (true, false, 3, false),
        (false, true, 3, false),
        (false, false, 5, false),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(fixture_server(
            listener,
            wrong_control,
            wrong_data,
            b"3mf",
            size,
        ));
        let request = PlateRequest {
            name: "Boat.3mf".into(),
            index: Some(1),
            total_layers: None,
            inferred: false,
        };
        let result = timeout(
            Duration::from_secs(10),
            download(&observer, &request, stop.clone(), port, false),
        )
        .await
        .unwrap();
        let transcript = server.await.unwrap();
        assert_eq!(result.is_ok(), ok, "{result:?}");
        if ok {
            assert_eq!(result.unwrap().1, b"3mf");
        }
        if wrong_control {
            assert!(transcript.is_empty());
        } else {
            assert_eq!(
                transcript,
                [
                    "USER bblp",
                    "PASS fixture-only",
                    "PBSZ 0",
                    "PROT P",
                    "TYPE I",
                    "SIZE /cache/Boat.3mf",
                    "EPSV",
                    "PASV",
                    "RETR /cache/Boat.3mf"
                ]
            );
        }
    }
}

#[tokio::test]
async fn pbsz_and_its_crlf_arrive_in_one_decrypted_tls_record() {
    use std::io::{Cursor, Read, Write};
    use tokio::sync::oneshot;

    let (_dir, observer) = printer();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (ready, connected) = oneshot::channel();
    let server = tokio::task::spawn_blocking(move || {
        let (mut tcp, _) = listener.accept().unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        tcp.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut tls =
            rustls::ServerConnection::new(Arc::new(server_config(certificate_der()))).unwrap();
        while tls.is_handshaking() {
            tls.complete_io(&mut tcp).unwrap();
        }
        ready.send(()).unwrap();
        let mut commands = Vec::new();
        for _ in 0..2 {
            // A normal line reader joins adjacent TLS records. Feed the server
            // exactly one ciphertext record at a time and drain its plaintext.
            let mut records = Vec::new();
            loop {
                let mut header = [0u8; 5];
                tcp.read_exact(&mut header).unwrap();
                let size = usize::from(u16::from_be_bytes([header[3], header[4]]));
                let mut record = header.to_vec();
                record.resize(header.len() + size, 0);
                tcp.read_exact(&mut record[header.len()..]).unwrap();
                tls.read_tls(&mut Cursor::new(record)).unwrap();
                let available = tls.process_new_packets().unwrap().plaintext_bytes_to_read();
                if available == 0 {
                    continue;
                }
                let mut text = vec![0; available];
                tls.reader().read_exact(&mut text).unwrap();
                let end = text.ends_with(b"\r\n");
                records.push(text);
                if end {
                    break;
                }
            }
            assert_eq!(records.concat(), b"PBSZ 0\r\n");
            let reply = if records.len() == 1 {
                "200 OK\r\n"
            } else {
                "502 split command\r\n"
            };
            tls.writer().write_all(reply.as_bytes()).unwrap();
            while tls.wants_write() {
                tls.write_tls(&mut tcp).unwrap();
            }
            commands.push(records);
        }
        commands
    });

    let tls = Pinned::new(&observer).unwrap();
    let mut control = BufReader::new(
        tls.wrap(TcpStream::connect(addr).await.unwrap())
            .await
            .unwrap(),
    );
    connected.await.unwrap();
    // Reproduce the previous writer against the same TLS connection first.
    control.get_mut().write_all(b"PBSZ 0").await.unwrap();
    control.get_mut().write_all(b"\r\n").await.unwrap();
    control.get_mut().flush().await.unwrap();
    assert_eq!(reply(&mut control).await.unwrap().code, 502);
    assert_eq!(command(&mut control, "PBSZ 0").await.unwrap().code, 200);
    let records = server.await.unwrap();
    assert_eq!(records[0], [b"PBSZ 0".to_vec(), b"\r\n".to_vec()]);
    assert_eq!(records[1], [b"PBSZ 0\r\n".to_vec()]);
}

#[test]
fn passive_coordinates_and_name_input_are_strict() {
    assert_eq!(passive_port("229 (|||4000|)", true), Some(4000));
    assert_eq!(passive_port("229 (||4000|)", true), None);
    assert_eq!(passive_port("227 (1,2,3,4,0,0)", false), None);
    assert_eq!(passive_port("227 (1,2,3,4,300,1)", false), None);
}
