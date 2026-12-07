# Native playback

Milestone not started. Part of the [improvements](../improvements.md#native-playback).

WebKit's media clock starts before audio reaches the output and then freezes for 60–300 ms to resync, and each selection waits for a new `src` to load and an `AudioContext` to resume. `src/lib/playbackClock.ts` hides the clock problem by letting the playhead run ahead and drift back. A Rust engine replaces the media element so that the reported position follows the output and playback starts without a pause.

- [ ] [Play audio from Rust](#play-audio-from-rust)
- [ ] [Report an output-accurate position](#report-an-output-accurate-position)
- [ ] [Move level matching into the engine](#move-level-matching-into-the-engine)
- [ ] [Move trim audition and looping into the engine](#move-trim-audition-and-looping-into-the-engine)
- [ ] [Start instantly](#start-instantly)
- [ ] [Remove the media element](#remove-the-media-element)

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

The engine decodes the first second of the neighbouring recordings, from the shared neighbour window, ahead of time. Selecting one starts playback from that buffer while the rest of the file opens.

**Verification.** With Autoplay on, moving with `↑` and `↓` starts each recording within 20 ms of selection, measured from the selection to the first non-silent output frame.

## Remove the media element

`useAudioPlayer` drives the engine instead of an `HTMLAudioElement`. `playbackClock.ts`, the Web Audio level chain, and `trimAudition.ts` media handling are removed.

**Verification.** Triage, trim, level match, Autoplay, Loop, and the spectrogram cursor work as before. The redesign's [known issue](../redesign.md#known-issues) about playhead stutter is marked fixed.
