# Drift

Milestone not started. Part of the [improvements](../improvements.md#drift).

Drift plays an endless, layered soundscape of excerpts from a place, a collection, or a dynamic collection, for listening. It mixes several voices in the [native engine](native-playback.md).

- [ ] [Mix several voices in the engine](#mix-several-voices-in-the-engine)
- [ ] [Generate a drift](#generate-a-drift)
- [ ] [Start a drift from a place or collection](#start-a-drift-from-a-place-or-collection)

## Mix several voices in the engine

The engine plays several recordings at once, each with its own gain envelope, and keeps level matching and the limiter on the mix.

**Verification.** Four voices mix without clipping or dropouts, and equal-power crossfades hold a steady level.

## Generate a drift

A scheduler picks excerpts of 20–90 s from random points, crossfades them over 8–15 s at level-matched gains, and never plays the same recording twice in a row. Density sets one, two, or three to four voices. Skip fades out the current voice and brings in a new one.

**Verification.** A drift over a collection of three recordings runs for an hour without repeats in a row or silence gaps. Changing density adds or removes voices with crossfades.

## Start a drift from a place or collection

A pin or cluster on the map, a collection, or a dynamic collection can start a drift. The playbar shows "Drifting" with the source's name, the density and skip controls, and the recordings currently audible, each selecting its recording when clicked. Selecting a recording to play stops the drift.

**Verification.** Starting a drift from a place plays only that place's recordings. Clicking an audible recording selects it in the library.
