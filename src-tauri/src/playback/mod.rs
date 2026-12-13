mod convert;
mod level;
mod output;
mod source;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};

use crate::file_version;
use convert::Converter;
use output::Output;
use source::Source;

/// How often a playing engine with nothing to decode wakes to report its
/// position and check for the end.
const POLL: Duration = Duration::from_millis(8);
/// Readings are sent about once per display frame; the frontend extrapolates
/// between them.
const POSITION_INTERVAL: Duration = Duration::from_millis(16);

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
    seconds: f64,
    /// Milliseconds since the Unix epoch at which `seconds` is heard. `None`
    /// holds the position, as nothing is on its way to the listener.
    heard_at: Option<f64>,
    playing: bool,
}

type Reply<T> = Sender<Result<T, String>>;

enum Message {
    Load {
        path: PathBuf,
        version: String,
        reply: Reply<bool>,
    },
    Play(Reply<()>),
    Pause(Reply<()>),
    Seek {
        seconds: f64,
        reply: Reply<()>,
    },
    Subscribe(Channel<PositionReading>),
    SetGain(Option<f32>),
    OutputError(cpal::Error),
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
            playing: false,
            positions: None,
            gain_db: None,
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

/// Loads a recording, paused at its start. Returns false when the file no longer
/// has `version`.
#[tauri::command]
pub async fn playback_load(
    app: AppHandle,
    playback: tauri::State<'_, Playback>,
    file_path: String,
    version: String,
) -> Result<bool, String> {
    let path = Path::new(&file_path)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("Recording is outside Graze's file scope".into());
    }
    playback
        .request(|reply| Message::Load {
            path,
            version,
            reply,
        })
        .await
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

struct Track {
    source: Source,
    converter: Converter,
    /// Converted samples not yet written to the output.
    pending: Vec<f32>,
    written: usize,
    decoded_all: bool,
    ended: bool,
}

struct Engine {
    app: AppHandle,
    messages: Sender<Message>,
    output: Option<Output>,
    track: Option<Track>,
    playing: bool,
    positions: Option<Channel<PositionReading>>,
    gain_db: Option<f32>,
    last_reading: Instant,
}

impl Engine {
    fn run(mut self, messages: Receiver<Message>) {
        loop {
            let message = if self.decode_step() {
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
                    reply,
                }) => {
                    let _ = reply.send(self.load(&path, &version));
                }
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
                Some(Message::OutputError(error)) => self.output_error(error),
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
        let position = match (&self.output, &self.track) {
            (Some(output), Some(_)) => output.position(),
            _ => output::Position {
                seconds: 0.0,
                heard_at_ms: None,
            },
        };
        let _ = channel.send(PositionReading {
            seconds: position.seconds,
            heard_at: position.heard_at_ms,
            playing: self.playing,
        });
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
        track.pending.clear();
        track.written = 0;
        let result = match track.source.next() {
            Ok(Some(samples)) => track.converter.push(samples, &mut track.pending),
            Ok(None) => {
                track.decoded_all = true;
                track.converter.finish(&mut track.pending)
            }
            Err(message) => Err(message),
        };
        match result {
            Ok(()) => true,
            Err(message) => {
                self.fail(message);
                false
            }
        }
    }

    fn load(&mut self, path: &Path, version: &str) -> Result<bool, String> {
        self.unload();
        let file = File::open(path).map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if file_version::from_metadata(&metadata).as_deref() != Some(version) {
            return Ok(false);
        }
        let source = Source::open(&path.to_string_lossy(), file)?;
        let output = self.output()?;
        let converter = Converter::new(
            source.sample_rate,
            source.channels,
            output.sample_rate,
            output.channels,
        )?;
        output.restart(0.0);
        self.track = Some(Track {
            source,
            converter,
            pending: Vec::new(),
            written: 0,
            decoded_all: false,
            ended: false,
        });
        Ok(true)
    }

    fn output(&mut self) -> Result<&mut Output, String> {
        if self.output.is_none() {
            let messages = self.messages.clone();
            let output = Output::open(move |error| {
                let _ = messages.send(Message::OutputError(error));
            })?;
            output.set_gain(self.gain_db);
            self.output = Some(output);
        }
        Ok(self.output.as_mut().unwrap())
    }

    fn play(&mut self) -> Result<(), String> {
        let track = self.track.as_ref().ok_or("No recording is loaded")?;
        if track.ended {
            self.seek(0.0)?;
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
        let seconds = seconds.max(0.0);
        let in_range = track.source.seek(seconds)?;
        track.converter.reset();
        track.pending.clear();
        track.written = 0;
        track.decoded_all = !in_range;
        track.ended = false;
        output.restart(seconds);
        Ok(())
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
        let _ = self.app.emit("playback:state", event);
    }
}
