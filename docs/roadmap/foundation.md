# Foundation

Milestone complete. Part of the [redesign](../redesign.md#foundation).

- [x] [Start a fresh schema](#start-a-fresh-schema)
- [x] [Add library folders](#add-library-folders)
- [x] [Add first-run setup](#add-first-run-setup)
- [x] [Add the Settings window](#add-the-settings-window)
- [x] [Remove the import entry points and Remove from library](#remove-the-import-entry-points-and-remove-from-library)

## Start a fresh schema

Replace the database with a new file or a schema version that resets it. No migration code is written because the existing library is test data.

- Recordings gain `status` (`inbox`, `library`, `rejected`) separate from presence (`present`, `missing`, `offline`), plus `location`, `mic`, `perspective`, and `notes`. `comment` becomes `notes`.
- Tags get a `tags` table and a many-to-many `recording_tags` table.
- `recording_edits` and the trim bounds columns are dropped.
- Each recording stores the library folder it belongs to.

**Verification.** A fresh launch creates the new schema. Launching with the old database present does not read from it or fail.

## Add library folders

Library folders replace watched folders. Each is scanned recursively and watched. Every newly discovered file starts in `inbox`. Folders named `Originals` at a library folder root are excluded from scanning.

**Verification.** Files in nested subfolders appear once. Files under `Originals/` never appear. Removing a library folder removes its rows without touching the files.

## Add first-run setup

On first launch, a single screen asks where the library lives. It shows one list of library folders, prefilled with `~/Music/Graze`, where folders can be added and removed and one is marked as the default that new recordings go to. Continue creates any listed folder that does not exist. An empty library then says "No recordings. Add a new folder or import new recordings.", where "Add a new folder" opens Settings, with an "Import…" button that becomes active in the Ingest milestone.

**Verification.** First launch shows the screen. Later launches skip it. Choosing an existing folder of recordings fills the Inbox.

## Add the Settings window

Open Settings as a modal over the main window, from a sidebar button or with `⌘,` on macOS and `Ctrl+,` on Windows. A modal rather than a native window keeps it the same on both platforms. Sections:

- **Library.** Library folders, the default folder, add, remove, and relocate.
- **Ingest and Organise.** Ingest subfolder, organise template, automatic organise. Filled in by later milestones.
- **Editing.** Trim fade length and keeping untrimmed originals. Filled in by the Trim milestone.
- **Playback.** Level match target. Filled in by the Level match milestone.

Settings that must survive a cleared WebView storage live in the database or a settings file, not `localStorage`.

**Verification.** Settings persist across restarts. Adding and removing library folders updates the library.

## Remove the import entry points and Remove from library

Remove the Import menu, Import files, Import folder, Watch folder, the Watched Folders modal, and Remove from library from the context menu.

**Verification.** No code path adds a recording from outside a library folder. Frontend lint and the production build pass.
