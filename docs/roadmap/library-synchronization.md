# Library synchronization

- [x] [Reconcile watched folders after filesystem changes](#reconcile-watched-folders-after-filesystem-changes)
- [ ] Refresh known paths on re-import and rescan
- [ ] Import embedded MP3 tags

## Reconcile watched folders after filesystem changes

Graze registers each watch before scanning the folder. Batches of native path events are processed in order against the current filesystem. Reconciliation checks both rename endpoints and known descendants of affected directories. The old paths become missing, discovered files are imported, and modified files are checked for waveform changes.

The native macOS fixture delivered creation immediately after watch registration, both sides of a rename, a content overwrite, and directory moves into and out of the watch. Rust tests verified event filtering and reconciliation of a moved directory. A SQLite fixture with mocked Tauri IPC verified one row for a file created during scanning, serialized updates, and filtering outside watched roots. Frontend lint and the production build passed.
