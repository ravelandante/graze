# Native playback

Milestone complete. Part of the [improvements](../improvements.md#native-playback).

WebKit's media clock starts before audio reaches the output and then freezes for 60–300 ms to resync, and each selection waits for a new `src` to load and an `AudioContext` to resume. `src/lib/playbackClock.ts` hides the clock problem by letting the playhead run ahead and drift back. A Rust engine replaces the media element so that the reported position follows the output and playback starts without a pause.

- [x] [Play audio from Rust](#play-audio-from-rust)
- [x] [Report an output-accurate position](#report-an-output-accurate-position)
- [x] [Move level matching into the engine](#move-level-matching-into-the-engine)
- [x] [Move trim audition and looping into the engine](#move-trim-audition-and-looping-into-the-engine)
- [x] [Start instantly](#start-instantly)
- [x] [Remove the media element](#remove-the-media-element)

## Play audio from Rust

A playback engine decodes with Symphonia on its own thread into a buffer that a cpal output stream reads. Commands load, play, pause, and seek a recording, and the engine emits state changes: playing, paused, ended, and errors. Sample rate conversion handles files whose rate differs from the output device.

**Verification.** WAV and MP3 recordings at 44.1, 48, and 96 kHz play at the right pitch and speed on macOS. Seeking during playback and while paused lands at the requested time. Unplugging the output device stops playback with an error instead of hanging.

## Report an output-accurate position

The engine counts frames delivered to the output and uses cpal's playback timestamps to account for output latency. It sends position snapshots through a Tauri channel, and the frontend interpolates between them each frame. The snapshot source implements the position-source interface from [Waveform loading](waveform-loading.md#draw-the-waveform-on-a-canvas).

**Verification.** The playhead moves from the moment audio is heard, without a hold or a jump. A click track recorded through a loopback device lines up with the playhead to within one frame at 60 Hz.

## Move level matching into the engine

The gain, cap, and limiter from [Level match](level-match.md) run in the engine, with the same target, +12 dB cap, sample-peak allowance, and −1 dBFS ceiling. With the toggle off, the engine plays at the true level.

**Verification.** Rust tests repeat the Level match checks: a −20 dBFS sine at −20, +12, and −6 dB of gain, a boosted full-scale sine, a single-sample click, and the toggle off. Playback is checked by ear against the current behaviour.

## Move trim audition and looping into the engine

Loop, loop between the cut points, and playback that stops at the cut points run in the engine at sample accuracy. Loops are gapless.

**Verification.** Looping a whole recording and a trim region repeats without a gap or click. Trim audition stops exactly at the out point.

## Start instantly

The engine decodes the first quarter second of the neighbouring recordings, from the shared neighbour window, ahead of time, which fits the output's half-second buffer. Selecting one starts playback from that buffer and decoding carries on where the preload stopped. A load can start playing, so a playing output runs on into the next recording instead of restarting.

**Verification.** With Autoplay on, moving with `↑` and `↓` starts each recording within 20 ms of selection, measured from the selection to the first non-silent output frame.

**Result.** Development builds logged each start while this was measured; the logging has since been removed. Over 24 starts on macOS, the engine sent the first sound 3–12 ms after the load reached it, but the load reached it 18–45 ms after the key press, so starts took 21–54 ms in all, over the target. The first start after launch took 135 ms. The webview's share was React rendering the new selection before the effect that loaded it. After [Remove the media element](#remove-the-media-element) loads at the selection and sends engine commands at once, five starts took 3.5–9.9 ms, of which 1.3–2.3 ms passed before the load reached the engine.

## Remove the media element

`useAudioPlayer` drives the engine instead of an `HTMLAudioElement`, and loads a recording as soon as it is selected rather than after the selection renders. `playbackClock.ts`, the Web Audio level chain, and `trimAudition.ts` media handling are removed, along with the ffmpeg-rendered trim preview and its asset scope.

**Verification.** Triage, trim, level match, Autoplay, Loop, and the spectrogram cursor work as before. The redesign's [known issue](../redesign.md#known-issues) about playhead stutter is marked fixed.

**Result.** Checked in the app on macOS. The webview no longer loads audio through the asset protocol; the engine still uses that scope to decide which files it may open.
