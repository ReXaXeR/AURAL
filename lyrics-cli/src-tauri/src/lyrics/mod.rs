pub mod attachments;
pub mod cache;
pub mod directories;
pub mod estimate;
pub mod lrc;
pub mod lrclib;
pub mod netease;
pub mod normalize;

#[cfg(test)]
mod local;

use attachments::{AttachmentSource, Attachments};
use cache::Cache;
use directories::LrcIndex;
use lrclib::{Lookup, Lrclib, Provider, SyncedLyrics, TrackQuery};
use netease::NetEase;

#[derive(Clone, Copy)]
pub enum LyricsSource {
    Manual(AttachmentSource),
    Directory,
    Cache,
    Online,
}

impl LyricsSource {
    pub fn label(self, provider: Provider) -> &'static str {
        match self {
            Self::Manual(AttachmentSource::File) => "прикреплённый .lrc",
            Self::Manual(AttachmentSource::Lrclib) => "версия из LRCLIB",
            Self::Directory => "папка .lrc",
            Self::Cache if provider == Provider::NetEase => "кеш NetEase",
            Self::Cache => "кеш LRCLIB",
            Self::Online => provider.label(),
        }
    }
}

pub async fn lookup(
    lrclib: &Lrclib,
    netease: Option<&NetEase>,
    tracks: &[TrackQuery],
) -> Result<Lookup, String> {
    let preferred = lrclib.lookup(tracks).await;
    if matches!(preferred, Ok(Lookup::Synced(_) | Lookup::Instrumental)) {
        return preferred;
    }
    if let Some(netease) = netease {
        match netease.lookup(tracks).await {
            Some(found @ Lookup::Synced(_)) => return Ok(found),
            Some(found @ Lookup::Plain(..)) if !matches!(preferred, Ok(Lookup::Plain(..))) => {
                return Ok(found);
            }
            _ => {}
        }
    }
    preferred
}

pub fn resolve_local(
    tracks: &[TrackQuery],
    attachments: &Attachments,
    index: &LrcIndex,
    cache: &mut Cache,
    retry: bool,
) -> Option<(Lookup, LyricsSource)> {
    let track = tracks.first()?;
    if let Some(attachment) = attachments.get(track) {
        return Some((
            Lookup::Synced(SyncedLyrics {
                artist: track.artist.clone(),
                title: track.title.clone(),
                duration_seconds: track.duration_seconds.unwrap_or_default(),
                lrc: attachment.lrc.clone(),
                provider: Provider::default(),
            }),
            LyricsSource::Manual(attachment.source),
        ));
    }
    if let Some(lyrics) = index.find(tracks) {
        return Some((Lookup::Synced(lyrics), LyricsSource::Directory));
    }
    cache
        .get(track, retry)
        .map(|lyrics| (lyrics, LyricsSource::Cache))
}

#[cfg(test)]
mod tests {
    use super::*;
    use attachments::Attachment;
    use std::{fs, path::Path};

    #[test]
    fn manual_attachment_wins_and_detach_restores_local_and_cached_lyrics_after_reload() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("attachment-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let cache_path = dir.join("lyrics-cache.json");
        let attachment_path = dir.join("attachments.json");
        let local_path = dir.join("Artist - Song.lrc");
        fs::write(&local_path, "[00:01] Local").unwrap();
        let index = LrcIndex::scan(&[dir.to_str().unwrap().into()]);
        let track = TrackQuery {
            artist: "Artist".into(),
            title: "Song".into(),
            album: String::new(),
            duration_seconds: Some(120.0),
        };
        let mut cache = Cache::new(cache_path.clone());
        cache
            .store(
                &track,
                &Lookup::Synced(SyncedLyrics {
                    artist: track.artist.clone(),
                    title: track.title.clone(),
                    duration_seconds: 120.0,
                    lrc: "[00:01] Cached".into(),
                    provider: Provider::default(),
                }),
            )
            .unwrap();
        let mut attachments = Attachments::new(attachment_path.clone());
        attachments
            .set(
                &track,
                Some(Attachment {
                    source: AttachmentSource::File,
                    lrc: "[00:01] Manual".into(),
                }),
            )
            .unwrap();
        let mut reopened = Attachments::new(attachment_path.clone());
        reopened.load().unwrap();
        let mut resolve = |attachments: &Attachments, index: &LrcIndex| {
            let (Lookup::Synced(lyrics), source) = resolve_local(
                std::slice::from_ref(&track),
                attachments,
                index,
                &mut cache,
                false,
            )
            .unwrap() else {
                panic!("expected synced lyrics")
            };
            (lyrics.cues().unwrap()[0].lines[0].clone(), source)
        };
        assert!(
            matches!(resolve(&reopened, &index), (text, LyricsSource::Manual(AttachmentSource::File)) if text == "Manual")
        );
        reopened.set(&track, None).unwrap();
        attachments.load().unwrap();
        assert!(
            matches!(resolve(&attachments, &index), (text, LyricsSource::Directory) if text == "Local")
        );
        assert!(
            matches!(resolve(&attachments, &LrcIndex::default()), (text, LyricsSource::Cache) if text == "Cached")
        );
        for path in [cache_path, attachment_path, local_path] {
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }
}
