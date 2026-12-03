# Drag-out

Milestone not started. Part of the [redesign](../redesign.md#drag-out).

- [ ] [Drag recordings into other apps](#drag-recordings-into-other-apps)

## Drag recordings into other apps

Dragging recordings from the table outside the window drops the files themselves into Finder, a DAW, or a video editor. Tauri webviews cannot start OS file drags, so this needs a native drag plugin. Dragging within the window onto a sidebar collection keeps working.

**Verification.** Drag one and several recordings into Finder and a DAW. Dragging onto a collection still adds membership. Missing and offline recordings cannot be dragged out.
