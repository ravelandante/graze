# Graze roadmap

This roadmap captures the 14 correctness and performance findings from the December 2026 audit of the working tree, including the incremental scan changes.

[Implementation progress](roadmap/README.md)

**Recommended order.** First, protect source metadata, prevent bulk removal from affecting the wrong recordings, and make startup database initialization reliable. Next, fix library synchronization and audio correctness. For large libraries, prioritize table virtualization, then reduce the work done by imports, waveform generation, and bulk operations.

## Data integrity and startup

### High — Preserve Broadcast Wave metadata when saving tags

- **Status.** Complete. [Implementation and verification](roadmap/data-integrity-and-startup.md#preserve-broadcast-wave-metadata-when-saving-tags)
- **Issue.** The FFmpeg remux drops the WAV's `bext` chunk. Saving a title and comment can erase the recorder time reference and other BWF metadata from the original file while Graze continues to show the old values from SQLite. [Metadata write](../src/lib/audio.ts#L57) · [Library update](../src/store/library.ts#L336)
- **Fix.** Preserve the original `bext` and other untouched chunks. Write to a unique temporary file, validate the result before replacing the source, and keep the edit pending if saving fails.
- **Verification.** The audit reproduced loss of `bext` with a BWF fixture. Add a regression check that compares the source and saved chunks and confirms title and comment changes persist.

### High — Keep bulk removal within the intended selection

- **Status.** Complete. [Implementation and verification](roadmap/data-integrity-and-startup.md#keep-bulk-removal-within-the-intended-selection)
- **Issue.** Shift-click follows the input order while the table displays sorted rows. Filtering can leave hidden recordings selected, and bulk removal submits the full selection. Deleting a recording row also removes its trim edits and collection memberships. [Table](../src/components/recordings/RecordingTableView.tsx#L120) · [Selection](../src/hooks/useRecordingSelection.ts#L24) · [Context menu](../src/components/recordings/RecordingContextMenu.tsx#L88)
- **Fix.** Calculate ranges from the displayed row order, reset anchors that leave the results, and limit context-menu actions to the visible selection. Show the affected count for bulk removal.
- **Verification.** The audit reproduced incorrect sorted ranges and an empty selection after the anchor was filtered out. Verify that removing visible rows leaves hidden rows and their edits and memberships intact.

### High — Make database initialization safe for concurrent callers

- **Status.** Complete. [Implementation and verification](roadmap/data-integrity-and-startup.md#make-database-initialization-safe-for-concurrent-callers)
- **Issue.** `getDb()` exposes the database handle before migrations finish. Parallel callers can query tables that have yet to be created or start separate migrations. [Database initialization](../src/lib/db.ts#L4) · [Startup queries](../src/store/library.ts#L110)
- **Fix.** Cache and await a single initialization promise, clear it on failure so callers can retry, and surface initialization errors. Version migrations and verify upgrades from older schemas.
- **Verification.** A controlled interleaving against SQLite reproduced `no such table: collections`. Exercise parallel startup against a fresh database and an older database, plus a failed migration followed by a retry.

## Library synchronization

### Medium — Reconcile watched folders after filesystem changes

- **Status.** Complete. [Implementation and verification](roadmap/library-synchronization.md#reconcile-watched-folders-after-filesystem-changes)
- **Issue.** The watcher handles create and remove events only, which leaves rename, move, and modification events uncovered. Adding a folder also scans before registering the watch, creating a gap in which new files can be missed. [Watcher](../src-tauri/src/watcher.rs#L25) · [Watch registration](../src/store/library.ts#L169)
- **Fix.** Register the watch before scanning. Reconcile the current state of affected paths, including both sides of renames and changes involving subdirectories. Serialize updates so older events cannot overwrite newer state.
- **Verification.** Exercise rename, move, overwrite, and subtree changes through the native watcher. Create a file during watch registration and confirm it appears exactly once.

### Medium — Refresh known paths on re-import and rescan

- **Status.** Complete. [Implementation and verification](roadmap/library-synchronization.md#refresh-known-paths-on-re-import-and-rescan)
- **Issue.** Startup skips known paths, and explicit re-import discards updated metadata when the path already exists. A replacement file can retain old tags, duration, waveform peaks, and a false missing status. [Scan](../src/store/library.ts#L79) · [Insert](../src/lib/db.ts#L184) · [Incremental scan plan](plans/02-incremental-startup-scan.md)
- **Fix.** Compare modification time and size on rescan. Upsert file-derived fields and presence while retaining the recording ID, collections, and edits. Invalidate peaks when the audio changes.
- **Verification.** The audit reproduced stale title, duration, and missing status in SQLite. Replace and re-import a file, then check that metadata, presence, and peaks refresh and the recording retains its collections and edits.

### Medium — Import embedded MP3 tags

- **Status.** Complete. [Implementation and verification](roadmap/library-synchronization.md#import-embedded-mp3-tags)
- **Issue.** The metadata extractor skips the tags returned separately by Symphonia's probe. A tagged MP3 fixture imported with null title, artist, and comment. [Metadata extraction](../src-tauri/src/metadata.rs#L159)
- **Fix.** Read tags from both probe and format metadata with defined precedence. Refresh existing MP3 rows whose tags were missed.
- **Verification.** Check the extracted values for tagged MP3 and RIFF WAV fixtures, including a fixture with conflicting tag sources.

## Audio editing, playback, and waveforms

### Medium — Preserve the intended PCM format when normalizing

- **Status.** Complete. [Implementation and verification](roadmap/audio-editing-playback-and-waveforms.md#preserve-the-intended-pcm-format-when-normalizing)
- **Issue.** The tested two-pass command converted a 24-bit, 44.1 kHz WAV to 16-bit, 192 kHz. The fallback independently forces 48 kHz. [Normalize command](../src/lib/audio.ts#L12)
- **Fix.** Set the output codec and sample rate from the source or an explicit export preset. Check that the analysis pass succeeded and verify the output format before reporting success.
- **Verification.** Check codec, bit depth, sample rate, and loudness on representative inputs through both command paths.

### Medium — Export accurate trims and register completed exports

- **Status.** Complete. [Implementation and verification](roadmap/audio-editing-playback-and-waveforms.md#export-accurate-trims-and-register-completed-exports)
- **Issue.** WAV stream copy can miss both requested boundaries. In the audit, a cut expected to start at sample 808 and return 1,008 frames started at 1,024 and returned 1,024 frames. Trim and normalize also depend on the watcher to discover the new file, so exports outside watched folders stay off the list. [Trim command](../src/lib/audio.ts#L92) · [Export actions](../src/store/library.ts#L369) · [Trim spec](../.scratch/persisted-trim/spec.md)
- **Fix.** Validate trim ranges and cut PCM WAV by sample index. Use format-appropriate boundaries for MP3. Generate collision-safe filenames and explicitly import each completed export.
- **Verification.** Assert the first sample and frame count on a WAV fixture. Export twice inside and outside watched folders and verify that each output is registered once and the source is intact.

### Medium — Generate peaks across the whole recording

- **Status.** Complete. [Implementation and verification](roadmap/audio-editing-playback-and-waveforms.md#generate-peaks-across-the-whole-recording)
- **Issue.** Peak generation rounds the bucket size down and stops when it reaches 2,000 buckets, which can omit the end of a recording. A 3,999-sample WAV with audio only after sample 2,000 produced a flat waveform in the audit. [Peak generation](../src-tauri/src/lib.rs#L47)
- **Fix.** Aggregate the entire stream with proportional buckets or merge buckets as needed to bound memory. Version the cache so existing truncated waveforms are regenerated.
- **Verification.** Include a fixture with audio near the end of a short file and verify waveform coverage when the frame count is unknown.

### Medium — Match playback to the displayed queue and persisted trim

- **Status.** Complete. [Implementation and verification](roadmap/audio-editing-playback-and-waveforms.md#match-playback-to-the-displayed-queue-and-persisted-trim)
- **Issue.** Next and Auto-advance use the unsorted list. With Autoplay off, Auto-advance can select the next track without starting it. Manual Play leaves rejections unhandled, and playback ignores persisted trim bounds. [Queue input](../src/App.tsx#L84) · [Playback hook](../src/hooks/useAudioPlayer.ts#L34) · [Trim spec](../.scratch/persisted-trim/spec.md)
- **Fix.** Share the displayed queue with the player. Distinguish explicit playback and Auto-advance from selection-triggered Autoplay, and derive the playing state from media events. Apply persisted trim bounds to playback and seeking.
- **Verification.** Verify playback order with sorting and filtering, Auto-advance with Autoplay off, and a failed media load. Check stop, seek, and loop behavior with persisted trim bounds.

## Large-library performance

### High for large libraries — Virtualize the recordings table

- **Status.** Complete. [Implementation and verification](roadmap/large-library-performance.md)
- **Issue.** The table used to render every filtered row, filter on each keystroke, and update React state on every mousemove during column resizing. [Search](../src/App.tsx) · [Table](../src/components/recordings/RecordingTableView.tsx)
- **Fix.** Virtualize rows, defer filtering, and apply column sizing through shared CSS variables or frame-throttled updates.
- **Verification.** Measure rendered row count, typing latency, and resize responsiveness on a representative large library. Check sorting, range selection, and drag-to-collection after virtualization.

### Medium — Make import and watcher updates proportional to the batch

- **Status.** Complete. [Implementation and verification](roadmap/large-library-performance.md#use-path-sets-for-batch-lookups)
- **Issue.** Import and watcher handlers compared every recording against every affected path and could reload the full library. A synthetic lookup with 20,000 recordings and 20,000 paths took about 920 ms for the nested comparison and 3 ms with a `Set`. Startup also extracted metadata for known paths and repeated work across overlapping folders. [Library updates](../src/store/library.ts) · [Startup scan](../src-tauri/src/scan.rs)
- **Fix.** Build a path `Set` once per batch, return affected rows from SQLite, and patch the store. Reuse the known paths already loaded at startup and deduplicate overlapping folder listings.
- **Verification.** Compare elapsed time, IPC calls, and rows read for a small watcher batch and a large import. Confirm overlapping watched folders process each path once.

### Medium — Limit and deduplicate waveform work

- **Status.** Complete. [Implementation and verification](roadmap/large-library-performance.md#share-one-bounded-waveform-queue)
- **Issue.** Peak computation requests used to start separate two-worker queues and recompute cached peaks. Opening a recording with uncached peaks could also trigger a separate full-file WebView decode. [Peak scheduler](../src/store/audio.ts) · [Waveform loading](../src/components/player/Waveform.tsx)
- **Fix.** Use one bounded queue keyed by recording and file version. Prioritize the selected recording, share in-flight work, and update the waveform when computed peaks arrive.
- **Verification.** Trigger overlapping imports and select a pending recording. Confirm that concurrency stays bounded, one job runs per file version, and the selection gets priority.

### Medium — Batch bulk deletion and collection edits

- **Status.** Complete. [Bulk recording deletion](roadmap/large-library-performance.md#batch-bulk-recording-deletion) · [Collection edits](roadmap/large-library-performance.md#batch-collection-edits)
- **Issue.** Bulk recording deletion and collection edits used to issue one SQL call per recording. A failure midway could leave SQLite partially updated while the UI still showed the previous state. [Bulk operations](../src/store/library.ts)
- **Fix.** Use set-based SQL. Where several statements are needed, run them in a Rust-side transaction and patch the UI after commit.
- **Verification.** Measure database calls for a large selection and inject a failure mid-operation to verify that the database and UI stay consistent.

## Audit verification

Frontend lint and production build passed. The Rust test command passed with zero tests. The audit used temporary SQLite, Rust, FFmpeg, and frontend harnesses for the reproductions above. Native watcher delivery, end-to-end desktop interaction, and large-library UI responsiveness remain to be verified.

## Playback, browsing, and UI reliability

- **Status.** In progress. [Milestone and verification criteria](roadmap/playback-browsing-and-ui-reliability.md)
- **Scope.** Keep playback and recording selection aligned, isolate map failures, preserve unsaved catalogue edits, fix keyboard focus and shortcuts, and reduce background waveform updates to the recordings list. The follow-up audit reviewed `4f1f158`.

## Issues

- **Replay after a trim ends.** Resolved. Playback stops at the end of the trim segment as expected. Pressing Play again should start playback from the beginning of the segment, but it did not because the stop position could read just short of the trim end.
- **Playhead stutter on playback start.** Resolved. When playback starts from any point in a file, the playhead moves, briefly pauses, then continues smoothly. WebKit's `currentTime` runs ahead at playback start and then freezes for 60–300 ms to resync. The waveform playhead now follows a smoothed clock that slows down through the freeze instead of stopping. This is a workaround; see [native playback](redesign.md#parked-ideas) for the proper fix.
- **Playback interruption when switching views.** Resolved. Switching between waveform and spectrogram while a clip is playing briefly paused the audio before it resumed. Each view seeked the shared audio element to its current position when it became ready, and every seek stopped the audio for 80–270 ms. The views now seek only while paused.
- **White space when overscrolling.** Resolved. Scrolling past the top or bottom of the main screen revealed white space, as seen when using a trackpad on macOS. The WebView rubber-banded the whole page and showed the unstyled `html` and `body` background. The page no longer bounces and its background matches the app; inner scroll areas keep their native bounce.
