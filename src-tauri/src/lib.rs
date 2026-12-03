mod audio_export;
mod database;
mod file_version;
mod metadata;
mod scan;
mod watcher;
mod wave_tags;
pub use metadata::RecordingMeta;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const NUM_PEAKS: usize = 2000;

#[tauri::command]
async fn compute_peaks(
    file_path: String,
    version: String,
) -> Result<Option<Vec<Vec<f32>>>, String> {
    tauri::async_runtime::spawn_blocking(move || compute_versioned_peaks(&file_path, &version))
        .await
        .map_err(|e| e.to_string())?
}

fn compute_versioned_peaks(
    file_path: &str,
    version: &str,
) -> Result<Option<Vec<Vec<f32>>>, String> {
    let path = std::path::Path::new(file_path);
    let Ok(file) = std::fs::File::open(path) else {
        return if file_version::for_path(path).as_deref() == Some(version) {
            Err(format!("Could not open {file_path}"))
        } else {
            Ok(None)
        };
    };
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if file_version::from_metadata(&metadata).as_deref() != Some(version) {
        return Ok(None);
    }
    let result = compute_peaks_sync(file_path, file);
    if file_version::for_path(path).as_deref() != Some(version) {
        return Ok(None);
    }
    result.map(Some)
}

fn compute_peaks_sync(file_path: &str, file: std::fs::File) -> Result<Vec<Vec<f32>>, String> {
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = std::path::Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
    {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("unsupported format: {e}"))?;

    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .ok_or("no audio track found")?;

    let track_id = track.id;
    let frame_count = track.codec_params.n_frames;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;

    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut waveform = None;
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };

        let spec = *decoded.spec();
        let channels = spec.channels.count();
        let capacity = decoded.capacity();
        let waveform = waveform.get_or_insert_with(|| PeakBuckets::new(channels, frame_count));
        if waveform.peaks.len() != channels {
            return Err("Audio channel count changed during decoding".into());
        }
        if sample_buf
            .as_ref()
            .map_or(true, |buf| buf.capacity() < capacity * channels)
        {
            sample_buf = Some(SampleBuffer::new(capacity as u64, spec));
        }
        let buf = sample_buf.as_mut().unwrap();
        buf.copy_interleaved_ref(decoded);
        for frame in buf.samples().chunks_exact(channels) {
            waveform.push_frame(frame);
        }
    }

    waveform
        .map(PeakBuckets::finish)
        .ok_or("no decoded audio".into())
}

struct PeakBuckets {
    peaks: Vec<Vec<f32>>,
    bucket_max: Vec<f32>,
    bucket_size: u64,
    frames_in_bucket: u64,
}

impl PeakBuckets {
    fn new(channels: usize, frame_count: Option<u64>) -> Self {
        Self {
            peaks: vec![Vec::with_capacity(NUM_PEAKS); channels],
            bucket_max: vec![0.0; channels],
            bucket_size: frame_count.unwrap_or(0).div_ceil(NUM_PEAKS as u64).max(1),
            frames_in_bucket: 0,
        }
    }

    fn push_frame(&mut self, frame: &[f32]) {
        if self.frames_in_bucket == 0 && self.peaks[0].len() == NUM_PEAKS {
            // Duration can be unknown or underestimated. Pairing completed buckets keeps
            // all prior peaks on the same time scale as the remaining audio.
            for channel in &mut self.peaks {
                for i in 0..NUM_PEAKS / 2 {
                    channel[i] = channel[2 * i].max(channel[2 * i + 1]);
                }
                channel.truncate(NUM_PEAKS / 2);
            }
            self.bucket_size *= 2;
        }
        for (max, sample) in self.bucket_max.iter_mut().zip(frame) {
            *max = max.max(sample.abs());
        }
        self.frames_in_bucket += 1;
        if self.frames_in_bucket == self.bucket_size {
            self.flush();
        }
    }

    fn flush(&mut self) {
        for (channel, max) in self.peaks.iter_mut().zip(&mut self.bucket_max) {
            channel.push(*max);
            *max = 0.0;
        }
        self.frames_in_bucket = 0;
    }

    fn finish(mut self) -> Vec<Vec<f32>> {
        if self.frames_in_bucket != 0 {
            self.flush();
        }
        self.peaks
    }
}

#[cfg(test)]
mod peak_tests {
    use super::*;

    #[test]
    fn decodes_late_audio_in_a_short_wav() {
        use std::io::{Seek, Write};

        let mut file = tempfile::tempfile().unwrap();
        let frame_count = 3_999_u32;
        let data_size = frame_count * 2;
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data")
            .unwrap();
        file.write_all(&data_size.to_le_bytes()).unwrap();
        file.write_all(&vec![0; data_size as usize - 2]).unwrap();
        file.write_all(&i16::MAX.to_le_bytes()).unwrap();
        file.rewind().unwrap();

        let peaks = compute_peaks_sync("tail.wav", file).unwrap();
        assert_eq!(peaks[0].len(), NUM_PEAKS);
        assert!(peaks[0][..NUM_PEAKS - 1].iter().all(|&peak| peak == 0.0));
        assert!(peaks[0][NUM_PEAKS - 1] > 0.99);
    }

    #[test]
    fn bounds_unknown_or_underestimated_streams_without_losing_peaks() {
        for hint in [None, Some(1_000)] {
            let mut waveform = PeakBuckets::new(2, hint);
            for i in 0..17_001 {
                waveform.push_frame(&[
                    if i == 1 || i == 17_000 { 1.0 } else { 0.0 },
                    if i == 8_032 { -0.5 } else { 0.0 },
                ]);
            }
            let peaks = waveform.finish();
            assert_eq!(peaks[0].len(), 1_063);
            assert_eq!(peaks[0][0], 1.0);
            assert_eq!(peaks[0][1_062], 1.0);
            assert_eq!(peaks[1][502], 0.5);
            assert_eq!(peaks[1].iter().sum::<f32>(), 0.5);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .manage(watcher::WatcherState::default())
        .invoke_handler(tauri::generate_handler![
            database::prepare_database,
            audio_export::finish_audio_export,
            compute_peaks,
            wave_tags::write_wave_tags,
            scan::scan_recordings,
            scan::file_versions,
            watcher::watch_paths,
            watcher::unwatch_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
