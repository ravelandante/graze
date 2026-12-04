# Missing files and relinking

Milestone in progress. Part of the [redesign](../redesign.md#missing-files-and-relinking).

This lands before Organise so that moves made in Finder are safe before Graze starts moving files itself.

- [x] [Show offline library folders separately from missing files](#show-offline-library-folders-separately-from-missing-files)
- [ ] [Relink moved files automatically](#relink-moved-files-automatically)
- [ ] [Add Forget for missing recordings](#add-forget-for-missing-recordings)

## Show offline library folders separately from missing files

When a library folder's root is unreachable, such as an unmounted drive, its recordings are offline. They are greyed out but browsable, and their metadata can be edited in the database. Writes to files queue until the folder returns, then a reconcile runs and the queued writes are applied.

**Verification.** In a Chromium fixture backed by SQLite and the native scanner and WAV writer, unmounted a macOS disk image, edited Title, Location, and Tags while offline, and reloaded. No recordings were marked missing while the folder was offline. After remounting, Graze reconciled the folder, preserved the collection membership, and wrote the queued edits into the WAV. A file already absent from the folder returned to missing status. A Rust scan test also covers the offline and return transitions.

## Relink moved files automatically

When a scan finds a new file, it is matched against every missing recording, not only those in the same batch. The fingerprint is file size, duration, and BWF time reference, with a content hash of the first audio block as a tiebreaker. A match relinks the recording and keeps its ID, catalogue, and collections.

**Verification.** Rename a file, move it to another subfolder, move it out and back in, and move it between library folders. Each case keeps one row with its catalogue. Two recordings with identical fingerprints are resolved by the content hash.

## Add Forget for missing recordings

The Library shows a count of missing recordings with the message: *Move the file back into a library folder to relink it, or Forget it.* Forget deletes the row and its catalogue and is offered only for missing recordings. There is no Locate action because it would add files from outside a library folder.

**Verification.** Forget removes only the targeted missing rows. A forgotten file that is later put back returns as a new Inbox recording with its embedded metadata.
