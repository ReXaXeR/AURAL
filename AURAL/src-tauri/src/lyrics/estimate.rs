use crate::protocol::Cue;

const DEFAULT_DURATION_MS: f64 = 180_000.0;
const PAUSE_WEIGHT: f64 = 22.0;

pub fn cues(text: &str, duration_ms: Option<f64>) -> Vec<Cue> {
    let duration = duration_ms
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(DEFAULT_DURATION_MS);
    let intro = (duration * 0.065).clamp(2_500.0, 14_000.0);
    let outro = (duration * 0.060).clamp(2_000.0, 12_000.0);
    let span = (duration - intro - outro).max(15_000.0);

    let mut entries = Vec::new();
    let mut gap = false;
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.is_empty() {
            gap = !entries.is_empty();
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            continue;
        }
        if gap {
            entries.push((None, PAUSE_WEIGHT));
            gap = false;
        }
        entries.push((Some(line), line.chars().count().max(4) as f64 + 6.0));
    }

    let total: f64 = entries.iter().map(|(_, weight)| weight).sum();
    let mut offset = 0.0;
    let mut cues = Vec::new();
    for (line, weight) in entries {
        let start_ms = (intro + span * (offset / total)).round() as i64;
        offset += weight;
        let end_ms = (intro + span * (offset / total)).round() as i64;
        if let Some(line) = line {
            cues.push(Cue {
                cue_id: cues.len() as u64,
                lines: vec![line.into()],
                start_ms,
                end_ms,
            });
        }
    }
    cues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_margins_and_the_default_duration() {
        let estimated = cues("one\ntwo", None);
        assert_eq!(estimated[0].start_ms, 11_700);
        assert_eq!(estimated[1].end_ms, 169_200);
        let long = cues("one\ntwo", Some(500_000.0));
        assert_eq!(long[0].start_ms, 14_000);
        assert_eq!(long[1].end_ms, 488_000);
        let short = cues("one", Some(3_000.0));
        assert_eq!(short[0].start_ms, 2_500);
        assert_eq!(short[0].end_ms - short[0].start_ms, 15_000);
    }

    #[test]
    fn section_labels_disappear_and_blank_lines_add_one_verse_pause() {
        let input = "\n[Intro]\nFirst\n[Verse 1]\nSecond\n\n[Chorus]\n\nThird\n[Припев]\n[Outro]\n";
        let estimated = cues(input, Some(60_000.0));
        let simple = cues("First\nSecond\n\nThird", Some(60_000.0));
        assert_eq!(
            estimated
                .iter()
                .map(|cue| cue.lines[0].as_str())
                .collect::<Vec<_>>(),
            ["First", "Second", "Third"]
        );
        assert_eq!(estimated[0].end_ms, estimated[1].start_ms);
        assert!(estimated[2].start_ms > estimated[1].end_ms);
        assert_eq!(estimated[2].start_ms, simple[2].start_ms);
        assert!(cues("[Verse]\n\n[Chorus]", None).is_empty());
    }

    #[test]
    fn distributes_time_by_line_length_without_overlaps() {
        let estimated = cues("Я\nСтрока длиннее\n\nПоследняя", Some(120_000.0));
        assert!(
            estimated[0].end_ms - estimated[0].start_ms
                < estimated[1].end_ms - estimated[1].start_ms
        );
        assert!(estimated.iter().all(|cue| cue.start_ms < cue.end_ms));
        assert!(estimated
            .windows(2)
            .all(|pair| pair[0].end_ms <= pair[1].start_ms));
    }
}
