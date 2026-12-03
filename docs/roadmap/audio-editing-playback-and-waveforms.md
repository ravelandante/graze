# Audio editing, playback, and waveforms

Milestone complete.

- [x] [Preserve the intended PCM format when normalizing](#preserve-the-intended-pcm-format-when-normalizing)
- [x] [Export accurate trims and register completed exports](#export-accurate-trims-and-register-completed-exports)
- [x] [Generate peaks across the whole recording](#generate-peaks-across-the-whole-recording)
- [x] [Match playback to the displayed queue and persisted trim](#match-playback-to-the-displayed-queue-and-persisted-trim)

## Preserve the intended PCM format when normalizing

Graze probes the input with FFprobe, checks the FFmpeg analysis exit status, and uses the same output format for two-pass and single-pass normalization. PCM WAV exports retain the source codec and sample rate. Compressed WAV input uses a 16-bit PCM export preset at the source sample rate. Graze verifies the output codec, sample rate, channel count, and PCM bit depth before reporting success. FFprobe must be available on the same PATH as FFmpeg.

FFmpeg fixtures verified codec, bit depth, sample rate, and loudness on 24-bit, 44.1 kHz and 16-bit, 32 kHz PCM through the two-pass path, and 32-bit float, 48 kHz PCM through the fallback path. A failed analysis prevented the export. Frontend lint and the production build passed.

## Export accurate trims and register completed exports

Graze validates trim ranges against the probed stream and rounds each marker to the nearest sample. PCM WAV exports retain the source format and are checked for the expected frame count. MP3 trims decode and re-encode the selected samples with gapless playback metadata. Both trim and normalize publish the verified audio under an available filename and explicitly register it through the serialized library scan.

A WAV fixture returned sample 808 first and exactly 1,008 frames. An MP3 trim decoded to the requested length. A SQLite fixture with mocked Tauri IPC ran duplicate trims and normalizations inside and outside a watched folder and verified one row per export and unchanged source files. A Rust test verified simultaneous publication with a pre-existing filename. Rust tests, frontend lint, and the production build passed.

## Generate peaks across the whole recording

Graze decodes through the end of the stream and retains a final partial bucket. When the frame count is unknown or too low, it merges adjacent buckets to keep at most 2,000 peaks per channel. The cache key includes the peak algorithm version, so older waveforms are regenerated through the existing queue.

A 3,999-frame WAV with audio only in its final frame produced a peak in the final bucket. Rust tests checked tail coverage and per-channel peaks across multiple bucket merges with unknown and underestimated frame counts. A SQLite fixture rejected the legacy cache and read back the replacement. Rust tests, frontend lint, and the production build passed.

## Match playback to the displayed queue and persisted trim

Next and Auto-advance use the filtered and sorted table order. Both can start playback with Autoplay disabled. Media events drive the play button, and rejected play requests are handled. Saved trim markers bound playback and seeks. Stop and Loop return to the trim start.

Chromium and macOS WKWebView fixtures verified sorted and filtered playback, automatic advancement with Autoplay off, and trim-aware Stop, seek, and Loop. Chromium also verified live trim edits, playback in spectrogram mode, and recovery from a failed media load without an unhandled rejection. Both fixtures used the app frontend with mocked Tauri IPC. Frontend lint and the production build passed.
