use std::collections::{HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use reqwest::{header, Client, Response, StatusCode};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use super::{lrc, normalize};

const MAX_BODY: usize = 2 * 1024 * 1024;
const MAX_RESULTS: usize = 25;
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(6);
const USER_AGENT: &str = concat!("lyrics-cli/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone)]
pub struct TrackQuery {
    pub artist: String,
    pub title: String,
    pub album: String,
    pub duration_seconds: Option<f64>,
}

impl TrackQuery {
    pub fn key(&self) -> String {
        format!(
            "{}\u{1f}{}",
            normalize::key(&self.artist),
            normalize::key(&self.title)
        )
    }

    pub fn label(&self) -> String {
        if self.artist.is_empty() {
            self.title.clone()
        } else {
            format!("{} — {}", self.artist, self.title)
        }
    }

    pub fn sample() -> Self {
        Self {
            artist: "Borislav Slavov".into(),
            title: "I Want to Live".into(),
            album: "Baldur's Gate 3 (Original Game Soundtrack)".into(),
            duration_seconds: Some(233.0),
        }
    }

    fn fields(&self, get: bool) -> Vec<(&str, String)> {
        let mut fields = vec![("track_name", self.title.chars().take(256).collect())];
        if !self.artist.is_empty() {
            fields.push(("artist_name", self.artist.chars().take(256).collect()));
        }
        if get && !self.album.is_empty() {
            fields.push(("album_name", self.album.chars().take(256).collect()));
        }
        if let Some(seconds) = self
            .duration_seconds
            .filter(|value| get && (1.0..=3600.0).contains(value))
        {
            fields.push(("duration", seconds.round().to_string()));
        }
        fields
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(default)]
    id: u64,
    track_name: String,
    artist_name: String,
    #[serde(default)]
    album_name: String,
    duration: f64,
    instrumental: bool,
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedLyrics {
    pub artist: String,
    pub title: String,
    pub duration_seconds: f64,
    pub lrc: String,
    #[serde(default)]
    pub provider: Provider,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    #[default]
    Lrclib,
    NetEase,
}

impl Provider {
    pub fn label(self) -> &'static str {
        match self {
            Self::Lrclib => "LRCLIB",
            Self::NetEase => "NetEase",
        }
    }
}

impl SyncedLyrics {
    pub fn cues(&self) -> Result<Vec<lrc::Cue>, lrc::LrcError> {
        lrc::parse(self.lrc.as_bytes())
    }
}

#[derive(Clone)]
pub enum Lookup {
    Synced(SyncedLyrics),
    Plain(String, Provider),
    Instrumental,
    Missing,
}

impl Record {
    fn synced(&self) -> Option<SyncedLyrics> {
        let lrc = self.synced_lyrics.as_ref().filter(|lrc| {
            lrc::parse(lrc.as_bytes())
                .is_ok_and(|cues| cues.iter().any(|cue| !cue.lines.is_empty()))
        })?;
        Some(SyncedLyrics {
            artist: self.artist_name.clone(),
            title: self.track_name.clone(),
            duration_seconds: self.duration,
            lrc: lrc.clone(),
            provider: Provider::Lrclib,
        })
    }

    fn note_unsynced(&self, result: &mut Lookup) {
        if matches!(result, Lookup::Plain(..)) {
            return;
        }
        if let Some(text) = self
            .plain_lyrics
            .as_ref()
            .filter(|text| !text.trim().is_empty())
        {
            *result = Lookup::Plain(text.clone(), Provider::Lrclib);
        } else if self.instrumental && matches!(result, Lookup::Missing) {
            *result = Lookup::Instrumental;
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchSummary {
    track: String,
    artist: String,
    duration_seconds: f64,
    instrumental: bool,
    synced_cues: usize,
    has_plain_lyrics: bool,
}

impl From<&Record> for MatchSummary {
    fn from(record: &Record) -> Self {
        Self {
            track: record.track_name.clone(),
            artist: record.artist_name.clone(),
            duration_seconds: record.duration,
            instrumental: record.instrumental,
            synced_cues: record
                .synced_lyrics
                .as_deref()
                .and_then(|lyrics| lrc::parse(lyrics.as_bytes()).ok())
                .map_or(0, |cues| cues.len()),
            has_plain_lyrics: record
                .plain_lyrics
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCandidate {
    id: u64,
    album: String,
    has_synced: bool,
    synced_lyrics: Option<String>,
    #[serde(flatten)]
    summary: MatchSummary,
}

impl LyricsCandidate {
    pub(crate) fn label(&self) -> String {
        format!(
            "{} · {} · {:.0} с · {}",
            self.summary.artist, self.summary.track, self.summary.duration_seconds, self.album
        )
    }

    pub(crate) fn synced(&self) -> Option<&str> {
        self.synced_lyrics.as_deref()
    }
}

impl From<Record> for LyricsCandidate {
    fn from(record: Record) -> Self {
        let summary = MatchSummary::from(&record);
        Self {
            id: record.id,
            album: record.album_name,
            has_synced: summary.synced_cues > 0,
            synced_lyrics: record.synced_lyrics,
            summary,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    get: Result<Option<MatchSummary>, String>,
    search: Result<Vec<MatchSummary>, String>,
}

impl ProbeResult {
    pub(crate) fn status(&self) -> String {
        let get = match &self.get {
            Ok(Some(_)) => "найдено",
            Ok(None) => "нет",
            Err(e) => e,
        };
        let search = self
            .search
            .as_ref()
            .map(|v| v.len().to_string())
            .unwrap_or_else(|e| e.clone());
        format!("LRCLIB · точное совпадение: {get} · поиск: {search}")
    }
}

pub struct Lrclib {
    client: Client,
    permit: Semaphore,
    budget: Mutex<Budget>,
}

#[derive(Default)]
struct Budget {
    calls: VecDeque<Instant>,
    cooldown: Option<Instant>,
}

impl Lrclib {
    pub fn new() -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(LOOKUP_TIMEOUT)
            .user_agent(USER_AGENT)
            .build()?;
        Ok(Self {
            client,
            permit: Semaphore::new(1),
            budget: Mutex::default(),
        })
    }

    pub async fn probe(&self, track: TrackQuery) -> Result<ProbeResult, String> {
        let _permit = self
            .permit
            .try_acquire()
            .map_err(|_| "Запрос LRCLIB уже выполняется")?;
        let get = if track.artist.trim().is_empty() {
            Err("Для /api/get нужен артист".into())
        } else {
            self.request("get", &track.fields(true))
                .await
                .and_then(|body| body.map(|bytes| decode_get(&bytes)).transpose())
        };
        let search = self
            .request("search", &track.fields(false))
            .await
            .and_then(|body| {
                body.map(|bytes| decode_search(&bytes))
                    .transpose()
                    .map(Option::unwrap_or_default)
            });
        Ok(ProbeResult { get, search })
    }

    pub async fn search_lyrics(&self, query: &str) -> Result<Vec<LyricsCandidate>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Err("Введи название песни или имя артиста".into());
        }
        tokio::time::timeout(LOOKUP_TIMEOUT, async {
            let _permit = self
                .permit
                .acquire()
                .await
                .map_err(|_| "LRCLIB недоступен")?;
            let rows = self
                .search(&[("q", query.chars().take(512).collect())])
                .await?;
            Ok(rows.into_iter().map(LyricsCandidate::from).collect())
        })
        .await
        .map_err(|_| "Истекло время ожидания LRCLIB".to_owned())?
    }

    pub async fn lookup(&self, tracks: &[TrackQuery]) -> Result<Lookup, String> {
        let mut fallback = Lookup::Missing;
        let result = tokio::time::timeout(LOOKUP_TIMEOUT, async {
            let _permit = self
                .permit
                .acquire()
                .await
                .map_err(|_| "LRCLIB недоступен")?;
            self.find(tracks, &mut fallback).await
        })
        .await
        .map_err(|_| "Истекло время ожидания LRCLIB".to_owned())
        .and_then(|result| result);
        match result {
            Ok(Some(lyrics)) => Ok(Lookup::Synced(lyrics)),
            Err(error) if matches!(fallback, Lookup::Missing) => Err(error),
            _ => Ok(fallback),
        }
    }

    async fn find(
        &self,
        tracks: &[TrackQuery],
        fallback: &mut Lookup,
    ) -> Result<Option<SyncedLyrics>, String> {
        let mut keyword_queries = HashSet::new();
        for track in tracks {
            if !track.artist.is_empty() {
                if let Some(body) = self.request("get", &track.fields(true)).await? {
                    let record = parse_get(&body)?;
                    if let Some(lyrics) = record.synced() {
                        return Ok(Some(lyrics));
                    }
                    record.note_unsynced(fallback);
                }
            }
            let rows = self.search(&track.fields(false)).await?;
            if let Some(lyrics) = best_synced(rows, track, fallback) {
                return Ok(Some(lyrics));
            }

            let keywords = [&track.artist, &track.title]
                .into_iter()
                .filter(|text| !text.is_empty())
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join(" ");
            if keyword_queries.insert(match_key(&keywords)) {
                let rows = self
                    .search(&[("q", keywords.chars().take(512).collect())])
                    .await?;
                if let Some(lyrics) = best_synced(rows, track, fallback) {
                    return Ok(Some(lyrics));
                }
            }
        }
        Ok(None)
    }

    async fn search(&self, fields: &[(&str, String)]) -> Result<Vec<Record>, String> {
        self.request("search", fields)
            .await?
            .map(|body| parse_search(&body))
            .transpose()
            .map(Option::unwrap_or_default)
    }

    async fn request(
        &self,
        endpoint: &str,
        query: &[(&str, String)],
    ) -> Result<Option<Vec<u8>>, String> {
        tokio::time::sleep(self.take_slot()?).await;
        let response = self
            .client
            .get(format!("https://lrclib.net/api/{endpoint}"))
            .query(query)
            .send()
            .await
            .map_err(|error| {
                if error.is_timeout() {
                    "Истекло время ожидания LRCLIB"
                } else {
                    "Ошибка HTTPS-соединения с LRCLIB"
                }
            })?;
        match response.status() {
            StatusCode::NOT_FOUND => Ok(None),
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => {
                let retry = retry_after(
                    response
                        .headers()
                        .get(header::RETRY_AFTER)
                        .and_then(|value| value.to_str().ok()),
                );
                self.budget
                    .lock()
                    .map_err(|_| "Ошибка лимитера LRCLIB")?
                    .cooldown = Some(Instant::now() + retry);
                Err(format!(
                    "HTTP {}. Повтори через {} с.",
                    response.status().as_u16(),
                    retry.as_secs()
                ))
            }
            status if status.is_success() => read_json(response).await.map(Some),
            status => Err(format!("LRCLIB HTTP {}", status.as_u16())),
        }
    }

    fn take_slot(&self) -> Result<Duration, String> {
        let now = Instant::now();
        let mut budget = self.budget.lock().map_err(|_| "Ошибка лимитера LRCLIB")?;
        if let Some(wait) = budget
            .cooldown
            .and_then(|until| until.checked_duration_since(now))
        {
            return Err(format!(
                "LRCLIB просит подождать ещё {} с.",
                wait.as_secs() + 1
            ));
        }
        budget
            .calls
            .retain(|call| now.duration_since(*call) < Duration::from_secs(60));
        if budget.calls.len() >= 24 {
            return Err("Достигнут лимит LRCLIB (24 запроса в минуту)".into());
        }
        let delay = budget.calls.back().map_or(Duration::ZERO, |last| {
            (*last + Duration::from_millis(200)).saturating_duration_since(now)
        });
        budget.calls.push_back(now + delay);
        Ok(delay)
    }
}

pub(super) fn match_key(value: &str) -> String {
    normalize::key(
        &normalize::clean(value)
            .replace(['–', '—'], "-")
            .replace('’', "'"),
    )
}

fn best_synced(
    rows: Vec<Record>,
    track: &TrackQuery,
    fallback: &mut Lookup,
) -> Option<SyncedLyrics> {
    let title = match_key(&track.title);
    let artist = match_key(&track.artist);
    let mut ranked = Vec::new();
    for row in rows {
        let name = match_key(&row.track_name);
        let performer = match_key(&row.artist_name);
        let full_title = artist.is_empty() && title == format!("{performer} - {name}");
        let title_matches = title == name
            || full_title
            || normalize::without_feature(&title) == normalize::without_feature(&name);
        let artist_matches = artist.is_empty()
            || artist == performer
            || normalize::without_feature(&artist) == normalize::without_feature(&performer);
        if !(title_matches && artist_matches) {
            continue;
        }
        let distance = track
            .duration_seconds
            .map_or(0.0, |seconds| (row.duration - seconds).abs());
        let rank = (
            distance <= 4.0,
            title == name || full_title,
            artist == performer,
            title_matches,
            artist_matches,
        );
        ranked.push((rank, distance, row));
    }
    ranked.sort_by(|(rank_a, distance_a, _), (rank_b, distance_b, _)| {
        rank_b
            .cmp(rank_a)
            .then_with(|| distance_a.total_cmp(distance_b))
    });
    for (_, _, row) in ranked {
        if let Some(lyrics) = row.synced() {
            return Some(lyrics);
        }
        row.note_unsynced(fallback);
    }
    None
}

fn retry_after(value: Option<&str>) -> Duration {
    value
        .and_then(|value| {
            value
                .parse::<u64>()
                .ok()
                .map(Duration::from_secs)
                .or_else(|| {
                    httpdate::parse_http_date(value)
                        .ok()
                        .and_then(|date| date.duration_since(SystemTime::now()).ok())
                })
        })
        .unwrap_or(Duration::from_secs(5))
        .min(Duration::from_secs(300))
}

async fn read_json(mut response: Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BODY as u64)
    {
        return Err("Ответ LRCLIB больше 2 МиБ".into());
    }
    let json = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
        });
    if !json {
        return Err("LRCLIB вернул ответ без JSON".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Не удалось дочитать ответ LRCLIB")?
    {
        if chunk.len() > MAX_BODY - body.len() {
            return Err("Ответ LRCLIB больше 2 МиБ".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn parse_get(body: &[u8]) -> Result<Record, String> {
    serde_json::from_slice::<Record>(body).map_err(|_| "Некорректный JSON /api/get".into())
}

fn parse_search(body: &[u8]) -> Result<Vec<Record>, String> {
    serde_json::from_slice::<Vec<Record>>(body)
        .map(|mut rows| {
            rows.truncate(MAX_RESULTS);
            rows
        })
        .map_err(|_| "Некорректный JSON /api/search".into())
}

fn decode_get(body: &[u8]) -> Result<MatchSummary, String> {
    parse_get(body).map(|row| MatchSummary::from(&row))
}

fn decode_search(body: &[u8]) -> Result<Vec<MatchSummary>, String> {
    parse_search(body).map(|rows| rows.iter().map(MatchSummary::from).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const MATCH: &str = r#"{"trackName":"Sample","artistName":"Artist","duration":232.5,"instrumental":false,"plainLyrics":"Hello","syncedLyrics":"[00:01.20] Hello\n[00:02]"}"#;

    #[test]
    fn get_decodes_lrc_and_plain() {
        let found = decode_get(MATCH.as_bytes()).unwrap();
        assert_eq!(found.synced_cues, 2);
        assert!(found.has_plain_lyrics);
        assert_eq!(found.duration_seconds, 232.5);
        assert!(decode_get(b"not JSON").is_err());
    }

    #[test]
    fn manual_result_serializes_candidate_fields() {
        let json = MATCH.replace("{", r#"{"id":42,"albumName":"Album","#);
        let candidate = LyricsCandidate::from(parse_get(json.as_bytes()).unwrap());
        let serialized = serde_json::to_value(candidate).unwrap();
        assert_eq!(serialized["id"], 42);
        assert_eq!(serialized["track"], "Sample");
        assert_eq!(serialized["album"], "Album");
        assert_eq!(serialized["hasSynced"], true);
        assert_eq!(serialized["syncedCues"], 2);
        assert_eq!(serialized["syncedLyrics"], "[00:01.20] Hello\n[00:02]");
        assert_eq!(serialized["hasPlainLyrics"], true);
    }

    #[test]
    fn search_caps_analysis_and_preserves_instrumental() {
        let instrumental = r#"{"trackName":"Intro","artistName":"Artist","duration":12,"instrumental":true,"plainLyrics":null,"syncedLyrics":null}"#;
        let payload = format!("[{instrumental},{}]", [MATCH; 35].join(","));
        let found = decode_search(payload.as_bytes()).unwrap();
        assert_eq!(found.len(), MAX_RESULTS);
        assert!(found[0].instrumental);
        assert_eq!(found[0].synced_cues, 0);
        assert!(decode_search(MATCH.as_bytes()).is_err());
    }

    #[test]
    fn request_fields_and_retry_bounds() {
        let sample = TrackQuery::sample();
        assert!(sample.fields(true).contains(&("duration", "233".into())));
        assert_eq!(sample.fields(false).len(), 2);
        assert_eq!(retry_after(Some("11")), Duration::from_secs(11));
        assert_eq!(retry_after(Some("invalid")), Duration::from_secs(5));
        assert_eq!(retry_after(Some("400")), Duration::from_secs(300));
    }

    #[test]
    fn search_prefers_synced_matching_duration_and_ignores_wrong_versions() {
        let get_row = |title: &str, artist: &str, duration: f64, text: Option<&str>| Record {
            id: 0,
            track_name: title.into(),
            artist_name: artist.into(),
            album_name: String::new(),
            duration,
            synced_lyrics: text.map(str::to_owned),
            plain_lyrics: Some("words".into()),
            instrumental: false,
        };
        let track = TrackQuery {
            artist: "ARTIST".into(),
            title: "Sample (feat. Zoë)".into(),
            album: String::new(),
            duration_seconds: Some(233.0),
        };
        let rows = vec![
            get_row(
                "Sample (Live)",
                "Artist",
                233.0,
                Some("[00:01] Wrong version"),
            ),
            get_row(
                "Sample",
                "Another Artist",
                233.0,
                Some("[00:01] Wrong artist"),
            ),
            get_row(
                "Sample (feat. Zoë)",
                "Artist",
                250.0,
                Some("[00:01] Long version"),
            ),
            get_row("Sample", "Artist", 232.0, None),
            get_row("Sample", "Artist", 235.0, Some("[00:01] Correct")),
        ];
        let mut fallback = Lookup::Missing;
        let lyrics = best_synced(rows, &track, &mut fallback).unwrap();
        assert_eq!(lyrics.lrc, "[00:01] Correct");
        assert!(matches!(fallback, Lookup::Plain(text, Provider::Lrclib) if !text.is_empty()));
    }
}
