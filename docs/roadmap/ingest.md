# Ingest

Milestone in progress. Part of the [redesign](../redesign.md#ingest).

**Naming.** The UI calls this feature **Import**, not Ingest, for example the "Import…" button and its dialog. "Ingest" is only the milestone's working name.

Copying files into a library folder in Finder always works. Ingest adds duplicate protection, which Finder cannot provide when a card is dumped twice before it is wiped.

- [x] [Copy new recordings from a source](#copy-new-recordings-from-a-source)
- [ ] [Skip recordings that were already ingested](#skip-recordings-that-were-already-ingested)
- [ ] [Offer to eject the card](#offer-to-eject-the-card)

## Copy new recordings from a source

**Import…** opens a folder picker from Inbox or Library. Graze copies WAV and MP3 files from the selected folder and its subfolders into `Ingest/<yyyy-mm-dd>/` inside the default library folder. Set a different relative destination in **Settings → Ingest and Organise**. Use `{date}` for the local import date.

Files from subfolders share the same destination. Matching filenames get numbered suffixes. The source stays untouched and imported recordings appear in the Inbox.

**Verification.** Rust tests cover recursive copies, filename collisions including missing catalogue paths, new Inbox rows, unchanged source files, and cleanup when a copy fails.

## Skip recordings that were already ingested

Before copying, compare each source file with library recordings, including rejected ones, using the relinking fingerprint. Show how many files are new and how many are skipped.

**Verification.** Ingest the same card twice and confirm that the second run copies nothing. A file that was trimmed after the first ingest is still detected as already ingested.

## Offer to eject the card

When the source is a removable volume, offer to eject it after a successful ingest.

**Verification.** Eject succeeds for a mounted card and is not offered for a regular folder.
