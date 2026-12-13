// What a playhead reads: the engine's position, or a trim audition's.
export interface PlaybackPosition {
  currentTime(): number;
}
