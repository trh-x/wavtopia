// For one seek point, compares each channel alone: straight render vs a
// set_position_seconds seek, over `win` seconds. Prints channels that differ.
// Usage: node seekchannels.mjs <file> <t> [win]
import { readFileSync } from "node:fs";
import { loadEngine, Song, SAMPLE_RATE as SR } from "./lib.mjs";
const [file, tArg, winArg] = process.argv.slice(2);
const t = Number(tArg), win = Number(winArg || 10);
const { M } = await loadEngine();
const bytes = readFileSync(file);

// Find the row the seek lands on, and where that row starts in a straight render.
const probe = new Song(M, bytes);
probe.seekSeconds(t);
const target = `${probe.order}:${probe.row}`;
const landedPattern = M._openmpt_module_get_current_pattern(probe.mod);
probe.destroy();

function straightFrom(ch) {
  const s = new Song(M, bytes);
  s.solo(ch);
  let frame = 0, start = null;
  while (start === null) {
    if (`${s.order}:${s.row}` === target && frame > 0) start = frame - 1;
    if (M._openmpt_module_read_interleaved_float_stereo(s.mod, SR, 1, s.buf) === 0) break;
    frame++;
  }
  const out = s.render(win * SR).slice();
  s.destroy();
  return { start, out };
}
function seeked(ch) {
  const s = new Song(M, bytes);
  s.solo(ch);
  s.seekSeconds(t);
  const out = s.render(win * SR + 1).slice();
  s.destroy();
  return out;
}
const W = Math.round(0.05 * SR);
const rms = (a, w) => { let e = 0; for (let i = w * 2; i < (w + W) * 2 && i < a.length; i++) e += a[i] * a[i]; return 10 * Math.log10(e / (W * 2) + 1e-20); };
const n = M._openmpt_module_get_num_channels(new Song(M, bytes).mod);
console.log(`seek ${t}s lands on order:row ${target} (pattern ${landedPattern})`);
for (let ch = 0; ch < n; ch++) {
  const { out: ref } = straightFrom(ch);
  // The straight render here starts one frame before the row; the seek render
  // starts at the row, so shift by one frame.
  const sk = seeked(ch).subarray(2);
  const bad = [];
  for (let w = 0; w + W <= Math.min(ref.length, sk.length) / 2; w += W) {
    const a = rms(ref, w), b = rms(sk, w);
    if ((a > -50 || b > -50) && Math.abs(a - b) > 3) bad.push(`${(w / SR).toFixed(2)}s ${a.toFixed(0)}/${b.toFixed(0)}dB`);
  }
  if (bad.length) console.log(`channel ${ch + 1}: ${bad.length} windows differ (straight/seek): ${bad.slice(0, 6).join(", ")}${bad.length > 6 ? " ..." : ""}`);
}
