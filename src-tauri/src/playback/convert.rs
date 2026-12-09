use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Indexing, Resampler};

const CHUNK_FRAMES: usize = 1024;

/// Converts decoded samples to the output's sample rate and channel count.
pub struct Converter {
    resampler: Option<Fft<f32>>,
    source_channels: usize,
    output_channels: usize,
    input: Vec<f32>,
    resampled: Vec<f32>,
    /// The resampler's leading frames are its filter delay, not audio.
    delay_left: usize,
    frames_in: u64,
    frames_out: u64,
}

impl Converter {
    pub fn new(
        source_rate: u32,
        source_channels: usize,
        output_rate: u32,
        output_channels: usize,
    ) -> Result<Self, String> {
        let resampler = (source_rate != output_rate)
            .then(|| {
                Fft::new(
                    source_rate as usize,
                    output_rate as usize,
                    CHUNK_FRAMES,
                    source_channels,
                    FixedSync::Input,
                )
            })
            .transpose()
            .map_err(|error| error.to_string())?;
        let mut converter = Self {
            resampled: vec![
                0.0;
                resampler
                    .as_ref()
                    .map_or(0, |resampler| resampler.output_frames_max()
                        * source_channels)
            ],
            resampler,
            source_channels,
            output_channels,
            input: Vec::new(),
            delay_left: 0,
            frames_in: 0,
            frames_out: 0,
        };
        converter.reset();
        Ok(converter)
    }

    /// Forgets buffered audio, for a seek.
    pub fn reset(&mut self) {
        self.input.clear();
        self.frames_in = 0;
        self.frames_out = 0;
        self.delay_left = self.resampler.as_mut().map_or(0, |resampler| {
            resampler.reset();
            resampler.output_delay()
        });
    }

    pub fn push(&mut self, samples: &[f32], out: &mut Vec<f32>) -> Result<(), String> {
        let Some(resampler) = &self.resampler else {
            map_channels(samples, self.source_channels, self.output_channels, out);
            return Ok(());
        };
        let needed = resampler.input_frames_next();
        self.input.extend_from_slice(samples);
        self.frames_in += (samples.len() / self.source_channels) as u64;
        while self.input.len() >= needed * self.source_channels {
            self.process(needed, None, out)?;
        }
        Ok(())
    }

    /// Flushes the resampler at the end of the file.
    pub fn finish(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        let Some(resampler) = &self.resampler else {
            return Ok(());
        };
        let total = (self.frames_in as f64 * resampler.resample_ratio()).round() as u64;
        let available = self.input.len() / self.source_channels;
        self.process(available, Some(total), out)?;
        while self.frames_out < total {
            self.process(0, Some(total), out)?;
        }
        Ok(())
    }

    fn process(
        &mut self,
        available: usize,
        total: Option<u64>,
        out: &mut Vec<f32>,
    ) -> Result<(), String> {
        let channels = self.source_channels;
        let resampler = self.resampler.as_mut().unwrap();
        let needed = resampler.input_frames_next();
        if self.input.len() < needed * channels {
            self.input.resize(needed * channels, 0.0);
        }
        let input = InterleavedSlice::new(&self.input[..needed * channels], channels, needed)
            .map_err(|error| error.to_string())?;
        let capacity = self.resampled.len() / channels;
        let mut output = InterleavedSlice::new_mut(&mut self.resampled, channels, capacity)
            .map_err(|error| error.to_string())?;
        let mut indexing = Indexing::new();
        if available < needed {
            indexing = indexing.partial_len(available);
        }
        let (_, written) = resampler
            .process_into_buffer(&input, &mut output, Some(&indexing))
            .map_err(|error| error.to_string())?;
        self.input.drain(..needed * channels);

        let skip = self.delay_left.min(written);
        self.delay_left -= skip;
        let mut frames = written - skip;
        if let Some(total) = total {
            frames = frames.min(total.saturating_sub(self.frames_out) as usize);
        }
        self.frames_out += frames as u64;
        map_channels(
            &self.resampled[skip * channels..(skip + frames) * channels],
            channels,
            self.output_channels,
            out,
        );
        Ok(())
    }
}

/// Mono goes to the first two outputs. Otherwise channels map in order, and extra
/// outputs stay silent.
fn map_channels(samples: &[f32], from: usize, to: usize, out: &mut Vec<f32>) {
    if from == to {
        out.extend_from_slice(samples);
        return;
    }
    let spread = if from == 1 { to.min(2) } else { 0 };
    for frame in samples.chunks_exact(from) {
        for channel in 0..to {
            out.push(if channel < spread {
                frame[0]
            } else {
                frame.get(channel).copied().unwrap_or(0.0)
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(source_rate: u32, output_rate: u32, input: &[f32]) -> Vec<f32> {
        let mut converter = Converter::new(source_rate, 1, output_rate, 1).unwrap();
        let mut out = Vec::new();
        // Uneven pieces, as packets arrive.
        for piece in input.chunks(1_151) {
            converter.push(piece, &mut out).unwrap();
        }
        converter.finish(&mut out).unwrap();
        out
    }

    fn impulse(rate: u32, seconds: f64) -> Vec<f32> {
        let mut samples = vec![0.0; rate as usize];
        samples[(rate as f64 * seconds) as usize] = 1.0;
        samples
    }

    fn loudest_frame(samples: &[f32]) -> usize {
        (0..samples.len())
            .max_by(|&a, &b| samples[a].abs().total_cmp(&samples[b].abs()))
            .unwrap()
    }

    #[test]
    fn keeps_duration_and_timing_across_rates() {
        for (source_rate, output_rate) in [(44_100, 48_000), (96_000, 48_000), (48_000, 44_100)] {
            let out = convert(source_rate, output_rate, &impulse(source_rate, 0.5));
            assert_eq!(
                out.len(),
                output_rate as usize,
                "{source_rate} → {output_rate}"
            );
            let expected = output_rate as usize / 2;
            assert!(
                loudest_frame(&out).abs_diff(expected) <= 1,
                "{source_rate} → {output_rate}: {}",
                loudest_frame(&out)
            );
        }
    }

    #[test]
    fn passes_matching_rates_through() {
        let input = impulse(48_000, 0.25);
        assert_eq!(convert(48_000, 48_000, &input), input);
    }

    #[test]
    fn restarts_cleanly_after_a_reset() {
        let mut converter = Converter::new(44_100, 1, 48_000, 1).unwrap();
        let mut out = Vec::new();
        converter.push(&vec![1.0; 5_000], &mut out).unwrap();
        converter.reset();
        out.clear();
        converter.push(&impulse(44_100, 0.5), &mut out).unwrap();
        converter.finish(&mut out).unwrap();
        assert_eq!(out.len(), 48_000);
        assert!(loudest_frame(&out).abs_diff(24_000) <= 1);
    }

    #[test]
    fn maps_channels() {
        let mut out = Vec::new();
        map_channels(&[0.1, 0.2], 1, 2, &mut out);
        assert_eq!(out, [0.1, 0.1, 0.2, 0.2]);

        out.clear();
        map_channels(&[0.1, 0.2], 1, 4, &mut out);
        assert_eq!(out, [0.1, 0.1, 0.0, 0.0, 0.2, 0.2, 0.0, 0.0]);

        out.clear();
        map_channels(&[0.1, 0.2, 0.3, 0.4], 4, 2, &mut out);
        assert_eq!(out, [0.1, 0.2]);

        out.clear();
        map_channels(&[0.1, 0.2], 2, 1, &mut out);
        assert_eq!(out, [0.1]);
    }
}
