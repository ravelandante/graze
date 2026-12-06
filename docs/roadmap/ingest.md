# Ingest

Milestone in progress. Part of the [redesign](../redesign.md#ingest).

**Naming.** The UI calls this feature **Import**, not Ingest, for example the "Import…" button and its dialog. "Ingest" is only the milestone's working name.

Copying files into a library folder in Finder always works. Ingest adds duplicate protection, which Finder cannot provide when a card is dumped twice before it is wiped.

- [x] [Copy new recordings from a source](#copy-new-recordings-from-a-source)
- [x] [Skip recordings that were already ingested](#skip-recordings-that-were-already-ingested)
- [ ] [Offer to eject the card](#offer-to-eject-the-card)

## Copy new recordings from a source

**Import…** opens a folder picker from Inbox or Library. Graze copies WAV and MP3 files from the selected folder and its subfolders into `Ingest/<yyyy-mm-dd>/` inside the default library folder. Set a different relative destination in **Settings → Ingest and Organise**. Use `{date}` for the local import date.

Files from subfolders share the same destination. Matching filenames get numbered suffixes. The source stays untouched and imported recordings appear in the Inbox.

**Verification.** Rust tests cover recursive copies, filename collisions including missing catalogue paths, new Inbox rows, unchanged source files, and cleanup when a copy fails.

## Skip recordings that were already ingested

The Import dialog shows the number of new recordings and duplicates before copying. It compares the relinking fingerprint against recordings across the library, including rejected recordings, and skips repeated files within the selected folder. Graze keeps each recording’s original fingerprint alongside its current one so a trim preserves duplicate detection. For existing catalogue rows, the upgrade starts with the fingerprint available at the time of upgrade.

**Verification.** The Rust integration test imports a nested source folder, rejects one recording, commits a trim to another, and verifies that importing the same folder again copies nothing. It also checks that a stale preview must be refreshed.

## Offer to eject the card

When the source is a removable volume, offer to eject it after a successful ingest.

**Verification.** Eject succeeds for a mounted card and is not offered for a regular folder.
