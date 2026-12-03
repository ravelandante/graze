# Audio editing, playback, and waveforms

- [x] [Preserve the intended PCM format when normalizing](#preserve-the-intended-pcm-format-when-normalizing)
- [ ] Export accurate trims and register completed exports
- [ ] Generate peaks across the whole recording
- [ ] Match playback to the displayed queue and persisted trim

## Preserve the intended PCM format when normalizing

Graze probes the input with FFprobe, checks the FFmpeg analysis exit status, and uses the same output format for two-pass and single-pass normalization. PCM WAV exports retain the source codec and sample rate. Compressed WAV input uses a 16-bit PCM export preset at the source sample rate. Graze verifies the output codec, sample rate, channel count, and PCM bit depth before reporting success. FFprobe must be available on the same PATH as FFmpeg.

FFmpeg fixtures verified codec, bit depth, sample rate, and loudness on 24-bit, 44.1 kHz and 16-bit, 32 kHz PCM through the two-pass path, and 32-bit float, 48 kHz PCM through the fallback path. A failed analysis prevented the export. Frontend lint and the production build passed.
