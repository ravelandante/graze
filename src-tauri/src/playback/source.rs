use std::fs::File;
use std::io::ErrorKind;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::errors::{Error as SymphoniaError, SeekErrorKind};
use symphonia::core::formats::{SeekMode, SeekTo};

use crate::decode::{self, Track};

/// Decodes a recording packet by packet from any position.
pub struct Source {
    track: Track,
    pub channels: usize,
    pub sample_rate: u32,
    /// The length in frames, when the container states it.
    pub frame_count: Option<u64>,
    buffer: Option<SampleBuffer<f32>>,
    /// A seek lands on the packet that holds the target, so frames before it are dropped.
    start_ts: u64,
}

impl Source {
    pub fn open(file_path: &str, file: File) -> Result<Self, String> {
        let track = decode::open_track(file_path, file, true)?;
        let params = track.decoder.codec_params();
        let sample_rate = params.sample_rate.ok_or("Unknown sample rate")?;
        let channels = params
            .channels
            .map(|channels| channels.count())
            .ok_or("Unknown channel count")?;
        Ok(Self {
            frame_count: track.frame_count,
            track,
            channels,
            sample_rate,
            buffer: None,
            start_ts: 0,
        })
    }

    /// Returns false when `frame` is past the end.
    pub fn seek(&mut self, frame: u64) -> Result<bool, String> {
        // Seeking by timestamp rather than time keeps loop points frame-exact.
        let to = SeekTo::TimeStamp {
            ts: frame,
            track_id: self.track.track_id,
        };
        match self.track.format.seek(SeekMode::Accurate, to) {
            Ok(seeked) => {
                self.track.decoder.reset();
                self.start_ts = seeked.required_ts;
                Ok(true)
            }
            Err(SymphoniaError::SeekError(SeekErrorKind::OutOfRange)) => Ok(false),
            Err(error) => Err(error.to_string()),
        }
    }

    /// Returns the next interleaved samples and the frame they start at, or
    /// `None` at the end of the file.
    pub fn next(&mut self) -> Result<Option<(u64, &[f32])>, String> {
        loop {
            let packet = match self.track.format.next_packet() {
                Ok(packet) => packet,
                Err(SymphoniaError::IoError(error)) if error.kind() == ErrorKind::UnexpectedEof => {
                    return Ok(None)
                }
                Err(error) => return Err(error.to_string()),
            };
            if packet.track_id() != self.track.track_id {
                continue;
            }
            let Ok(decoded) = self.track.decoder.decode(&packet) else {
                continue;
            };
            let spec = *decoded.spec();
            if spec.channels.count() != self.channels {
                return Err("Audio channel count changed during playback".into());
            }
            let frames = decoded.frames();
            let skip = self.start_ts.saturating_sub(packet.ts()).min(frames as u64) as usize;
            if skip == frames {
                continue;
            }
            let capacity = decoded.capacity();
            if self
                .buffer
                .as_ref()
                .is_none_or(|buffer| buffer.capacity() < capacity * self.channels)
            {
                self.buffer = Some(SampleBuffer::new(capacity as u64, spec));
            }
            let buffer = self.buffer.as_mut().unwrap();
            buffer.copy_interleaved_ref(decoded);
            return Ok(Some((
                packet.ts() + skip as u64,
                &buffer.samples()[skip * self.channels..],
            )));
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::io::{Seek, Write};

    /// A mono 48 kHz WAV whose samples count up, so each one names its own frame.
    pub fn counting_wav(frames: u32) -> File {
        let mut file = tempfile::tempfile().unwrap();
        let data_size = frames * 2;
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_size).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\xbb\0\0\0\x77\x01\0\x02\0\x10\0data")
            .unwrap();
        file.write_all(&data_size.to_le_bytes()).unwrap();
        for frame in 0..frames {
            file.write_all(&((frame % 32_768) as i16).to_le_bytes())
                .unwrap();
        }
        file.rewind().unwrap();
        file
    }

    pub fn frame_of(sample: f32) -> u32 {
        (sample * 32_768.0).round() as u32
    }

    fn remaining_frames(source: &mut Source) -> Vec<u32> {
        let mut frames = Vec::new();
        while let Some((first, samples)) = source.next().unwrap() {
            assert_eq!(u64::from(frame_of(samples[0])), first);
            frames.extend(samples.iter().map(|&sample| frame_of(sample)));
        }
        frames
    }

    #[test]
    fn plays_every_frame_from_the_start() {
        let mut source = Source::open("count.wav", counting_wav(30_000)).unwrap();
        assert_eq!((source.channels, source.sample_rate), (1, 48_000));
        let frames = remaining_frames(&mut source);
        assert_eq!(frames, (0..30_000).collect::<Vec<_>>());
    }

    #[test]
    fn seeks_to_the_exact_frame() {
        let mut source = Source::open("count.wav", counting_wav(30_000)).unwrap();
        source.next().unwrap();
        assert!(source.seek(12_000).unwrap());
        let frames = remaining_frames(&mut source);
        assert_eq!(frames.first(), Some(&12_000));
        assert_eq!(frames.len(), 18_000);
    }

    #[test]
    fn reports_a_seek_past_the_end() {
        let mut source = Source::open("count.wav", counting_wav(30_000)).unwrap();
        assert!(!source.seek(96_000).unwrap());
    }
}
