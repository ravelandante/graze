use std::fs::{self, Metadata};
use std::path::Path;
use std::time::UNIX_EPOCH;

pub fn from_metadata(metadata: &Metadata) -> Option<String> {
    if !metadata.is_file() {
        return None;
    }
    let modified = match metadata.modified().ok()?.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_nanos() as i128,
        Err(error) => -(error.duration().as_nanos() as i128),
    };
    let version = format!("{}:{modified}", metadata.len());
    #[cfg(unix)]
    let version = {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{version}:{}:{}:{}:{}",
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec()
        )
    };
    #[cfg(windows)]
    let version = {
        use std::os::windows::fs::MetadataExt;
        format!("{version}:{}", metadata.creation_time())
    };
    Some(version)
}

pub fn for_path(path: &Path) -> Option<String> {
    from_metadata(&fs::metadata(path).ok()?)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Duration;

    fn wav_with_sample(sample: i16) -> Vec<u8> {
        let mut wav = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0".to_vec();
        wav.extend_from_slice(b"\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0");
        wav.extend_from_slice(b"data\x02\0\0\0");
        wav.extend_from_slice(&sample.to_le_bytes());
        wav
    }

    #[test]
    fn rejects_a_same_size_replacement_with_the_original_timestamp() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recording.wav");
        let replacement = directory.path().join("replacement.wav");
        let modified = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        for (path, sample) in [(&path, 0), (&replacement, 16_384)] {
            fs::write(path, wav_with_sample(sample)).unwrap();
            fs::File::open(path)
                .unwrap()
                .set_modified(modified)
                .unwrap();
        }
        let original = for_path(&path).unwrap();
        assert_eq!(for_path(&path).as_deref(), Some(original.as_str()));
        assert_eq!(
            crate::decode::versioned(path.to_str().unwrap(), &original, crate::compute_peaks_sync)
                .unwrap()
                .map(|analysis| analysis.peaks),
            Some(vec![vec![0.0]])
        );
        fs::rename(replacement, &path).unwrap();
        let current = for_path(&path).unwrap();
        assert_ne!(current, original);
        assert_eq!(
            crate::decode::versioned(path.to_str().unwrap(), &original, crate::compute_peaks_sync)
                .unwrap()
                .map(|analysis| analysis.peaks),
            None
        );
        assert_eq!(
            crate::decode::versioned(path.to_str().unwrap(), &current, crate::compute_peaks_sync)
                .unwrap()
                .map(|analysis| analysis.peaks),
            Some(vec![vec![0.5]])
        );
    }
}
