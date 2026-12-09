use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use rtrb::{Consumer, Producer, RingBuffer};

const BUFFER_SECONDS: f64 = 0.5;

/// One run of continuous audio. A load or seek starts a new feed rather than
/// clearing the old one, because only the audio callback can read the ring.
struct Feed {
    consumer: Consumer<f32>,
    state: Arc<FeedState>,
}

#[derive(Default)]
struct FeedState {
    finished: AtomicBool,
    drained: AtomicBool,
}

struct Segment {
    producer: Producer<f32>,
    state: Arc<FeedState>,
}

/// The default output device, fed through a lock-free ring buffer.
pub struct Output {
    stream: cpal::Stream,
    playing: Arc<AtomicBool>,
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
        let next_feed = Arc::new(Mutex::new(None));
        let render = Render {
            current: None,
            next_feed: next_feed.clone(),
            playing: playing.clone(),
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
            next_feed,
            segment: None,
            retired: Vec::new(),
            channels: config.channels as usize,
            sample_rate: config.sample_rate,
        })
    }

    /// Drops queued audio, so that what is written next plays straight away.
    pub fn restart(&mut self) {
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
        });
        drop(next_feed);
        self.retired
            .extend(self.segment.replace(Segment { producer, state }));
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

    /// The stream is paused too, because a running output keeps the system awake.
    pub fn set_playing(&self, playing: bool) -> Result<(), String> {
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
}

impl Render {
    fn fill<T: SizedSample + FromSample<f32>>(&mut self, data: &mut [T]) {
        if let Ok(mut next_feed) = self.next_feed.try_lock() {
            if let Some(feed) = next_feed.take() {
                self.current = Some(feed);
            }
        }
        let mut written = 0;
        if let Some(feed) = &mut self.current {
            if self.playing.load(Ordering::Acquire) {
                let count = feed.consumer.slots().min(data.len());
                if let Ok(chunk) = feed.consumer.read_chunk(count) {
                    let (first, second) = chunk.as_slices();
                    for (out, &sample) in data.iter_mut().zip(first.iter().chain(second)) {
                        *out = T::from_sample(sample);
                    }
                    chunk.commit_all();
                    written = count;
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
        move |data: &mut [T], _| render.fill(data),
        on_error,
        None,
    )
}
