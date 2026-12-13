# Map

Milestone in progress. Part of the [improvements](../improvements.md#map).

Each location value is a place that is pinned once, and recordings can override the pin with their own point. The map is a MapLibre globe that flattens as it zooms in, and it works offline.

- [x] [Store coordinates for locations and recordings](#store-coordinates-for-locations-and-recordings)
- [x] [Bundle a gazetteer](#bundle-a-gazetteer)
- [x] [Bundle an offline basemap](#bundle-an-offline-basemap)
- [x] [Add the Map view](#add-the-map-view)
- [ ] [Show the pin in the detail panel](#show-the-pin-in-the-detail-panel)
- [ ] [Fetch detailed tiles on request](#fetch-detailed-tiles-on-request)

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

**Show in Library** filters by the listed recordings' location values, using "is any of" when there are several, so that the filter can later be saved as a dynamic collection. A recording with its own point but no location value is listed on the map but cannot be found this way. Pinning mode is a panel over the map, opened with **Pin**. Pinning from the detail panel instead may suit the workflow better and is worth revisiting with the next step.

**Verification.** Pins match the recordings' locations. Auditioning from the list plays through the playbar. **Show in Library** lists the same recordings as the cluster, when they all have a location.

## Show the pin in the detail panel

The detail panel shows a small map of the selected recording's pin, with **Set location on map** opening the Map view in pinning mode.

**Verification.** Selecting recordings updates the pin. A recording without coordinates shows the action without a map.

## Fetch detailed tiles on request

A setting, off by default, layers detailed tiles from a keyless online source such as OpenFreeMap over the bundled basemap when connected.

**Verification.** With the setting off, Graze makes no map requests. With it on, streets appear at high zoom, and going offline falls back to the bundled basemap.
