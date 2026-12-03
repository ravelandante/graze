# Level match

Milestone not started. Part of the [redesign](../redesign.md#level-match).

Level match replaces Normalize. Files are never modified, because the true level of a field recording is information worth keeping.

- [ ] [Compute loudness in the peak pass](#compute-loudness-in-the-peak-pass)
- [ ] [Add the Level match toggle](#add-the-level-match-toggle)

## Compute loudness in the peak pass

The Rust peak generator also computes integrated loudness during the same decode. The value is stored with the peaks, keyed by file version, so that a committed trim recomputes it.

**Verification.** Compare the stored loudness with FFmpeg's `ebur128` on representative fixtures. A file version change recomputes it.

## Add the Level match toggle

A Level match toggle next to Loop, on by default, sets playback gain so each recording reaches a common target. The target is set in Settings → Playback. Gain is capped at +12 dB and limited so boosted peaks do not clip. Hovering the toggle shows the current gain.

**Verification.** Quiet and loud fixtures play at similar levels. A near-silent fixture stops at the cap. A boosted fixture does not clip. Turning the toggle off plays the file at its true level.
