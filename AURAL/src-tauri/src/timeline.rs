use serde::Serialize;

const MAX_SAMPLE_AGE_MS: i64 = 1000;
const SEEK_THRESHOLD_MS: f64 = 500.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum Playback {
    Playing,
    Paused,
    #[default]
    Stopped,
    Changing,
    Closed,
    Opened,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Observation {
    pub playback: Playback,
    pub rate: Option<f64>,
    pub position_ms: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub updated_unix_ms: i64,
    pub received_unix_ms: i64,
    pub received_mono_ms: u64,
}

impl Observation {
    pub fn duration(self) -> Option<i64> {
        self.end_ms
            .checked_sub(self.start_ms)
            .filter(|&value| value > 0)
    }

    pub fn missing_timeline(self) -> bool {
        self.position_ms == 0 && self.end_ms == 0
    }

    pub fn same_sample(self, other: Self) -> bool {
        self.playback == other.playback
            && self.rate.map(f64::to_bits) == other.rate.map(f64::to_bits)
            && self.timeline_values() == other.timeline_values()
    }

    fn timeline_values(self) -> (i64, i64, i64, i64) {
        (
            self.updated_unix_ms,
            self.position_ms,
            self.start_ms,
            self.end_ms,
        )
    }

    fn age_ms(self) -> i64 {
        self.received_unix_ms.saturating_sub(self.updated_unix_ms)
    }

    fn observed_position(
        self,
        compensate: bool,
        joining: bool,
        rate: f64,
        duration: f64,
    ) -> Option<f64> {
        let position = self.position_ms.checked_sub(self.start_ms)?;
        if !(0.0..=duration).contains(&(position as f64)) {
            return None;
        }
        let age = self.age_ms();
        let advance = age.max(0) as f64 * rate;
        let plausible_age = age <= MAX_SAMPLE_AGE_MS
            || (joining && duration.is_finite() && advance < duration - position as f64);
        let compensation = if compensate && self.updated_unix_ms > 0 && age >= -100 && plausible_age
        {
            advance
        } else {
            0.0
        };
        Some((position as f64 + compensation).min(duration))
    }
}

#[derive(Default)]
pub struct TimelineEngine {
    timeline_epoch: u64,
    last: Option<Observation>,
    last_raw_position_ms: Option<i64>,
    anchor: Option<f64>,
    anchored_at: u64,
    rate: f64,
    playing: bool,
    correction: f64,
    fallback: bool,
    authoritative: bool,
    last_synced_cue_end_ms: Option<i64>,
}

impl TimelineEngine {
    pub fn reset(&mut self) {
        *self = Self {
            timeline_epoch: self.timeline_epoch + 1,
            ..Self::default()
        };
    }

    pub fn epoch(&self) -> u64 {
        self.timeline_epoch
    }

    pub fn is_fallback(&self) -> bool {
        self.fallback
    }

    pub fn set_last_synced_cue_end(&mut self, end_ms: Option<i64>) {
        self.last_synced_cue_end_ms = end_ms;
    }

    pub fn end_bound(&self) -> Option<f64> {
        self.last?
            .duration()
            .map(|duration| self.effective_end(duration) as f64)
    }

    fn effective_end(&self, duration: i64) -> i64 {
        self.last_synced_cue_end_ms
            .filter(|&end| !self.authoritative && duration.saturating_add(5_000) < end)
            .map_or(duration, |end| end.saturating_add(3_000))
    }

    pub fn predict(&self, now: u64) -> Option<f64> {
        let elapsed = now.saturating_sub(self.anchored_at) as f64;
        let slew = self.correction.clamp(-0.08 * elapsed, 0.08 * elapsed);
        let movement = if self.playing {
            self.rate * elapsed + slew
        } else {
            0.0
        };
        let duration = self.end_bound().unwrap_or(f64::INFINITY);
        Some((self.anchor? + movement).clamp(0.0, duration))
    }

    pub fn manual_seek(&mut self, position_ms: f64, now: u64) {
        if self.fallback && position_ms.is_finite() {
            self.seek(
                position_ms.clamp(0.0, self.end_bound().unwrap_or(f64::INFINITY)),
                now,
            );
        }
    }

    pub fn manual_nudge(&mut self, delta_ms: f64, now: u64) {
        if let Some(position_ms) = self.predict(now) {
            self.manual_seek(position_ms + delta_ms, now);
        }
    }

    pub fn observe_bridge(&mut self, next: Observation, seeked: bool) {
        let now = next.received_mono_ms;
        if self
            .last
            .is_some_and(|last| self.authoritative && now < last.received_mono_ms)
        {
            return;
        }
        let predicted = self.predict(now);
        self.last = Some(next);
        self.last_raw_position_ms = None;
        self.authoritative = true;
        self.fallback = false;
        self.playing = next.playback == Playback::Playing;
        self.rate = next.rate.unwrap_or(1.0);
        let observed = next.position_ms as f64;
        if seeked || predicted.is_some_and(|position| (observed - position).abs() >= 50.0) {
            self.seek(observed, now);
        } else {
            self.reanchor(Some(observed), now);
        }
    }

    pub fn observe(&mut self, next: Observation) {
        let now = next.received_mono_ms;
        if self.last.is_some_and(|last| now < last.received_mono_ms) {
            return;
        }
        let predicted = self.predict(now);
        let returning = self.fallback || self.authoritative;
        self.authoritative = false;
        self.fallback = false;
        let playing = next.playback == Playback::Playing;
        let rate = if playing {
            next.rate.unwrap_or(1.0)
        } else {
            1.0
        };
        let valid_rate = (0.25..=4.0).contains(&rate);
        let previous = self.last.replace(next);
        let changed = self.playing != playing || self.rate != rate;
        if !valid_rate || !matches!(next.playback, Playback::Playing | Playback::Paused) {
            if self.anchor.is_some() {
                self.timeline_epoch += 1;
            }
            self.reanchor(None, now);
            self.playing = false;
            self.rate = rate;
            self.last_raw_position_ms = None;
            return;
        }
        if next.missing_timeline() {
            self.reanchor(Some(predicted.unwrap_or(0.0)), now);
            self.playing = playing;
            self.rate = rate;
            self.fallback = true;
            self.last_raw_position_ms = None;
            return;
        }

        let raw_changed = self.last_raw_position_ms.replace(next.position_ms)
            != Some(next.position_ms)
            || previous.is_some_and(|last| last.start_ms != next.start_ms);
        let fresh_time = next.updated_unix_ms > 0
            && previous.is_none_or(|last| next.updated_unix_ms > last.updated_unix_ms)
            && (-100..=MAX_SAMPLE_AGE_MS).contains(&next.age_ms());
        let joining = previous.is_none() || returning;
        let advancing = playing && (joining || self.playing);
        if changed {
            self.reanchor(predicted, now);
            self.playing = playing;
            self.rate = rate;
        }
        if !returning && self.anchor.is_some() && !raw_changed && !(advancing && fresh_time) {
            return;
        }
        let duration = self.end_bound().unwrap_or(f64::INFINITY);
        if !returning
            && advancing
            && next.duration().is_some_and(|raw_end| {
                duration > raw_end as f64
                    && next.position_ms.saturating_sub(next.start_ms) == raw_end
                    && predicted.is_some_and(|position| position >= raw_end as f64)
            })
        {
            return;
        }
        let observed = next.observed_position(
            advancing && (fresh_time || joining),
            joining,
            rate,
            duration,
        );
        let Some(observed) = observed else {
            if self.anchor.is_some() {
                self.timeline_epoch += 1;
            }
            self.reanchor(None, now);
            return;
        };
        let Some(predicted) = predicted else {
            self.reanchor(Some(observed), now);
            return;
        };
        let error = observed - predicted;
        let magnitude = error.abs();
        if returning || magnitude >= SEEK_THRESHOLD_MS || (!playing && magnitude > 60.0) {
            self.seek(observed, now);
        } else if !playing {
            self.reanchor(Some(observed), now);
        } else {
            self.reanchor(Some(predicted), now);
            if magnitude > 60.0 {
                self.correction = error;
            }
        }
    }

    fn seek(&mut self, position: f64, now: u64) {
        self.timeline_epoch += 1;
        self.reanchor(Some(position), now);
    }

    fn reanchor(&mut self, position: Option<f64>, now: u64) {
        self.anchor = position;
        self.anchored_at = now;
        self.correction = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(time: u64, position: i64) -> Observation {
        Observation {
            playback: Playback::Playing,
            rate: None,
            position_ms: position + 100,
            start_ms: 100,
            end_ms: 60_100,
            updated_unix_ms: 10_000 + time as i64,
            received_unix_ms: 10_000 + time as i64,
            received_mono_ms: time,
        }
    }

    #[test]
    fn poll_deduplicates_receipt_times_but_keeps_all_timeline_changes() {
        let original = at(0, 10_000);
        let polled = Observation {
            received_mono_ms: 350,
            received_unix_ms: 10_350,
            ..original
        };
        assert!(original.same_sample(polled));
        for updated in [
            Observation {
                position_ms: polled.position_ms + 1,
                ..polled
            },
            Observation {
                updated_unix_ms: polled.updated_unix_ms + 1,
                ..polled
            },
            Observation {
                end_ms: polled.end_ms + 1,
                ..polled
            },
        ] {
            assert!(!original.same_sample(updated));
        }
    }

    #[test]
    fn deadband_and_bounded_slew_in_both_directions() {
        for correction in [-200, 200] {
            let mut clock = TimelineEngine::default();
            clock.observe(at(0, 5_000));
            clock.observe(at(500, 5_560));
            assert_eq!(clock.predict(1_000), Some(6_000.0));
            clock.observe(at(1_000, 6_000 + correction));
            assert_eq!(
                clock.predict(1_500),
                Some(6_500.0 + 40.0 * correction.signum() as f64)
            );
            assert_eq!(clock.predict(4_000), Some(9_000.0 + correction as f64));
            assert_eq!(clock.epoch(), 0);
        }
    }

    #[test]
    fn fresh_forward_and_backward_seeks_reanchor_on_first_sample() {
        for offset in [-15_000, 15_000] {
            let mut clock = TimelineEngine::default();
            clock.observe(at(0, 25_000));
            clock.observe(Observation {
                received_unix_ms: 10_400,
                received_mono_ms: 400,
                ..at(350, 25_350 + offset)
            });
            assert_eq!(clock.predict(400), Some((25_400 + offset) as f64));
            assert_eq!(clock.epoch(), 1);
        }
    }

    #[test]
    fn forward_and_backward_seeks_with_unmodified_or_missing_timestamp() {
        for updated_unix_ms in [0, 10_000] {
            for offset in [-15_000, 15_000] {
                let mut clock = TimelineEngine::default();
                clock.observe(Observation {
                    updated_unix_ms,
                    ..at(0, 25_000)
                });
                let seek = Observation {
                    updated_unix_ms,
                    ..at(350, 25_350 + offset)
                };
                clock.observe(seek);
                assert_eq!(clock.predict(350), Some((25_350 + offset) as f64));
                clock.observe(Observation {
                    received_mono_ms: 700,
                    received_unix_ms: 10_700,
                    ..seek
                });
                assert_eq!(clock.predict(700), Some((25_700 + offset) as f64));
                assert_eq!(clock.epoch(), 1);
            }
        }
    }

    #[test]
    fn hard_seek_threshold_includes_exactly_500_ms() {
        for offset in [-500, 500] {
            let mut clock = TimelineEngine::default();
            clock.observe(at(0, 10_000));
            clock.observe(at(100, 10_100 + offset));
            assert_eq!(clock.predict(100), Some((10_100 + offset) as f64));
            assert_eq!(clock.epoch(), 1);
        }
    }

    #[test]
    fn pause_seek_resume_duplicate_and_rate_change() {
        let mut clock = TimelineEngine::default();
        let start = at(0, 3_000);
        clock.observe(start);
        let mut pause = Observation {
            playback: Playback::Paused,
            rate: Some(0.0),
            received_mono_ms: 500,
            ..start
        };
        clock.observe(pause);
        assert_eq!(clock.predict(2_000), Some(3_500.0));
        pause = Observation {
            playback: Playback::Paused,
            rate: Some(0.0),
            updated_unix_ms: start.updated_unix_ms,
            ..at(2_000, 12_000)
        };
        clock.observe(pause);
        assert_eq!(clock.epoch(), 1);
        assert_eq!(clock.predict(2_000), Some(12_000.0));
        assert_eq!(clock.predict(5_000), Some(12_000.0));
        pause.position_ms += 25;
        pause.received_mono_ms = 5_000;
        clock.observe(pause);
        assert_eq!(clock.predict(5_000), Some(12_025.0));
        clock.observe(Observation {
            playback: Playback::Playing,
            rate: Some(1.25),
            received_mono_ms: 5_000,
            ..pause
        });
        assert_eq!(clock.predict(5_400), Some(12_525.0));
    }

    #[test]
    fn old_timestamp_uses_raw_position_and_fresh_age_is_applied() {
        let mut clock = TimelineEngine::default();
        clock.observe(at(0, 1_000));
        let next = Observation {
            received_unix_ms: 10_400,
            received_mono_ms: 400,
            ..at(200, 1_200)
        };
        clock.observe(next);
        assert_eq!(clock.predict(400), Some(1_400.0));
        clock.observe(Observation {
            received_unix_ms: 10_600,
            received_mono_ms: 600,
            ..at(100, 40_000)
        });
        assert_eq!(clock.predict(650), Some(40_050.0));
        assert_eq!(clock.epoch(), 1);
        clock.observe(Observation {
            rate: Some(f64::NAN),
            ..at(800, 1_800)
        });
        assert_eq!(clock.predict(900), None);
    }

    #[test]
    fn rates_eof_and_generation_reset() {
        for rate in [0.5, 1.0, 1.25, 2.0] {
            let mut clock = TimelineEngine::default();
            clock.observe(Observation {
                rate: Some(rate),
                ..at(0, 58_000)
            });
            assert_eq!(clock.predict(400), Some(58_000.0 + rate * 400.0));
            assert_eq!(clock.predict(10_000), Some(60_000.0));
            clock.reset();
            assert_eq!(clock.predict(10_000), None);
            assert_eq!(clock.epoch(), 1);
        }
    }

    #[test]
    fn missing_timeline_keeps_mid_song_position_until_a_real_sample_returns() {
        let mut clock = TimelineEngine::default();
        clock.observe(Observation {
            end_ms: 0,
            ..at(0, 600)
        });
        assert_eq!(clock.predict(500), Some(1100.0));
        clock.observe(Observation {
            end_ms: 0,
            position_ms: 0,
            start_ms: 0,
            updated_unix_ms: 0,
            ..at(700, 0)
        });
        assert!(clock.is_fallback());
        assert_eq!(clock.predict(900), Some(1500.0));
        assert_eq!(clock.epoch(), 0);
        clock.observe(at(1000, 2500));
        assert!(!clock.is_fallback());
        assert_eq!(clock.epoch(), 1);
        assert_eq!(clock.predict(1200), Some(2700.0));
    }

    #[test]
    fn fallback_starts_at_zero_and_supports_pause_resume_and_manual_position() {
        let mut clock = TimelineEngine::default();
        let mut sample = Observation {
            end_ms: 0,
            position_ms: 0,
            start_ms: 0,
            ..at(0, 0)
        };
        clock.observe(sample);
        assert!(clock.is_fallback());
        assert_eq!(clock.predict(850), Some(850.0));
        sample.playback = Playback::Paused;
        sample.received_mono_ms = 1000;
        clock.observe(sample);
        assert_eq!(clock.predict(4000), Some(1000.0));
        clock.manual_nudge(5000.0, 4000);
        assert_eq!(clock.predict(4300), Some(6000.0));
        clock.manual_nudge(-8000.0, 4300);
        assert_eq!(clock.predict(4500), Some(0.0));
        clock.manual_seek(15_000.0, 4500);
        assert_eq!(clock.epoch(), 3);
        sample.playback = Playback::Playing;
        sample.rate = Some(1.25);
        sample.received_mono_ms = 5000;
        clock.observe(sample);
        assert_eq!(clock.predict(6000), Some(16_250.0));
        clock.observe(Observation {
            playback: Playback::Stopped,
            received_mono_ms: 7000,
            ..sample
        });
        assert!(!clock.is_fallback());
        assert_eq!(clock.predict(7000), None);
    }

    #[test]
    fn short_smtc_buffer_keeps_the_last_synced_line_reachable() {
        let mut clock = TimelineEngine::default();
        clock.observe(Observation {
            end_ms: 15_100,
            ..at(0, 0)
        });
        assert_eq!(clock.predict(125_000), Some(15_000.0));
        clock.set_last_synced_cue_end(Some(180_000));
        assert_eq!(clock.end_bound(), Some(183_000.0));
        assert_eq!(clock.predict(179_000), Some(179_000.0));
        clock.observe(Observation {
            end_ms: 15_100,
            ..at(179_000, 15_000)
        });
        assert_eq!(clock.predict(179_500), Some(179_500.0));
        assert_eq!(clock.predict(200_000), Some(183_000.0));
        clock.observe(Observation {
            end_ms: 15_100,
            ..at(200_000, 170_000)
        });
        assert_eq!(clock.predict(200_000), Some(170_000.0));
        clock.observe_bridge(
            Observation {
                end_ms: 15_100,
                ..at(200_001, 10_000)
            },
            false,
        );
        assert_eq!(clock.end_bound(), Some(15_000.0));
    }

    #[test]
    fn bridge_reanchors_immediately_for_small_drift_and_explicit_seeks() {
        let mut clock = TimelineEngine::default();
        clock.observe_bridge(at(0, 8_000), false);
        clock.observe_bridge(at(400, 8_340), true);
        assert_eq!(clock.predict(450), Some(8_490.0));
        clock.observe_bridge(at(800, 8_735), false);
        assert_eq!(clock.predict(850), Some(8_885.0));
        assert_eq!(clock.epoch(), 1);
        clock.observe_bridge(at(900, 45_000), true);
        assert_eq!(clock.predict(950), Some(45_150.0));
        assert_eq!(clock.epoch(), 2);
    }

    #[test]
    fn first_sample_accounts_for_old_valid_anchor_when_joining_playback() {
        let mut clock = TimelineEngine::default();
        clock.observe(Observation {
            received_unix_ms: 22_000,
            ..at(0, 1500)
        });
        assert_eq!(clock.predict(100), Some(13_600.0));
    }

    #[test]
    fn playing_reuses_valid_position_after_changing_status() {
        let mut clock = TimelineEngine::default();
        let position = at(0, 4000);
        clock.observe(Observation {
            playback: Playback::Changing,
            ..position
        });
        clock.observe(Observation {
            received_mono_ms: 100,
            ..position
        });
        assert_eq!(clock.predict(300), Some(4200.0));
    }
}
