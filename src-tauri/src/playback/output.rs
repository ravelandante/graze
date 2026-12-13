use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use rtrb::{Consumer, Producer, RingBuffer};

const BUFFER_SECONDS: f64 = 0.5;

/// One run of continuous audio. A load or seek starts a new feed rather than
/// clearing the old one, because only the audio callback can read the ring.
struct Feed {
    consumer: Consumer<f32>,
    state: Arc<FeedState>,
    played: u64,
}

#[derive(Default)]
struct FeedState {
    finished: AtomicBool,
    drained: AtomicBool,
    /// Frames the callback has taken from the ring.
    delivered: AtomicU64,
    heard: Heard,
}

/// The frame at the start of the callback's latest buffer and the wall-clock
/// time it reaches the listener. A sequence lock keeps the fields consistent
/// without blocking the callback.
#[derive(Default)]
struct Heard {
    sequence: AtomicU64,
    run: AtomicU64,
    frame: AtomicU64,
    at_ms: AtomicU64,
}

impl Heard {
    fn store(&self, run: u64, frame: u64, at_ms: f64) {
        let sequence = self.sequence.load(Ordering::Relaxed);
        self.sequence.store(sequence + 1, Ordering::Relaxed);
        std::sync::atomic::fence(Ordering::Release);
        self.run.store(run, Ordering::Relaxed);
        self.frame.store(frame, Ordering::Relaxed);
        self.at_ms.store(at_ms.to_bits(), Ordering::Relaxed);
        self.sequence.store(sequence + 2, Ordering::Release);
    }

    /// Returns `(run, frame, at_ms)`, or `None` before the first store.
    fn load(&self) -> Option<(u64, u64, f64)> {
        loop {
            let before = self.sequence.load(Ordering::Acquire);
            if before == 0 {
                return None;
            }
            if before % 2 == 1 {
                std::hint::spin_loop();
                continue;
            }
            let run = self.run.load(Ordering::Relaxed);
            let frame = self.frame.load(Ordering::Relaxed);
            let at_ms = f64::from_bits(self.at_ms.load(Ordering::Relaxed));
            std::sync::atomic::fence(Ordering::Acquire);
            if self.sequence.load(Ordering::Relaxed) == before {
                return Some((run, frame, at_ms));
            }
        }
    }
}

struct Segment {
    producer: Producer<f32>,
    state: Arc<FeedState>,
    start_seconds: f64,
}

pub struct Position {
    pub seconds: f64,
    /// The wall-clock time, in milliseconds since the Unix epoch, at which
    /// `seconds` is heard. `None` while nothing is on its way to the listener,
    /// so the position holds.
    pub heard_at_ms: Option<f64>,
}

/// The default output device, fed through a lock-free ring buffer.
pub struct Output {
    stream: cpal::Stream,
    playing: Arc<AtomicBool>,
    /// Counts starts, so that readings from before a pause are not taken as current.
    run: Arc<AtomicU64>,
    next_feed: Arc<Mutex<Option<Feed>>>,
    segment: Option<Segment>,
    /// Holding the producers of replaced feeds keeps their rings from being
    /// freed inside the audio callback when it drops the consumers.
    retired: Vec<Segment>,
    pub channels: usize,
    pub sample_rate: u32,
}

impl Output {
    pub fn open(on_error: impl FnMut(cpal::Error) + Send + 'static) -> Result<Self, String> {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or("No audio output device")?;
        let supported = device
            .default_output_config()
            .map_err(|error| error.to_string())?;
        let sample_format = supported.sample_format();
        let config: StreamConfig = supported.into();
        let playing = Arc::new(AtomicBool::new(false));
        let run = Arc::new(AtomicU64::new(0));
        let next_feed = Arc::new(Mutex::new(None));
        let render = Render {
            current: None,
            next_feed: next_feed.clone(),
            playing: playing.clone(),
            run: run.clone(),
            channels: config.channels as usize,
        };
        let stream = match sample_format {
            SampleFormat::F32 => build::<f32>(&device, &config, render, on_error),
            SampleFormat::I16 => build::<i16>(&device, &config, render, on_error),
            SampleFormat::I32 => build::<i32>(&device, &config, render, on_error),
            SampleFormat::U16 => build::<u16>(&device, &config, render, on_error),
            format => return Err(format!("Unsupported output sample format {format}")),
        }
        .map_err(|error| error.to_string())?;
        Ok(Self {
            stream,
            playing,
            run,
            next_feed,
            segment: None,
            retired: Vec::new(),
            channels: config.channels as usize,
            sample_rate: config.sample_rate,
        })
    }

    /// Drops queued audio, so that what is written next plays straight away.
    /// `start_seconds` is the recording time of the first frame written.
    pub fn restart(&mut self, start_seconds: f64) {
        let capacity = (self.sample_rate as f64 * BUFFER_SECONDS) as usize * self.channels;
        let (producer, consumer) = RingBuffer::new(capacity);
        let state = Arc::<FeedState>::default();
        let mut next_feed = self.next_feed.lock().unwrap();
        if next_feed.is_none() {
            // The callback took the current feed, so it has dropped every earlier one.
            self.retired.clear();
        }
        *next_feed = Some(Feed {
            consumer,
            state: state.clone(),
            played: 0,
        });
        drop(next_feed);
        self.retired.extend(self.segment.replace(Segment {
            producer,
            state,
            start_seconds,
        }));
    }

    /// Writes whole frames while there is room and returns the number of samples written.
    pub fn write(&mut self, samples: &[f32]) -> usize {
        let Some(segment) = &mut self.segment else {
            return 0;
        };
        let room = segment.producer.slots();
        let count = (room - room % self.channels).min(samples.len());
        let (pushed, _) = segment.producer.push_partial_slice(&samples[..count]);
        pushed.len()
    }

    /// Marks that everything has been written, so the callback can report the end.
    pub fn finish(&self) {
        if let Some(segment) = &self.segment {
            segment.state.finished.store(true, Ordering::Release);
        }
    }

    /// Whether the callback has played everything since `finish`.
    pub fn take_drained(&self) -> bool {
        self.segment
            .as_ref()
            .is_some_and(|segment| segment.state.drained.swap(false, Ordering::AcqRel))
    }

    pub fn position(&self) -> Position {
        let Some(segment) = &self.segment else {
            return Position {
                seconds: 0.0,
                heard_at_ms: None,
            };
        };
        let rate = f64::from(self.sample_rate);
        if self.playing.load(Ordering::Acquire) {
            if let Some((run, frame, at_ms)) = segment.state.heard.load() {
                if run == self.run.load(Ordering::Acquire) {
                    return Position {
                        seconds: segment.start_seconds + frame as f64 / rate,
                        heard_at_ms: Some(at_ms),
                    };
                }
            }
        }
        // Playback resumes from the next frame the callback takes.
        let delivered = segment.state.delivered.load(Ordering::Acquire);
        Position {
            seconds: segment.start_seconds + delivered as f64 / rate,
            heard_at_ms: None,
        }
    }

    /// The stream is paused too, because a running output keeps the system awake.
    pub fn set_playing(&self, playing: bool) -> Result<(), String> {
        if playing {
            self.run.fetch_add(1, Ordering::AcqRel);
        }
        self.playing.store(playing, Ordering::Release);
        if playing {
            self.stream.play()
        } else {
            self.stream.pause()
        }
        .map_err(|error| error.to_string())
    }
}

struct Render {
    current: Option<Feed>,
    next_feed: Arc<Mutex<Option<Feed>>>,
    playing: Arc<AtomicBool>,
    run: Arc<AtomicU64>,
    channels: usize,
}

impl Render {
    /// `heard_at_ms` is when the start of `data` reaches the listener.
    fn fill<T: SizedSample + FromSample<f32>>(&mut self, data: &mut [T], heard_at_ms: f64) {
        if let Ok(mut next_feed) = self.next_feed.try_lock() {
            if let Some(feed) = next_feed.take() {
                self.current = Some(feed);
            }
        }
        let mut written = 0;
        if let Some(feed) = &mut self.current {
            if self.playing.load(Ordering::Acquire) {
                feed.state
                    .heard
                    .store(self.run.load(Ordering::Acquire), feed.played, heard_at_ms);
                let count = feed.consumer.slots().min(data.len());
                if let Ok(chunk) = feed.consumer.read_chunk(count) {
                    let (first, second) = chunk.as_slices();
                    for (out, &sample) in data.iter_mut().zip(first.iter().chain(second)) {
                        *out = T::from_sample(sample);
                    }
                    chunk.commit_all();
                    written = count;
                    feed.played += (count / self.channels) as u64;
                    feed.state.delivered.store(feed.played, Ordering::Release);
                }
                if written < data.len()
                    && feed.state.finished.load(Ordering::Acquire)
                    && feed.consumer.is_empty()
                {
                    feed.state.drained.store(true, Ordering::Release);
                }
            }
        }
        data[written..].fill(T::EQUILIBRIUM);
    }
}

fn build<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &StreamConfig,
    mut render: Render,
    on_error: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, cpal::Error> {
    device.build_output_stream(
        *config,
        move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
            let timestamp = info.timestamp();
            let latency = timestamp.playback.duration_since(timestamp.callback);
            let heard_at_ms = (SystemTime::now() + latency)
                .duration_since(UNIX_EPOCH)
                .map_or(0.0, |since| since.as_secs_f64() * 1000.0);
            render.fill(data, heard_at_ms);
        },
        on_error,
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render_with_feed(start_seconds: f64) -> (Render, Segment, Arc<AtomicBool>, Arc<AtomicU64>) {
        let (producer, consumer) = RingBuffer::new(4_800);
        let state = Arc::<FeedState>::default();
        let playing = Arc::new(AtomicBool::new(true));
        let run = Arc::new(AtomicU64::new(1));
        let render = Render {
            current: Some(Feed {
                consumer,
                state: state.clone(),
                played: 0,
            }),
            next_feed: Arc::default(),
            playing: playing.clone(),
            run: run.clone(),
            channels: 2,
        };
        let segment = Segment {
            producer,
            state,
            start_seconds,
        };
        (render, segment, playing, run)
    }

    #[test]
    fn records_the_frame_heard_at_the_start_of_each_buffer() {
        let (mut render, mut segment, _, _) = render_with_feed(1.5);
        assert!(segment.state.heard.load().is_none());
        let _ = segment.producer.push_partial_slice(&[0.5; 2_000]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0);
        assert_eq!(segment.state.heard.load(), Some((1, 0, 1_000.0)));
        render.fill(&mut data, 1_010.0);
        assert_eq!(segment.state.heard.load(), Some((1, 480, 1_010.0)));
        assert_eq!(segment.state.delivered.load(Ordering::Acquire), 960);
        assert_eq!(segment.start_seconds, 1.5);
    }

    #[test]
    fn holds_while_paused() {
        let (mut render, mut segment, playing, _) = render_with_feed(0.0);
        let _ = segment.producer.push_partial_slice(&[0.5; 2_000]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0);
        playing.store(false, Ordering::Release);
        render.fill(&mut data, 1_010.0);
        assert_eq!(segment.state.heard.load(), Some((1, 0, 1_000.0)));
        assert_eq!(segment.state.delivered.load(Ordering::Acquire), 480);
        assert!(data.iter().all(|&sample| sample == 0.0));
    }

    #[test]
    fn keeps_time_through_an_underrun() {
        let (mut render, mut segment, _, _) = render_with_feed(0.0);
        let _ = segment.producer.push_partial_slice(&[0.5; 400]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0);
        render.fill(&mut data, 1_010.0);
        // Silence fills the gap, so the next buffer still starts at frame 200.
        assert_eq!(segment.state.heard.load(), Some((1, 200, 1_010.0)));
    }
}
