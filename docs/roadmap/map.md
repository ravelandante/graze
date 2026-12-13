# Map

Milestone complete. Part of the [improvements](../improvements.md#map).

Each location value is a place that is pinned once, and recordings can override the pin with their own point. The map is a MapLibre globe that flattens as it zooms in, and it works offline.

- [x] [Store coordinates for locations and recordings](#store-coordinates-for-locations-and-recordings)
- [x] [Bundle a gazetteer](#bundle-a-gazetteer)
- [x] [Bundle an offline basemap](#bundle-an-offline-basemap)
- [x] [Add the Map view](#add-the-map-view)
- [x] [Show the pin in the detail panel](#show-the-pin-in-the-detail-panel)
- [x] [Fetch detailed tiles on request](#fetch-detailed-tiles-on-request)

## Store coordinates for locations and recordings

A table maps location values to coordinates, and recordings gain optional coordinates that override their location's. A recording's own point is written into the catalogue embedded in its file. Location pins stay in the library, since they belong to every recording with that location. Renaming a location in multi-edit keeps its pin: the pin follows the new name when the last recording leaves the old one and the new name has no pin yet. Changing one recording among several is a correction, so the pin stays.

**Verification.** Pinning "Gqeberha" places every recording with that location. A recording with its own point keeps it when the location pin moves.

## Bundle a gazetteer

GeoNames `cities5000`, about 70,000 places with at least 5,000 people, is bundled and searched in Rust to suggest coordinates when a location is first pinned. `scripts/build-gazetteer.py` keeps each place's name, its Latin-script alternate names, region, country and coordinates, ordered by population, in a 2.3 MB compressed file embedded in the app. A search ignores case, accents and punctuation, offers exact matches of a name or alternate name, or prefix matches when there are none, and ranks them by population. The attribution required by GeoNames' CC BY 4.0 licence is recorded in `src-tauri/resources/README.md` and is shown in the app alongside the basemap's.

**Verification.** "Gqeberha" suggests the city. A name with no match suggests nothing, and an ambiguous name offers several choices.

## Bundle an offline basemap

Zoom 0–5 of a Protomaps planet build ships as one PMTiles file, embedded in the app and read through Rust by MapLibre without a network connection. Zoom 0–5 adds 15 MB to the installer. Zoom 0–6 would have added 45 MB for towns and rivers that still do not allow pinning a precise spot offline. The dark style's fonts and sprite add 2.6 MB, with glyphs for Latin, Greek and Cyrillic; MapLibre draws Chinese, Japanese and Korean with a system font. `scripts/build-basemap.sh` builds the file, which stays out of git so that rebuilds do not grow the repository. The map's attribution credits OpenStreetMap, Natural Earth, Protomaps and GeoNames as plain text, because a link would navigate the app's window.

**Verification.** With networking disabled, the globe and map show coastlines, countries, and major cities.

## Add the Map view

**Map** in the sidebar replaces the table with the globe. Library recordings appear as pins clustered when zoomed out. Selecting a pin or cluster lists its recordings over the map for audition, and **Show in Library** applies a location filter that can be saved as a dynamic collection. Pinning mode places or moves a location's or a recording's pin, starting from the gazetteer's suggestion.

**Show in Library** filters by the listed recordings' location values, using "is any of" when there are several, so that the filter can later be saved as a dynamic collection. A recording with its own point but no location value is listed on the map but cannot be found this way. Pinning mode is a panel over the map, opened with **Pin**. Pinning is also possible from the detail panel, and the panel stays as the overview of every location and whether it is pinned.

**Verification.** Pins match the recordings' locations. Auditioning from the list plays through the playbar. **Show in Library** lists the same recordings as the cluster, when they all have a location.

## Show the pin in the detail panel

The detail panel shows a small map of the selected recordings' pin, and pins from there without opening the Map view. A switch chooses whether the pin belongs to the location, moving every recording with it, or only to the selected recordings. It defaults to the location unless a selected recording already has its own point. Searching the gazetteer, clicking the map or dragging the pin saves straight away. The search starts from the location's name while it has no pin. **Remove pin** clears a location's pin, and **Use location's pin** removes recordings' own points; both are also in the Map view's pinning panel, whose search works the same way. The map stays mounted across selections so that moving through recordings does not reload it, and hides when the selected recordings are at different places.

**Verification.** Selecting recordings updates the pin. Picking a suggestion for an unpinned location pins every recording with it. Pinning "This recording" moves only that recording, and **Use location's pin** reverts it. A selection at different places says so instead of showing a map.

## Fetch detailed tiles on request

**Detailed maps online**, in Settings and off by default, layers OpenFreeMap's tiles over the bundled basemap from zoom 6, in the Map view and the detail panel. OpenFreeMap needs no key. Its tiles use the OpenMapTiles schema rather than Protomaps', so its dark style draws them, with the bundled Noto Sans glyphs and without its sprite, leaving out one-way arrows and small-scale city dots. While they show, the bundled layers other than land stop at zoom 6 so that labels are not drawn twice. When a detailed tile or the source fails, the detailed layers are removed and the bundled basemap draws every zoom again, until the computer comes back online. The attribution credits OpenFreeMap, OpenMapTiles and OpenStreetMap while the setting is on, and starts collapsed so that it does not cover the detail panel's small map.

**Verification.** With the setting off, Graze makes no map requests. With it on, streets appear at high zoom, and going offline falls back to the bundled basemap.
