# Workflow refinements

Milestone in progress. Part of the [improvements](../improvements.md#workflow-refinements).

Changes found by running a real recording workflow through Graze.

- [x] [Type coordinates to pin](#type-coordinates-to-pin)
- [x] [Add the title pattern](#add-the-title-pattern)
- [x] [Save automatic titles](#save-automatic-titles)
- [x] [Retitle on pattern change](#retitle-on-pattern-change)
- [x] [Fill empty titles](#fill-empty-titles)
- [x] [Derive places from pins](#derive-places-from-pins)
- [x] [Browse by place](#browse-by-place)
- [x] [Keep Save in reach](#keep-save-in-reach)
- [ ] [Collapse the pin](#collapse-the-pin)

## Type coordinates to pin

The place search in the detail panel and the pinning panel also accepts coordinates: decimal degrees, degrees with minutes and seconds, N/S/E/W letters, and a pair pasted from Google Maps. Latitude comes first. A valid pair is offered as the first suggestion, **Pin at** with the coordinates, and an out-of-range pair offers nothing. The panel shows the current pin's coordinates so that they can be copied.

**Verification.** Unit tests cover each format, signs and hemisphere letters, and out-of-range values. Picking a typed pair moves the pin there.

## Add the title pattern

Settings → Ingest and Organise has a title pattern, with a live example, and a switch that is on by default. The pattern uses the path template's tokens except `{title}` and `/`. A new `{time}` token, hh-mm from Recorded at, is added to both, so that takes at one place on one day get different titles. The default is `{location} {date} {time}`. Empty tokens collapse with their adjacent separators, as in the path template.

An untitled Inbox recording shows the title it will get, muted, in the table and the detail panel. Nothing is written to the file.

**Verification.** The example in Settings shows each token, and empty tokens collapse with their separators. Setting an Inbox recording's location updates its muted title.

## Save automatic titles

A title is automatic while it is empty or equals what the pattern produced from the recording's fields before an edit. Whenever Graze saves a recording's catalogue, an automatic title is rendered again and saved in the same write, so no extra file write is needed. Keeping a recording with an empty title saves the automatic one, so every Library recording has a title. A typed title is never overwritten, and clearing the title brings the automatic one back. Editing several recordings renders each one's title from its own fields.

Deciding by comparison needs no database column and survives a rebuild. Organise treats a saved automatic title like any other title.

**Verification.** Keeping an untitled recording with no location saves a title without it, and setting the location later updates that title. A typed title survives location edits. Clearing a title saves the automatic one. With the switch off, titles are left alone.

## Retitle on pattern change

Saving a new title pattern counts the recordings whose saved title equals what the previous pattern produces from their fields and, after a prompt with that count, saves each one's title from the new pattern. Declining leaves them as they are, and they then count as typed, since only the previous pattern is compared.

**Verification.** The count matches the recordings with automatic titles, and typed titles are left out. After confirming, those titles follow the new pattern, and files that cannot be written are reported while the rest are saved.

## Fill empty titles

**Fill empty titles…** in Settings counts the untitled Library recordings and, after confirmation, saves their automatic titles. Existing recordings are not touched otherwise.

**Verification.** The count matches the untitled Library recordings. Files that cannot be written are reported, and the rest are saved.

## Derive places from pins

Pinning a location or a recording looks up the nearest gazetteer place and stores its region, country and continent with the pin. Moving the pin looks them up again. The gazetteer gains each country's continent and regions from GeoNames' country and region files. When the nearest place is more than 50 km away, the region is left empty, since a remote pin's nearest town may be in another region. The detail panel shows the places above the pin's coordinates, and the pinning panel shows them under each pinned location. Existing pins are filled in on upgrade.

Nearest place can choose the wrong country close to a border or at sea. A pin's places can be corrected by picking a country from the gazetteer's list, which sets its continent, and one of that country's regions or none. The continent can also be changed, as for a pin in Siberia, which GeoNames places in Europe. Picking from lists keeps a typo from becoming a separate place in the filter. A corrected pin keeps its places when it is moved, unless the new nearest place is in another country. Corrections are stored in the database, like location pins, so a rebuild loses those on recordings' own points, whose places are then looked up again. Country outlines would avoid most corrections at the cost of a few hundred KB, and wait until the error is felt.

**Verification.** Pinning Wicken Fen gives England, United Kingdom, Europe. A recording with its own point gets its own places. Unpinned recordings have none. A pin at sea far from land has a country and no region. A corrected pin keeps its correction when nudged.

## Browse by place

A recording's places are its own point's, or else its location pin's. Continent, Country and Region are filters that pick from the values in use, like Location, so that they combine with other filters, and the Location filter groups its locations by country and region. Location, Region, Country and Continent are table columns. `{region}` and `{country}` are path template and title pattern tokens. Pinning a location or a recording, correcting its places or removing its pin retitles automatic titles and organises files as a location edit does, so a correction can move every recording at a location when the template uses these tokens. A filter on a country can be saved as a dynamic collection.

**Verification.** Filtering on Europe lists every recording pinned in Europe, including those using their location's pin, and a dynamic collection for a country gains a recording when it is pinned there. With `{country}` in the title pattern, correcting a location's country retitles its recordings' automatic titles and leaves typed ones.

## Keep Save in reach

Unsaved edits to the detail panel's fields show a bar under the scrolling fields, above the pin, with **Cancel** and **Save**. Cancel returns the fields to their saved values. Tags, collections and pins save as they change, so Cancel leaves them alone. Enter in a field still saves.

**Verification.** Editing a field shows the bar without scrolling, however long the panel. Cancel restores the saved values and hides the bar. Save writes the edits and hides the bar.

## Collapse the pin

The detail panel's pin section collapses to its heading, which then summarises the pin's location and places, or says it is not pinned. Whether it is open is a setting kept across launches and shared by every recording, open by default. The map stays mounted while collapsed, so it is not rebuilt, and resizes when opened.

**Verification.** Collapsing the pin and selecting another recording keeps it collapsed, and so does relaunching. Opening it shows the map at full size with the pin in place.
