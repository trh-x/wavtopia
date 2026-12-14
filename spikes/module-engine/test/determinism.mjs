// Renders a module twice from the start and reports whether the two renders
// are identical. Usage: node determinism.mjs <file>
import { readFileSync } from "node:fs";
import { loadEngine, Song } from "./lib.mjs";
const { M } = await loadEngine();
const bytes = readFileSync(process.argv[2]);
const a = new Song(M, bytes).render(60 * 44100).slice();
const b = new Song(M, bytes).render(60 * 44100).slice();
let diff = 0, first = -1;
for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { diff++; if (first < 0) first = i; }
console.log(process.argv[2].split("/").pop(), diff === 0 ? "identical" : `differs: ${diff} samples, first at ${(first / 2 / 44100).toFixed(3)} s`);
