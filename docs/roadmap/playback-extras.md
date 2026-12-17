# Playback extras

Milestone in progress. Part of the [improvements](../improvements.md#playback-extras).

Features that the [native engine](native-playback.md) makes possible but that are not needed to replace the media element.

- [x] [Choose the output device](#choose-the-output-device)
- [ ] [Preview with varispeed and pitch](#preview-with-varispeed-and-pitch)
- [ ] [Scrub on the waveform](#scrub-on-the-waveform)

## Choose the output device

Settings → Playback lists output devices, with the system default first. Graze follows the system default unless one is chosen. The choice is kept across launches, and a chosen device that is not connected is listed as such and the default plays instead. Choosing a device while a recording plays carries on from the same point on the new device, converted to its sample rate and channels.

Unplugging the chosen device pauses playback, as unplugging headphones does, and moves to the system default with a message. It stays on the default until the device is chosen again or Graze relaunches, since audio moving by itself would be a surprise.

**Verification.** Playback moves to the chosen device. Unplugging it falls back to the default.

## Preview with varispeed and pitch

Playback speed and pitch can be changed for preview without affecting the file.

**Verification.** ±12 semitones play at the expected pitch, and resetting returns to normal playback.

## Scrub on the waveform

Dragging the playhead plays the audio under it.

**Verification.** Scrubbing forwards and backwards is audible and stops when the drag ends.
