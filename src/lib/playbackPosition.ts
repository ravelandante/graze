// What a playhead reads. The media element's playback clock provides it until
// the native engine reports positions from the samples it delivers.
export interface PlaybackPosition {
  currentTime(): number;
}
