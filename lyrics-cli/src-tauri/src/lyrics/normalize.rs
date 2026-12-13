use super::lrclib::TrackQuery;

const NOISE: &[&str] = &[
    "official video",
    "official music video",
    "official audio",
    "official lyric video",
    "official lyrics video",
    "music video",
    "lyric video",
    "lyrics video",
    "lyrics",
    "lyric",
    "hd",
    "4k",
    "8k",
    "1080p",
    "720p",
];
const SOURCES: &[&str] = &[
    "topic",
    "vevo",
    "vk музыка",
    "vk music",
    "вк музыка",
    "вконтакте",
    "soundcloud",
    "youtube music",
    "youtube",
    "яндекс музыка",
    "яндекс.музыка",
    "yandex music",
    "spotify",
];

pub fn candidates(mut track: TrackQuery) -> Vec<TrackQuery> {
    track.title = clean(&track.title);
    track.artist = clean(&track.artist);
    track.album = track.album.trim().to_owned();
    if track.title.is_empty() {
        return Vec::new();
    }

    let generic = generic_artist(&track.artist);
    if generic {
        track.artist.clear();
    }
    let mut result = Vec::new();
    if let Some((artist, title)) = split(&track.title) {
        if (generic || key(artist) == key(&track.artist))
            && !artist.is_empty()
            && !title.is_empty()
            && !version_suffix(title)
        {
            let split = TrackQuery {
                artist: artist.into(),
                title: title.into(),
                ..track.clone()
            };
            push_with_feature_variant(&mut result, split);
        }
    }
    push_with_feature_variant(&mut result, track);
    result
}

fn push_with_feature_variant(queries: &mut Vec<TrackQuery>, track: TrackQuery) {
    let artist = without_feature(&track.artist);
    let title = without_feature(&track.title);
    if !title.is_empty() && (title != track.title || artist != track.artist) {
        queries.push(track.clone());
        queries.push(TrackQuery {
            artist,
            title,
            ..track
        });
    } else {
        queries.push(track);
    }
}

pub fn clean(value: &str) -> String {
    let text = without_groups(value, |group| {
        NOISE.contains(&group) || SOURCES.contains(&group)
    });
    let mut value = text.trim();
    while let Some(index) = [" - ", " – ", " — ", "|"]
        .iter()
        .filter_map(|separator| value.rfind(separator))
        .max()
    {
        let (before, suffix) = value.split_at(index);
        let after = suffix.trim_start().trim_start_matches(['-', '–', '—', '|']);
        let suffix = after.trim().to_lowercase();
        if !NOISE.contains(&suffix.as_str()) && !SOURCES.contains(&suffix.as_str()) {
            break;
        }
        value = before.trim_end();
    }
    value.trim_end_matches('|').trim_end().to_owned()
}

pub fn without_feature(value: &str) -> String {
    without_groups(value, |group| {
        ["feat. ", "ft. ", "feat ", "ft ", "featuring "]
            .iter()
            .any(|prefix| group.starts_with(prefix))
    })
}

fn without_groups(mut value: &str, remove: impl Fn(&str) -> bool) -> String {
    let mut result = String::new();
    while let Some((start, open)) = value.char_indices().find(|(_, ch)| matches!(ch, '(' | '[')) {
        let close = if open == '(' { ')' } else { ']' };
        let tail = &value[start + 1..];
        let Some(end) = tail.find(close) else { break };
        result.push_str(&value[..start]);
        if remove(&tail[..end].trim().to_lowercase()) {
            result.push(' ');
        } else {
            result.push_str(&value[start..start + end + 2]);
        }
        value = &tail[end + 1..];
    }
    result.push_str(value);
    result.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn key(value: &str) -> String {
    value
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn split(title: &str) -> Option<(&str, &str)> {
    let (index, separator) = [" - ", " – ", " — "]
        .into_iter()
        .filter_map(|separator| title.find(separator).map(|index| (index, separator)))
        .min()?;
    Some((
        title[..index].trim(),
        title[index + separator.len()..].trim(),
    ))
}

fn generic_artist(artist: &str) -> bool {
    let name = key(artist);
    name.is_empty()
        || SOURCES.contains(&name.as_str())
        || [
            "chrome",
            "google chrome",
            "chromium",
            "firefox",
            "mozilla firefox",
            "waterfox",
            "edge",
            "msedge",
            "microsoft edge",
            "vivaldi",
            "brave",
            "opera",
            "browser",
            "unknown",
            "unknown artist",
            "various artists",
            "неизвестный исполнитель",
            "официальный канал",
            "official channel",
        ]
        .contains(&name.trim_end_matches(".exe"))
        || name.ends_with("vevo")
        || name.ends_with(" official channel")
        || name.ends_with(" channel")
        || name.ends_with(" официальный канал")
}

fn version_suffix(title: &str) -> bool {
    let title = key(title);
    ["live", "remix", "acoustic", "slowed", "sped up", "remaster"]
        .iter()
        .any(|version| title == *version || title.starts_with(&format!("{version} ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queries(artist: &str, title: &str) -> Vec<(String, String)> {
        candidates(TrackQuery {
            artist: artist.into(),
            title: title.into(),
            album: String::new(),
            duration_seconds: None,
        })
        .into_iter()
        .map(|track| (track.artist, track.title))
        .collect()
    }

    #[test]
    fn strips_player_noise_and_keeps_cyrillic_diacritics_and_versions() {
        for suffix in [
            "(Official Video)",
            "(OFFICIAL MUSIC VIDEO)",
            "(Official Audio)",
            "[Lyrics]",
            "(Lyrics)",
            "(Lyric Video)",
            "[Official Video]",
            "| 4K",
            "| HD",
            "(HD)",
            "| VK Музыка",
            "| SoundCloud",
            "| YouTube Music",
            "| YouTube",
            "— Яндекс Музыка",
        ] {
            assert_eq!(
                clean(&format!("Ёлка и Zoë (Acoustic) {suffix}")),
                "Ёлка и Zoë (Acoustic)"
            );
        }
        assert_eq!(
            clean("Песня (LIVE) (Slowed) [Sped Up] (Remix)"),
            "Песня (LIVE) (Slowed) [Sped Up] (Remix)"
        );
        assert_eq!(
            clean("А — Песня (Official Audio) | YouTube | 4K"),
            "А — Песня"
        );
        assert_eq!(clean("Кино - TOpiC"), "Кино");
    }

    #[test]
    fn splits_browser_titles_and_keeps_full_title_as_fallback() {
        for (artist, dash) in [
            ("", "-"),
            ("Waterfox", "–"),
            ("Some Channel", "—"),
            ("ЁлкаVEVO", "-"),
        ] {
            let title = format!("Ёлка {dash} Море");
            let got = queries(artist, &format!("{title} [Lyrics]"));
            assert_eq!(got, [("Ёлка".into(), "Море".into()), ("".into(), title)]);
        }
        assert_eq!(
            queries("Кино - Topic", "Кукушка - Live"),
            [("Кино".into(), "Кукушка - Live".into())]
        );
        assert_eq!(
            queries("", "Кукушка - Live"),
            [("".into(), "Кукушка - Live".into())]
        );
    }

    #[test]
    fn adds_feature_free_candidate_without_losing_versions() {
        assert_eq!(
            queries("Кино [ft. Zoë]", "Море (Feat. Ёлка) (Remix)"),
            [
                ("Кино [ft. Zoë]".into(), "Море (Feat. Ёлка) (Remix)".into()),
                ("Кино".into(), "Море (Remix)".into()),
            ]
        );
    }
}
