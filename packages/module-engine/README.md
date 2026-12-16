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
- **Muting.** A muted channel keeps playing silently, effects included, so a
  channel rendered alone stays in time with the mix, and channels add up to
  it. (libopenmpt's own muting stops the channel.) The one exception is an S3M
  that has muted channels of its own: pattern loops on channels muted with
  `setMuted` are then ignored, as Scream Tracker 3 ignores a muted channel's
  effects.
- **Random effects.** Random volume, pan and vibrato are seeded from the
  position in the song, so every render is the same, as is playback after a
  seek. Only plugins with a random LFO can sound different after a seek.
- **Position.** `song.frame` counts the frames rendered from the start of
  the song. Use it for the playback position: libopenmpt's own position in
  seconds drifts from the audio.

## In the browser

- `@wavtopia/module-engine/worklet` is an AudioWorklet processor that plays
  a module; bundle it as a worker URL (with Vite,
  `import url from "@wavtopia/module-engine/worklet?worker&url"`) and load
  it with `audioWorklet.addModule`. The page talks to it with the messages
  in `src/worklet/protocol.ts`. Its logic is in `PlayerCore`, which the tests
  run in Node.
- `@wavtopia/module-engine/shared` has the settings, the engine version and
  the message types, without the engine, for the page's own bundle.
- `@wavtopia/module-engine/browser` loads the engine itself, in a page or a
  worker, and the FLAC encoder (`loadFlac`).
- `@wavtopia/module-engine/render-worker` is a Web Worker that renders a
  WAV or FLAC file, for downloads.

These entry points are TypeScript source, compiled by the bundler.
`tsconfig.browser.json` type checks them as part of `pnpm build`.

## The WebAssembly build

`wasm/engine.mjs` is generated, and committed so that development and CI
don't need Emscripten. It contains libopenmpt 0.8.10 and the small wrapper
in `native/engine.c`, which exposes channel muting and the seeding of random
numbers. `native/internals.cpp` implements those with libopenmpt's internal
headers, as its API doesn't offer them, so check it when upgrading
libopenmpt; the tests cover both.

To rebuild it, run `pnpm build:wasm`. It needs Docker, with the `default`
context. The build is reproducible: the same inputs give the same file.
Whenever a change could alter the output, bump `ENGINE_VERSION` in
`src/version.ts`. Tracks store the version that rendered them, so they can be
re-rendered.

`wasm/load.cjs` loads the ES module from CommonJS, which is what the media
service compiles to.

### The FLAC encoder

`wasm/flac.mjs` is a FLAC encoder: libFLAC 1.5.0 (BSD licence, in
`wasm/flac.LICENSE`) with the wrapper in `native/flac.c`. It's separate from
the engine, so it's only loaded for a FLAC download. `renderFlac` encodes as
it renders, so a song is never held uncompressed. Rebuild it with
`pnpm build:flac`, which works like `build:wasm`.

## Tests

`pnpm --filter @wavtopia/module-engine test`. The modules in `test/fixtures`
were written for the tests by `test/fixtures/make-fixtures.mjs`.
