use serde::Deserialize;

use super::convert::Converter;
use super::source::Source;

/// A span of the recording that playback keeps to, such as a trim preview.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub start: f64,
    pub end: f64,
    /// Fades in at the start and out at the end, shortened to half the range.
    pub fade_seconds: f64,
}

/// The loaded recording, decoded into output samples within its range.
pub struct Track {
    source: Source,
    converter: Converter,
    /// Converted samples, of which the first `written` have gone to the output.
    pub pending: Vec<f32>,
    pub written: usize,
    pub decoded_all: bool,
    pub ended: bool,
    range: Option<Range>,
    looping: bool,
    scratch: Vec<f32>,
    next_frame: u64,
    /// Frames decoded since the last jump back, so an empty range cannot loop forever.
    run_frames: u64,
    /// The length learned at the end of the file, which beats the container's estimate.
    length: Option<u64>,
}

impl Track {
    pub fn new(source: Source, converter: Converter, looping: bool) -> Self {
        Self {
            source,
            converter,
            pending: Vec::new(),
            written: 0,
            decoded_all: false,
            ended: false,
            range: None,
            looping,
            scratch: Vec::new(),
            next_frame: 0,
            run_frames: 0,
            length: None,
        }
    }

    pub fn set_range(&mut self, range: Option<Range>) {
        self.range = range;
    }

    pub fn set_looping(&mut self, looping: bool) {
        self.looping = looping;
    }

    pub fn is_looping(&self) -> bool {
        self.looping
    }

    /// Converts for a different output from the next seek on.
    pub fn convert_for(&mut self, sample_rate: u32, channels: usize) -> Result<(), String> {
        self.converter = Converter::new(
            self.source.sample_rate,
            self.source.channels,
            sample_rate,
            channels,
        )?;
        Ok(())
    }

    /// Decodes until at least `samples` are pending, so that playback can start
    /// from memory. Decoding later carries on from where this stops.
    pub fn decode_ahead(&mut self, samples: usize) -> Result<(), String> {
        let mut ahead = Vec::with_capacity(samples);
        while ahead.len() < samples && !self.decoded_all {
            self.decode()?;
            ahead.extend_from_slice(&self.pending);
        }
        self.pending = ahead;
        self.written = 0;
        Ok(())
    }

    fn frame_at(&self, seconds: f64) -> u64 {
        (seconds.max(0.0) * f64::from(self.source.sample_rate)).round() as u64
    }

    fn seconds_at(&self, frame: u64) -> f64 {
        frame as f64 / f64::from(self.source.sample_rate)
    }

    /// The first frame and, for a range, the frame after the last.
    fn bounds(&self) -> (u64, Option<u64>) {
        match self.range {
            Some(range) => (
                self.frame_at(range.start),
                Some(self.frame_at(range.end).max(self.frame_at(range.start))),
            ),
            None => (0, None),
        }
    }

    pub fn start_seconds(&self) -> f64 {
        self.seconds_at(self.bounds().0)
    }

    /// The span playback wraps around while looping, or a range's span otherwise.
    pub fn span(&self) -> Option<(f64, f64)> {
        let (start, end) = self.bounds();
        let end = end.or(if self.looping {
            self.length.or(self.source.frame_count)
        } else {
            None
        })?;
        Some((self.seconds_at(start), self.seconds_at(end)))
    }

    /// The recording's length in seconds, once known.
    pub fn duration(&self) -> Option<f64> {
        self.length
            .or(self.source.frame_count)
            .map(|frames| self.seconds_at(frames))
    }

    /// Maps time along a feed, which runs on through each loop, to the recording.
    pub fn recording_time(&self, seconds: f64) -> f64 {
        match self.span() {
            Some((start, end)) if self.looping && end > start && seconds >= end => {
                start + (seconds - end) % (end - start)
            }
            _ => seconds,
        }
    }

    /// Starts decoding at `seconds`, kept within the range, and returns the
    /// time decoding starts from.
    pub fn seek(&mut self, seconds: f64) -> Result<f64, String> {
        self.converter.reset();
        self.pending.clear();
        self.written = 0;
        self.ended = false;
        self.run_frames = 0;
        let (start, end) = self.bounds();
        let mut frame = self.frame_at(seconds).max(start);
        if self.looping && end.is_some_and(|end| frame >= end) {
            frame = start;
        }
        let mut in_range = end.is_none_or(|end| frame < end) && self.source.seek(frame)?;
        if !in_range && self.looping && frame != start {
            frame = start;
            in_range = self.source.seek(frame)?;
        }
        self.decoded_all = !in_range;
        self.next_frame = frame;
        Ok(self.seconds_at(frame))
    }

    /// Decodes one packet into `pending`, which must have been written out.
    pub fn decode(&mut self) -> Result<(), String> {
        self.pending.clear();
        self.written = 0;
        let channels = self.source.channels;
        let (start, end) = self.bounds();
        let fade_frames = self.range.map_or(0.0, |range| {
            let span = end.unwrap_or(start).saturating_sub(start) as f64;
            (range.fade_seconds * f64::from(self.source.sample_rate)).min(span / 2.0)
        });
        let reached_end = match self.source.next()? {
            Some((frame, samples)) => {
                let count = (samples.len() / channels) as u64;
                let keep = end.map_or(count, |end| end.saturating_sub(frame).min(count));
                self.scratch.clear();
                self.scratch
                    .extend_from_slice(&samples[..keep as usize * channels]);
                if let (Some(end), true) = (end, fade_frames >= 1.0) {
                    apply_fades(&mut self.scratch, channels, frame, start, end, fade_frames);
                }
                self.next_frame = frame + count;
                self.run_frames += keep;
                self.converter.push(&self.scratch, &mut self.pending)?;
                end.is_some_and(|end| frame + count >= end)
            }
            None => {
                if end.is_none() {
                    self.length = Some(self.next_frame);
                }
                true
            }
        };
        if !reached_end {
            return Ok(());
        }
        if self.looping && self.run_frames > 0 {
            // The converter runs on across the jump, so the loop is gapless.
            self.run_frames = 0;
            if self.source.seek(start)? {
                return Ok(());
            }
        }
        self.decoded_all = true;
        self.converter.finish(&mut self.pending)
    }
}

/// Linear fades, as the trim preview's ffmpeg `afade` used.
fn apply_fades(samples: &mut [f32], channels: usize, first: u64, start: u64, end: u64, fade: f64) {
    for (index, frame) in samples.chunks_exact_mut(channels).enumerate() {
        let position = first + index as u64;
        let fade_in = (position - start) as f64 / fade;
        let fade_out = end.saturating_sub(position + 1) as f64 / fade;
        let gain = fade_in.min(fade_out).min(1.0) as f32;
        if gain < 1.0 {
            for sample in frame {
                *sample *= gain;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback::source::tests::{counting_wav, frame_of};

    const RATE: f64 = 48_000.0;

    fn track(frames: u32, looping: bool) -> Track {
        let source = Source::open("count.wav", counting_wav(frames)).unwrap();
        let converter = Converter::new(48_000, 1, 48_000, 1).unwrap();
        Track::new(source, converter, looping)
    }

    fn range(start: u32, end: u32, fade_frames: u32) -> Option<Range> {
        Some(Range {
            start: f64::from(start) / RATE,
            end: f64::from(end) / RATE,
            fade_seconds: f64::from(fade_frames) / RATE,
        })
    }

    /// Decodes until the end or until `limit` samples.
    fn decode(track: &mut Track, limit: usize) -> Vec<f32> {
        let mut samples = Vec::new();
        while !track.decoded_all && samples.len() < limit {
            track.decode().unwrap();
            samples.extend_from_slice(&track.pending);
        }
        if track.decoded_all {
            track.decode().ok();
        }
        samples.truncate(limit);
        samples
    }

    fn frames(samples: &[f32]) -> Vec<u32> {
        samples.iter().map(|&sample| frame_of(sample)).collect()
    }

    #[test]
    fn continues_seamlessly_after_decoding_ahead() {
        let mut track = track(30_000, false);
        track.seek(0.0).unwrap();
        track.decode_ahead(12_000).unwrap();
        assert!(track.pending.len() >= 12_000);
        let mut played = std::mem::take(&mut track.pending);
        track.written = 0;
        played.extend(decode(&mut track, usize::MAX));
        assert_eq!(frames(&played), (0..30_000).collect::<Vec<_>>());
    }

    #[test]
    fn stops_on_the_out_point() {
        let mut track = track(30_000, false);
        track.set_range(range(4_800, 9_600, 0));
        assert_eq!(track.seek(0.0).unwrap(), 0.1);
        let played = frames(&decode(&mut track, usize::MAX));
        assert_eq!(played, (4_800..9_600).collect::<Vec<_>>());
        assert!(track.decoded_all);
    }

    #[test]
    fn loops_a_range_without_a_gap() {
        let mut track = track(30_000, true);
        track.set_range(range(4_800, 9_600, 0));
        track.seek(0.15).unwrap();
        let played = frames(&decode(&mut track, 12_000));
        let expected: Vec<u32> = (7_200..9_600)
            .chain((4_800..9_600).cycle())
            .take(12_000)
            .collect();
        assert_eq!(played, expected);
    }

    #[test]
    fn loops_the_whole_recording_and_learns_its_length() {
        let mut track = track(10_000, true);
        track.seek(0.0).unwrap();
        let played = frames(&decode(&mut track, 25_000));
        let expected: Vec<u32> = (0..10_000).cycle().take(25_000).collect();
        assert_eq!(played, expected);
        assert_eq!(track.span(), Some((0.0, 10_000.0 / RATE)));
        assert_eq!(track.duration(), Some(10_000.0 / RATE));
        assert!((track.recording_time(25_000.0 / RATE) - 5_000.0 / RATE).abs() < 1e-9);
    }

    #[test]
    fn fades_the_edges_of_a_range() {
        let mut track = track(30_000, false);
        track.set_range(range(4_800, 9_600, 480));
        track.seek(0.0).unwrap();
        let played = decode(&mut track, usize::MAX);
        let gain = |index: usize| played[index] / ((4_800 + index) as f32 / 32_768.0);
        assert_eq!(played[0], 0.0);
        assert!((gain(240) - 0.5).abs() < 1e-3);
        assert!((gain(480) - 1.0).abs() < 1e-6);
        assert!((gain(4_799 - 240) - 0.5).abs() < 1e-3);
        assert_eq!(played[4_799], 0.0);
    }

    #[test]
    fn shortens_fades_for_a_short_range() {
        let mut track = track(30_000, false);
        track.set_range(range(4_800, 5_000, 480));
        track.seek(0.0).unwrap();
        let played = decode(&mut track, usize::MAX);
        assert_eq!(played.len(), 200);
        let peak = played
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0;
        assert!(peak.abs_diff(100) <= 1, "{peak}");
    }

    #[test]
    fn keeps_seeks_within_the_range() {
        let mut track = track(30_000, false);
        track.set_range(range(4_800, 9_600, 0));
        assert_eq!(track.seek(0.5).unwrap(), 0.5);
        assert!(track.decoded_all);
        track.set_looping(true);
        assert_eq!(track.seek(0.5).unwrap(), 0.1);
        assert!(!track.decoded_all);
    }

    #[test]
    fn carries_on_from_a_seek_after_converting_for_another_output() {
        let mut track = track(30_000, false);
        track.seek(0.0).unwrap();
        decode(&mut track, 4_800);
        track.convert_for(48_000, 2).unwrap();
        track.seek(0.25).unwrap();
        let played = decode(&mut track, usize::MAX);
        assert_eq!(played.len(), (30_000 - 12_000) * 2);
        let left: Vec<f32> = played.iter().step_by(2).copied().collect();
        assert_eq!(frames(&left), (12_000..30_000).collect::<Vec<_>>());
    }

    #[test]
    fn maps_feed_time_back_into_the_loop() {
        let mut track = track(30_000, true);
        track.set_range(range(4_800, 9_600, 0));
        assert_eq!(track.recording_time(0.15), 0.15);
        assert!((track.recording_time(0.25) - 0.15).abs() < 1e-9);
        track.set_looping(false);
        assert_eq!(track.recording_time(0.25), 0.25);
    }
}
