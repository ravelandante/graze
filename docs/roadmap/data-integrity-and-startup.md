# Data integrity and startup

- [x] [Preserve Broadcast Wave metadata when saving tags](#preserve-broadcast-wave-metadata-when-saving-tags)
- [x] [Keep bulk removal within the intended selection](#keep-bulk-removal-within-the-intended-selection)
- [ ] [Make database initialization safe for concurrent callers](../roadmap.md#high--make-database-initialization-safe-for-concurrent-callers)

## Preserve Broadcast Wave metadata when saving tags

The RIFF/WAVE writer replaces title and comment in `LIST/INFO` and copies the other chunks directly. It validates the edited tags in a unique temporary file before replacing the source. The Save button stays available after a failed write.

The Rust fixtures verify tag replacement and clearing, byte-for-byte preservation of audio and untouched metadata, tag visibility when the source INFO list follows audio, and cleanup after a validation failure. A frontend check with a mocked file write verified that a failed save leaves the draft pending and retrying applies it. Frontend lint and the production build passed.

## Keep bulk removal within the intended selection

Shift-click follows the displayed row order. Filtering out the anchor ends the range. The context menu applies removal and collection edits to selected rows that were visible when it opened and are still visible when an action runs. Bulk removal shows the affected row count.

A headless browser fixture verified sorted ranges in both directions, anchor reset, menu targeting, and the removal count. Replaying the resulting database writes against SQLite verified that a hidden selected recording retained its row, trim bounds, and collection membership. Frontend lint and the production build passed.
