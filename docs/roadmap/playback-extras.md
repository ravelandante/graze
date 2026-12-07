# Playback extras

Milestone not started. Part of the [improvements](../improvements.md#playback-extras).

Features that the [native engine](native-playback.md) makes possible but that are not needed to replace the media element.

- [ ] [Choose the output device](#choose-the-output-device)
- [ ] [Preview with varispeed and pitch](#preview-with-varispeed-and-pitch)
- [ ] [Scrub on the waveform](#scrub-on-the-waveform)

## Choose the output device

Settings → Playback lists output devices, with the system default first. Graze follows the system default unless one is chosen.

**Verification.** Playback moves to the chosen device. Unplugging it falls back to the default.

## Preview with varispeed and pitch

Playback speed and pitch can be changed for preview without affecting the file.

**Verification.** ±12 semitones play at the expected pitch, and resetting returns to normal playback.

## Scrub on the waveform

Dragging the playhead plays the audio under it.

**Verification.** Scrubbing forwards and backwards is audible and stops when the drag ends.
