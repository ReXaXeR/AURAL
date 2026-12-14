use std::borrow::Cow;
use unicode_segmentation::UnicodeSegmentation;

pub(super) const MAX_BYTES: usize = 512 * 1024;
const MAX_CUES: usize = 10_000;
const MAX_LINE_BYTES: usize = 8192;

#[derive(Debug, PartialEq, Eq)]
pub struct Cue {
    pub start_ms: i64,
    pub end_ms: i64,
    pub lines: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LrcError {
    Encoding,
    Limit,
    NoTimedLyrics,
}

pub fn parse(input: &[u8]) -> Result<Vec<Cue>, LrcError> {
    if input.len() > MAX_BYTES {
        return Err(LrcError::Limit);
    }
    let input = decode(input)?;
    let mut cues = Vec::new();
    let mut offset = 0;
    for mut line in input.lines().map(str::trim) {
        if let Some(value) = line
            .strip_prefix("[offset:")
            .and_then(|text| text.strip_suffix(']'))
        {
            if let Ok(value) = value.trim().parse::<i32>() {
                offset = i64::from(value);
            }
            continue;
        }
        let first = cues.len();
        while let Some((tag, rest)) = line.strip_prefix('[').and_then(|text| text.split_once(']')) {
            let Some(start_ms) = timestamp(tag) else {
                break;
            };
            if cues.len() == MAX_CUES {
                return Err(LrcError::Limit);
            }
            cues.push((start_ms, ""));
            line = rest;
        }
        if first != cues.len()
            && (line.len() > MAX_LINE_BYTES || line.graphemes(true).nth(2048).is_some())
        {
            return Err(LrcError::Limit);
        }
        for (_, text) in &mut cues[first..] {
            *text = line.trim();
        }
    }

    if !cues.iter().any(|(_, text)| !text.is_empty()) {
        return Err(LrcError::NoTimedLyrics);
    }
    cues.sort_by_key(|(start, _)| *start);
    let mut grouped: Vec<Cue> = Vec::new();
    for (timestamp, text) in cues {
        let start_ms = timestamp - offset;
        if grouped.last().is_none_or(|cue| cue.start_ms != start_ms) {
            grouped.push(Cue {
                start_ms,
                end_ms: start_ms,
                lines: Vec::new(),
            });
        }
        let lines = &mut grouped.last_mut().expect("group was just created").lines;
        if !text.is_empty() && !lines.iter().any(|line| line == text) {
            lines.push(text.to_owned());
        }
    }
    let mut next = None;
    for cue in grouped.iter_mut().rev() {
        let graphemes = cue
            .lines
            .iter()
            .map(|line| line.graphemes(true).count())
            .sum::<usize>();
        let cap = (1800 + 110 * graphemes as i64).clamp(2600, 6500);
        cue.end_ms = next
            .filter(|&start| start - cue.start_ms < 8000)
            .unwrap_or(cue.start_ms + cap);
        next = Some(cue.start_ms);
    }
    Ok(grouped)
}

pub(super) fn decode(input: &[u8]) -> Result<Cow<'_, str>, LrcError> {
    let utf16 = match input {
        [0xff, 0xfe, bytes @ ..] => Some((bytes, u16::from_le_bytes as fn([u8; 2]) -> u16)),
        [0xfe, 0xff, bytes @ ..] => Some((bytes, u16::from_be_bytes as fn([u8; 2]) -> u16)),
        _ => None,
    };
    if let Some((bytes, decode_unit)) = utf16 {
        let (units, remainder) = bytes.as_chunks::<2>();
        if !remainder.is_empty() {
            return Err(LrcError::Encoding);
        }
        let units: Vec<_> = units.iter().copied().map(decode_unit).collect();
        return String::from_utf16(&units)
            .map(Cow::Owned)
            .map_err(|_| LrcError::Encoding);
    }
    std::str::from_utf8(input.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(input))
        .map(Cow::Borrowed)
        .map_err(|_| LrcError::Encoding)
}

pub fn normalize(input: &str) -> Result<String, LrcError> {
    parse(input.as_bytes())?;
    Ok(input
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .collect::<Vec<_>>()
        .join("\n"))
}

fn timestamp(tag: &str) -> Option<i64> {
    let (minutes, rest) = tag.split_once(':')?;
    let (seconds, fraction) = rest.split_once('.').unwrap_or((rest, ""));
    let digits = |s: &str| s.bytes().all(|byte| byte.is_ascii_digit());
    if !(1..=6).contains(&minutes.len())
        || seconds.len() != 2
        || fraction.len() > 3
        || (rest.contains('.') && fraction.is_empty())
        || ![minutes, seconds, fraction].into_iter().all(digits)
    {
        return None;
    }
    let seconds: i64 = seconds.parse().ok()?;
    if seconds >= 60 {
        return None;
    }
    let fraction_ms = fraction.parse::<i64>().unwrap_or(0) * 10_i64.pow(3 - fraction.len() as u32);
    Some(minutes.parse::<i64>().ok()? * 60_000 + seconds * 1_000 + fraction_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sort_group_deduplicate_offset_and_clear() {
        let input = "\u{feff}[00:02.03][00:00.1] One\r\n[00:02.030] One\r\n[0:02.03] Two\r\n[00:01]\r\n[offset:+200]";
        let cues = parse(input.as_bytes()).unwrap();
        assert_eq!(
            cues.iter().map(|cue| cue.start_ms).collect::<Vec<_>>(),
            [-100, 800, 1830]
        );
        assert!(cues[1].lines.is_empty());
        assert_eq!(cues[2].lines, ["One", "Two"]);
    }

    #[test]
    fn utf16_and_negative_offset() {
        for little_endian in [true, false] {
            let mut input = if little_endian {
                vec![255, 254]
            } else {
                vec![254, 255]
            };
            for unit in "[0:01.005] Привет\n[offset:-125]".encode_utf16() {
                input.extend(if little_endian {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            let cues = parse(&input).unwrap();
            assert_eq!(cues[0].start_ms, 1130);
            assert_eq!(cues[0].lines, ["Привет"]);
        }
    }

    #[test]
    fn cue_ends_follow_next_marker_or_cap_long_gaps_and_last_line() {
        let text = format!("[00:01] First\n[00:04] {}\n[00:12] abcdefghe\u{301}ij\n[00:21] Stop here\n[00:22]\n[00:24] Last",
            "я".repeat(80));
        let cues = parse(text.as_bytes()).unwrap();
        assert_eq!(
            cues.iter().map(|cue| cue.end_ms).collect::<Vec<_>>(),
            [4000, 10500, 15010, 22000, 24000, 26600]
        );
    }

    #[test]
    fn rejects_bad_encodings_timestamps_and_import_overflow() {
        assert_eq!(parse(&[255, 254, 50]), Err(LrcError::Encoding));
        assert_eq!(
            parse(b"[00:60.0] X\n[+0:01] X\n[00:01.] X"),
            Err(LrcError::NoTimedLyrics)
        );
        assert_eq!(parse(b"[00:01]"), Err(LrcError::NoTimedLyrics));
        assert_eq!(parse(&vec![0; MAX_BYTES + 1]), Err(LrcError::Limit));
        let input = "[00:01] line\n".repeat(MAX_CUES + 1);
        assert_eq!(parse(input.as_bytes()), Err(LrcError::Limit));
    }
}
