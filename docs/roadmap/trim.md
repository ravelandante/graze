# Trim

Milestone complete. Part of the [redesign](../redesign.md#trim).

Trim has one meaning: cutting the file. While a recording is being trimmed, the region is a pending edit that playback can loop and audition. Committing writes the cut into the file in place.

- [x] [Prototype the trim strip](#prototype-the-trim-strip)
- [x] [Set trim points from the keyboard and the waveform](#set-trim-points-from-the-keyboard-and-the-waveform)
- [x] [Add audition helpers](#add-audition-helpers)
- [x] [Add zoom and precise editing](#add-zoom-and-precise-editing)
- [x] [Commit trims in place](#commit-trims-in-place)
- [x] [Apply fades at cut points](#apply-fades-at-cut-points)
- [x] [Keep untrimmed originals when enabled](#keep-untrimmed-originals-when-enabled)

## Prototype the trim strip

Use layout A, a compact strip attached to the bottom of the waveform. The in and out controls sit on one row with their timestamps. Preview and Clear sit at the trailing end. Loop stays in the bottom-right playback controls. The trim strip stays visible with its controls disabled in the spectrogram view, so switching views preserves the playbar height.

The timestamps look like plain text. Click a value and type to edit it in place. Enter or leaving the timestamp applies the edit, and Escape cancels it.

The prototype's Preview button plays from the in point to the out point, with brief fades at both ends.

The three layouts and the chosen refinement are on the local `prototype/trim-strip` branch.

## Set trim points from the keyboard and the waveform

- `I` and `O` set the in and out points at the playhead.
- Dragging across empty waveform creates a region. Dragging an edge adjusts it. The marker line aligns with the region at the start and end of the waveform. Clicking still seeks.
- The region model holds a list of regions with one used for now, so that splitting into takes can extend it later.

**Verification.** Set points while playing, while paused, and in reverse order. Clicking without dragging seeks and leaves the region unchanged.

## Add audition helpers

- **Preview** plays from the in point to the out point, with 10 ms fades shortened for very short regions. The waveform fill and playhead follow the same position.
- The bottom-right **Loop** control or `L` toggles repetition for Preview and regular playback. Buffered previews repeat without reloading the clip. Longer clips stream.
- Dragging leaves the preview playing. On release, keep playing from the same position if it is inside the updated region, or stop if it is outside.
- `Shift+I` and `Shift+O` jump to the in and out points and play a short preview around the cut.

**Verification.** Checked the preview boundaries and fade envelope on a PCM fixture. Checked both shortcut spans near the file boundaries, drag-release behavior, and waveform fill in Chromium. In the macOS desktop WebView, verified that the cached clip loads through the asset protocol and that a single Web Audio source repeats it without reloading.

## Add zoom and precise editing

- Pinch or `⌘` + scroll zooms the waveform around the pointer. Scroll to pan while zoomed. The zoomed view replaces the full waveform and renders fresh peaks from the visible audio range at close zoom levels.
- Click either timestamp to type a new time in place. Keep the plain-text appearance while editing.
- Focusing a timestamp or waveform marker highlights the timestamp and thickens the marker line. Arrow keys move it by approximately one pixel at the current zoom, rounded to the nearest millisecond with a minimum of 1 ms.

**Verification.** In Chromium, zoomed into a ten-minute WAV fixture and placed a pending trim edge within 1 ms of its transient after a keyboard nudge. Verified timestamp apply and cancel, zoomed seeking, marker dragging, linked focus highlights, and smaller nudges at closer zoom levels. A screenshot check confirms the full-waveform playhead disappears during zoom and returns on zoom-out. A Rust fixture test checks that the native range decoder locates the transient in the correct 1 ms bucket.

## Commit trims in place

- In the Inbox, `K` commits the pending trim and keeps the recording.
- In the Inbox and Library, **Apply trim** commits the pending trim and leaves the recording in the current view.
- Cuts are sample-accurate for PCM WAV, reusing the existing trim exporter, and use format-appropriate boundaries for MP3.
- The BWF time reference is shifted by the trim start so that Recorded at stays correct.
- Embedded metadata, `bext`, and other untouched chunks are preserved.
- The file is written to a temporary file, validated, and then replaces the source. Graze records the new file version so that the watcher and relinking treat it as the same recording.
- Peaks and loudness are recomputed for the new file version.

**Verification.** Verified the first sample, frame count, preserved chunks, and shifted BWF time reference across midnight on a WAV fixture. A tagged MP3 cut decoded to the requested length. The Chromium fixture exercised Inbox `K` and **Apply trim** in both views with FFmpeg, SQLite, and mocked native file replacement. Inbox **Apply trim** kept the recording selected and in the Inbox. The recording kept its ID, collections, and tags, and playback, peaks, and loudness refreshed for the new version. A failed write left the file intact and the trim pending for retry.

## Apply fades at cut points

Committed trims apply a linear fade-in at the in point and a linear fade-out at the out point. The length defaults to 10 ms and is set in Settings → Editing, where 0 turns fades off. Short cuts cap each fade at half the distance between the first and last samples.

**Verification.** The Chromium fixture checked the 10 ms and 25 ms fade envelopes on a constant-tone WAV using FFmpeg and mocked native file replacement. A value of 0 preserved the retained PCM samples byte for byte. The fixture also checked that Settings retains the value when reopened. Headless export checks confirmed the fade is shortened on an eight-sample WAV and the MP3 fades attenuate both ends while preserving the decoded length.

## Keep untrimmed originals when enabled

A setting in Settings → Editing, off by default, saves the untrimmed original to `<library folder>/Originals/`, which the scanner excludes. When it is off, the original goes to the macOS Trash. Graze preserves the original before replacing the recording, so a failed archive or Trash operation leaves the trim pending for retry.

**Verification.** A native WAV fixture preserved the original byte for byte in `Originals/` under a collision-safe name and left the source intact when an existing file blocked the archive. Scanner tests confirmed that `Originals/` is excluded from recursive scans and explicit path updates. A separate native macOS fixture verified the original bytes in the Trash. Chromium verified that the setting defaults to off, persists when reopened, and sends the correct destination for Inbox and Library trims.
