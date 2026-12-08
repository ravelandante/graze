//! Waveform peaks are stored as a blob: a little-endian `u32` channel count,
//! then each channel's `f32` peaks in turn, all channels the same length.

use crate::database::library_pool;
use sqlx::SqlitePool;
use tauri_plugin_sql::DbInstances;

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakSummary {
    loudness_lufs: Option<f64>,
    sample_peak: f64,
}

pub(crate) fn encode(peaks: &[Vec<f32>]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(4 + peaks.iter().map(|c| c.len() * 4).sum::<usize>());
    bytes.extend_from_slice(&(peaks.len() as u32).to_le_bytes());
    for value in peaks.iter().flatten() {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

#[cfg(test)]
fn decode(bytes: &[u8]) -> Option<Vec<Vec<f32>>> {
    let (count, values) = bytes.split_first_chunk::<4>()?;
    let channels = u32::from_le_bytes(*count) as usize;
    if channels == 0 || values.len() % (channels * 4) != 0 {
        return None;
    }
    let floats: Vec<f32> = values
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
        .collect();
    Some(
        floats
            .chunks_exact(floats.len() / channels)
            .map(<[f32]>::to_vec)
            .collect(),
    )
}

pub(crate) fn is_usable(peaks: &[Vec<f32>]) -> bool {
    !peaks.is_empty()
        && peaks.iter().all(|channel| {
            channel.len() == peaks[0].len()
                && !channel.is_empty()
                && channel.iter().all(|value| value.is_finite())
        })
}

fn sample_peak(peaks: &[Vec<f32>]) -> f64 {
    peaks
        .iter()
        .flatten()
        .fold(0.0_f32, |max, &value| max.max(value)) as f64
}

pub(crate) async fn save(
    pool: &SqlitePool,
    id: i64,
    peaks_version: &str,
    peaks: &[Vec<f32>],
    loudness_lufs: Option<f64>,
) -> Result<PeakSummary, String> {
    if !is_usable(peaks) {
        return Err("No waveform peaks returned".into());
    }
    let summary = PeakSummary {
        loudness_lufs,
        sample_peak: sample_peak(peaks),
    };
    sqlx::query(
        "UPDATE recordings
         SET peaks = ?, peaks_version = ?, loudness_lufs = ?, sample_peak = ?
         WHERE id = ?",
    )
    .bind(encode(peaks))
    .bind(peaks_version)
    .bind(summary.loudness_lufs)
    .bind(summary.sample_peak)
    .bind(id)
    .execute(pool)
    .await
    .map_err(|error| error.to_string())?;
    Ok(summary)
}

/// Returns the stored blob, or an empty body when no peaks match `peaks_version`.
#[tauri::command]
pub async fn read_peaks(
    instances: tauri::State<'_, DbInstances>,
    id: i64,
    peaks_version: String,
) -> Result<tauri::ipc::Response, String> {
    let pool = library_pool(&instances).await?;
    let bytes: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT peaks FROM recordings
         WHERE id = ? AND peaks_version = ? AND typeof(peaks) = 'blob'",
    )
    .bind(id)
    .bind(peaks_version)
    .fetch_optional(&pool)
    .await
    .map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_peaks_through_the_blob() {
        let peaks = vec![vec![0.0, 0.25, 1.0], vec![0.5, f32::MIN_POSITIVE, 0.125]];
        let bytes = encode(&peaks);
        assert_eq!(bytes.len(), 4 + 6 * 4);
        assert_eq!(&bytes[..4], &[2, 0, 0, 0]);
        assert_eq!(decode(&bytes), Some(peaks));
    }

    #[test]
    fn rejects_unusable_peaks() {
        assert!(!is_usable(&[]));
        assert!(!is_usable(&[vec![]]));
        assert!(!is_usable(&[vec![0.5], vec![0.5, 0.5]]));
        assert!(!is_usable(&[vec![f32::NAN]]));
        assert!(is_usable(&[vec![0.5, 1.0]]));
    }
}
