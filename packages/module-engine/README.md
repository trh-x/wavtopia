# @wavtopia/module-engine

Plays and renders tracker modules (XM, IT, S3M, MOD) with
[libopenmpt](https://lib.openmpt.org/), compiled to WebAssembly. The same
engine runs in Node (the media service) and in browsers, so stored audio,
waveforms, playback and downloads all match. See
[docs/plans/browser-module-playback.md](../../docs/plans/browser-module-playback.md).

## Use

```ts
import { loadEngine, SAMPLE_RATE } from "@wavtopia/module-engine";

const engine = await loadEngine();
const song = engine.load(moduleBytes);
song.solo(2); // play only the third channel
const out = new Float32Array(4096 * 2); // interleaved stereo
while (song.render(out) > 0) {
  // ...
}
song.dispose();
```

- **Settings.** Every render uses the settings in `src/settings.ts`, at
  `SAMPLE_RATE` (44.1 kHz).
- **Seeking.** `song.renderWithCheckpoints()` renders the song once and
  records checkpoints. `song.seek(frame, checkpoints, preroll)` jumps to a
  checkpoint at least `preroll` frames before the target, then renders
  forward to it. Jumping straight to a point drops notes that are still
  ringing, which the pre-roll restores. The media service records the
  checkpoints when it processes a track and stores them with it, so the
  player has them for the whole song before it starts playing. Without
  checkpoints, `seek` still lands exactly, but renders from the current
  position or from the start, which is slower.
- **Position.** `song.frame` counts the frames rendered from the start of
  the song. Use it for the playback position: libopenmpt's own position in
  seconds drifts from the audio.

The browser entry point comes with the player (phase 3 of the plan).

## The WebAssembly build

`wasm/engine.mjs` is generated, and committed so that development and CI
don't need Emscripten. It contains libopenmpt 0.8.10 and the small wrapper
in `native/engine.c`, which exposes channel muting.

To rebuild it, run `pnpm build:wasm`. It needs Docker, with the `default`
context. The build is reproducible: the same inputs give the same file.
Whenever a change could alter the output, bump `ENGINE_VERSION` in
`src/version.ts`. Tracks store the version that rendered them, so they can be
re-rendered.

`wasm/load.cjs` loads the ES module from CommonJS, which is what the media
service compiles to.

## Tests

`pnpm --filter @wavtopia/module-engine test`. The modules in `test/fixtures`
were written for the tests by `test/fixtures/make-fixtures.mjs`.
