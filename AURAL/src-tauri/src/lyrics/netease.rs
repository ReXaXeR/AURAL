use std::time::Duration;

use reqwest::{header, Client};
use serde::{de::DeserializeOwned, Deserialize};

use super::lrc;
use super::lrclib::{match_key, Lookup, Provider, SyncedLyrics, TrackQuery};
use super::normalize;

const BASE: &str = "https://music.163.com";
const MAX_BODY: usize = 2 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(4);
const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0";

pub struct NetEase(Client);

#[derive(Deserialize)]
struct Search {
    result: SearchPayload,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum SearchPayload {
    Songs(SearchResult),
    Encoded(String),
}

#[derive(Deserialize)]
struct SearchResult {
    #[serde(default)]
    songs: Vec<Song>,
}

#[derive(Deserialize)]
struct Song {
    id: u64,
    name: String,
    #[serde(alias = "dt")]
    duration: u64,
    #[serde(default, alias = "ar")]
    artists: Vec<Artist>,
}

#[derive(Deserialize)]
struct Artist {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LyricResponse {
    lrc: Option<Lyric>,
    plain_lyrics: Option<String>,
}

#[derive(Deserialize)]
struct Lyric {
    lyric: String,
}

impl NetEase {
    pub fn new() -> Result<Self, reqwest::Error> {
        Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(TIMEOUT)
            .user_agent(USER_AGENT)
            .build()
            .map(Self)
    }

    pub async fn lookup(&self, tracks: &[TrackQuery]) -> Option<Lookup> {
        tokio::time::timeout(TIMEOUT, self.find(tracks))
            .await
            .ok()
            .flatten()
    }

    async fn find(&self, tracks: &[TrackQuery]) -> Option<Lookup> {
        let track = tracks.first()?;
        let keywords: String = format!("{} {}", track.title, track.artist)
            .trim()
            .chars()
            .take(512)
            .collect();
        let query = [("s", keywords.as_str()), ("type", "1"), ("limit", "5")];
        let search: Search = self.get("/api/search/get/web", &query).await?;
        let songs = match search.result {
            SearchPayload::Songs(result) => result.songs,
            SearchPayload::Encoded(value) if !value.is_empty() => {
                // Some regions receive encoded results from the web route.
                let search: Search = self.get("/api/search/get", &query).await?;
                let SearchPayload::Songs(result) = search.result else {
                    return None;
                };
                result.songs
            }
            SearchPayload::Encoded(_) => return None,
        };
        let (song, _) = songs
            .into_iter()
            .take(5)
            .filter_map(|song| score(&song, tracks).map(|rank| (song, rank)))
            .max_by(|(_, a), (_, b)| a.0.cmp(&b.0).then_with(|| b.1.total_cmp(&a.1)))?;
        let id = song.id.to_string();
        let lyrics: LyricResponse = self
            .get(
                "/api/song/lyric",
                &[("id", id.as_str()), ("lv", "1"), ("tv", "-1")],
            )
            .await?;
        let lrc = lyrics.lrc.map(|record| record.lyric);
        if let Some(text) = lrc.as_ref().filter(|text| {
            lrc::parse(text.as_bytes())
                .is_ok_and(|cues| cues.iter().any(|cue| !cue.lines.is_empty()))
        }) {
            return Some(Lookup::Synced(SyncedLyrics {
                artist: song
                    .artists
                    .into_iter()
                    .map(|artist| artist.name)
                    .collect::<Vec<_>>()
                    .join(", "),
                title: song.name,
                duration_seconds: song.duration as f64 / 1000.0,
                lrc: text.clone(),
                provider: Provider::NetEase,
            }));
        }
        lyrics
            .plain_lyrics
            .into_iter()
            .chain(lrc)
            .find(|text| {
                text.lines().any(|line| {
                    let line = line.trim();
                    !line.is_empty() && !line.starts_with('[')
                })
            })
            .map(|text| Lookup::Plain(text, Provider::NetEase))
    }

    async fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, &str)]) -> Option<T> {
        let mut response = self
            .0
            .get(format!("{BASE}{path}"))
            .header(header::REFERER, "https://music.163.com/")
            .query(query)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        if response
            .content_length()
            .is_some_and(|size| size > MAX_BODY as u64)
        {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if chunk.len() > MAX_BODY - body.len() {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&body).ok()
    }
}

fn score(song: &Song, tracks: &[TrackQuery]) -> Option<(u8, f64)> {
    let title = match_key(&song.name);
    let artists: Vec<_> = song
        .artists
        .iter()
        .map(|artist| match_key(&artist.name))
        .collect();
    let mut best = None;
    for track in tracks {
        let distance = track.duration_seconds.map_or(0.0, |seconds| {
            (song.duration as f64 / 1000.0 - seconds).abs()
        });
        if distance > 10.0 {
            continue;
        }
        let expected_title = match_key(&track.title);
        let expected_artist = match_key(&track.artist);
        let artist_score = if expected_artist.is_empty() {
            0
        } else if artists.contains(&expected_artist) || artists.join(", ") == expected_artist {
            2
        } else if artists.iter().any(|artist| {
            normalize::without_feature(artist) == normalize::without_feature(&expected_artist)
        }) {
            1
        } else {
            continue;
        };
        let title_score = if expected_title == title {
            4
        } else if normalize::without_feature(&expected_title) == normalize::without_feature(&title)
        {
            3
        } else {
            continue;
        };
        let rank = title_score + artist_score;
        if best.is_none_or(|(old_rank, old_distance)| {
            rank > old_rank || (rank == old_rank && distance < old_distance)
        }) {
            best = Some((rank, distance));
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_normalized_track_and_artist_and_rejects_other_versions() {
        let song: Song = serde_json::from_str(
            r#"{
            "id": 42, "name": "Song (Official Video)", "duration": 177000,
            "artists": [{"name": "Artist"}, {"name": "Guest"}]
        }"#,
        )
        .unwrap();
        let mut track = TrackQuery {
            artist: "artist".into(),
            title: "SONG".into(),
            album: String::new(),
            duration_seconds: Some(180.0),
        };
        assert_eq!(score(&song, std::slice::from_ref(&track)), Some((6, 3.0)));
        track.duration_seconds = Some(190.0);
        assert!(score(&song, std::slice::from_ref(&track)).is_none());
        track.duration_seconds = None;
        track.artist = "Somebody else".into();
        assert!(score(&song, &[track]).is_none());
    }
}
