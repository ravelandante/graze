# Organise

Milestone complete. Part of the [redesign](../redesign.md#organise).

- [x] [Add the path template](#add-the-path-template)
- [x] [Add Organise files with a preview](#add-organise-files-with-a-preview)
- [x] [Add automatic organise](#add-automatic-organise)

## Add the path template

Settings → Ingest and Organise has a path template with a live example from a real recording.

- Tokens: `{year}`, `{month}`, `{date}` (yyyy-mm-dd from Recorded at), `{title}`, `{location}`, `{device}`, `{mic}`, and `{original}`, the filename the recorder gave it. `/` creates folders.
- The default is `{year}/{date} {location} – {title}`.
- Empty tokens collapse with their adjacent separators. An untitled recording falls back to `{original}`.
- Collisions get ` (2)`, ` (3)`, and so on.
- Characters that are invalid in filenames are replaced.

Graze adds the file extension. The example uses the selected recording when available. Existing recordings use the filename stored at upgrade as their original name.

**Verification.** Unit tests cover every token, empty tokens, the untitled fallback, invalid characters, and collisions.

## Add Organise files with a preview

**Organise files…** lists each move and rename for Library recordings before applying them. Inbox and Rejected recordings are never moved. Files stay inside their own library folder. Graze updates its rows as it moves each file, so the watcher does not treat a move as a delete and an add.

Open **Organise files…** from the Library toolbar. Graze checks that the reviewed moves are still current before applying them and reports any files it could not move.

**Verification.** Preview matches the result. A failure partway through leaves every file either at its old or new path, with its row pointing to it. Empty folders left behind are removed.

## Add automatic organise

A setting, off by default, organises a Library recording when it is kept and when a field used by the template changes.

Enable **Automatically organise files** in **Settings → Ingest and Organise**. Graze uses the saved template for available files and reports move failures after saving the Keep decision or catalogue edit.

**Verification.** With the setting off, no file moves. With it on, keeping and editing a recording move it once, and editing a field the template does not use moves nothing.
