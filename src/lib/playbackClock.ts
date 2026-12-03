// WebKit starts the media clock before audio reaches the output, then freezes it
// for up to ~300 ms to resync. Freezing the playhead with it reads as a stutter,
// so the playhead keeps moving and drifts back onto the media time instead.

// Fraction of the playback rate the playhead may speed up or slow down by to
// close the gap; large enough to absorb a 300 ms freeze in about a second.
const MAX_CORRECTION = 0.25;
// Beyond this the gap is real (a missed seek, a long buffer stall), not drift.
const SNAP_DISTANCE = 0.5;

export function createPlaybackClock(media: HTMLMediaElement) {
  let shown = media.currentTime;
  let lastFrame: number | null = null;
  // After (re)starting, the playhead holds until the media time passes it: the
  // audio isn't out yet, and a pause may have left the playhead slightly ahead.
  let holding = true;
  let snap = false;

  function currentTime() {
    const reported = media.currentTime;
    if (snap || media.seeking) {
      snap = false;
      holding = true;
      return (shown = reported);
    }
    // Snapping back to the media time on pause would visibly jump the playhead.
    if (media.paused || media.playbackRate <= 0) {
      holding = true;
      return shown;
    }
    const now = performance.now();
    if (holding || lastFrame == null) {
      lastFrame = now;
      if (reported <= shown && shown - reported <= SNAP_DISTANCE) return shown;
      holding = false;
      return (shown = reported);
    }
    const elapsed = ((now - lastFrame) / 1000) * media.playbackRate;
    lastFrame = now;
    const gap = reported - (shown + elapsed);
    if (Math.abs(gap) > SNAP_DISTANCE) return (shown = reported);
    const limit = elapsed * MAX_CORRECTION;
    shown += elapsed + Math.min(limit, Math.max(-limit, gap));
    return shown;
  }

  // These move the media time deliberately and can complete between two frames.
  const snapEvents = ["seeking", "emptied", "ended"];
  const requestSnap = () => {
    snap = true;
  };
  const restart = () => {
    holding = true;
  };
  for (const event of snapEvents) media.addEventListener(event, requestSnap);
  media.addEventListener("play", restart);

  return {
    currentTime,
    dispose() {
      for (const event of snapEvents) {
        media.removeEventListener(event, requestSnap);
      }
      media.removeEventListener("play", restart);
    },
  };
}
