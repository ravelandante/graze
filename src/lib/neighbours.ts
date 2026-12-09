// The rows either side of the selection, in the order the table shows them,
// are the likeliest to be selected next, by arrow keys or autoplay. Waveform
// peaks are preloaded for them, and native playback will decode their
// beginnings ahead, so both use this one definition.
export function neighbourIds(
  order: readonly number[],
  selectedId: number | null,
): number[] {
  if (selectedId === null) return [];
  const index = order.indexOf(selectedId);
  if (index === -1) return [];
  return [order[index - 1], order[index + 1]].filter((id) => id !== undefined);
}
