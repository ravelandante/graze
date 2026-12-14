# Workflow refinements

Milestone not started. Part of the [improvements](../improvements.md#workflow-refinements).

Changes found by running a real recording workflow through Graze.

- [ ] [Type coordinates to pin](#type-coordinates-to-pin)
- [ ] [Add the title pattern](#add-the-title-pattern)
- [ ] [Save automatic titles](#save-automatic-titles)
- [ ] [Fill empty titles](#fill-empty-titles)
- [ ] [Derive places from pins](#derive-places-from-pins)
- [ ] [Browse by place](#browse-by-place)

## Type coordinates to pin

The place search in the detail panel and the pinning panel also accepts coordinates: decimal degrees, degrees with minutes and seconds, N/S/E/W letters, and a pair pasted from Google Maps. Latitude comes first. A valid pair is offered as the first suggestion, **Pin at** with the coordinates, and an out-of-range pair offers nothing. The panel shows the current pin's coordinates so that they can be copied.

**Verification.** Unit tests cover each format, signs and hemisphere letters, and out-of-range values. Picking a typed pair moves the pin there.

## Add the title pattern

Settings → Ingest and Organise has a title pattern, with a live example, and a switch that is on by default. The pattern uses the path template's tokens except `{title}` and `/`. A new `{time}` token, hh-mm from Recorded at, is added to both, so that takes at one place on one day get different titles. The default is `{location} {date} {time}`. Empty tokens collapse with their adjacent separators, as in the path template.

An untitled Inbox recording shows the title it will get, muted, in the table and the detail panel. Nothing is written to the file.

**Verification.** Unit tests cover the tokens and empty tokens. Setting an Inbox recording's location updates its muted title.

## Save automatic titles

A title is automatic while it is empty or equals what the pattern produced from the recording's fields before an edit. Whenever Graze saves a recording's catalogue, an automatic title is rendered again and saved in the same write, so no extra file write is needed. Keeping a recording with an empty title saves the automatic one, so every Library recording has a title. A typed title is never overwritten, and clearing the title brings the automatic one back. Editing several recordings renders each one's title from its own fields.

Deciding by comparison needs no database column and survives a rebuild, but titles made by an earlier pattern count as typed once the pattern changes. Organise treats a saved automatic title like any other title.

**Verification.** Keeping an untitled recording with no location saves a title without it, and setting the location later updates that title. A typed title survives location edits. Clearing a title saves the automatic one. With the switch off, titles are left alone.

## Fill empty titles

**Fill empty titles…** in Settings counts the untitled Library recordings and, after confirmation, saves their automatic titles. Existing recordings are not touched otherwise.

**Verification.** The count matches the untitled Library recordings. Files that cannot be written are reported, and the rest are saved.

## Derive places from pins

Pinning a location or a recording looks up the nearest gazetteer place and stores its region, country and continent with the pin. The gazetteer gains each country's continent from GeoNames' country file. A country or region can be renamed, for example United Kingdom to "UK", and the new name applies to every pin in it. Existing pins are filled in on upgrade.

Nearest place can choose the wrong country close to a border or at sea, which the edit corrects. Country outlines would avoid this at the cost of a few hundred KB, and wait until the error is felt.

**Verification.** Pinning Wicken Fen gives England, United Kingdom, Europe. A recording with its own point gets its own places. Unpinned recordings have none.

## Browse by place

The location filter drills down from continent to country, region and location. Continent, Country and Region are table columns, and `{region}` and `{country}` are path template and title pattern tokens. A filter on a country can be saved as a dynamic collection.

**Verification.** Filtering on Europe lists every recording pinned in Europe, and a dynamic collection for a country gains a recording when it is pinned there.
