// For one module: renders the full mix and each channel alone, and reports
// which channels make any sound, with timing. Usage: node channels.mjs <file>
import { readFileSync } from "node:fs";
import { loadEngine, Song } from "./lib.mjs";

const file = process.argv[2];
const { M, version } = await loadEngine();
const bytes = readFileSync(file);
const song = new Song(M, bytes);
const channels = song.channels;
const result = { file, version, type: song.metadata("type"), channels, duration: song.duration, audible: [], peaks: [] };

let t = performance.now();
let frames = song.render(Infinity, () => {});
result.fullRenderMs = Math.round(performance.now() - t);
result.frames = frames;
for (let ch = 0; ch < channels; ch++) {
  const s = new Song(M, bytes);
  s.solo(ch);
  let peak = 0;
  s.render(Infinity, (c) => { for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > peak) peak = a; } });
  result.peaks.push(+peak.toExponential(2));
  if (peak > 0) result.audible.push(ch + 1);
  s.destroy();
}
result.allMs = Math.round(performance.now() - t);
song.destroy();
console.log(JSON.stringify(result));
