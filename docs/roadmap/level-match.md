# Level match

Milestone in progress. Part of the [redesign](../redesign.md#level-match).

Level match replaces Normalize. Files are never modified, because the true level of a field recording is information worth keeping.

- [x] [Compute loudness in the peak pass](#compute-loudness-in-the-peak-pass)
- [ ] [Add the Level match toggle](#add-the-level-match-toggle)

## Compute loudness in the peak pass

The Rust peak generator also measures integrated EBU R128 loudness during the same decode, using the `ebur128` crate. `loudness_lufs` is saved and cleared together with the peaks, so it is valid only while `peaks_version` matches the file version, and a committed trim recomputes it. Files that are silent or too short to gate store no loudness. The FFmpeg measurement that trim commits used to run is gone.

**Verification.** Rust tests measure a 1 kHz sine at −20 dBFS as −23.0 LUFS and silence as no loudness. On five WAV and three MP3 recordings, the stored values matched FFmpeg's `ebur128` to within 0.05 LU for WAV and 0.2 LU for MP3, where the decoders differ slightly.

## Add the Level match toggle

A Level match toggle next to Loop, on by default, sets playback gain so each recording reaches a common target. The target is set in Settings → Playback. Gain is capped at +12 dB and limited so boosted peaks do not clip. Hovering the toggle shows the current gain.

**Verification.** Quiet and loud fixtures play at similar levels. A near-silent fixture stops at the cap. A boosted fixture does not clip. Turning the toggle off plays the file at its true level.
