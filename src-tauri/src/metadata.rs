use crate::file_version;
use serde::Serialize;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::{MetadataOptions, StandardTagKey};
use symphonia::core::probe::Hint;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecordingMeta {
    pub file_path: String,
    pub file_name: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub comment: Option<String>,
    pub originator: Option<String>,
    pub originator_reference: Option<String>,
    pub time_reference: Option<i64>,
    pub bwf_description: Option<String>,
    pub recorded_at: Option<String>,
    pub duration_seconds: Option<f64>,
    pub sample_rate: Option<i64>,
    pub bit_depth: Option<i64>,
    pub channels: Option<i64>,
    pub format: Option<String>,
    pub file_size_bytes: Option<i64>,
    pub file_version: String,
}

struct BextFields {
    description: Option<String>,
    originator: Option<String>,
    originator_reference: Option<String>,
    time_reference: Option<i64>,
    recorded_at: Option<String>,
}

// Read a fixed-size null-padded ASCII field, returning None if empty.
fn trim_fixed(bytes: &[u8]) -> Option<String> {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    let s = std::str::from_utf8(&bytes[..end]).ok()?.trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub(crate) fn trim_riff_tag(tag: &str) -> &str {
    tag.trim_end_matches('\0')
}

// Walk RIFF chunks to find and parse the BWF bext chunk.
// Returns None for non-WAV files or WAV files without a bext chunk.
fn parse_bext(file_path: &str) -> Option<BextFields> {
    let file = std::fs::File::open(file_path).ok()?;
    let mut r = BufReader::new(file);

    // Validate RIFF/WAVE header (12 bytes).
    let mut hdr = [0u8; 12];
    r.read_exact(&mut hdr).ok()?;
    if &hdr[0..4] != b"RIFF" || &hdr[8..12] != b"WAVE" {
        return None;
    }

    loop {
        let mut id = [0u8; 4];
        if r.read_exact(&mut id).is_err() {
            break;
        }
        let mut sz = [0u8; 4];
        if r.read_exact(&mut sz).is_err() {
            break;
        }
        let size = u32::from_le_bytes(sz) as usize;

        if &id == b"bext" {
            // bext layout through TimeReference requires at least 346 bytes.
            if size < 346 {
                break;
            }
            let mut data = [0u8; 346];
            r.read_exact(&mut data).ok()?;

            let description = trim_fixed(&data[0..256]);
            let originator = trim_fixed(&data[256..288]);
            let originator_reference = trim_fixed(&data[288..320]);
            let date_str = trim_fixed(&data[320..330]); // "YYYY-MM-DD"
            let time_str = trim_fixed(&data[330..338]); // "HH:MM:SS"

            let tr_raw = u64::from_le_bytes(data[338..346].try_into().ok()?);
            // Treat 0 as unset — a recording genuinely starting at midnight is
            // indistinguishable from a field left blank by the recorder.
            let time_reference = if tr_raw == 0 {
                None
            } else {
                Some(tr_raw as i64)
            };

            let recorded_at = match (&date_str, &time_str) {
                (Some(d), Some(t)) => Some(format!("{}T{}", d, t)),
                (Some(d), None) => Some(d.clone()),
                _ => None,
            };

            return Some(BextFields {
                description,
                originator,
                originator_reference,
                time_reference,
                recorded_at,
            });
        } else {
            // RIFF chunks are padded to a 2-byte boundary.
            let skip = size + (size & 1);
            r.seek(SeekFrom::Current(skip as i64)).ok()?;
        }
    }

    None
}

pub fn extract_metadata_sync(file_path: &str) -> Result<RecordingMeta, String> {
    let path = Path::new(file_path);

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(file_path)
        .to_string();

    let format_str = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("wav") => Some("wav".to_string()),
        Some("mp3") => Some("mp3".to_string()),
        _ => None,
    };

    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    let file_size_bytes = i64::try_from(metadata.len()).ok();
    let file_version =
        file_version::from_metadata(&metadata).ok_or("Could not read file version")?;

    // BWF bext chunk — WAV only, separate file open to avoid consuming the stream.
    let bext = if format_str.as_deref() == Some("wav") {
        parse_bext(file_path)
    } else {
        None
    };

    // Symphonia probe for codec parameters and embedded tags.
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("unsupported format: {e}"))?;

    let mut format = probed.format;

    // Extract codec params while the track borrow is alive, then release it.
    let (n_frames, time_base, sample_rate, bit_depth, channels) = {
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
            .ok_or("no audio track found")?;
        (
            track.codec_params.n_frames,
            track.codec_params.time_base,
            track.codec_params.sample_rate.map(|r| r as i64),
            track.codec_params.bits_per_sample.map(|b| b as i64),
            track.codec_params.channels.map(|c| c.count() as i64),
        )
    };

    let duration_seconds = match (n_frames, time_base) {
        (Some(frames), Some(tb)) => Some(frames as f64 * tb.numer as f64 / tb.denom as f64),
        _ => None,
    };

    // Extract title/artist/comment from embedded tags (ID3, RIFF INFO, etc.).
    let (mut title, mut artist, mut comment) = (None, None, None);

    let format_metadata = format.metadata();
    let probe_metadata = probed.metadata.get();
    // Keep RIFF/format tags when both sources provide the same field.
    for revision in [
        format_metadata.current(),
        probe_metadata
            .as_ref()
            .and_then(|metadata| metadata.current()),
    ]
    .into_iter()
    .flatten()
    {
        for tag in revision.tags() {
            let field = match tag.std_key {
                Some(StandardTagKey::TrackTitle) => &mut title,
                Some(StandardTagKey::Artist) => &mut artist,
                Some(StandardTagKey::Comment) => &mut comment,
                _ => continue,
            };
            field.get_or_insert_with(|| tag.value.to_string());
        }
    }

    if format_str.as_deref() == Some("wav") {
        for tag in [&mut title, &mut artist, &mut comment]
            .into_iter()
            .flatten()
        {
            tag.truncate(trim_riff_tag(tag).len());
        }
    }

    let (bwf_description, originator, originator_reference, time_reference, recorded_at) = bext
        .map_or((None, None, None, None, None), |b| {
            (
                b.description,
                b.originator,
                b.originator_reference,
                b.time_reference,
                b.recorded_at,
            )
        });

    if file_version::for_path(path).as_deref() != Some(file_version.as_str()) {
        return Err("File changed while reading metadata".into());
    }

    Ok(RecordingMeta {
        file_path: file_path.to_string(),
        file_name,
        title,
        artist,
        comment,
        originator,
        originator_reference,
        time_reference,
        bwf_description,
        recorded_at,
        duration_seconds,
        sample_rate,
        bit_depth,
        channels,
        format: format_str,
        file_size_bytes,
        file_version,
    })
}

#[cfg(test)]
mod tests {
    use super::extract_metadata_sync;
    use std::fs;

    fn id3v23(frames: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut tag = b"ID3\x03\0\0\0\0\0\0".to_vec();
        for (id, bytes) in frames {
            tag.extend_from_slice(*id);
            tag.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
            tag.extend_from_slice(&[0, 0]);
            tag.extend_from_slice(bytes);
        }
        let size = tag.len() - 10;
        assert!(size < 128);
        tag[9] = size as u8;
        tag
    }

    fn riff_chunk(id: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut chunk = id.to_vec();
        chunk.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        chunk.extend_from_slice(payload);
        if payload.len() % 2 != 0 {
            chunk.push(0);
        }
        chunk
    }

    #[test]
    fn reads_id3_title_artist_and_comment_from_mp3() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("tagged.mp3");
        let mut bytes = id3v23(&[
            (b"TIT2", b"\0Field Take"),
            (b"TPE1", b"\0Field Artist"),
            (b"COMM", b"\0eng\0Field Comment"),
        ]);
        let mut frame = [0; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
        for _ in 0..4 {
            bytes.extend_from_slice(&frame);
        }
        fs::write(&path, bytes).unwrap();

        let meta = extract_metadata_sync(path.to_str().unwrap()).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Field Take"));
        assert_eq!(meta.artist.as_deref(), Some("Field Artist"));
        assert_eq!(meta.comment.as_deref(), Some("Field Comment"));
    }

    #[test]
    fn prefers_riff_info_and_fills_missing_fields_from_id3() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("tagged.wav");
        let mut info = b"INFO".to_vec();
        info.extend(riff_chunk(b"INAM", b"RIFF Title\0"));
        info.extend(riff_chunk(b"ICMT", b"RIFF Comment\0"));
        let mut wave = b"WAVE".to_vec();
        wave.extend(riff_chunk(
            b"fmt ",
            b"\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0",
        ));
        wave.extend(riff_chunk(b"LIST", &info));
        wave.extend(riff_chunk(b"data", &[0, 0]));
        let riff = riff_chunk(b"RIFF", &wave);
        fs::write(&path, &riff).unwrap();

        let meta = extract_metadata_sync(path.to_str().unwrap()).unwrap();
        assert_eq!(meta.title.as_deref(), Some("RIFF Title"));
        assert_eq!(meta.comment.as_deref(), Some("RIFF Comment"));
        assert_eq!(meta.artist, None);

        let mut bytes = id3v23(&[
            (b"TIT2", b"\0ID3 Title"),
            (b"TPE1", b"\0ID3 Artist"),
            (b"COMM", b"\0eng\0ID3 Comment"),
        ]);
        bytes.extend(riff);
        fs::write(&path, bytes).unwrap();

        let meta = extract_metadata_sync(path.to_str().unwrap()).unwrap();
        assert_eq!(meta.title.as_deref(), Some("RIFF Title"));
        assert_eq!(meta.comment.as_deref(), Some("RIFF Comment"));
        assert_eq!(meta.artist.as_deref(), Some("ID3 Artist"));
    }
}
