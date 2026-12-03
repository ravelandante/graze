# Library synchronization

- [x] [Reconcile watched folders after filesystem changes](#reconcile-watched-folders-after-filesystem-changes)
- [x] [Refresh known paths on re-import and rescan](#refresh-known-paths-on-re-import-and-rescan)
- [ ] Import embedded MP3 tags

## Reconcile watched folders after filesystem changes

Graze registers each watch before scanning the folder. Batches of native path events are processed in order against the current filesystem. Reconciliation checks both rename endpoints and known descendants of affected directories. The old paths become missing, discovered files are imported, and modified files are checked for waveform changes. Native paths are mapped back to the saved watched-folder paths when a watch was added through a symlink.

The native macOS fixture delivered creation immediately after watch registration, both sides of a rename, a content overwrite, and directory moves into and out of the watch. Rust tests verified event filtering, reconciliation of a moved directory, and path mapping for symlinked and overlapping watches. A SQLite fixture with mocked Tauri IPC verified one row for a file created during scanning, serialized updates, and filtering outside watched roots. Frontend lint and the production build passed.

## Refresh known paths on re-import and rescan

Graze stores the file version used to extract metadata. Startup, folder rescans, and watcher events probe new and changed files. Explicit re-import rereads the selected files. A batch upsert updates file-derived fields and presence by path, preserving the recording ID, import timestamp, trim edits, and collection memberships. Cached peaks are reused only when their file version matches.

A Rust filesystem fixture verified that overlapping scans deduplicate candidates and that a replacement refreshes its file version and metadata. A SQLite fixture with mocked Tauri IPC verified metadata, presence, and new waveform peaks after re-import and startup rescan. It also verified a concurrent trim edit, retained collection membership, and zero metadata reads for the unchanged file on a warm rescan. Rust tests, frontend lint, and the production build passed.
