use std::io;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::smtc::Metadata;
use crate::timeline::{Observation, Playback};

pub const ADDRESS: &str = "127.0.0.1:47621";
const MAX_HEADER: usize = 8 * 1024;
const MAX_BODY: usize = 16 * 1024;
const MAX_CONNECTIONS: usize = 16;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    playing: bool,
    paused: bool,
    ended: bool,
    position_ms: i64,
    duration_ms: i64,
    playback_rate: f64,
    title: String,
    artist: String,
    album: String,
    sent_at_ms: i64,
    #[serde(default)]
    source_id: String,
    #[serde(default)]
    browser_name: String,
    #[serde(default)]
    seeked: bool,
}

#[derive(Clone, Debug)]
pub struct BridgeState {
    pub observation: Observation,
    pub metadata: Metadata,
    pub source_id: String,
    pub browser_name: String,
    pub seeked: bool,
    pub paused: bool,
}

impl BridgeState {
    pub fn expires_at(&self) -> u64 {
        self.observation.received_mono_ms + if self.paused { 30_000 } else { 4_000 }
    }

    fn from_sample(sample: Sample, origin: Instant) -> Self {
        let received_mono_ms = origin.elapsed().as_millis() as u64;
        let received_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis() as i64);
        let playing = sample.playing && !sample.paused;
        let transit_ms = received_unix_ms.saturating_sub(sample.sent_at_ms);
        let transit_ms = if playing && (0..=250).contains(&transit_ms) {
            transit_ms
        } else {
            0
        };
        let position_ms = sample
            .position_ms
            .saturating_add((transit_ms as f64 * sample.playback_rate).round() as i64);
        let position_ms = if sample.duration_ms > 0 {
            position_ms.min(sample.duration_ms)
        } else {
            position_ms
        };
        Self {
            observation: Observation {
                playback: if playing {
                    Playback::Playing
                } else {
                    Playback::Paused
                },
                rate: Some(sample.playback_rate),
                position_ms,
                start_ms: 0,
                end_ms: sample.duration_ms,
                updated_unix_ms: received_unix_ms,
                received_unix_ms,
                received_mono_ms,
            },
            metadata: Metadata {
                title: sample.title.trim().into(),
                artist: sample.artist.trim().into(),
                album: sample.album.trim().into(),
            },
            source_id: sample.source_id,
            browser_name: sample.browser_name,
            seeked: sample.seeked,
            paused: sample.paused,
        }
    }
}

pub async fn serve(origin: Instant, states: watch::Sender<Option<BridgeState>>) -> io::Result<()> {
    listen(TcpListener::bind(ADDRESS).await?, origin, states).await
}

async fn listen(
    listener: TcpListener,
    origin: Instant,
    states: watch::Sender<Option<BridgeState>>,
) -> io::Result<()> {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            Some(_) = connections.join_next(), if !connections.is_empty() => {}
            incoming = listener.accept(), if connections.len() < MAX_CONNECTIONS => {
                let (stream, _) = incoming?;
                let states = states.clone();
                connections.spawn(async move {
                    let _ = tokio::time::timeout(
                        Duration::from_secs(2),
                        handle(stream, origin, states),
                    ).await;
                });
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Route {
    Health,
    Preflight,
    Post(usize),
}

type HttpError = &'static str;

fn route(header: &[u8]) -> Result<Route, HttpError> {
    let header = std::str::from_utf8(header).map_err(|_| "400 Bad Request")?;
    let mut lines = header.split("\r\n");
    let mut request = lines.next().unwrap_or_default().split_whitespace();
    let (Some(method), Some(path), Some("HTTP/1.1" | "HTTP/1.0"), None) = (
        request.next(),
        request.next(),
        request.next(),
        request.next(),
    ) else {
        return Err("400 Bad Request");
    };
    let mut host = false;
    let mut json = false;
    let mut length = None;
    for line in lines {
        let (key, value) = line.split_once(':').ok_or("400 Bad Request")?;
        let value = value.trim();
        if key.eq_ignore_ascii_case("host") {
            host = value == "127.0.0.1"
                || value
                    .strip_prefix("127.0.0.1:")
                    .is_some_and(|port| port.parse::<u16>().is_ok());
        } else if key.eq_ignore_ascii_case("origin") {
            if !value.starts_with("moz-extension://") && method == "POST" {
                return Err("403 Forbidden");
            }
        } else if key.eq_ignore_ascii_case("content-type") {
            json = value
                .split(';')
                .next()
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"));
        } else if key.eq_ignore_ascii_case("content-length") && length.is_none() {
            length = Some(value.parse::<usize>().map_err(|_| "400 Bad Request")?);
        } else if key.eq_ignore_ascii_case("transfer-encoding")
            || key.eq_ignore_ascii_case("content-length")
        {
            return Err("400 Bad Request");
        }
    }
    if !host {
        return Err("403 Forbidden");
    }
    match (method, path) {
        ("GET", "/bridge/health") => Ok(Route::Health),
        ("OPTIONS", "/bridge/state") => Ok(Route::Preflight),
        ("POST", "/bridge/state") => {
            let length = length.ok_or("411 Length Required")?;
            if length > MAX_BODY {
                Err("413 Payload Too Large")
            } else if !json {
                Err("415 Unsupported Media Type")
            } else {
                Ok(Route::Post(length))
            }
        }
        _ => Err("404 Not Found"),
    }
}

async fn read_request(stream: &mut TcpStream) -> io::Result<Result<(Route, Vec<u8>), HttpError>> {
    let mut bytes = Vec::new();
    let mut chunk = [0; 2048];
    let header_end = loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Ok(Err("400 Bad Request"));
        }
        let from = bytes.len().saturating_sub(3);
        bytes.extend_from_slice(&chunk[..read]);
        if let Some(end) = bytes[from..]
            .windows(4)
            .position(|part| part == b"\r\n\r\n")
        {
            break from + end;
        }
        if bytes.len() > MAX_HEADER {
            return Ok(Err("431 Request Header Fields Too Large"));
        }
    };
    if header_end > MAX_HEADER {
        return Ok(Err("431 Request Header Fields Too Large"));
    }
    let route = match route(&bytes[..header_end]) {
        Ok(route) => route,
        Err(status) => return Ok(Err(status)),
    };
    let mut body = Vec::new();
    if let Route::Post(length) = route {
        let buffered = &bytes[header_end + 4..];
        body.resize(length, 0);
        let copied = buffered.len().min(length);
        body[..copied].copy_from_slice(&buffered[..copied]);
        stream.read_exact(&mut body[copied..]).await?;
    }
    Ok(Ok((route, body)))
}

pub(crate) fn publish(
    bytes: &[u8],
    origin: Instant,
    states: &watch::Sender<Option<BridgeState>>,
) -> Result<(), HttpError> {
    let sample: Sample = serde_json::from_slice(bytes).map_err(|_| "400 Bad Request")?;
    if sample.ended {
        states.send_if_modified(|current| {
            if current.as_ref().is_some_and(|state| {
                sample.source_id.is_empty() || state.source_id == sample.source_id
            }) {
                *current = None;
                true
            } else {
                false
            }
        });
    } else {
        if sample.position_ms < 0
            || sample.duration_ms < 0
            || !(0.0..=16.0).contains(&sample.playback_rate)
        {
            return Err("400 Bad Request");
        }
        states.send_replace(Some(BridgeState::from_sample(sample, origin)));
    }
    Ok(())
}

async fn handle(
    mut stream: TcpStream,
    origin: Instant,
    states: watch::Sender<Option<BridgeState>>,
) -> io::Result<()> {
    let (status, body) = match read_request(&mut stream).await? {
        Ok((Route::Health, _)) => ("200 OK", r#"{"ok":true}"#),
        Ok((Route::Preflight, _)) => ("204 No Content", ""),
        Ok((Route::Post(_), body)) => match publish(&body, origin, &states) {
            Ok(()) => ("200 OK", ""),
            Err(status) => (status, ""),
        },
        Err(status) => (status, ""),
    };
    let length = if status == "204 No Content" {
        String::new()
    } else {
        format!("Content-Length: {}\r\n", body.len())
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\n{length}Content-Type: application/json\r\n\
         Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\r\n{body}"
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn server() -> (
        std::net::SocketAddr,
        watch::Receiver<Option<BridgeState>>,
        tokio::task::JoinHandle<io::Result<()>>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, receiver) = watch::channel(None);
        let origin = Instant::now().checked_sub(Duration::from_secs(1)).unwrap();
        (
            address,
            receiver,
            tokio::spawn(listen(listener, origin, sender)),
        )
    }

    async fn request(address: std::net::SocketAddr, parts: &[&str]) -> String {
        let mut stream = TcpStream::connect(address).await.unwrap();
        for part in parts {
            stream.write_all(part.as_bytes()).await.unwrap();
        }
        let mut response = String::new();
        tokio::time::timeout(Duration::from_secs(3), stream.read_to_string(&mut response))
            .await
            .unwrap()
            .unwrap();
        response
    }

    fn body(source: &str, ended: bool) -> String {
        serde_json::json!({
            "tabUrl": "https://example.test/music",
            "sourceId": source,
            "browserName": "Waterfox",
            "playing": true,
            "paused": false,
            "ended": ended,
            "positionMs": 12_345,
            "durationMs": 181_001,
            "playbackRate": 1.25,
            "title": " Track ",
            "artist": "Artist",
            "album": "Album",
            "sentAtMs": 0,
            "seeked": true
        })
        .to_string()
    }

    async fn post(address: std::net::SocketAddr, body: &str) -> String {
        let headers = format!(
            "POST /bridge/state HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\n\
             Origin: moz-extension://bridge-test\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        let (first, last) = headers.split_at(headers.len() - 3);
        request(
            address,
            &[
                first,
                last,
                &body[..body.len() / 2],
                &body[body.len() / 2..],
            ],
        )
        .await
    }

    #[tokio::test]
    async fn health_and_preflight_are_available_before_playback() {
        let (address, states, _server) = server().await;
        let response = request(
            address,
            &["GET /bridge/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"],
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.ends_with(r#"{"ok":true}"#));
        let response = request(
            address,
            &["OPTIONS /bridge/state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"],
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 204 No Content"));
        assert!(response.contains("Access-Control-Allow-Origin: *\r\n"));
        assert!(states.borrow().is_none());
    }

    #[tokio::test]
    async fn post_publishes_exact_sample_and_ended_clears_its_source() {
        let (address, mut states, _server) = server().await;
        assert!(post(address, &body("first", false))
            .await
            .starts_with("HTTP/1.1 200 OK"));
        states.changed().await.unwrap();
        let state = states.borrow().clone().unwrap();
        assert_eq!(state.metadata.title, "Track");
        assert_eq!(state.metadata.artist, "Artist");
        assert_eq!(state.metadata.album, "Album");
        assert_eq!(state.observation.position_ms, 12_345);
        assert_eq!(state.observation.duration(), Some(181_001));
        assert_eq!(state.observation.playback, Playback::Playing);
        assert_eq!(state.observation.rate, Some(1.25));
        assert!(state.seeked);
        assert!(state.observation.received_mono_ms >= 1_000);
        assert_eq!(
            state.observation.updated_unix_ms,
            state.observation.received_unix_ms
        );
        assert_eq!(
            state.expires_at(),
            state.observation.received_mono_ms + 4_000
        );

        assert!(post(address, &body("other", true))
            .await
            .starts_with("HTTP/1.1 200 OK"));
        assert_eq!(states.borrow().as_ref().unwrap().source_id, "first");
        assert!(post(address, &body("first", true))
            .await
            .starts_with("HTTP/1.1 200 OK"));
        states.changed().await.unwrap();
        assert!(states.borrow().is_none());
    }

    #[tokio::test]
    async fn rejects_invalid_oversized_and_web_page_posts() {
        let (address, states, _server) = server().await;
        assert!(post(address, "{}")
            .await
            .starts_with("HTTP/1.1 400 Bad Request"));
        let oversized = format!(
            "POST /bridge/state HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\n\r\n",
            MAX_BODY + 1
        );
        let response = request(address, &[&oversized]).await;
        assert!(response.starts_with("HTTP/1.1 413 Payload Too Large"));
        let response = request(address, &[
            "POST /bridge/state HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://example.test\r\n\r\n"
        ]).await;
        assert!(response.starts_with("HTTP/1.1 403 Forbidden"));
        assert!(states.borrow().is_none());
    }
}
