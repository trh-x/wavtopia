/**
 * Works out the bars of a waveform from stored peaks, drawn as wavesurfer
 * draws them on the rest of the site (2 px bars with 1 px gaps, normalised).
 * The peaks alternate max and min values, as the media service stores them.
 */
export const BAR_WIDTH = 2;
export const BAR_GAP = 1;

/** Bar heights, from 0 to 1, for a waveform `width` pixels wide. */
export function barHeights(peaks: number[], width: number): number[] {
  const bars = Math.max(1, Math.floor(width / (BAR_WIDTH + BAR_GAP)));
  if (peaks.length === 0) return new Array(bars).fill(0);

  let max = 0;
  for (const peak of peaks) max = Math.max(max, Math.abs(peak));
  if (max === 0) return new Array(bars).fill(0);

  const heights: number[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const from = Math.floor((bar / bars) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((bar + 1) / bars) * peaks.length));
    let value = 0;
    for (let i = from; i < to && i < peaks.length; i++) {
      value = Math.max(value, Math.abs(peaks[i]));
    }
    heights.push(value / max);
  }
  return heights;
}
