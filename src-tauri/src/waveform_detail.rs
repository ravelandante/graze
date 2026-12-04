use std::{fs::File, ops::Range};

use crate::decode;

#[tauri::command]
pub async fn compute_waveform_detail(
    file_path: String,
    version: String,
    start: f64,
    end: f64,
    columns: usize,
) -> Result<Option<Vec<Vec<f32>>>, String> {
    if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start || end - start > 61.0 {
        return Err("Invalid waveform detail range".into());
    }
    let columns = columns.clamp(1, 4096);
    tauri::async_runtime::spawn_blocking(move || {
        decode::versioned(&file_path, &version, |path, file| {
            detail_peaks(path, file, start..end, columns)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn detail_peaks(
    path: &str,
    file: File,
    range: Range<f64>,
    columns: usize,
) -> Result<Vec<Vec<f32>>, String> {
    let mut peaks = Vec::new();
    decode::for_each_packet_in_range(path, file, Some(range.clone()), |info, start, samples| {
        if peaks.is_empty() {
            peaks = vec![vec![0.0_f32; columns]; info.channels];
        }
        let rate = f64::from(info.sample_rate);
        let start_frame = (start * rate).round() - range.start * rate;
        let columns_per_frame = columns as f64 / ((range.end - range.start) * rate);
        for (i, frame) in samples.chunks_exact(info.channels).enumerate() {
            let offset = start_frame + i as f64;
            if offset < 0.0 {
                continue;
            }
            let column = (offset * columns_per_frame) as usize;
            if column >= columns {
                break;
            }
            for (channel, sample) in peaks.iter_mut().zip(frame) {
                channel[column] = channel[column].max(sample.abs());
            }
        }
    })?;
    Ok(peaks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    #[test]
    fn locates_a_transient_in_a_zoomed_range_far_into_a_wav() {
        let mut file = tempfile::tempfile().unwrap();
        let frames = 8_000 * 600_u32;
        let transient = 8_000 * 487 + 1_000_u32;
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + frames * 2).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data")
            .unwrap();
        file.write_all(&(frames * 2).to_le_bytes()).unwrap();
        file.set_len(44 + u64::from(frames) * 2).unwrap();
        file.seek(SeekFrom::Start(44 + u64::from(transient) * 2))
            .unwrap();
        file.write_all(&i16::MAX.to_le_bytes()).unwrap();
        file.rewind().unwrap();

        let peaks = detail_peaks("transient.wav", file, 487.0..487.25, 250).unwrap();
        assert!(peaks[0][125] > 0.99);
        assert_eq!(peaks[0].iter().filter(|&&peak| peak > 0.0).count(), 1);
    }
}
