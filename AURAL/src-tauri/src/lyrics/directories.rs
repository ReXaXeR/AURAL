use std::collections::BTreeMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use super::lrclib::{SyncedLyrics, TrackQuery};
use super::{lrc, normalize};

// FILE_ATTRIBUTE_REPARSE_POINT and FILE_FLAG_OPEN_REPARSE_POINT.
const REPARSE_POINT: u32 = 0x400;
const OPEN_REPARSE_POINT: u32 = 0x0020_0000;

#[derive(Default)]
pub struct LrcIndex {
    tags: BTreeMap<String, Vec<PathBuf>>,
    filenames: BTreeMap<String, Vec<PathBuf>>,
}

impl LrcIndex {
    pub fn scan(directories: &[String]) -> Self {
        let mut index = Self::default();
        for root in directories.iter().map(Path::new) {
            if !regular_directory(root) {
                continue;
            }
            let Ok(entries) = fs::read_dir(root) else {
                continue;
            };
            let mut paths: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
            paths.sort_unstable();
            for path in paths {
                let Ok(bytes) = read_bytes(&path) else {
                    continue;
                };
                let Ok(text) = lrc::decode(&bytes) else {
                    continue;
                };
                if let Some((artist, title)) = tags(&text) {
                    insert(&mut index.tags, artist, title, &path);
                }
                if let Some((artist, title)) = path
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .and_then(normalize::split)
                {
                    insert(&mut index.filenames, artist, title, &path);
                }
            }
        }
        index
    }

    pub fn find(&self, tracks: &[TrackQuery]) -> Option<SyncedLyrics> {
        for entries in [&self.tags, &self.filenames] {
            for track in tracks {
                for path in entries.get(&track.key()).into_iter().flatten() {
                    if !path.parent().is_some_and(regular_directory) {
                        continue;
                    }
                    if let Ok(lrc) = read_lrc(path) {
                        return Some(SyncedLyrics {
                            artist: track.artist.clone(),
                            title: track.title.clone(),
                            duration_seconds: track.duration_seconds.unwrap_or_default(),
                            lrc,
                            provider: Default::default(),
                        });
                    }
                }
            }
        }
        None
    }
}

pub fn regular_directory(path: &Path) -> bool {
    path.is_absolute()
        && path
            .ancestors()
            .filter(|part| !part.as_os_str().is_empty())
            .all(|part| {
                fs::symlink_metadata(part)
                    .is_ok_and(|metadata| metadata.is_dir() && regular(&metadata))
            })
}

fn regular(metadata: &Metadata) -> bool {
    !metadata.is_symlink() && metadata.file_attributes() & REPARSE_POINT == 0
}

fn read_bytes(path: &Path) -> io::Result<Vec<u8>> {
    if path
        .extension()
        .is_none_or(|ext| !ext.eq_ignore_ascii_case("lrc"))
        || !fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.is_file() && regular(&metadata))
    {
        return Err(io::Error::other("Нужен обычный файл .lrc"));
    }
    let file = File::options()
        .read(true)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || !regular(&metadata) || metadata.len() > lrc::MAX_BYTES as u64 {
        return Err(io::Error::other("Файл .lrc недоступен или больше 512 КиБ"));
    }
    let mut bytes = Vec::new();
    file.take(lrc::MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > lrc::MAX_BYTES {
        return Err(io::Error::other("Файл .lrc больше 512 КиБ"));
    }
    Ok(bytes)
}

pub fn read_lrc(path: &Path) -> Result<String, String> {
    let bytes = read_bytes(path).map_err(|error| error.to_string())?;
    let text =
        lrc::decode(&bytes).map_err(|_| "Кодировка LRC должна быть UTF-8 или UTF-16 с BOM")?;
    lrc::normalize(&text).map_err(|_| "В файле LRC нет корректного текста с таймингами".into())
}

fn tags(text: &str) -> Option<(&str, &str)> {
    let (mut artist, mut title) = (None, None);
    for (name, value) in text.lines().filter_map(|line| {
        line.trim()
            .strip_prefix('[')?
            .strip_suffix(']')?
            .split_once(':')
    }) {
        let value = value.trim();
        if !value.is_empty() {
            if name.eq_ignore_ascii_case("ar") {
                artist = Some(value);
            } else if name.eq_ignore_ascii_case("ti") {
                title = Some(value);
            }
        }
        if let (Some(artist), Some(title)) = (artist, title) {
            return Some((artist, title));
        }
    }
    None
}

fn insert(entries: &mut BTreeMap<String, Vec<PathBuf>>, artist: &str, title: &str, path: &Path) {
    let track = TrackQuery {
        artist: artist.into(),
        title: title.into(),
        album: String::new(),
        duration_seconds: None,
    };
    for track in normalize::candidates(track) {
        entries
            .entry(track.key())
            .or_default()
            .push(path.to_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_normalized_tags_and_filename_and_skips_nested_files() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("lrc-directory-test-{}", std::process::id()));
        fs::create_dir_all(dir.join("nested")).unwrap();
        let files = [
            (
                "unrelated.lrc",
                "\u{feff}[AR: Ёлка ]\r\n[ti: МоРе]\r\n[00:01.00] Теги",
            ),
            ("Artist - Song.LRC", "[00:02] Имя файла"),
            ("nested/Artist - Hidden.lrc", "[00:03] Пропустить"),
            ("Artist - Ignore.txt", "[00:04] Пропустить"),
        ];
        for (name, contents) in files {
            fs::write(dir.join(name), contents).unwrap();
        }
        let index = LrcIndex::scan(&[dir.to_str().unwrap().into()]);
        let find = |artist: &str, title: &str| {
            index.find(&normalize::candidates(TrackQuery {
                artist: artist.into(),
                title: title.into(),
                album: String::new(),
                duration_seconds: None,
            }))
        };
        assert_eq!(
            find("ёлка", "море (Official Video)")
                .unwrap()
                .cues()
                .unwrap()[0]
                .lines,
            ["Теги"]
        );
        assert_eq!(
            find(" ARTIST ", "song").unwrap().cues().unwrap()[0].lines,
            ["Имя файла"]
        );
        assert!(find("Artist", "Hidden").is_none());
        assert!(find("Artist", "Ignore").is_none());
        for (name, _) in files {
            fs::remove_file(dir.join(name)).unwrap();
        }
        fs::remove_dir(dir.join("nested")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
