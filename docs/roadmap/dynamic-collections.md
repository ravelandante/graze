# Dynamic collections

Milestone in progress. Part of the [improvements](../improvements.md#dynamic-collections).

A dynamic collection saves a view, meaning the search, column filters, and collection filters, as a live collection in the sidebar. The filter improvements come first because saved views depend on them.

- [x] [Match each search word separately](#match-each-search-word-separately)
- [x] [Add relative dates](#add-relative-dates)
- [x] [Pick tags, location, and mic from existing values](#pick-tags-location-and-mic-from-existing-values)
- [ ] [Filter by loudness, peak, and cataloguing](#filter-by-loudness-peak-and-cataloguing)
- [ ] [Label collection filters as any of](#label-collection-filters-as-any-of)
- [ ] [Save a view as a dynamic collection](#save-a-view-as-a-dynamic-collection)
- [ ] [Add starter dynamic collections](#add-starter-dynamic-collections)

## Match each search word separately

`matchesCatalogueSearch` splits the query on whitespace and keeps a recording when every word matches some field.

**Verification.** `rain roof` finds a recording tagged `rain` with the title "Tin roof", and still finds "rain on roof" in one title.

## Add relative dates

Date filters gain **in the last** N days, weeks, or months, and **this year**, evaluated when the view is applied.

**Verification.** A filter for the last 30 days includes a recording from 29 days ago, excludes one from 31 days ago, and moves with the current date.

## Pick tags, location, and mic from existing values

These filters list the existing values with counts, alongside free text. Picking several tags keeps recordings that have all of them.

**Verification.** The tag list matches the tags in use. Picking two tags shows only recordings with both.

## Filter by loudness, peak, and cataloguing

Loudness (LUFS) and sample peak (dBFS) become number filters. **Needs cataloguing** matches recordings with no title, tags, or location.

**Verification.** Unmeasured recordings count as empty. A recording peaking at 0 dBFS matches peak ≥ 0.

## Label collection filters as any of

The filter bar and menu say that collection filters match recordings in any of the chosen collections.

**Verification.** With two collection filters, the label reads "In any of" followed by both names.

## Save a view as a dynamic collection

**Save as dynamic collection** stores the current search and filters in the database. Dynamic collections sit after regular collections in the sidebar with their own icon and hold Library recordings only. Opening one applies its view in the filter bar. Changing the view offers **Update collection** and **Save as new**. They can be renamed and deleted, and are not drop targets.

**Verification.** A saved view lists the same recordings when reopened after a restart, and updates as recordings change. Dropping recordings on it does nothing.

## Add starter dynamic collections

**Needs cataloguing** and **Recorded in the last 30 days** are created once, by the migration that adds dynamic collections. Deleting them does not bring them back.

**Verification.** A fresh and an upgraded library each get the two collections once. After deleting one and restarting, it stays deleted.
