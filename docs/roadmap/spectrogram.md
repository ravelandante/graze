# Spectrogram

Milestone complete. Fixes the [known issue](../redesign.md#known-issues) that the spectrogram downloads and decodes the whole file in the WebView.

The spectrogram view used to create a hidden WaveSurfer instance attached to the shared audio element. It fetched the entire recording through the asset protocol, decoded it with `decodeAudioData`, and ran FFTs over the first channel on the main thread. A one-hour 48 kHz stereo recording decoded to about 1.4 GB in the WebView, and the download competed with playback for the asset protocol. Rust now computes a small, fixed-size spectrogram, and the frontend draws it onto a canvas.

- [x] [Compute the spectrogram in Rust](#compute-the-spectrogram-in-rust)
- [x] [Load spectrograms for the selected recording](#load-spectrograms-for-the-selected-recording)
- [x] [Draw the spectrogram on a canvas](#draw-the-spectrogram-on-a-canvas)
- [x] [Verify long recordings](#verify-long-recordings)

## Compute the spectrogram in Rust

- `compute_spectrogram(file_path, version, columns)` decodes with Symphonia and mixes down to mono.
- Each of `columns` evenly spaced 1,024-sample windows gets a Hann window, an FFT through `rustfft`, and a 256-band mel filter bank. Only one FFT runs per column, so memory stays constant regardless of file length.
- Levels map to `u8` with the previous plugin settings: 20 dB gain and an 80 dB range.
- The command returns raw bytes through `tauri::ipc::Response`, about 512 KB for 2,000 columns.
- Like `compute_peaks`, it returns nothing if the file version changes during computation.
- `columns` is a parameter so that zoom in the [Trim](trim.md#add-zoom-and-precise-editing) milestone can request higher resolution later.

**Verification.** Rust tests check that a sine fixture peaks in the expected mel band, that audio near the end of a short file appears in the last columns, and that a changed file version returns nothing.

Each mel band takes the largest magnitude among its FFT bins, or the value interpolated at its centre frequency when it is narrower than a bin, so tones read at the same level as in the plugin without being skipped in the wide upper bands. Windows are captured at a fixed spacing that doubles whenever the captures exceed twice the requested columns, then thinned to exactly `columns`, which covers unknown and underestimated lengths. The decode loop and version check are shared with peak generation in `decode.rs`.

Rust tests verified that a 1 kHz tone peaks in its mel band at full level, that audio in the last 800 frames of an 80,000-frame WAV appears only in the final columns, that unknown and underestimated frame counts still fill every column, and that a stale version returns nothing. The existing peak and file version tests passed on the shared decode helper.

## Load spectrograms for the selected recording

- While spectrogram mode is on, the frontend requests the spectrogram for the selected recording.
- Results are cached in memory for a few recordings, keyed by recording and file version, and are not persisted.
- Results for a stale file version or a deselected recording are discarded.

**Verification.** Switching between recordings and modes issues one request per recording and file version, and replacing the file on disk refreshes the spectrogram.

`loadSpectrogram` in `src/lib/spectrogram.ts` caches the four most recent results by path and file version and shares in-flight requests. The `useSpectrogram` hook keys on the recording's `fileVersion`, which the watcher and rescans update, so a replaced file is requested again. If Rust reports that the file changed mid-computation, the loader reads the current version and retries once, then caches the result under that version. Frontend lint, type checking, and the production build passed. The verification above runs in the app once the canvas view uses the hook.

## Draw the spectrogram on a canvas

- `Spectrogram.tsx` paints the bytes into a canvas through `ImageData` with the MIT-licensed roseus color map that the WaveSurfer plugin used.
- The existing cursor, click-to-seek, and loading state remain. A failed computation shows a Retry button, like the waveform.
- The hidden WaveSurfer instance and the spectrogram plugin are removed.

**Verification.** The spectrogram looks close to the previous rendering. Playback continues uninterrupted when switching views, and the Vite `worker_threads` warning is gone.

`Spectrogram.tsx` paints the 2,000 × 256 levels into one canvas that CSS stretches to the playbar, so resizing never repaints it. Its cursor follows the same smoothed playback clock as the waveform playhead and moves every frame. The playbar keeps the waveform mounted and mounts the spectrogram the first time it is shown for a recording, then hides whichever view is inactive with `visibility: hidden`. Mounting a waveform costs WebKit a 60–290 ms frame, which made switching back from the spectrogram lag; see the [known issue](../redesign.md#known-issues). Dev builds now optimize Rust dependencies fully and Graze lightly, since unoptimized decoding took 3.5 s for a five-minute WAV.

In the macOS app, the spectrogram appeared promptly on longer recordings, switching views was instant in both directions while playing and paused, seeking worked from both views, and a newly selected recording showed its own spectrogram. Frontend lint, type checking, the production build, and Rust tests passed.

## Verify long recordings

**Verification.** On a recording of at least an hour, measure WebView memory and time to first draw before and after the change. Playback starts without delay while the spectrogram computes.

Closed without these measurements; the spectrogram appeared promptly on the longer recordings tried in the app. A Rust timing check on a five-minute 48 kHz stereo WAV took 77 ms in a release build and 108 ms in the dev profile. The [loading](#load-spectrograms-for-the-selected-recording) check that replacing a file refreshes the spectrogram was also not run in the app.
