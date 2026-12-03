# Data integrity and startup

Milestone complete.

- [x] [Preserve Broadcast Wave metadata when saving tags](#preserve-broadcast-wave-metadata-when-saving-tags)
- [x] [Keep bulk removal within the intended selection](#keep-bulk-removal-within-the-intended-selection)
- [x] [Make database initialization safe for concurrent callers](#make-database-initialization-safe-for-concurrent-callers)

## Preserve Broadcast Wave metadata when saving tags

The RIFF/WAVE writer replaces title and comment in `LIST/INFO` and copies the other chunks directly. It validates the edited tags in a unique temporary file before replacing the source. The Save button stays available after a failed write.

The Rust fixtures verify tag replacement and clearing, byte-for-byte preservation of audio and untouched metadata, tag visibility when the source INFO list follows audio, and cleanup after a validation failure. A frontend check with a mocked file write verified that a failed save leaves the draft pending and retrying applies it. Frontend lint and the production build passed.

## Keep bulk removal within the intended selection

Shift-click follows the displayed row order. Filtering out the anchor ends the range. The context menu applies removal and collection edits to selected rows that were visible when it opened and are still visible when an action runs. Bulk removal shows the affected row count.

A headless browser fixture verified sorted ranges in both directions, anchor reset, menu targeting, and the removal count. Replaying the resulting database writes against SQLite verified that a hidden selected recording retained its row, trim bounds, and collection membership. Frontend lint and the production build passed.

## Make database initialization safe for concurrent callers

Database callers share one promise that waits for the SQLite migration and the SQL plugin connection. Rust applies the baseline schema and legacy column upgrades in one transaction and records the schema version with SQLite's `user_version`. A failed initialization clears the promise and shows a startup error with a Retry button.

Rust tests verified concurrent opens on fresh and unversioned databases, preservation of collection membership, trim bounds and waveform peaks, and rollback followed by a successful retry. A headless browser fixture with mocked Tauri IPC verified that parallel queries wait for one initialization and that the Retry button recovers from migration and connection failures. Frontend lint and the production build passed.
