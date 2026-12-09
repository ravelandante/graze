# Waveform loading

Milestone in progress. Part of the [improvements](../improvements.md#waveforms).

Selecting a recording runs five steps in sequence before its waveform shows:

1. `checkPeakSources` reads the file version.
2. `fetchPeaks` reads the peaks from SQLite as JSON.
3. `Waveform.tsx` waits for the audio element's `loadedmetadata`, although the peaks and duration are already known.
4. WaveSurfer creates a new instance.
5. WebKit spends 60–290 ms rendering it, and WaveSurfer's resize observer then redraws it.

This milestone removes steps from that path and draws the waveform on a canvas that stays mounted.

- [x] [Store peaks as binary](#store-peaks-as-binary)
- [x] [Draw stored peaks before checking the file](#draw-stored-peaks-before-checking-the-file)
- [ ] [Preload neighbouring peaks](#preload-neighbouring-peaks)
- [ ] [Draw the waveform on a canvas](#draw-the-waveform-on-a-canvas)

## Store peaks as binary

Peaks are stored as a blob of little-endian `f32` values instead of JSON text, and `compute_peaks` and `fetchPeaks` pass them as raw bytes through `tauri::ipc::Response`, as the spectrogram does. A migration converts existing rows, behind the database backup taken before migrating.

**Verification.** A Rust test round-trips peaks through the blob format. After migrating a copy of the library, every recording shows the same waveform as before. Reading peaks for a one-hour recording is measured before and after.

## Draw stored peaks before checking the file

`loadPeaks` draws stored peaks immediately and checks the file version afterwards. If the version differs, the peaks are recomputed and replace the drawn waveform, as when the watcher reports a change.

**Verification.** Selecting a recording with stored peaks draws its waveform without waiting on the file check. Replacing the file outside Graze while it is not selected, then selecting it, shows the new waveform once recomputed.

## Preload neighbouring peaks

The peaks of the rows directly above and below the selection, in the current sort and filter, are loaded into the in-memory cache. The neighbour window is defined in one place so that [Native playback](native-playback.md) can preload the same recordings.

**Verification.** Moving with `↑` and `↓` through recordings with stored peaks shows each waveform on the first frame after selection.

## Draw the waveform on a canvas

`Waveform.tsx` draws peaks onto one long-lived canvas, redrawn in place when the selection or size changes, using a drawing routine shared with `ZoomedWaveform.tsx`. The playhead is a separate layer moved each frame. It reads the position from a small position-source interface that the existing playback clock backs until the native engine replaces it. Click-to-seek, split channels, and the trim region keep working. `wavesurfer.js` is removed.

**Verification.** The waveform looks like the previous one for mono and stereo recordings. A Web Inspector Timeline of a selection shows no frame over 30 ms from the waveform. Seeking, looping, trim regions, and switching to the spectrogram and back work as before.
