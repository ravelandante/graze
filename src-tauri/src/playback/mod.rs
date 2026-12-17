mod convert;
mod level;
mod output;
mod preload;
mod source;
mod track;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};

use crate::file_version;
use convert::Converter;
use output::{Output, OutputDevices};
use preload::Preloads;
use source::Source;
use track::{Range, Track};

/// How often a playing engine with nothing to decode wakes to report its
/// position and check for the end.
const POLL: Duration = Duration::from_millis(8);
/// Readings are sent about once per display frame; the frontend extrapolates
/// between them.
const POSITION_INTERVAL: Duration = Duration::from_millis(16);
/// A change of range or loop re-decodes from this far back, so the resampler
/// has settled by the frame where the new audio takes over.
const LEAD_IN_SECONDS: f64 = 0.05;
/// How much of each neighbouring recording is decoded ahead. It fits the
/// output's ring buffer, and decoding catches up long before it runs out.
const PRELOAD_SECONDS: f64 = 0.25;

#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
enum PlaybackEvent {
    Playing,
    Paused,
    Ended,
    Error { message: String },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PositionReading {
    request: u64,
    seconds: f64,
    /// Milliseconds since the Unix epoch at which `seconds` is heard. `None`
    /// holds the position, as nothing is on its way to the listener.
    heard_at: Option<f64>,
    playing: bool,
    /// The span playback keeps to, so extrapolation wraps or stops with it.
    span: Option<(f64, f64)>,
    looping: bool,
    duration: Option<f64>,
}

type Reply<T> = Sender<Result<T, String>>;

enum Message {
    Load {
        path: PathBuf,
        version: String,
        request: u64,
        reply: Reply<bool>,
    },
    Unload {
        request: u64,
        reply: Reply<()>,
    },
    Preload(Vec<(PathBuf, String)>),
    Play(Reply<()>),
    Pause(Reply<()>),
    Seek {
        seconds: f64,
        reply: Reply<()>,
    },
    Subscribe(Channel<PositionReading>),
    SetGain(Option<f32>),
    SetRange(Option<Range>),
    SetLoop(bool),
    SetOutput(Option<String>),
    ChosenOutput(Reply<Option<String>>),
    /// An error from the output opened as the given one in sequence.
    OutputError(u64, cpal::Error),
}

/// Plays recordings on a thread of its own, which owns the output stream.
pub struct Playback(Sender<Message>);

impl Playback {
    pub fn start(app: AppHandle) -> Self {
        let (sender, receiver) = mpsc::channel();
        let engine = Engine {
            app,
            messages: sender.clone(),
            output: None,
            track: None,
            request: 0,
            playing: false,
            positions: None,
            gain_db: None,
            looping: false,
            device: None,
            outputs_opened: 0,
            preloads: Preloads::default(),
            last_reading: Instant::now(),
        };
        std::thread::Builder::new()
            .name("playback".into())
            .spawn(move || engine.run(receiver))
            .expect("failed to start the playback thread");
        Self(sender)
    }

    async fn request<T: Send + 'static>(
        &self,
        message: impl FnOnce(Reply<T>) -> Message,
    ) -> Result<T, String> {
        let (reply, response) = mpsc::channel();
        self.0
            .send(message(reply))
            .map_err(|_| "Playback stopped".to_string())?;
        tauri::async_runtime::spawn_blocking(move || response.recv())
            .await
            .map_err(|error| error.to_string())?
            .map_err(|_| "Playback stopped".to_string())?
    }
}

fn allowed_path(app: &AppHandle, file_path: &str) -> Result<PathBuf, String> {
    let path = Path::new(file_path)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("Recording is outside Graze's file scope".into());
    }
    Ok(path)
}

/// Loads a paused recording at its start. Returns false when the file no
/// longer has `version`.
#[tauri::command]
pub async fn playback_load(
    app: AppHandle,
    playback: tauri::State<'_, Playback>,
    file_path: String,
    version: String,
    request: u64,
) -> Result<bool, String> {
    let path = match allowed_path(&app, &file_path) {
        Ok(path) => path,
        Err(error) => {
            playback
                .request(|reply| Message::Unload { request, reply })
                .await?;
            return Err(error);
        }
    };
    playback
        .request(|reply| Message::Load {
            path,
            version,
            request,
            reply,
        })
        .await
}

#[tauri::command]
pub async fn playback_unload(
    playback: tauri::State<'_, Playback>,
    request: u64,
) -> Result<(), String> {
    playback
        .request(|reply| Message::Unload { request, reply })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreloadRequest {
    file_path: String,
    version: String,
}

/// Decodes the starts of the recordings likely to play next, replacing the
/// previous list.
#[tauri::command]
pub fn playback_preload(
    app: AppHandle,
    playback: tauri::State<'_, Playback>,
    recordings: Vec<PreloadRequest>,
) {
    let wanted = recordings
        .into_iter()
        .filter_map(|recording| {
            let path = allowed_path(&app, &recording.file_path).ok()?;
            Some((path, recording.version))
        })
        .collect();
    let _ = playback.0.send(Message::Preload(wanted));
}

/// Sends position readings to `channel`, replacing any earlier subscriber.
#[tauri::command]
pub fn playback_subscribe(playback: tauri::State<'_, Playback>, channel: Channel<PositionReading>) {
    let _ = playback.0.send(Message::Subscribe(channel));
}

/// Sets the level-match gain in dB. `None` plays the true level without limiting.
#[tauri::command]
pub fn playback_set_gain(playback: tauri::State<'_, Playback>, db: Option<f32>) {
    let _ = playback.0.send(Message::SetGain(db));
}

/// Keeps playback within `range`, or the whole recording for `None`. Loading
/// a recording clears it.
#[tauri::command]
pub fn playback_set_range(playback: tauri::State<'_, Playback>, range: Option<Range>) {
    let _ = playback.0.send(Message::SetRange(range));
}

/// Repeats the range, or the whole recording, without a gap.
#[tauri::command]
pub fn playback_set_loop(playback: tauri::State<'_, Playback>, looping: bool) {
    let _ = playback.0.send(Message::SetLoop(looping));
}

/// Plays through the device with `id`, or follows the system default for `None`.
#[tauri::command]
pub fn playback_set_output(playback: tauri::State<'_, Playback>, id: Option<String>) {
    let _ = playback.0.send(Message::SetOutput(id));
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputChoice {
    #[serde(flatten)]
    devices: OutputDevices,
    /// The device playback is meant to use, which is `None` after the chosen
    /// one was unplugged.
    chosen: Option<String>,
}

#[tauri::command]
pub async fn playback_output_devices(
    playback: tauri::State<'_, Playback>,
) -> Result<OutputChoice, String> {
    let chosen = playback.request(Message::ChosenOutput).await?;
    let devices = tauri::async_runtime::spawn_blocking(output::output_devices)
        .await
        .map_err(|error| error.to_string())??;
    Ok(OutputChoice { devices, chosen })
}

#[tauri::command]
pub async fn playback_play(playback: tauri::State<'_, Playback>) -> Result<(), String> {
    playback.request(Message::Play).await
}

#[tauri::command]
pub async fn playback_pause(playback: tauri::State<'_, Playback>) -> Result<(), String> {
    playback.request(Message::Pause).await
}

#[tauri::command]
pub async fn playback_seek(
    playback: tauri::State<'_, Playback>,
    seconds: f64,
) -> Result<(), String> {
    playback
        .request(|reply| Message::Seek { seconds, reply })
        .await
}

struct Engine {
    app: AppHandle,
    messages: Sender<Message>,
    output: Option<Output>,
    track: Option<Track>,
    request: u64,
    playing: bool,
    positions: Option<Channel<PositionReading>>,
    gain_db: Option<f32>,
    looping: bool,
    /// The chosen output device's id, or `None` to follow the system default.
    device: Option<String>,
    outputs_opened: u64,
    preloads: Preloads,
    last_reading: Instant,
}

impl Engine {
    fn run(mut self, messages: Receiver<Message>) {
        loop {
            let busy = self.decode_step() || self.preload_step();
            let message = if busy {
                match messages.try_recv() {
                    Err(TryRecvError::Empty) => None,
                    result => result.ok(),
                }
            } else if self.playing {
                match messages.recv_timeout(POLL) {
                    Err(RecvTimeoutError::Timeout) => None,
                    result => result.ok(),
                }
            } else {
                messages.recv().ok()
            };
            let changed = message.is_some();
            match message {
                Some(Message::Load {
                    path,
                    version,
                    request,
                    reply,
                }) => {
                    self.request = request;
                    let _ = reply.send(self.load(&path, &version));
                }
                Some(Message::Unload { request, reply }) => {
                    self.request = request;
                    self.unload();
                    let _ = reply.send(Ok(()));
                }
                Some(Message::Preload(wanted)) => self.preloads.want(wanted),
                Some(Message::Play(reply)) => {
                    let _ = reply.send(self.play());
                }
                Some(Message::Pause(reply)) => {
                    let _ = reply.send(self.pause());
                }
                Some(Message::Seek { seconds, reply }) => {
                    let _ = reply.send(self.seek(seconds));
                }
                Some(Message::Subscribe(channel)) => self.positions = Some(channel),
                Some(Message::SetGain(db)) => {
                    self.gain_db = db;
                    if let Some(output) = &self.output {
                        output.set_gain(db);
                    }
                }
                Some(Message::SetRange(range)) => {
                    self.change(|track| track.set_range(range));
                }
                Some(Message::SetLoop(looping)) => {
                    self.looping = looping;
                    self.change(|track| track.set_looping(looping));
                }
                Some(Message::SetOutput(id)) => {
                    if id != self.device {
                        self.device = id;
                        self.reopen_output();
                    }
                }
                Some(Message::ChosenOutput(reply)) => {
                    let _ = reply.send(Ok(self.device.clone()));
                }
                // A replaced output can still report errors, such as an unplugged device's.
                Some(Message::OutputError(opened, error)) => {
                    if opened == self.outputs_opened {
                        self.output_error(error);
                    }
                }
                None => {}
            }
            let ended = self.check_ended();
            self.send_position(changed || ended);
        }
    }

    /// Sends a reading when `now` is set, and otherwise while playing once the
    /// interval has passed.
    fn send_position(&mut self, now: bool) {
        let Some(channel) = &self.positions else {
            return;
        };
        if !(now || self.playing && self.last_reading.elapsed() >= POSITION_INTERVAL) {
            return;
        }
        let reading = match (&self.output, &self.track) {
            (Some(output), Some(track)) => {
                let position = output.position();
                PositionReading {
                    request: self.request,
                    seconds: track.recording_time(position.seconds),
                    heard_at: position.heard_at_ms,
                    playing: self.playing,
                    span: track.span(),
                    looping: self.looping,
                    duration: track.duration(),
                }
            }
            _ => PositionReading {
                request: self.request,
                seconds: 0.0,
                heard_at: None,
                playing: self.playing,
                span: None,
                looping: self.looping,
                duration: None,
            },
        };
        let _ = channel.send(reading);
        self.last_reading = Instant::now();
    }

    /// Decodes or writes one packet's worth. Returns whether there is more to do
    /// right away.
    fn decode_step(&mut self) -> bool {
        let (Some(output), Some(track)) = (&mut self.output, &mut self.track) else {
            return false;
        };
        if track.written < track.pending.len() {
            let count = output.write(&track.pending[track.written..]);
            track.written += count;
            return count > 0;
        }
        if track.decoded_all {
            output.finish();
            return false;
        }
        match track.decode() {
            Ok(()) => true,
            Err(message) => {
                self.fail(message);
                false
            }
        }
    }

    fn load(&mut self, path: &Path, version: &str) -> Result<bool, String> {
        self.unload();
        let preloaded = self
            .preloads
            .take(path, version)
            .filter(|track| track.is_looping() == self.looping);
        let track = match preloaded {
            Some(track) => track,
            None => {
                let Some(track) = self.open(path, version)? else {
                    return Ok(false);
                };
                track
            }
        };
        self.output()?.restart(track.start_seconds(), None);
        self.track = Some(track);
        Ok(true)
    }

    /// Opens a recording at its start, or returns `None` when the file no
    /// longer has `version`.
    fn open(&mut self, path: &Path, version: &str) -> Result<Option<Track>, String> {
        let file = File::open(path).map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if file_version::from_metadata(&metadata).as_deref() != Some(version) {
            return Ok(None);
        }
        let source = Source::open(&path.to_string_lossy(), file)?;
        let looping = self.looping;
        let output = self.output()?;
        let converter = Converter::new(
            source.sample_rate,
            source.channels,
            output.sample_rate,
            output.channels,
        )?;
        let mut track = Track::new(source, converter, looping);
        track.seek(0.0)?;
        Ok(Some(track))
    }

    /// Decodes the start of one wanted recording. Returns whether it did any work.
    fn preload_step(&mut self) -> bool {
        let Some(output) = &self.output else {
            return false;
        };
        let samples = (f64::from(output.sample_rate) * PRELOAD_SECONDS) as usize * output.channels;
        let Some((path, version)) = self.preloads.next_missing() else {
            return false;
        };
        let preloaded = self.open(&path, &version).and_then(|track| {
            track
                .map(|mut track| track.decode_ahead(samples).map(|()| track))
                .transpose()
        });
        match preloaded {
            Ok(Some(track)) => self.preloads.insert(path, version, track),
            _ => self.preloads.forget(&path),
        }
        true
    }

    fn output(&mut self) -> Result<&mut Output, String> {
        if self.output.is_none() {
            let messages = self.messages.clone();
            self.outputs_opened += 1;
            let opened = self.outputs_opened;
            let output = Output::open(self.device.as_deref(), move |error| {
                let _ = messages.send(Message::OutputError(opened, error));
            })?;
            output.set_gain(self.gain_db);
            self.output = Some(output);
            self.preloads.clear();
        }
        Ok(self.output.as_mut().unwrap())
    }

    /// Moves to the chosen device. The loaded recording carries on from where
    /// it was, converted for the new device.
    fn reopen_output(&mut self) {
        let Some(old) = self.output.take() else {
            return;
        };
        let seconds = self
            .track
            .as_ref()
            .map(|track| track.recording_time(old.position().seconds));
        drop(old);
        let result = (|| {
            let output = self.output()?;
            let (sample_rate, channels) = (output.sample_rate, output.channels);
            if let (Some(track), Some(seconds)) = (&mut self.track, seconds) {
                track.convert_for(sample_rate, channels)?;
                let start = track.seek(seconds)?;
                let output = self.output.as_mut().unwrap();
                output.restart(start, None);
                if self.playing {
                    output.set_playing(true)?;
                }
            }
            Ok(())
        })();
        if let Err(message) = result {
            self.fail(message);
        }
    }

    fn play(&mut self) -> Result<(), String> {
        let track = self.track.as_ref().ok_or("No recording is loaded")?;
        if track.ended {
            self.seek(track.start_seconds())?;
        }
        if let Some(output) = &self.output {
            output.set_playing(true)?;
        }
        if !self.playing {
            self.playing = true;
            self.emit(PlaybackEvent::Playing);
        }
        Ok(())
    }

    fn pause(&mut self) -> Result<(), String> {
        if let Some(output) = &self.output {
            output.set_playing(false)?;
        }
        if self.playing {
            self.playing = false;
            self.emit(PlaybackEvent::Paused);
        }
        Ok(())
    }

    fn seek(&mut self, seconds: f64) -> Result<(), String> {
        let (Some(output), Some(track)) = (&mut self.output, &mut self.track) else {
            return Err("No recording is loaded".into());
        };
        let start = track.seek(seconds)?;
        output.restart(start, None);
        Ok(())
    }

    /// Applies a change of range or loop from the frame the output has reached,
    /// so that playing audio carries on seamlessly into the new decoding.
    fn change(&mut self, apply: impl FnOnce(&mut Track)) {
        let (Some(output), Some(track)) = (&mut self.output, &mut self.track) else {
            return;
        };
        let Some((feed_start, processed)) = output.processed() else {
            return;
        };
        let reached =
            track.recording_time(feed_start + processed as f64 / f64::from(output.sample_rate));
        apply(track);
        let result = (|| {
            let target = track.seek(reached)?;
            let from = track.seek((target - LEAD_IN_SECONDS).max(track.start_seconds()))?;
            let lead_in = ((target - from) * f64::from(output.sample_rate)).round() as u64;
            output.restart(from, Some((processed, lead_in)));
            Ok(())
        })();
        if let Err(message) = result {
            self.fail(message);
        }
    }

    fn check_ended(&mut self) -> bool {
        let (Some(output), Some(track)) = (&self.output, &mut self.track) else {
            return false;
        };
        if !self.playing || !output.take_drained() {
            return false;
        }
        let _ = output.set_playing(false);
        track.ended = true;
        self.playing = false;
        self.emit(PlaybackEvent::Ended);
        true
    }

    fn output_error(&mut self, error: cpal::Error) {
        match error.kind() {
            // Playing on through the speakers after headphones are unplugged would be a surprise.
            cpal::ErrorKind::DeviceChanged => {
                let _ = self.pause();
            }
            // A chosen device was unplugged, so playback moves to the system
            // default until the device is chosen again.
            cpal::ErrorKind::DeviceNotAvailable if self.device.is_some() => {
                let _ = self.pause();
                self.device = None;
                self.reopen_output();
                let _ = self.app.emit("playback:output-lost", ());
            }
            cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied => {}
            _ => {
                self.output = None;
                self.fail(error.to_string());
            }
        }
    }

    fn unload(&mut self) {
        let _ = self.pause();
        self.track = None;
    }

    fn fail(&mut self, message: String) {
        self.unload();
        self.emit(PlaybackEvent::Error { message });
    }

    fn emit(&self, event: PlaybackEvent) {
        #[derive(Clone, Serialize)]
        struct StateEvent {
            request: u64,
            #[serde(flatten)]
            event: PlaybackEvent,
        }

        let _ = self.app.emit(
            "playback:state",
            StateEvent {
                request: self.request,
                event,
            },
        );
    }
}
