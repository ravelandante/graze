# Level match

Milestone in progress. Part of the [redesign](../redesign.md#level-match).

Level match replaces Normalize. Files are never modified, because the true level of a field recording is information worth keeping.

- [x] [Compute loudness in the peak pass](#compute-loudness-in-the-peak-pass)
- [ ] [Add the Level match toggle](#add-the-level-match-toggle)

## Compute loudness in the peak pass

The Rust peak generator also measures integrated EBU R128 loudness during the same decode, using the `ebur128` crate. `loudness_lufs` is saved and cleared together with the peaks, so it is valid only while `peaks_version` matches the file version, and a committed trim recomputes it. Files that are silent or too short to gate store no loudness. The FFmpeg measurement that trim commits used to run is gone.

**Verification.** Rust tests measure a 1 kHz sine at −20 dBFS as −23.0 LUFS and silence as no loudness. On five WAV and three MP3 recordings, the stored values matched FFmpeg's `ebur128` to within 0.05 LU for WAV and 0.2 LU for MP3, where the decoders differ slightly.

## Add the Level match toggle

A Level match toggle next to Loop, on by default, sets playback gain so each recording reaches a common target. The target is set in Settings → Playback, −23 LUFS by default and adjustable from −30 to −14. Gain is capped at +12 dB and limited so boosted peaks do not clip. Hovering the toggle shows the current gain. Normalize, which wrote a sibling file, is removed.

Playback runs through Web Audio: gain, a `DynamicsCompressorNode` limiter at −1 dBFS, a gain that cancels the compressor's built-in makeup gain, and a shaper that holds single-sample clicks under full scale. Gain is also capped so the sample peak, stored with the loudness, drives the limiter by at most 6 dB, so a lone click does not hold back a quiet ambience but is not flattened either. A recording without a measurement plays at unity gain through the limiter. With the toggle off, the limiter is bypassed and the file plays at its true level. Trim auditions use the same gain.

**Verification.** In headless Chromium, a −20 dBFS sine plays at exactly −20, +12, and −6 dB of gain. A full-scale sine boosted by 5 dB peaks at −0.6 dBFS. A single-sample click boosted to +5 dBFS peaks at −0.2 dBFS. With the toggle off, a −0.5 dBFS sine plays unchanged. Still to check in the app: quiet and loud fixtures play at similar levels, a near-silent fixture stops at the cap, and turning the toggle off plays the file at its true level.
