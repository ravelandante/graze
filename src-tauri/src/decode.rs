use std::fs::File;
use std::ops::Range;
use std::path::Path;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions};
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::TimeBase;

use crate::file_version;

pub struct Track {
    pub format: Box<dyn FormatReader>,
    pub decoder: Box<dyn Decoder>,
    pub track_id: u32,
    pub frame_count: Option<u64>,
    pub time_base: Option<TimeBase>,
}

/// Opens the first audio track. Gapless mode trims encoder delay and padding,
/// so timestamps start at the first audible frame.
pub fn open_track(file_path: &str, file: File, enable_gapless: bool) -> Result<Track, String> {
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = Path::new(file_path).extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions {
                enable_gapless,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("unsupported format: {e}"))?;

    let format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .ok_or("no audio track found")?;

    let track_id = track.id;
    let frame_count = track.codec_params.n_frames;
    let time_base = track.codec_params.time_base;
    let decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;
    Ok(Track {
        format,
        decoder,
        track_id,
        frame_count,
        time_base,
    })
}

pub struct StreamInfo {
    pub channels: usize,
    pub sample_rate: u32,
    pub frame_count: Option<u64>,
}

/// Runs `compute` only while the file still has `version`, so results never
/// describe a file that was replaced mid-computation. `Ok(None)` means stale.
pub fn versioned<T>(
    file_path: &str,
    version: &str,
    compute: impl FnOnce(&str, File) -> Result<T, String>,
) -> Result<Option<T>, String> {
    let path = Path::new(file_path);
    let Ok(file) = File::open(path) else {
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
    let result = compute(file_path, file);
    if file_version::for_path(path).as_deref() != Some(version) {
        return Ok(None);
    }
    result.map(Some)
}

/// Decodes the first audio track and passes each packet's interleaved samples to
/// `on_samples`. The channel count is the same for every call.
pub fn for_each_packet(
    file_path: &str,
    file: File,
    mut on_samples: impl FnMut(&StreamInfo, &[f32]),
) -> Result<(), String> {
    for_each_packet_in_range(file_path, file, None, |info, _, samples| {
        on_samples(info, samples);
    })
}

pub fn for_each_packet_in_range(
    file_path: &str,
    file: File,
    range: Option<Range<f64>>,
    mut on_samples: impl FnMut(&StreamInfo, f64, &[f32]),
) -> Result<(), String> {
    let Track {
        mut format,
        mut decoder,
        track_id,
        frame_count,
        time_base,
    } = open_track(file_path, file, range.is_some())?;

    if let Some(range) = &range {
        if range.start > 0.0 {
            format
                .seek(
                    SeekMode::Accurate,
                    SeekTo::Time {
                        time: range.start.into(),
                        track_id: Some(track_id),
                    },
                )
                .map_err(|e| e.to_string())?;
        }
    }

    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut info: Option<StreamInfo> = None;
    while let Ok(packet) = format.next_packet() {
        if packet.track_id() != track_id {
            continue;
        }
        let start = time_base.map(|base| {
            let time = base.calc_time(packet.ts());
            time.seconds as f64 + time.frac
        });
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };

        let spec = *decoded.spec();
        let start = start.unwrap_or_else(|| packet.ts() as f64 / spec.rate as f64);
        if range.as_ref().is_some_and(|span| start >= span.end) {
            break;
        }
        let count = spec.channels.count();
        let info = info.get_or_insert(StreamInfo {
            channels: count,
            sample_rate: spec.rate,
            frame_count,
        });
        if info.channels != count {
            return Err("Audio channel count changed during decoding".into());
        }
        let capacity = decoded.capacity();
        if sample_buf
            .as_ref()
            .map_or(true, |buf| buf.capacity() < capacity * count)
        {
            sample_buf = Some(SampleBuffer::new(capacity as u64, spec));
        }
        let buf = sample_buf.as_mut().unwrap();
        buf.copy_interleaved_ref(decoded);
        on_samples(info, start, buf.samples());
    }

    info.map(|_| ()).ok_or("no decoded audio".into())
}
