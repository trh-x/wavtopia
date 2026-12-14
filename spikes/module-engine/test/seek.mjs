// For one module: renders the song straight through, then seeks to a point
// every few seconds in three ways and compares 2 s of audio after each seek
// with the straight render at the same place.
//   seconds:  set_position_seconds(t), aligned at the position it reports
//   rowtable: set_position_order_row to the last row starting at or before t,
//             aligned at that row's start in the straight render
//   nosync:   as "seconds", with seek.sync_samples=0
// Usage: node seek.mjs <file> [stepSeconds]
import { readFileSync } from "node:fs";
import { loadEngine, Song, SAMPLE_RATE as SR } from "./lib.mjs";

const file = process.argv[2];
const step = Number(process.argv[3] || 5);
const winSeconds = Number(process.env.WIN || 2);
const { M } = await loadEngine();
const bytes = readFileSync(file);

// Straight render, recording where each row starts.
const ref = new Song(M, bytes);
const total = Math.ceil(ref.duration * SR) + SR;
const refAudio = new Float32Array(total * 2);
const rows = []; // { order, row, frame }
let frame = 0, last = "";
while (true) {
  const key = `${ref.order}:${ref.row}`;
  if (key !== last) { rows.push({ order: ref.order, row: ref.row, frame, songTime: ref.position }); last = key; }
  // Render one small block so row changes are seen promptly.
  const got = M._openmpt_module_read_interleaved_float_stereo(ref.mod, SR, 1, ref.buf);
  if (got === 0) break;
  refAudio.set(M.HEAPF32.subarray(ref.buf >> 2, (ref.buf >> 2) + got * 2), frame * 2);
  frame += got;
}
const refFrames = frame;
const rowFrame = new Map(); // "order:row" -> frames of each visit
for (const r of rows) { const k = `${r.order}:${r.row}`; if (!rowFrame.has(k)) rowFrame.set(k, []); rowFrame.get(k).push(r.frame); }
// The row a fresh seek lands on starts at the visit closest to `near`.
const frameOf = (order, row, near) => { const v = rowFrame.get(`${order}:${row}`); if (!v) return null; return v.reduce((a, b) => Math.abs(b - near) < Math.abs(a - near) ? b : a); };
ref.destroy();

const WIN = winSeconds * SR, SKIP = Math.round(0.01 * SR), SEARCH = 64;

function compare(audio, expectFrame) {
  // Best alignment within ±SEARCH frames, over the first 0.1 s.
  let best = 0, bestErr = Infinity;
  const n = Math.round(0.05 * SR);
  for (let off = -SEARCH; off <= SEARCH; off++) {
    const base = expectFrame + off;
    if (base < 0 || base + n >= refFrames) continue;
    let e = 0;
    for (let i = SKIP * 2; i < n * 2; i++) { const d = audio[i] - refAudio[base * 2 + i]; e += d * d; }
    if (e < bestErr) { bestErr = e; best = off; }
  }
  const base = expectFrame + best;
  const len = Math.min(WIN, audio.length / 2, refFrames - base);
  const db = (from, to) => {
    let e = 0, s = 0;
    for (let i = from * 2; i < to * 2; i++) { const r = refAudio[base * 2 + i]; const d = audio[i] - r; e += d * d; s += r * r; }
    return s === 0 ? (e === 0 ? -Infinity : Infinity) : 10 * Math.log10(e / s);
  };
  // Loudness envelope: 50 ms windows where the reference is above -50 dBFS.
  const W = Math.round(0.05 * SR);
  let maxDiff = 0, bad = 0, windows = 0, lastBad = null;
  for (let w = SKIP; w + W <= len; w += W) {
    let a = 0, b = 0;
    for (let i = w * 2; i < (w + W) * 2; i++) { const r = refAudio[base * 2 + i]; a += r * r; b += audio[i] * audio[i]; }
    const ra = 10 * Math.log10(a / (W * 2) + 1e-20), rb = 10 * Math.log10(b / (W * 2) + 1e-20);
    if (ra < -50 && rb < -50) continue;
    windows++;
    const d = Math.abs(ra - rb);
    if (d > maxDiff) maxDiff = d;
    if (d > 3) { bad++; lastBad = +(((w + W) / SR).toFixed(2)); }
  }
  return { off: best, first: db(0, SKIP), rest: db(SKIP, len), envMax: +maxDiff.toFixed(1), envBad: bad, windows, lastBad };
}

const results = { file, duration: refFrames / SR, rows: rows.length, seeks: [] };
for (let t = step; t < refFrames / SR - 3; t += step) {
  const r = { t };
  // seconds
  for (const [name, sync] of [["seconds", "1"]]) {
    const s = new Song(M, bytes);
    s.ctl("seek.sync_samples", sync);
    s.seekSeconds(t);
    const p = s.position;
    const expect = frameOf(s.order, s.row, t * SR);
    const audio = s.render(WIN);
    r[name] = { pos: +(p.toFixed(4)), row: `${s.order}:${s.row}`, ...(expect === null ? { off: null, rest: null, envMax: 999, envBad: 99 } : compare(audio, expect)) };
    if (expect !== null) r[name].landedAt = +((expect + r[name].off) / SR).toFixed(4);
    s.destroy();
  }
  // row table
  const target = Math.round(t * SR);
  let idx = 0;
  for (let i = 0; i < rows.length && rows[i].frame <= target; i++) idx = i;
  const row = rows[idx];
  const s = new Song(M, bytes);
  s.seekOrderRow(row.order, row.row);
  const rtLanded = `${s.order}:${s.row}`;
  const audio = s.render(WIN);
  r.rowtable = { pos: +(row.frame / SR).toFixed(4), ...compare(audio, row.frame) };
  // How many times this order/row is visited (pattern loops, jumps).
  r.rowtable.landedAt = +((row.frame + r.rowtable.off) / SR).toFixed(4);
  r.rowtable.sameRow = rtLanded === `${row.order}:${row.row}`;
  r.rowtable.visits = rows.filter((x) => x.order === row.order && x.row === row.row).length;
  s.destroy();
  // preroll: jump to a row P seconds before the target with
  // set_position_order_row, then render silently up to the target frame.
  for (const P of [5, 15, 30, Infinity]) {
    const name = P === Infinity ? "fromStart" : `preroll${P}`;
    const target = Math.round(t * SR);
    const s2 = new Song(M, bytes);
    let at = 0;
    if (P !== Infinity && target - P * SR > 0) {
      let k = 0;
      for (let i = 0; i < rows.length && rows[i].frame <= target - P * SR; i++) k = i;
      // rows[k].frame is one frame after the row really starts.
      s2.seekOrderRow(rows[k].order, rows[k].row);
      at = rows[k].frame - 1;
    }
    const t0 = performance.now();
    s2.render(target - at, () => {});
    const ms = performance.now() - t0;
    const audio = s2.render(WIN);
    r[name] = { ...compare(audio, target), prerollMs: +ms.toFixed(1) };
    s2.destroy();
  }
  results.seeks.push(r);
}
console.log(JSON.stringify(results));
