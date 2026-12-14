# Module engine spike (phase 0)

Throwaway code from phase 0 of
[docs/plans/browser-module-playback.md](../../docs/plans/browser-module-playback.md),
kept so the results can be reproduced. It isn't part of the pnpm workspace,
and nothing in the app uses it. Phase 1 replaces it with
`packages/module-engine`.

## Build

```bash
docker context show        # must be "default"
./build.sh
```

This downloads libopenmpt 0.8.10 into `build/`, checks its SHA-256, and
builds it with the `emscripten/emsdk:7.0.5` image into `dist/engine.mjs`:
one ES module with the wasm inlined. `src/engine.c` is a small wrapper that
exposes channel muting from libopenmpt's interactive extension.

## Node tests

Each takes a module file:

- `node test/channels.mjs <file>`: channel count, which channels make any
  sound alone (the stem rule), and render times.
- `node test/seek.mjs <file> [step]`: seeks every `step` seconds (default 5)
  with each method and compares the next `WIN` seconds (default 2) with a
  straight-through render. Prints JSON.
- `node test/seekchannels.mjs <file> <t> [win]`: for one seek, which channels
  differ from a straight-through render.
- `node test/determinism.mjs <file>`: whether two renders are identical.
- `node test/pattern.mjs <file> <channel> <fromOrder> <toOrder>`: one
  channel's pattern cells.

## Browser tests

```bash
node browser/serve.mjs <modulesDir>
```

Then open http://127.0.0.1:8765/. Pick a module from `<modulesDir>`, or a
file of your own. "Run tests" measures render speed on the main thread and in
a Web Worker, and checks that an AudioWorklet's output matches the main
thread's. "Play" plays the module in an AudioWorklet, and every 5 seconds
reports how much of each audio block's time rendering takes. The server
prints each result as a line of JSON.

### On a phone

Browsers only allow AudioWorklet on HTTPS or localhost, so serve HTTPS with
a self-signed certificate, on every interface:

```bash
HTTPS=1 node browser/serve.mjs <modulesDir> 0.0.0.0 8765
```

On the phone, open `https://<this machine's name>.local:8765/` (or its IP
address), accept the certificate warning, then use "Run tests" and "Play"
with Humvee, the module with the most channels. Stop the server with Ctrl-C
afterwards: while it runs, anyone on the network can download the modules
in `<modulesDir>`.
