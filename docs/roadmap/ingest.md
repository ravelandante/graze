# Ingest

Milestone not started. Part of the [redesign](../redesign.md#ingest).

**Naming.** The UI calls this feature **Import**, not Ingest, for example the "Import…" button and its dialog. "Ingest" is only the milestone's working name.

Copying files into a library folder in Finder always works. Ingest adds duplicate protection, which Finder cannot provide when a card is dumped twice before it is wiped.

- [ ] [Copy new recordings from a source](#copy-new-recordings-from-a-source)
- [ ] [Skip recordings that were already ingested](#skip-recordings-that-were-already-ingested)
- [ ] [Offer to eject the card](#offer-to-eject-the-card)

## Copy new recordings from a source

**Ingest…** picks a card or any folder and copies its audio files into a subfolder of the default library folder, `Ingest/<yyyy-mm-dd>/` by default and configurable in Settings → Ingest and Organise. The source is never modified or referenced afterwards. Copied files arrive in the Inbox. The empty Inbox call to action opens Ingest.

**Verification.** Ingest a folder with nested files and confirm that every file copies once, appears in the Inbox, and the source is unchanged. A failure partway through leaves no partial files.

## Skip recordings that were already ingested

Before copying, compare each source file with library recordings, including rejected ones, using the relinking fingerprint. Show how many files are new and how many are skipped.

**Verification.** Ingest the same card twice and confirm that the second run copies nothing. A file that was trimmed after the first ingest is still detected as already ingested.

## Offer to eject the card

When the source is a removable volume, offer to eject it after a successful ingest.

**Verification.** Eject succeeds for a mounted card and is not offered for a regular folder.
