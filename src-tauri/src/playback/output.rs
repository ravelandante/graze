use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamConfig};
use rtrb::{Consumer, Producer, RingBuffer};

use super::level::Level;

const BUFFER_SECONDS: f64 = 0.5;

/// One run of continuous audio. A load or seek starts a new feed rather than
/// clearing the old one, because only the audio callback can read the ring.
struct Feed {
    consumer: Consumer<f32>,
    state: Arc<FeedState>,
    /// Frames passed into the level stage, counting the silence that flushes
    /// its delay at the end.
    processed: u64,
    flushed: usize,
    /// Frames to discard before playing, because they were already heard.
    skip: u64,
    /// Whether the level stage was cleared for this feed, so its first frames are silence.
    fresh: bool,
    continues: Option<Continuation>,
}

/// A feed that picks up where another left off, for a change of range or loop
/// while audio plays. The callback keeps playing the old feed until the new one
/// has enough audio, then skips whatever the old feed played in the meantime.
struct Continuation {
    from: Arc<FeedState>,
    /// The old feed's processed frames when the new feed's start was chosen.
    processed_at: u64,
    /// Frames before that start, decoded so the resampler is settled by then.
    lead_in: u64,
}

#[derive(Default)]
struct FeedState {
    finished: AtomicBool,
    drained: AtomicBool,
    /// Frames that have left the level stage, which is where playback resumes.
    delivered: AtomicU64,
    processed: AtomicU64,
    /// Set when the callback starts playing this feed.
    taken: AtomicBool,
    /// When the first non-silent frame left the app and when it is heard, as
    /// `f64` epoch milliseconds, for measuring how quickly playback starts.
    first_sent_ms: AtomicU64,
    first_heard_ms: AtomicU64,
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
    /// Level-match gain in dB as `f32` bits; NaN plays the true level.
    gain_db: Arc<AtomicU32>,
    next_feed: Arc<Mutex<Option<Feed>>>,
    segment: Option<Segment>,
    /// The feed a continuing segment takes over from, which is still the one
    /// heard until the callback switches.
    handover: Option<(Arc<FeedState>, f64)>,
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
        let gain_db = Arc::new(AtomicU32::new(f32::NAN.to_bits()));
        let next_feed = Arc::new(Mutex::new(None));
        let render = Render::new(
            config.channels as usize,
            config.sample_rate,
            next_feed.clone(),
            playing.clone(),
            run.clone(),
            gain_db.clone(),
        );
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
            gain_db,
            next_feed,
            segment: None,
            handover: None,
            retired: Vec::new(),
            channels: config.channels as usize,
            sample_rate: config.sample_rate,
        })
    }

    /// The feed being heard and the recording time it started at.
    fn heard_feed(&self) -> Option<(&Arc<FeedState>, f64)> {
        let segment = self.segment.as_ref()?;
        match &self.handover {
            Some((state, start)) if !segment.state.taken.load(Ordering::Acquire) => {
                Some((state, *start))
            }
            _ => Some((&segment.state, segment.start_seconds)),
        }
    }

    /// The heard feed's start time and the frames the callback has taken from it.
    pub fn processed(&self) -> Option<(f64, u64)> {
        self.heard_feed()
            .map(|(state, start)| (start, state.processed.load(Ordering::Acquire)))
    }

    /// Drops queued audio, so that what is written next plays straight away.
    /// `start_seconds` is the recording time of the first frame written.
    ///
    /// With `continue_from`, the new feed instead takes over seamlessly once the
    /// current feed has played that many processed frames plus whatever it plays
    /// until the switch. Its first `lead_in` frames are discarded.
    pub fn restart(&mut self, start_seconds: f64, continue_from: Option<(u64, u64)>) {
        let heard = self
            .heard_feed()
            .map(|(state, start)| (state.clone(), start));
        let continues = continue_from.and_then(|(processed_at, lead_in)| {
            heard.as_ref().map(|(state, _)| Continuation {
                from: state.clone(),
                processed_at,
                lead_in,
            })
        });
        self.handover = if continues.is_some() { heard } else { None };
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
            processed: 0,
            flushed: 0,
            skip: 0,
            fresh: true,
            continues,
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
        let Some((state, start_seconds)) = self.heard_feed() else {
            return Position {
                seconds: 0.0,
                heard_at_ms: None,
            };
        };
        let rate = f64::from(self.sample_rate);
        if self.playing.load(Ordering::Acquire) {
            if let Some((run, frame, at_ms)) = state.heard.load() {
                if run == self.run.load(Ordering::Acquire) {
                    return Position {
                        seconds: start_seconds + frame as f64 / rate,
                        heard_at_ms: Some(at_ms),
                    };
                }
            }
        }
        // Playback resumes from the next frame the callback takes.
        let delivered = state.delivered.load(Ordering::Acquire);
        Position {
            seconds: start_seconds + delivered as f64 / rate,
            heard_at_ms: None,
        }
    }

    /// `None` plays the true level without limiting.
    pub fn set_gain(&self, db: Option<f32>) {
        self.gain_db
            .store(db.unwrap_or(f32::NAN).to_bits(), Ordering::Relaxed);
    }

    /// When the current feed's first sound left the app and when it is heard,
    /// in epoch milliseconds.
    pub fn first_sound(&self) -> Option<(f64, f64)> {
        let state = &self.segment.as_ref()?.state;
        let heard = state.first_heard_ms.load(Ordering::Acquire);
        (heard != 0).then(|| {
            (
                f64::from_bits(state.first_sent_ms.load(Ordering::Relaxed)),
                f64::from_bits(heard),
            )
        })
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
    gain_db: Arc<AtomicU32>,
    level: Level,
    channels: usize,
    sample_rate: f64,
    frame_in: Vec<f32>,
    frame_out: Vec<f32>,
}

impl Render {
    fn new(
        channels: usize,
        sample_rate: u32,
        next_feed: Arc<Mutex<Option<Feed>>>,
        playing: Arc<AtomicBool>,
        run: Arc<AtomicU64>,
        gain_db: Arc<AtomicU32>,
    ) -> Self {
        Self {
            current: None,
            next_feed,
            playing,
            run,
            gain_db,
            level: Level::new(channels, sample_rate),
            channels,
            sample_rate: f64::from(sample_rate),
            frame_in: vec![0.0; channels],
            frame_out: vec![0.0; channels],
        }
    }

    /// `heard_at_ms` is when the start of `data` reaches the listener, which is
    /// `latency_ms` after it leaves the app.
    fn fill<T: SizedSample + FromSample<f32>>(
        &mut self,
        data: &mut [T],
        heard_at_ms: f64,
        latency_ms: f64,
    ) {
        let gain_db = f32::from_bits(self.gain_db.load(Ordering::Relaxed));
        self.level.set_gain((!gain_db.is_nan()).then_some(gain_db));
        let frames = data.len() / self.channels;
        if let Ok(mut next_feed) = self.next_feed.try_lock() {
            if let Some(feed) = next_feed.as_mut() {
                // How far the current feed has played past the continuation point.
                let advance = feed.continues.as_ref().and_then(|continues| {
                    let current = self.current.as_ref()?;
                    Arc::ptr_eq(&continues.from, &current.state)
                        .then(|| current.processed.saturating_sub(continues.processed_at))
                });
                let lead_in = feed.continues.as_ref().map_or(0, |c| c.lead_in);
                let needed = (lead_in + advance.unwrap_or(0)) as usize + frames;
                let ready = advance.is_none()
                    || feed.consumer.slots() / self.channels >= needed
                    || feed.state.finished.load(Ordering::Acquire);
                if ready {
                    let mut feed = next_feed.take().unwrap();
                    feed.continues = None;
                    feed.state.taken.store(true, Ordering::Release);
                    feed.skip = lead_in + advance.unwrap_or(0);
                    if advance.is_some() {
                        feed.fresh = false;
                    } else {
                        self.level.reset();
                    }
                    self.current = Some(feed);
                }
            }
        }
        let mut written = 0;
        if let (Some(feed), true) = (&mut self.current, self.playing.load(Ordering::Acquire)) {
            if feed.skip > 0 {
                let count = (feed.consumer.slots() / self.channels).min(feed.skip as usize);
                if let Ok(chunk) = feed.consumer.read_chunk(count * self.channels) {
                    chunk.commit_all();
                    feed.skip -= count as u64;
                    feed.processed += count as u64;
                }
            }
            let lookahead = self.level.lookahead_frames();
            // The first frames out of a fresh level stage are its empty delay line.
            let late = if feed.fresh {
                lookahead.saturating_sub(feed.processed as usize)
            } else {
                0
            };
            feed.state.heard.store(
                self.run.load(Ordering::Acquire),
                feed.processed.saturating_sub(lookahead as u64),
                heard_at_ms + late as f64 * 1000.0 / self.sample_rate,
            );
            let available = if feed.skip > 0 {
                0
            } else {
                (feed.consumer.slots() / self.channels).min(frames)
            };
            if let Ok(chunk) = feed.consumer.read_chunk(available * self.channels) {
                let (first, second) = chunk.as_slices();
                let mut samples = first.iter().chain(second);
                let mut silent = feed.state.first_heard_ms.load(Ordering::Relaxed) == 0;
                for (index, out) in data[..available * self.channels]
                    .chunks_exact_mut(self.channels)
                    .enumerate()
                {
                    for slot in &mut self.frame_in {
                        *slot = *samples.next().unwrap();
                    }
                    self.level.process(&self.frame_in, &mut self.frame_out);
                    if silent && self.frame_out.iter().any(|&sample| sample != 0.0) {
                        silent = false;
                        let heard = heard_at_ms + index as f64 * 1000.0 / self.sample_rate;
                        feed.state
                            .first_sent_ms
                            .store((heard - latency_ms).to_bits(), Ordering::Relaxed);
                        feed.state
                            .first_heard_ms
                            .store(heard.to_bits(), Ordering::Release);
                    }
                    for (out, &sample) in out.iter_mut().zip(&self.frame_out) {
                        *out = T::from_sample(sample);
                    }
                }
                chunk.commit_all();
                written = available * self.channels;
                feed.processed += available as u64;
            }
            if written < data.len()
                && feed.state.finished.load(Ordering::Acquire)
                && feed.consumer.is_empty()
            {
                self.frame_in.fill(0.0);
                while feed.flushed < lookahead && written < data.len() {
                    self.level.process(&self.frame_in, &mut self.frame_out);
                    for (out, &sample) in data[written..written + self.channels]
                        .iter_mut()
                        .zip(&self.frame_out)
                    {
                        *out = T::from_sample(sample);
                    }
                    written += self.channels;
                    feed.flushed += 1;
                    feed.processed += 1;
                }
                if feed.flushed == lookahead {
                    feed.state.drained.store(true, Ordering::Release);
                }
            }
            feed.state
                .processed
                .store(feed.processed, Ordering::Release);
            feed.state.delivered.store(
                feed.processed.saturating_sub(lookahead as u64),
                Ordering::Release,
            );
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
            render.fill(data, heard_at_ms, latency.as_secs_f64() * 1000.0);
        },
        on_error,
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;
    /// 1.5 ms at 48 kHz.
    const LOOKAHEAD: u64 = 72;

    struct Harness {
        render: Render,
        segment: Segment,
        playing: Arc<AtomicBool>,
    }

    fn harness() -> Harness {
        let (producer, consumer) = RingBuffer::new(4_800);
        let state = Arc::<FeedState>::default();
        let playing = Arc::new(AtomicBool::new(true));
        let next_feed = Arc::new(Mutex::new(Some(Feed {
            consumer,
            state: state.clone(),
            processed: 0,
            flushed: 0,
            skip: 0,
            fresh: true,
            continues: None,
        })));
        let render = Render::new(
            2,
            RATE,
            next_feed,
            playing.clone(),
            Arc::new(AtomicU64::new(1)),
            Arc::new(AtomicU32::new(f32::NAN.to_bits())),
        );
        assert_eq!(render.level.lookahead_frames() as u64, LOOKAHEAD);
        Harness {
            render,
            segment: Segment {
                producer,
                state,
                start_seconds: 0.0,
            },
            playing,
        }
    }

    #[test]
    fn records_the_frame_heard_at_the_start_of_each_buffer() {
        let Harness {
            mut render,
            mut segment,
            ..
        } = harness();
        assert!(segment.state.heard.load().is_none());
        let _ = segment.producer.push_partial_slice(&[0.5; 2_000]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0, 0.0);
        // The first frame comes out after the look-ahead delay.
        assert_eq!(segment.state.heard.load(), Some((1, 0, 1_001.5)));
        assert!(data[..LOOKAHEAD as usize * 2].iter().all(|&s| s == 0.0));
        assert_eq!(data[LOOKAHEAD as usize * 2], 0.5);
        render.fill(&mut data, 1_010.0, 0.0);
        assert_eq!(
            segment.state.heard.load(),
            Some((1, 480 - LOOKAHEAD, 1_010.0))
        );
        assert_eq!(
            segment.state.delivered.load(Ordering::Acquire),
            960 - LOOKAHEAD
        );
    }

    #[test]
    fn holds_while_paused() {
        let Harness {
            mut render,
            mut segment,
            playing,
        } = harness();
        let _ = segment.producer.push_partial_slice(&[0.5; 2_000]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0, 0.0);
        playing.store(false, Ordering::Release);
        render.fill(&mut data, 1_010.0, 0.0);
        assert_eq!(segment.state.heard.load(), Some((1, 0, 1_001.5)));
        assert_eq!(
            segment.state.delivered.load(Ordering::Acquire),
            480 - LOOKAHEAD
        );
        assert!(data.iter().all(|&sample| sample == 0.0));
    }

    #[test]
    fn keeps_time_through_an_underrun() {
        let Harness {
            mut render,
            mut segment,
            ..
        } = harness();
        let _ = segment.producer.push_partial_slice(&[0.5; 400]);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0, 0.0);
        render.fill(&mut data, 1_010.0, 0.0);
        // Silence fills the gap, so the next buffer still starts where the audio stopped.
        assert_eq!(
            segment.state.heard.load(),
            Some((1, 200 - LOOKAHEAD, 1_010.0))
        );
    }

    #[test]
    fn plays_out_the_delay_before_reporting_the_end() {
        let Harness {
            mut render,
            mut segment,
            ..
        } = harness();
        let _ = segment.producer.push_partial_slice(&[0.5; 200]);
        segment.state.finished.store(true, Ordering::Release);
        let mut data = [0.0_f32; 960];
        render.fill(&mut data, 1_000.0, 0.0);
        let audible = data.iter().filter(|&&sample| sample == 0.5).count();
        assert_eq!(audible, 200);
        assert!(segment.state.drained.load(Ordering::Acquire));
        assert_eq!(segment.state.delivered.load(Ordering::Acquire), 100);
    }

    fn ramp(frames: std::ops::Range<u32>) -> Vec<f32> {
        frames.flat_map(|frame| [frame as f32; 2]).collect()
    }

    #[test]
    fn hands_over_to_a_continuing_feed_without_a_jump() {
        let Harness {
            mut render,
            mut segment,
            ..
        } = harness();
        let _ = segment.producer.push_partial_slice(&ramp(0..2_000));
        let mut data = [0.0_f32; 960];
        let mut heard: Vec<f32> = Vec::new();
        render.fill(&mut data, 1_000.0, 0.0);
        heard.extend(data.iter().step_by(2));

        // Continue from processed frame 480, decoding 100 frames of lead-in before it.
        let (mut producer, consumer) = RingBuffer::new(4_800);
        *render.next_feed.lock().unwrap() = Some(Feed {
            consumer,
            state: Arc::default(),
            processed: 0,
            flushed: 0,
            skip: 0,
            fresh: true,
            continues: Some(Continuation {
                from: segment.state.clone(),
                processed_at: 480,
                lead_in: 100,
            }),
        });
        // Not ready yet, so the old feed plays on.
        render.fill(&mut data, 1_010.0, 0.0);
        heard.extend(data.iter().step_by(2));
        let _ = producer.push_partial_slice(&ramp(380..3_000));
        render.fill(&mut data, 1_020.0, 0.0);
        heard.extend(data.iter().step_by(2));
        render.fill(&mut data, 1_030.0, 0.0);
        heard.extend(data.iter().step_by(2));

        let lookahead = LOOKAHEAD as usize;
        assert!(heard[..lookahead].iter().all(|&s| s == 0.0));
        let expected: Vec<f32> = (0..(heard.len() - lookahead) as u32)
            .map(|frame| frame as f32)
            .collect();
        assert_eq!(&heard[lookahead..], &expected[..]);
    }
}
