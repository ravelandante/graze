mod audio_export;
mod basemap;
mod catalogue;
mod coordinates;
mod database;
mod decode;
mod file_version;
mod gazetteer;
mod ingest;
mod ixml;
mod library;
mod metadata;
mod organise;
mod peaks;
mod playback;
mod relink;
mod scan;
mod spectrogram;
mod trim_commit;
mod watcher;
mod wave_tags;
mod waveform_detail;
pub use metadata::RecordingMeta;

const NUM_PEAKS: usize = 2000;

#[derive(Debug, PartialEq)]
struct PeakAnalysis {
    peaks: Vec<Vec<f32>>,
    /// Integrated EBU R128 loudness. `None` when the file is too short or quiet to gate.
    loudness_lufs: Option<f64>,
}

/// Stores the peaks with the recording and returns their summary, or `None`
/// when the file changed during computation.
#[tauri::command]
async fn compute_peaks(
    instances: tauri::State<'_, tauri_plugin_sql::DbInstances>,
    id: i64,
    file_path: String,
    version: String,
    peak_format_prefix: String,
) -> Result<Option<peaks::PeakSummary>, String> {
    let peaks_version = format!("{peak_format_prefix}{version}");
    let analysis = tauri::async_runtime::spawn_blocking(move || {
        decode::versioned(&file_path, &version, compute_peaks_sync)
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(analysis) = analysis else {
        return Ok(None);
    };
    let pool = database::library_pool(&instances).await?;
    peaks::save(
        &pool,
        id,
        &peaks_version,
        &analysis.peaks,
        analysis.loudness_lufs,
    )
    .await
    .map(Some)
}

fn compute_peaks_sync(file_path: &str, file: std::fs::File) -> Result<PeakAnalysis, String> {
    let mut analysis = None;
    decode::for_each_packet(file_path, file, |info, samples| {
        let (waveform, loudness) = analysis.get_or_insert_with(|| {
            (
                PeakBuckets::new(info.channels, info.frame_count),
                ebur128::EbuR128::new(info.channels as u32, info.sample_rate, ebur128::Mode::I)
                    .map_err(|error| error.to_string()),
            )
        });
        for frame in samples.chunks_exact(info.channels) {
            waveform.push_frame(frame);
        }
        if let Ok(meter) = loudness {
            if let Err(error) = meter.add_frames_f32(samples) {
                *loudness = Err(error.to_string());
            }
        }
    })?;
    let (waveform, loudness) = analysis.unwrap();
    Ok(PeakAnalysis {
        peaks: waveform.finish(),
        loudness_lufs: loudness?
            .loudness_global()
            .ok()
            .filter(|lufs| lufs.is_finite()),
    })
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

        let peaks = compute_peaks_sync("tail.wav", file).unwrap().peaks;
        assert_eq!(peaks[0].len(), NUM_PEAKS);
        assert!(peaks[0][..NUM_PEAKS - 1].iter().all(|&peak| peak == 0.0));
        assert!(peaks[0][NUM_PEAKS - 1] > 0.99);
    }

    fn mono_wav(samples: impl ExactSizeIterator<Item = i16>) -> std::fs::File {
        use std::io::{Seek, Write};

        let mut file = tempfile::tempfile().unwrap();
        let data_size = samples.len() as u32 * 2;
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\x77\x01\0\x02\0\x10\0data")
            .unwrap();
        file.write_all(&data_size.to_le_bytes()).unwrap();
        for sample in samples {
            file.write_all(&sample.to_le_bytes()).unwrap();
        }
        file.rewind().unwrap();
        file
    }

    #[test]
    fn measures_integrated_loudness_of_a_reference_tone() {
        // BS.1770 calibrates a 1 kHz sine at -20 dBFS peak in one front channel to -23.0 LUFS
        // (K-weighting adds about +0.7 dB at 1 kHz, and a mono sine's mean square is -3 dB).
        let amplitude = 10_f64.powf(-20.0 / 20.0) * f64::from(i16::MAX);
        let tone = (0..48_000 * 5).map(|i| {
            (amplitude * (2.0 * std::f64::consts::PI * 1_000.0 * f64::from(i) / 48_000.0).sin())
                .round() as i16
        });
        let lufs = compute_peaks_sync("tone.wav", mono_wav(tone))
            .unwrap()
            .loudness_lufs
            .unwrap();
        assert!((lufs - -23.0).abs() < 0.1, "{lufs}");
    }

    #[test]
    fn reports_no_loudness_for_silence() {
        let silence = std::iter::repeat_n(0, 48_000 * 2);
        let analysis = compute_peaks_sync("silence.wav", mono_wav(silence)).unwrap();
        assert_eq!(analysis.loudness_lufs, None);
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
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .manage(watcher::WatcherState::default())
        .setup(|app| {
            use tauri::Manager;
            app.manage(playback::Playback::start(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            basemap::read_basemap,
            database::prepare_database,
            database::set_recordings_tag,
            database::upsert_recordings,
            database::pin_location,
            database::set_recordings_point,
            database::correct_places,
            gazetteer::countries,
            gazetteer::suggest_places,
            library::allow_library_folders,
            library::create_library_folder,
            library::trash_recordings,
            ingest::validate_import_destination,
            ingest::preview_import,
            ingest::import_recordings,
            organise::preview_organise_template,
            organise::moves::preview_organise_moves,
            organise::moves::apply_organise_moves,
            organise::moves::automatically_organise_recordings,
            audio_export::discard_audio_export,
            compute_peaks,
            peaks::read_peaks,
            playback::playback_load,
            playback::playback_unload,
            playback::playback_output_devices,
            playback::playback_play,
            playback::playback_preload,
            playback::playback_pause,
            playback::playback_seek,
            playback::playback_set_gain,
            playback::playback_set_loop,
            playback::playback_set_output,
            playback::playback_set_range,
            playback::playback_subscribe,
            waveform_detail::compute_waveform_detail,
            spectrogram::compute_spectrogram,
            trim_commit::commit_trim,
            catalogue::write_catalogue_metadata,
            scan::scan_recordings,
            scan::offline_library_folders,
            scan::file_versions,
            watcher::watch_paths,
            watcher::unwatch_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
