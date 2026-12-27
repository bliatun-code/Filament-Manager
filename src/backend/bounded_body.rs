use std::io::{self, Read};
use std::time::Instant;

#[derive(Debug)]
pub(crate) struct BoundedBody {
    pub(crate) bytes: Vec<u8>,
    /// The server sent more than the limit, so `bytes` is only the beginning.
    pub(crate) truncated: bool,
}

/// Reads at most `max_bytes` and drops the rest unread.
///
/// The beginning is returned even when the body is too large, because a caller
/// may need it to recognize what the server sent. reqwest applies its timeout
/// to each read here, so `deadline` keeps a server that sends a little at a
/// time from holding the caller.
pub(crate) fn read_bounded_body(
    mut reader: impl Read,
    max_bytes: usize,
    deadline: Instant,
) -> io::Result<BoundedBody> {
    let mut bytes = Vec::new();
    let mut chunk = [0_u8; 16 * 1024];
    let truncated = loop {
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "the response took too long",
            ));
        }
        let read = match reader.read(&mut chunk) {
            Ok(0) => break false,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let room = max_bytes - bytes.len();
        bytes.extend_from_slice(&chunk[..read.min(room)]);
        if read > room {
            break true;
        }
    };
    Ok(BoundedBody { bytes, truncated })
}
