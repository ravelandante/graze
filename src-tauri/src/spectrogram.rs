use std::sync::Arc;

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};

use crate::decode;

pub const BANDS: usize = 256;
const WINDOW: usize = 1024;
// Matches the WaveSurfer spectrogram plugin's defaults so the view looks the same.
const GAIN_DB: f32 = 20.0;
const RANGE_DB: f32 = 80.0;
const MAX_COLUMNS: usize = 16_384;

/// Returns `columns × BANDS` bytes, column by column with the lowest band first.
/// An empty body means the file changed during computation.
#[tauri::command]
pub async fn compute_spectrogram(
    file_path: String,
    version: String,
    columns: usize,
) -> Result<tauri::ipc::Response, String> {
    let columns = columns.clamp(1, MAX_COLUMNS);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        decode::versioned(&file_path, &version, |path, file| {
            compute_spectrogram_sync(path, file, columns)
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
}

fn compute_spectrogram_sync(
    file_path: &str,
    file: std::fs::File,
    columns: usize,
) -> Result<Vec<u8>, String> {
    let mut spectrogram = None;
    decode::for_each_packet(file_path, file, |info, samples| {
        let spectrogram = spectrogram
            .get_or_insert_with(|| Columns::new(info.sample_rate, info.frame_count, columns));
        let scale = 1.0 / info.channels as f32;
        for frame in samples.chunks_exact(info.channels) {
            spectrogram.push(frame.iter().sum::<f32>() * scale);
        }
    })?;
    Ok(spectrogram.unwrap().finish())
}

/// Captures one analysed window every `spacing` frames. Duration can be unknown or
/// underestimated, so when the captures outgrow the budget every other one is
/// dropped and the spacing doubles, keeping them evenly spread over the stream.
struct Columns {
    columns: usize,
    analyser: Analyser,
    ring: Vec<f32>,
    pushed: u64,
    frames: u64,
    spacing: u64,
    captured: Vec<[u8; BANDS]>,
}

impl Columns {
    fn new(sample_rate: u32, frame_count: Option<u64>, columns: usize) -> Self {
        Self {
            columns,
            analyser: Analyser::new(sample_rate),
            ring: vec![0.0; WINDOW],
            pushed: 0,
            frames: 0,
            spacing: frame_count.unwrap_or(0).div_ceil(columns as u64).max(1),
            captured: Vec::with_capacity(2 * columns + 1),
        }
    }

    fn push(&mut self, sample: f32) {
        self.frames += 1;
        self.advance(sample);
    }

    fn advance(&mut self, sample: f32) {
        self.ring[(self.pushed % WINDOW as u64) as usize] = sample;
        self.pushed += 1;
        // The window centred on `centre` is complete once half a window follows it.
        let Some(centre) = self.pushed.checked_sub(WINDOW as u64 / 2) else {
            return;
        };
        if centre >= self.frames || !centre.is_multiple_of(self.spacing) {
            return;
        }
        let start = (self.pushed % WINDOW as u64) as usize;
        let bands = self.analyser.analyse(&self.ring, start);
        self.captured.push(bands);
        if self.captured.len() > 2 * self.columns {
            let kept: Vec<_> = self.captured.iter().step_by(2).copied().collect();
            self.captured = kept;
            self.spacing *= 2;
        }
    }

    fn finish(mut self) -> Vec<u8> {
        // Silence after the end completes the windows centred on the final frames.
        for _ in 0..WINDOW / 2 {
            self.advance(0.0);
        }
        let mut bytes = Vec::with_capacity(self.columns * BANDS);
        for column in 0..self.columns {
            let centre = (column as f64 + 0.5) * self.frames as f64 / self.columns as f64;
            let index = (centre / self.spacing as f64).round() as usize;
            match self
                .captured
                .get(index.min(self.captured.len().saturating_sub(1)))
            {
                Some(bands) => bytes.extend_from_slice(bands),
                None => bytes.extend_from_slice(&[0; BANDS]),
            }
        }
        bytes
    }
}

struct Band {
    // The bin below the centre frequency and the weight of the bin above it.
    centre: usize,
    fraction: f32,
    // Bins inside the band, so narrow tones in wide high bands are not skipped.
    first: usize,
    last: usize,
}

struct Analyser {
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    buffer: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
    magnitudes: Vec<f32>,
    bands: Vec<Band>,
}

impl Analyser {
    fn new(sample_rate: u32) -> Self {
        let fft = FftPlanner::new().plan_fft_forward(WINDOW);
        let scratch = vec![Complex::default(); fft.get_inplace_scratch_len()];
        let window = (0..WINDOW)
            .map(|i| {
                0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / (WINDOW - 1) as f32).cos())
            })
            .collect();
        let bins = WINDOW / 2;
        let bin_hz = sample_rate as f32 / WINDOW as f32;
        let top_mel = hz_to_mel(sample_rate as f32 / 2.0);
        let bin_at = |band: f32| mel_to_hz(top_mel * band / BANDS as f32) / bin_hz;
        let bands = (0..BANDS)
            .map(|band| {
                let centre = bin_at(band as f32);
                let low = bin_at(band as f32 - 0.5).max(0.0);
                let high = bin_at(band as f32 + 0.5);
                Band {
                    centre: (centre.floor() as usize).min(bins - 2),
                    fraction: centre.fract(),
                    first: low.ceil() as usize,
                    last: (high.floor() as usize).min(bins - 1),
                }
            })
            .collect();
        Self {
            fft,
            window,
            buffer: vec![Complex::default(); WINDOW],
            scratch,
            magnitudes: vec![0.0; bins],
            bands,
        }
    }

    /// Analyses the ring buffer's samples, oldest first from `start`.
    fn analyse(&mut self, ring: &[f32], start: usize) -> [u8; BANDS] {
        for (i, value) in self.buffer.iter_mut().enumerate() {
            *value = Complex::new(ring[(start + i) % WINDOW] * self.window[i], 0.0);
        }
        self.fft
            .process_with_scratch(&mut self.buffer, &mut self.scratch);
        let scale = 2.0 / WINDOW as f32;
        for (magnitude, value) in self.magnitudes.iter_mut().zip(&self.buffer) {
            *magnitude = value.norm() * scale;
        }

        let mut levels = [0; BANDS];
        for (level, band) in levels.iter_mut().zip(&self.bands) {
            let below = self.magnitudes[band.centre];
            let above = self.magnitudes[band.centre + 1];
            let mut magnitude = below + (above - below) * band.fraction;
            if band.first <= band.last {
                for &bin in &self.magnitudes[band.first..=band.last] {
                    magnitude = magnitude.max(bin);
                }
            }
            *level = to_level(magnitude);
        }
        levels
    }
}

fn to_level(magnitude: f32) -> u8 {
    let db = 20.0 * magnitude.max(1e-12).log10();
    let level = (db + GAIN_DB + RANGE_DB) / RANGE_DB * 255.0;
    level.round().clamp(0.0, 255.0) as u8
}

fn hz_to_mel(hz: f32) -> f32 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

fn mel_to_hz(mel: f32) -> f32 {
    700.0 * (10f32.powf(mel / 2595.0) - 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 8_000;

    fn wav(samples: &[i16]) -> std::fs::File {
        use std::io::{Seek, Write};

        let mut file = tempfile::tempfile().unwrap();
        let data_size = samples.len() as u32 * 2;
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0").unwrap();
        file.write_all(&RATE.to_le_bytes()).unwrap();
        file.write_all(&(RATE * 2).to_le_bytes()).unwrap();
        file.write_all(b"\x02\0\x10\0data").unwrap();
        file.write_all(&data_size.to_le_bytes()).unwrap();
        for sample in samples {
            file.write_all(&sample.to_le_bytes()).unwrap();
        }
        file.rewind().unwrap();
        file
    }

    fn tone(i: usize) -> f32 {
        0.5 * (2.0 * std::f32::consts::PI * 1_000.0 * i as f32 / RATE as f32).sin()
    }

    fn column(bytes: &[u8], index: usize) -> &[u8] {
        &bytes[index * BANDS..(index + 1) * BANDS]
    }

    #[test]
    fn places_a_tone_in_its_mel_band() {
        let samples: Vec<i16> = (0..8_000)
            .map(|i| (tone(i) * i16::MAX as f32) as i16)
            .collect();
        let bytes = compute_spectrogram_sync("tone.wav", wav(&samples), 10).unwrap();
        assert_eq!(bytes.len(), 10 * BANDS);

        let expected = hz_to_mel(1_000.0) / hz_to_mel(RATE as f32 / 2.0) * BANDS as f32;
        let middle = column(&bytes, 5);
        let loudest = (0..BANDS).max_by_key(|&band| middle[band]).unwrap();
        assert!(
            (loudest as f32 - expected).abs() <= 1.5,
            "loudest band {loudest}, expected about {expected}"
        );
        // A -6 dB tone sits above the 20 dB gain ceiling.
        assert_eq!(middle[loudest], 255);
    }

    #[test]
    fn shows_late_audio_only_in_the_last_columns() {
        let samples: Vec<i16> = (0..80_000)
            .map(|i| {
                if i >= 79_200 {
                    (tone(i) * i16::MAX as f32) as i16
                } else {
                    0
                }
            })
            .collect();
        let bytes = compute_spectrogram_sync("tail.wav", wav(&samples), 100).unwrap();
        assert!((0..=97).all(|index| column(&bytes, index).iter().all(|&level| level == 0)));
        assert!(column(&bytes, 99).iter().any(|&level| level == 255));
    }

    #[test]
    fn spreads_unknown_or_underestimated_streams_over_every_column() {
        for hint in [None, Some(1_000)] {
            let mut spectrogram = Columns::new(RATE, hint, 50);
            for i in 0..17_001 {
                let burst = i < 400 || i >= 16_600;
                spectrogram.push(if burst { tone(i) } else { 0.0 });
            }
            let bytes = spectrogram.finish();
            assert_eq!(bytes.len(), 50 * BANDS);
            assert!(column(&bytes, 0).iter().any(|&level| level > 0));
            assert!(column(&bytes, 49).iter().any(|&level| level > 0));
            // A window spans about three 340-frame columns, so each burst reaches two columns in.
            assert!((3..=46).all(|index| column(&bytes, index).iter().all(|&level| level == 0)));
        }
    }

    #[test]
    fn returns_nothing_for_a_stale_version() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recording.wav");
        let mut file = wav(&[0; 100]);
        std::io::copy(&mut file, &mut std::fs::File::create(&path).unwrap()).unwrap();
        let result = decode::versioned(path.to_str().unwrap(), "stale", |path, file| {
            compute_spectrogram_sync(path, file, 10)
        });
        assert_eq!(result, Ok(None));
    }
}
