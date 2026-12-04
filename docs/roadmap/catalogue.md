# Catalogue

Milestone complete. Part of the [redesign](../redesign.md#catalogue).

- [x] [Rebuild the detail panel](#rebuild-the-detail-panel)
- [x] [Add tags](#add-tags)
- [x] [Show collection membership as chips](#show-collection-membership-as-chips)
- [x] [Edit multiple recordings at once](#edit-multiple-recordings-at-once)
- [x] [Write metadata into files natively](#write-metadata-into-files-natively)
- [x] [Simplify search and filters](#simplify-search-and-filters)

## Rebuild the detail panel

The detail panel is the one place where metadata is edited.

| Field | Editable | Notes |
| --- | --- | --- |
| Title | Yes | |
| Tags | Yes | See [Add tags](#add-tags). |
| Notes | Yes | Replaces Comment. |
| Location | Yes | Free text with autocomplete from earlier values. |
| Mic | Yes | Free text with autocomplete from earlier values. |
| Perspective | Yes | Close, medium, distant, interior, or exterior. |
| Recorded at | No | From the BWF time reference, falling back to file creation time. |
| Device | No | From the BWF originator. |
| File info | No | Path, format, sample rate, bit depth, channels. Collapsed by default. |

Artist, originator reference, and BWF description are no longer shown.

**Verification.** In Chromium with a SQLite fixture, saved Title, Notes, Location, Mic, and Perspective and checked all five values after reopening the database. Checked that File info starts collapsed and that the Location and Mic suggestion menus support filtering, keyboard selection, and mouse selection. In a system WKWebView fixture, both menus appeared on focus, keyboard selection inserted the saved values, and autocorrect was disabled. A Rust scan test covers backfilling Recorded at from file creation time.

## Add tags

Tags describe what a sound is. A tag input with autocomplete sits in the detail panel, and `T` focuses it. Tags appear in search and filters but not in the sidebar.

**Verification.** Checked add, remove, autocomplete, persistence after reopening SQLite, search, and filters in Chromium. Pressing `T` opens the collapsed detail panel and focuses Tags. A tag remains available while any recording uses it and drops from suggestions after its last removal. Checked keyboard selection and chip removal in a system WKWebView fixture. A Rust test covers shared tags and rollback on a failed add.

## Show collection membership as chips

The detail panel shows the recording's collections as removable chips with an add control. The Edit collection submenu is removed from the context menu. Dragging recordings onto a sidebar collection still adds them.

**Verification.** In Chromium with a SQLite fixture, added and removed memberships from the panel, checked persistence after reopening the database, and dragged two selected recordings onto a sidebar collection. Verified that removing a chip from within its collection scope removes the recording from that view, and that the recording context menu no longer shows Edit collection.

## Edit multiple recordings at once

With several recordings selected, the panel shows shared values and marks differing values as Mixed. Saving an edited field sets it on each selected recording visible in the current view. Tag and collection chips show Mixed when only some selected recordings have that membership. Adding or removing a chip changes only that membership. The waveform follows the last-clicked recording in the selection, and trim applies to one recording at a time.

**Verification.** In Chromium with a SQLite fixture, set Location, cleared a mixed Mic value, and retried a partial save. Added and removed tags and collections across a mixed selection, checked that unrelated memberships persisted after reopening SQLite, and confirmed that a search-hidden recording was excluded from the edit. Verified that trimming with two recordings selected changed only the active recording. The Rust tag test covers atomic batch updates.

## Write metadata into files natively

Every catalogue field is embedded in the file. Collections stay in the database only.

- WAV: Title and Notes in `LIST/INFO`. Tags, Location, Mic, and Perspective in an iXML `USER` block.
- MP3: ID3 frames.
- Graze saves edits in SQLite and debounces native writes to WAV and MP3. Rust validates a temporary file before replacing the source. WAV writes preserve `bext` and other untouched chunks. Pending writes survive a restart.
- Scanning a file reads embedded catalogue fields, so a lost database or a re-added file restores its catalogue.

**Verification.** Rust tests round-trip all editable fields through WAV and MP3 fixtures, compare the BWF `bext` chunk and MP3 audio bytes, and delete and rebuild SQLite from a fresh scan. The rebuilt catalogue restores the embedded values and tags. In Chromium, field and tag edits produced one debounced write, and a write failure was retried successfully after reload.

## Simplify search and filters

- The sidebar sets the scope.
- Search matches Title, Notes, Tags, Location, Mic, and filename.
- Filter chips gain Tags, Location, Mic, Perspective, and Collection.
- Text filters offer `contains`, `is`, and `is empty`. Numbers and dates keep their comparisons except `≠`. `does not contain` and `is not` are removed.

**Verification.** In Chromium with a SQLite fixture, searched all six fields and combined search, Location, and Collection filters across Inbox, Library, Rejected, and collection scopes. Checked the offered operators, empty values, file presence, and menu scrolling in a short window.
