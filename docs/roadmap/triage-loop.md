# Triage loop

Milestone complete. Part of the [redesign](../redesign.md#triage-loop).

- [x] [Add sidebar scopes](#add-sidebar-scopes)
- [x] [Add keyboard triage](#add-keyboard-triage)
- [x] [Reduce the playback toggles](#reduce-the-playback-toggles)
- [x] [Add the Rejected view and Empty rejected](#add-the-rejected-view-and-empty-rejected)
- [x] [Apply decisions to multiple selections](#apply-decisions-to-multiple-selections)
- [x] [Restore recordings to their previous status](#restore-recordings-to-their-previous-status)

## Add sidebar scopes

The sidebar shows Inbox with a count, Library, and Rejected above Collections. Exactly one scope is selected at a time. The multi-collection selection and the "(multiple)" row are removed.

**Verification.** Each scope shows only recordings with the matching status. Collection scopes show only Library recordings in that collection. The Inbox count updates as files arrive and decisions are made.

## Add keyboard triage

Triage uses the same table and detail layout. In the Inbox:

- `↑` and `↓` move the selection and start playback.
- `Space` plays and pauses.
- `K` keeps and `X` rejects, then the selection moves to the next recording.
- Playback stops at the end of a recording and does not continue into an undecided one.
- The waveform panel is always expanded.

`Space`, `K`, `X`, and the arrow keys also work in the Library. Shortcuts are ignored while a text field has focus.

**Verification.** Triage a folder of recordings using only the keyboard. The selection after the last decision lands on a sensible row, and a decision on the last row leaves no stale selection.

## Reduce the playback toggles

Remove Auto-advance. The Library keeps Autoplay and Loop, and Level match joins them in a later milestone. The Inbox has its own Autoplay setting, on by default, because triage plays each selection.

Auto-advance was removed in [Add keyboard triage](#add-keyboard-triage), together with the Inbox Autoplay setting, because playback must stop at the end of each recording during triage.

**Verification.** Autoplay on and off in the Library and in the Inbox, each keeping its own setting, and Loop in both scopes.

## Add the Rejected view and Empty rejected

Rejected recordings appear only in the Rejected view. `K` there [restores each recording](#restore-recordings-to-their-previous-status). **Empty rejected…** shows the count, moves the files to the macOS Trash, and deletes the rows.

**Verification.** A rejected recording can be restored with its metadata intact. Emptying moves each file to the Trash and removes its row. Rows whose file fails to move stay in Rejected with an error.

## Apply decisions to multiple selections

With several recordings selected, `K` and `X` apply to the visible selection.

**Verification.** Keep and reject a range selection with a filter active and confirm that hidden selected recordings are unaffected.

## Restore recordings to their previous status

`K` in Rejected returns each recording to the Inbox or Library status saved when it was rejected. Restored Library recordings reappear in their collections. Recordings rejected before this change return to the Inbox.

**Verification.** Reopened a SQLite fixture in Chromium and restored a mixed selection from Inbox and Library together with a recording that had no saved status. Checked both destinations, collection membership, and retry after a failed write. A Rust migration test covers existing rejected recordings.
