use serde_json::Value;

pub(crate) fn build_connect_packet(client_id: &str, username: &str, password: &str) -> Vec<u8> {
    let mut variable_header = Vec::new();
    push_mqtt_string(&mut variable_header, "MQTT");
    variable_header.push(4);
    variable_header.push(0x02 | 0x80 | 0x40);
    variable_header.extend_from_slice(&30_u16.to_be_bytes());

    let payload_len = 6 + client_id.len() + username.len() + password.len();
    let length = encode_varint(variable_header.len() + payload_len);
    let mut packet = Vec::with_capacity(1 + length.len() + variable_header.len() + payload_len);
    packet.push(0x10);
    packet.extend(length);
    packet.extend(variable_header);
    push_mqtt_string(&mut packet, client_id);
    push_mqtt_string(&mut packet, username);
    push_mqtt_string(&mut packet, password);
    packet
}

pub(crate) fn build_subscribe_packet(topic: &str) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(&1_u16.to_be_bytes());
    push_mqtt_string(&mut payload, topic);
    payload.push(0);

    let mut packet = vec![0x82];
    packet.extend(encode_varint(payload.len()));
    packet.extend(payload);
    packet
}

fn push_mqtt_string(buffer: &mut Vec<u8>, value: &str) {
    let bytes = value.as_bytes();
    buffer.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    buffer.extend_from_slice(bytes);
}

/// Read-only full status request used once after subscription to seed partial reports.
pub(crate) fn build_status_request(serial: &str) -> Vec<u8> {
    let mut message = Vec::new();
    push_mqtt_string(&mut message, &format!("device/{serial}/request"));
    message.extend_from_slice(br#"{"pushing":{"sequence_id":"0","command":"pushall"}}"#);
    let mut packet = vec![0x30];
    packet.extend(encode_varint(message.len()));
    packet.extend(message);
    packet
}

fn encode_varint(mut value: usize) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let mut byte = (value % 128) as u8;
        value /= 128;
        if value > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
    out
}

/// Keep partial frames across read ticks. The monitor only accepts QoS 0 messages
/// on its exact subscription. Retained or duplicate messages are not live evidence.
pub(crate) struct MqttReader {
    buffer: Vec<u8>,
    before_suback: std::collections::VecDeque<(u8, Vec<u8>)>,
}

impl MqttReader {
    pub(crate) fn new() -> Self {
        Self {
            buffer: Vec::new(),
            before_suback: Default::default(),
        }
    }

    // MQTT permits the broker to send PUBLISH before SUBACK. Deliver those
    // frames in their original order only after this subscription is accepted.
    pub(crate) async fn await_subscription(
        &mut self,
        stream: &mut (impl tokio::io::AsyncRead + Unpin),
    ) -> Result<(), String> {
        let mut early = std::collections::VecDeque::new();
        let mut bytes = 0;
        loop {
            let (header, payload) = self.next(stream).await?;
            if header == 0x90 && payload.as_slice() == [0, 1, 0] {
                self.before_suback = early;
                return Ok(());
            }
            if header >> 4 != 3 || early.len() >= 128 || bytes + payload.len() > 1024 * 1024 {
                return Err("printer rejected or did not acknowledge MQTT subscription".into());
            }
            bytes += payload.len();
            early.push_back((header, payload));
        }
    }

    fn take_packet(&mut self) -> Result<Option<(u8, Vec<u8>)>, String> {
        let mut length = 0_usize;
        for (i, &byte) in self.buffer.iter().skip(1).take(4).enumerate() {
            length |= usize::from(byte & 127) << (7 * i);
            if length > 1024 * 1024 {
                return Err("MQTT report exceeds 1 MiB".into());
            }
            if byte & 128 != 0 {
                if i == 3 {
                    return Err("invalid MQTT remaining length: exceeds 4 bytes".into());
                }
                continue;
            }
            let start = i + 2;
            let end = start + length;
            if end > self.buffer.len() {
                return Ok(None);
            }
            let packet = (self.buffer[0], self.buffer[start..end].to_vec());
            self.buffer.drain(..end);
            return Ok(Some(packet));
        }
        Ok(None)
    }

    pub(crate) async fn next(
        &mut self,
        stream: &mut (impl tokio::io::AsyncRead + Unpin),
    ) -> Result<(u8, Vec<u8>), String> {
        if let Some(packet) = self.before_suback.pop_front() {
            return Ok(packet);
        }
        use tokio::io::AsyncReadExt;
        let mut chunk = [0; 8192];
        loop {
            if let Some(packet) = self.take_packet()? {
                return Ok(packet);
            }
            let n = stream
                .read(&mut chunk)
                .await
                .map_err(|e| format!("failed to read MQTT data: {e}"))?;
            if n == 0 {
                return Err("printer closed the MQTT connection".into());
            }
            self.buffer.extend_from_slice(&chunk[..n]);
        }
    }
}

pub(crate) fn live_report(
    header: u8,
    payload: &[u8],
    expected_topic: &str,
) -> Result<Option<Value>, String> {
    if header != 0x30 || payload.len() < 2 {
        return Ok(None);
    }
    let topic_end = 2 + usize::from(u16::from_be_bytes([payload[0], payload[1]]));
    if payload.get(2..topic_end) != Some(expected_topic.as_bytes()) {
        return Ok(None);
    }
    serde_json::from_slice(&payload[topic_end..])
        .map(Some)
        .map_err(|e| format!("failed to parse live MQTT JSON: {e}"))
}
