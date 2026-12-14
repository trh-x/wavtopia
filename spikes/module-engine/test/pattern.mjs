// Prints one channel's cells for a range of orders, with the time each row
// starts. Usage: node pattern.mjs <file> <channel 1-based> <fromOrder> <toOrder>
import { readFileSync } from "node:fs";
import { loadEngine, Song } from "./lib.mjs";
const [file, chArg, fromArg, toArg] = process.argv.slice(2);
const ch = Number(chArg) - 1;
const { M } = await loadEngine();
const s = new Song(M, readFileSync(file));
for (let o = Number(fromArg); o <= Number(toArg); o++) {
  const p = M._openmpt_module_get_order_pattern(s.mod, o);
  const rows = M._openmpt_module_get_pattern_num_rows(s.mod, p);
  const cells = [];
  for (let r = 0; r < rows; r++) {
    const ptr = M._openmpt_module_format_pattern_row_channel(s.mod, p, r, ch, 0, 1);
    const text = M.UTF8ToString(ptr);
    M._openmpt_free_string(ptr);
    if (text.replace(/[ .\-^]/g, "") !== "") cells.push(`${r}:${text}`);
  }
  console.log(`order ${o} (pattern ${p}): ${cells.join("  ")}`);
}
