# Data integrity and startup

- [x] [Preserve Broadcast Wave metadata when saving tags](#preserve-broadcast-wave-metadata-when-saving-tags)
- [ ] [Keep bulk removal within the intended selection](../roadmap.md#high--keep-bulk-removal-within-the-intended-selection)
- [ ] [Make database initialization safe for concurrent callers](../roadmap.md#high--make-database-initialization-safe-for-concurrent-callers)

## Preserve Broadcast Wave metadata when saving tags

The RIFF/WAVE writer replaces title and comment in `LIST/INFO` and copies the other chunks directly. It validates the edited tags in a unique temporary file before replacing the source. The Save button stays available after a failed write.

The Rust fixtures verify tag replacement and clearing, byte-for-byte preservation of audio and untouched metadata, tag visibility when the source INFO list follows audio, and cleanup after a validation failure. A frontend check with a mocked file write verified that a failed save leaves the draft pending and retrying applies it. Frontend lint and the production build passed.
