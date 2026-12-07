# Drag-out

Milestone in progress. Part of the [redesign](../redesign.md#drag-out).

- [ ] [Drag recordings into other apps](#drag-recordings-into-other-apps)

## Drag recordings into other apps

Dragging recordings from the table outside the window drops the files themselves into Finder, a DAW, or a video editor. Tauri webviews cannot start OS file drags, so rows start a native drag with `tauri-plugin-drag`, which supports macOS, Windows, and Linux. A drag offers copies, carries the whole selection when the row is part of it, and leaves out missing and offline recordings. When none of the dragged recordings are present, nothing is dragged.

Dragging within the window onto a sidebar collection keeps working. Because drags are now native file drags, the window receives them through Tauri's drag-and-drop events, with `dragDropEnabled` on. The dragged recording ids are kept when the drag starts, so a collection receives missing recordings from a mixed selection too. Drops of files from other apps are ignored; Import stays the only way in.

**Verification.** Drag one and several recordings into Finder and a DAW. Dragging onto a collection still adds membership. Missing and offline recordings cannot be dragged out.
