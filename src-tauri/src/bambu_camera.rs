use super::{database_work, plate_ftps::Pinned, CredentialKey, PrinterObserver};
use std::io::Write;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::time::timeout;
use zeroize::Zeroizing;

const CAMERA_PORT: u16 = 6000;
const MAX_JPEG_BYTES: usize = 2 * 1024 * 1024;
pub(super) static READERS: Semaphore = Semaphore::const_new(3);

pub(crate) fn supports_jpeg_camera(model: &str) -> bool {
    model
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| {
            ["P1S", "P1P", "A1"]
                .iter()
                .any(|m| word.eq_ignore_ascii_case(m))
        })
}

fn login_packet(code: &[u8]) -> Result<Zeroizing<[u8; 80]>, String> {
    if code.is_empty() || code.len() > 32 || !code.iter().all(u8::is_ascii_graphic) {
        return Err("Invalid camera credential".into());
    }
    let mut packet = Zeroizing::new([0; 80]);
    packet[..4].copy_from_slice(&64u32.to_le_bytes());
    packet[4..8].copy_from_slice(&0x3000u32.to_le_bytes());
    packet[16..20].copy_from_slice(b"bblp");
    packet[48..48 + code.len()].copy_from_slice(code);
    Ok(packet)
}

async fn read_frame(reader: &mut (impl AsyncRead + Unpin)) -> Result<Vec<u8>, String> {
    let mut header = [0; 16];
    reader
        .read_exact(&mut header)
        .await
        .map_err(|_| "Camera frame header unavailable")?;
    let length = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
    if !(4..=MAX_JPEG_BYTES).contains(&length) {
        return Err("Invalid camera frame length".into());
    }
    let mut jpeg = vec![0; length];
    reader
        .read_exact(&mut jpeg)
        .await
        .map_err(|_| "Incomplete camera frame")?;
    if !jpeg.starts_with(&[0xff, 0xd8]) || !jpeg.ends_with(&[0xff, 0xd9]) {
        return Err("Invalid camera frame".into());
    }
    Ok(jpeg)
}

pub(crate) async fn read_camera(observer: &PrinterObserver) -> Result<Vec<u8>, String> {
    let _permit = READERS.try_acquire().map_err(|_| "Camera busy")?;
    timeout(Duration::from_secs(12), async {
        let host = observer
            .entry
            .config
            .host
            .as_deref()
            .ok_or("Missing camera host")?;
        let pin = Pinned::new(observer)?;
        let tcp = TcpStream::connect((host, CAMERA_PORT))
            .await
            .map_err(|_| "Camera unavailable")?;
        let mut stream = pin.wrap(tcp).await?;
        let owner = observer.clone();
        let mut stream = database_work(move || {
            owner
                .with_media_binding(|_, config| {
                    let binding = config
                        .access_code_binding_id
                        .as_deref()
                        .ok_or("Missing camera binding")?;
                    let key = CredentialKey::bambu_access_code(&owner.entry.printer_id, binding)
                        .map_err(|_| "Invalid camera binding")?;
                    let secret = owner
                        .credentials
                        .get(&key)
                        .map_err(|_| "Camera credential unavailable")?
                        .ok_or("Camera credential unavailable")?;
                    let code = secret
                        .expose_utf8()
                        .map_err(|_| "Invalid camera credential")?;
                    let packet = login_packet(code.as_bytes())?;
                    stream
                        .get_mut()
                        .1
                        .writer()
                        .write_all(&packet[..])
                        .map_err(|_| "Camera login failed")?;
                    Ok(stream)
                })?
                .ok_or_else(|| "Camera binding changed".into())
        })
        .await?;
        stream.flush().await.map_err(|_| "Camera login failed")?;
        read_frame(&mut stream).await
    })
    .await
    .map_err(|_| "Camera timed out".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supported_camera_and_login_layout() {
        for model in ["Bambu Lab P1S", "P1P", "Bambu Lab A1 mini"] {
            assert!(supports_jpeg_camera(model));
        }
        for model in [
            "Bambu Lab X1 Carbon",
            "P2S",
            "Bambu Lab P3C",
            "Bambu Lab H3C",
            "P1Something",
        ] {
            assert!(!supports_jpeg_camera(model));
        }
        let packet = login_packet(b"12345678").unwrap();
        assert_eq!(&packet[..8], &[64, 0, 0, 0, 0, 48, 0, 0]);
        assert_eq!(&packet[16..20], b"bblp");
        assert_eq!(&packet[48..56], b"12345678");
        assert!(login_packet(b"").is_err());
        assert!(login_packet(&[65; 33]).is_err());
    }
    #[tokio::test]
    async fn bounds_and_validates_frames_before_display() {
        let mut data = vec![0u8; 16];
        data[0] = 5;
        data.extend_from_slice(&[255, 216, 1, 255, 217]);
        assert_eq!(read_frame(&mut data.as_slice()).await.unwrap(), &data[16..]);
        data.pop();
        assert!(read_frame(&mut data.as_slice()).await.is_err());
        data.push(0);
        assert!(read_frame(&mut data.as_slice()).await.is_err());
        data[..4].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(read_frame(&mut data.as_slice()).await.is_err());
    }
}
