use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::lrclib::{Lookup, SyncedLyrics, TrackQuery};
use crate::protocol::Placement;

const CACHE_LIMIT: usize = 128;
const NEGATIVE_TTL: Duration = Duration::from_secs(10 * 60);
type NegativeKey = (String, Option<u64>);

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UserConfig {
    #[serde(flatten)]
    pub placement: Placement,
    pub track_shifts_ms: BTreeMap<String, i64>,
    #[serde(rename = "lrc_directories", alias = "lrcDirectories")]
    pub lrc_directories: Vec<String>,
    #[serde(rename = "pinned_session", alias = "pinnedSession")]
    pub pinned_session: Option<String>,
    pub scale: f64,
    pub opacity: f64,
    pub autostart: bool,
}

impl Default for UserConfig {
    fn default() -> Self {
        Self {
            placement: Placement::default(),
            track_shifts_ms: BTreeMap::new(),
            lrc_directories: Vec::new(),
            pinned_session: None,
            scale: 1.0,
            opacity: 1.0,
            autostart: false,
        }
    }
}

impl UserConfig {
    pub fn clamp_appearance(&mut self) {
        self.scale = clamp_or_default(self.scale, 0.70, 1.60);
        self.opacity = clamp_or_default(self.opacity, 0.30, 1.00);
    }
}

fn clamp_or_default(value: f64, min: f64, max: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        1.0
    }
}

#[derive(Serialize, Deserialize)]
struct Entry {
    key: String,
    requested_duration: Option<f64>,
    lyrics: SyncedLyrics,
}

pub struct Cache {
    path: PathBuf,
    entries: VecDeque<Entry>,
    negative: HashMap<NegativeKey, (Instant, Lookup)>,
}

impl Cache {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            entries: VecDeque::new(),
            negative: HashMap::new(),
        }
    }

    pub fn load(&mut self) -> io::Result<()> {
        self.entries = read_json(&self.path)?;
        self.entries.truncate(CACHE_LIMIT);
        Ok(())
    }

    pub fn get(&mut self, track: &TrackQuery, retry: bool) -> Option<Lookup> {
        let key = track.key();
        let found = self.entries.iter().position(|entry| {
            entry.key == key
                && track.duration_seconds.is_none_or(|duration| {
                    let expected = entry
                        .requested_duration
                        .unwrap_or(entry.lyrics.duration_seconds);
                    (duration - expected).abs() <= 4.0
                })
        });
        if let Some(entry) = found.and_then(|index| self.entries.remove(index)) {
            if entry.lyrics.cues().is_ok() {
                let lyrics = entry.lyrics.clone();
                self.entries.push_front(entry);
                return Some(Lookup::Synced(lyrics));
            }
        }
        self.expire_negatives();
        if retry {
            return None;
        }
        self.negative
            .get(&negative_key(track))
            .map(|(_, result)| result.clone())
    }

    pub fn store(&mut self, track: &TrackQuery, result: &Lookup) -> io::Result<()> {
        let key = negative_key(track);
        if let Lookup::Synced(lyrics) = result {
            self.negative.remove(&key);
            self.entries.retain(|entry| {
                entry.key != key.0 || entry.requested_duration != track.duration_seconds
            });
            self.entries.push_front(Entry {
                key: key.0,
                requested_duration: track.duration_seconds,
                lyrics: lyrics.clone(),
            });
            self.entries.truncate(CACHE_LIMIT);
            write_json(&self.path, &self.entries)
        } else {
            self.expire_negatives();
            self.negative.insert(key, (Instant::now(), result.clone()));
            Ok(())
        }
    }

    fn expire_negatives(&mut self) {
        self.negative
            .retain(|_, (stored, _)| stored.elapsed() < NEGATIVE_TTL);
    }
}

fn negative_key(track: &TrackQuery) -> NegativeKey {
    (
        track.key(),
        track.duration_seconds.map(|seconds| seconds.round() as u64),
    )
}

pub fn read_json<T: Default + DeserializeOwned>(path: &Path) -> io::Result<T> {
    match File::open(path) {
        Ok(file) => serde_json::from_reader(BufReader::new(file)).map_err(io::Error::from),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(error) => Err(error),
    }
}

pub fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension("json.tmp");
    let mut writer = BufWriter::new(File::create(&temp)?);
    serde_json::to_writer(&mut writer, value)?;
    writer.flush()?;
    writer.get_ref().sync_all()?;
    drop(writer);
    fs::rename(temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn positive_and_config_roundtrip_negatives_expire_and_stay_in_memory() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("lyrics-cache-test-{}-{now}", std::process::id()));
        let path = dir.join("lyrics-cache.json");
        let mut cache = Cache::new(path.clone());
        let track = TrackQuery {
            artist: "Ёлка".into(),
            title: "Море".into(),
            album: "".into(),
            duration_seconds: Some(200.0),
        };
        let another = TrackQuery {
            title: "Другой трек".into(),
            ..track.clone()
        };
        cache.store(&another, &Lookup::Missing).unwrap();
        assert!(matches!(cache.get(&another, false), Some(Lookup::Missing)));
        cache.negative.get_mut(&negative_key(&another)).unwrap().0 -= NEGATIVE_TTL;
        assert!(cache.get(&another, false).is_none());
        cache
            .store(&another, &Lookup::Plain("Plain".into(), Default::default()))
            .unwrap();
        let lyrics = SyncedLyrics {
            artist: "Ёлка".into(),
            title: "Море".into(),
            duration_seconds: 201.0,
            lrc: "[00:01] Привет".into(),
            provider: super::super::lrclib::Provider::NetEase,
        };
        cache.store(&track, &Lookup::Synced(lyrics)).unwrap();
        let mut reopened = Cache::new(path);
        reopened.load().unwrap();
        assert!(reopened.get(&another, false).is_none());
        let Lookup::Synced(found) = reopened.get(&track, false).unwrap() else {
            panic!("missing cached lyrics")
        };
        assert_eq!(found.cues().unwrap()[0].lines, ["Привет"]);
        assert_eq!(found.provider, super::super::lrclib::Provider::NetEase);
        assert!(reopened
            .get(
                &TrackQuery {
                    duration_seconds: Some(250.0),
                    ..track.clone()
                },
                false
            )
            .is_none());

        let config_path = dir.join("config.json");
        write_json(&config_path, &UserConfig::default()).unwrap();
        let mut config = UserConfig {
            placement: Placement {
                anchor_x: 0.3,
                anchor_y: 0.4,
            },
            ..UserConfig::default()
        };
        config.track_shifts_ms.insert(track.key(), -100);
        write_json(&config_path, &config).unwrap();
        let restored: UserConfig = read_json(&config_path).unwrap();
        assert_eq!(restored.placement.anchor_x, 0.3);
        assert_eq!(restored.placement.anchor_y, 0.4);
        assert_eq!(restored.track_shifts_ms[&track.key()], -100);
        for file in ["lyrics-cache.json", "config.json"] {
            fs::remove_file(dir.join(file)).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn appearance_defaults_clamps_and_survives_reload() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("appearance-test-{}.json", std::process::id()));
        let mut config: UserConfig = serde_json::from_str("{}").unwrap();
        assert_eq!((config.scale, config.opacity), (1.0, 1.0));
        config.scale = 9.0;
        config.opacity = 0.1;
        config.clamp_appearance();
        assert_eq!((config.scale, config.opacity), (1.60, 0.30));
        config.scale = 0.5;
        config.opacity = 2.0;
        config.clamp_appearance();
        assert_eq!((config.scale, config.opacity), (0.70, 1.0));
        config.scale = f64::NAN;
        config.opacity = 0.63;
        config.clamp_appearance();
        write_json(&path, &config).unwrap();
        let restored: UserConfig = read_json(&path).unwrap();
        assert_eq!((restored.scale, restored.opacity), (1.0, 0.63));
        fs::remove_file(path).unwrap();
    }
}
