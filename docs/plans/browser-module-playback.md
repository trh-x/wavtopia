# Plan: play module tracks in the browser with libopenmpt

Status: phases 0 to 4 done in December 2026 (Safari untested). Phase 5,
switching production over, is next.

## Goal

Play module tracks (XM, IT, S3M, MOD) in the browser with libopenmpt,
instead of streaming pre-rendered MP3 stems. Stems become muted and soloed
channels of a single player, and downloads are rendered in the browser.

This would:

- cut storage from about 3.7 GB to about 0.3 GB, because module tracks
  would only store the module and a full-track MP3
- keep stems perfectly in sync, because one engine plays every channel
- make downloads sound exactly like playback
- replace milkycli and Schism Tracker with one renderer, so the media
  service no longer needs the tools image or the git submodules

Tracks uploaded as WAV or FLAC are not affected.

## Evidence so far

In December 2026, six production modules were rendered with libopenmpt
0.7.13 (default settings) and compared with milkycli and Schism Tracker.

| Track | Format | Result |
|---|---|---|
| Clinical Rhythmz | IT | Practically identical (waveform correlation 0.99) |
| Escape, Hypo | S3M | Practically identical. Both are mono modules, and both engines render them in mono. |
| Dub One, Zion Wave, Pure Evil | XM | Similar overall. libopenmpt is about 2.5 dB quieter and about 0.15–0.2% slower, and some passages differ, most in Dub One (around 2:37 and 2:59). |

The XM differences sounded acceptable when listened to.

## Phase 0 results

The spike is in `spikes/module-engine/`. It builds libopenmpt 0.8.10 with
Emscripten 7.0.5 into one ES module, with the wasm inlined (2.3 MB, 700 KB
gzipped). A small C wrapper exposes channel muting. It was tested on all 25
production modules (20 XM, 3 IT, 2 S3M).

- **Runs everywhere we need.** The same file runs in Node (22 here, 18 in
  the media container), on the main thread, in a Web Worker and in an
  AudioWorklet, in Chrome 156 and Firefox 161. In an AudioWorklet it needs
  two small stand-ins, because that scope has no `performance` or `crypto`
  and the Emscripten runtime uses both. Its output there is identical to the
  main thread's. Safari hasn't been tested.
- **Stem rule.** A channel gets a stem if it makes any sound when played
  alone. Stems are numbered by channel from 1 ("Track 05" is channel 5), as
  milkycli and Schism Tracker do now. This matches the stored stems of all
  25 tracks exactly: 279 stems, none extra and none missing.
- **Deterministic.** Rendering a module twice gives identical output, for
  all 25. Modules with random volume, pan or vibrato didn't, until the engine
  build after phase 4 (`+2`) seeded those from the position in the song.
- **Fast.** A full render of a 7–8 minute module takes about 0.35 s in
  Chrome or Firefox on a desktop (about 1,350× real time), and about 1 s on
  the production server (i7-7700, about 460×). Rendering each channel alone,
  for waveforms, takes about 10 s per track on the server. Playing Humvee
  (18 channels, the most in production) uses 26 µs of each 2.9 ms audio
  block on the desktop, under 1%.
- **Seeking needs a pre-roll.** See "Seeking" for the details. libopenmpt's
  own seek drops notes that were keyed off but are still ringing, so the
  player jumps to a point well before the target and renders forward from
  there. That matches a straight-through render in all but a handful of
  1,952 test seeks.
- **Durations differ slightly.** For most XMs, libopenmpt's duration is
  about 0.5 s longer than the stored one, and for three (Baseline, Cable and
  You're Mine) about 5 s longer. The new pipeline takes the duration from
  libopenmpt, so the waveform, MP3 and player will agree.

**Phone (Pixel 6a, Chrome 151).** Everything works, including the
AudioWorklet, whose output again matches the main thread's exactly:

- Humvee renders in about 0.9 s on the main thread or in a Worker, about
  520× real time, and one channel alone in about 0.3 s.
- Playing it uses 40–47 µs of each 2.9 ms audio block, about 1.5%.
- Loading the engine takes 40–90 ms.

So a 30 s pre-roll takes about 60 ms on this phone, and the 100 ms budget
allows a pre-roll of about 50 s. Rendering a whole song from the start
(about 0.9 s) is too slow to do on every seek, which is why the pre-roll
length adapts to the device. The Pixel 6a is a 2022 phone; an older or
cheaper phone may be 2–3 times slower, which still leaves plenty of
headroom for playback. No production module has 32 channels, so CPU use for
one is estimated from the 18-channel figure: about 3% on this phone.

**Safari is untested,** for lack of an iPhone. It's a risk (see "Risks"),
to check before the player is switched on for everyone (phase 5).

## Decisions

### Settled

1. **Playback:** module tracks play in the browser with libopenmpt.
2. **Stems:** a module track's stems are its channels, muted and soloed
   within one player. Module tracks no longer store stem audio.
3. **Downloads:** full-track and stem downloads of module tracks are
   rendered in the browser. WAV comes first. FLAC and zips of all stems may
   follow.

4. **One engine everywhere:** the browser and the media service use the same
   pinned libopenmpt build and settings, so stored waveforms and MP3s match
   what the browser plays.
5. **Full-track MP3:** each module track keeps a full-track MP3, rendered by
   libopenmpt and encoded as VBR (mono for mono modules). It's used on
   devices that can't run the player, in track lists, and for sharing.
6. **Waveforms:** the media service still makes waveforms, for the full track
   and each channel.
7. **Original module downloads** come from storage, as now.
8. **WAV/FLAC uploads:** these tracks are unchanged.
9. **Quota:** module stems store no audio, so they aren't charged for. Only
   the full track counts toward quota, and `Stem.quotaSeconds` is 0 for
   module stems. The stem charges are refunded when the old stem files are
   deleted in phase 5.
10. **libopenmpt settings:** the defaults (8-tap interpolation, 100% stereo
    separation, default volume ramping). If tracks should later play at a
    similar loudness, that's done with a gain per track
    (`Track.replayGain` already exists), not by changing settings per
    format.
11. **Forks of module tracks:** the player mixes module channels with
    uploaded audio stems (see "Forks"). Forks don't get rendered stem files.
12. **Seeking:** jump to a checkpoint well before the target, then render
    forward to the exact sample (see "Seeking"). The checkpoints are worked
    out when the track is processed, so a seek lands exactly where the
    waveform shows. Phase 0 changed this from a plain row table, because
    jumping to a row drops notes that are still ringing.
13. **Removing the old stems:** the old stem files are deleted once you've
    tested the new player and are happy with it, not after a fixed period.

### Separate from this plan

- **Cloudflare.** The move to R2 and Pages comes after this plan (see
  phase 7).
- **Licence download terms.** What `allowsSharing`, `allowsStemSeparation`
  and `allowsStemSharing` should block is recorded in KNOWN_ISSUES.md. See
  "Frontend: downloads" for how this plan limits enforcing them on module
  tracks.

## How it works

### The engine package

A new workspace package, `packages/module-engine`, wraps a libopenmpt
WebAssembly build that we build ourselves:

- **Why our own build:** no published npm package exposes the interactive
  extension API (`openmpt_module_ext`, which includes
  `set_channel_mute_status`). Building it also lets us pin the exact version.
  libopenmpt builds for WebAssembly with `make CONFIG=emscripten`. To run
  inside an AudioWorklet it needs `WASM_ASYNC_COMPILATION=0`, `MODULARIZE`,
  `EXPORT_ES6` and `SINGLE_FILE`.
- **Build:** the phase 0 build script (`spikes/module-engine/build.sh`)
  pins libopenmpt 0.8.10 and the `emscripten/emsdk:7.0.5` image, checks the
  source tarball's SHA-256, and builds with `-O2` rather than libopenmpt's
  default `-Oz`. In an AudioWorklet, the engine needs stand-ins for
  `performance` and `crypto`; the spike's `browser/processor.mjs` has them.
- **Interface:**
  - load a module
  - read its channel count, duration and whether it's mono
  - set which channels are muted
  - seek
  - render audio in blocks
  - apply the shared settings
- **Engine version:** a constant, stored on each track when it's rendered
  (see "Data model"). After an upgrade, the stored MP3 and waveforms can be
  regenerated if output changes.
- **Runs in Node and the browser.** The media service runs it in a worker
  thread, so that rendering doesn't block the event loop.

### Media service: processing an upload

The module conversion job changes as follows:

1. Render the full mix with libopenmpt. Encode it as a VBR MP3 (mono if the
   module is mono), and make its waveform and duration.
2. Render each channel alone, only to make its waveform and check whether it
   has any sound. The rendered channel audio is then discarded. A channel
   gets a stem if any sample of it alone is non-zero, which matches today's
   stems exactly (see "Phase 0 results"). While rendering the full mix, also
   record the seek checkpoints (see "Seeking").
3. Create a `Stem` row for each channel that has sound, recording its channel
   number. These rows have no audio URL.

As a result, these go away:

- milkycli and Schism Tracker, `Dockerfile.tools` and the `deps/` submodules
- for module tracks: stem MP3 uploads, and on-demand WAV/FLAC conversion and
  caching

These stay, for WAV/FLAC uploads and forks:

- the audio processing queue
- stem processing
- full-track replacement
- regeneration

### Data model

These migrations only add data:

- `Stem.channel Int?`: the module channel a stem plays. It's null for stems
  made from uploaded audio.
- `Track.renderEngine String?`: the engine version that produced the stored
  MP3 and waveforms. It's null for tracks still on the old pipeline.
- `Track.seekCheckpoints Json?`: the seek checkpoints from that render, as
  an array of `{ order, row, frame }`. It's null for tracks still on the old
  pipeline.

The data clean-up is destructive, and needs a deliberate decision when it's
deployed. It deletes old stem files, clears `Stem.mp3Url`, `wavUrl` and
`flacUrl` for module stems, and refunds their quota. List it in DEPLOYING.md
under "Migrations that need this".

### Frontend: playback

- **A module player context** for the track page:
  - one libopenmpt instance in an AudioWorklet
  - a single clock, with play, pause and seek
  - a mute mask driven by the existing mute and solo controls
- **Preview and Sync modes** become views of the same player:
  - Preview solos one stem.
  - Sync plays the mix with stems muted or unmuted as chosen.
  - For module tracks this replaces the per-stem `<audio>` and wavesurfer
    syncing in `SyncedPlaybackContext`, including its 20 ms resync threshold.
- **Waveforms:**
  - Wavesurfer is used only to draw the stored peaks and the playhead, which
    follows the player's clock.
  - Clicking a waveform seeks the player (see "Seeking").
- **Loading:**
  - The track page shows a short loading state while the module and the
    WebAssembly module load. Playback doesn't start on the MP3 and switch
    to the engine mid-song: the MP3's encoder padding and the engine's
    seeking would make an audible jump.
  - If the engine can't load (for example, no AudioWorklet), the page falls
    back to the full-track MP3 and hides the stem controls.
- **Fetching the module:** a new route, for example `GET /:id/module`,
  serves the module for playback. It checks access like the other track
  routes, so private tracks stay private. It can't reuse
  `GET /:id/original`, because that route records a `DOWNLOAD` event, and
  every play would count as a download.
- **Play counts:** plays are now recorded through `usePlayUsage`, which
  listens to wavesurfer's audio. The module player must report plays the same
  way, for the track and for each stem, or module tracks stop counting
  plays.
- **Track lists** keep playing the full-track MP3 and don't load the engine.

### Seeking

A tracker module isn't a recording, so a player can't just jump to a point
in a file. When you seek, the sound at that point can depend on notes,
volume slides and effects that started earlier. libopenmpt handles most of
this by running the song's pattern logic from the start up to the seek
point, without rendering audio, so channel state is restored.

An earlier test of 16 seeks, with libopenmpt 0.7.13, suggested this
restored notes that started before the seek point. Phase 0 tested far more
seeks and found the exceptions.

**What phase 0 found.** In December 2026, libopenmpt 0.8.10 sought to a
point every 5 seconds in all 25 production modules (1,952 seeks). Each seek
was compared with a straight-through render over the following 10 seconds,
lined up exactly by the row the seek landed on:

| Seek method | Seeks with a passage 3 dB or more off | Seeks missing a sound | Seeks identical to the sample |
|---|---|---|---|
| libopenmpt's seek (`set_position_seconds`) | 187 | 49 | 129 |
| Jump to the row (`set_position_order_row`) | 210 | 52 | 115 |
| Jump to a row 5 s earlier, render forward | 40 | 8 | 1,447 |
| Jump to a row 30 s earlier, render forward | 14 | 3 | 1,637 |
| Render from the start | 2 | 0 | 1,789 |

- **libopenmpt's seek drops notes that were keyed off but still ring.** In
  every case of missing sound that was looked at, a note was keyed off
  (`===`) a row after it started, but its instrument has a long release, so
  it keeps sounding for many seconds. In Cable, an F-3 at 0:00 drones
  through the whole first section. After a seek, those notes are silent
  until the channel plays its next note.
- **Rendering forward from earlier fixes it.** Rendering is deterministic,
  so starting earlier and rendering up to the target restores everything
  that started after the earlier point. The remaining 3 misses with a 30 s
  pre-roll are in Cable, whose drone started more than 30 s before. The
  other differences are a few short passages slightly louder or quieter,
  where two sounds overlap slightly out of phase.
- **libopenmpt's position clock drifts.** The position libopenmpt reports
  drifts from the rendered audio by about 0.015%, up to about 60 ms by the
  end of a song. The playhead must come from counting rendered samples, not
  from that clock.
- **It's cheap.** On a desktop, a 30 s pre-roll takes 29 ms (median, 81 ms at
  most), and rendering from the start up to 570 ms.

**Chosen approach: checkpoints and a pre-roll.**

- When the media service renders the full mix, it records a checkpoint
  every 10 seconds: the order and row starting there, and the sample where
  that row starts. These are stored with the track's waveform data, a few
  dozen numbers. Rendering is deterministic, so the browser's engine
  reproduces those positions exactly, as long as both use the same engine
  version (`Track.renderEngine`).
- To seek, the player picks the latest checkpoint at least P seconds before
  the target, jumps to it with `set_position_order_row`, and renders
  silently up to the exact target sample. Then it plays from there, so the
  audio lines up with the waveform and the MP3 to the sample.
- P is as long as the device can render in about 100 ms, measured as it
  plays, and at least 30 s. On a desktop this means rendering from the start
  in most songs. Seeking to a point within P seconds of the start simply
  renders from the start.
- Long drones that started before the pre-roll can still be missing. That's
  rare, it's the same limitation every tracker player has, and the channel
  comes back with its next note.

### Frontend: downloads

- **How:** downloads render in a Web Worker, faster than real time, with
  other channels muted for a stem, and show progress.
- **Format:** 16-bit WAV at 44.1 kHz, stereo or mono to match the module.
- **Download counts:** each download is still recorded through
  `POST /:id/usage` and `POST /:id/stem/:stemId/usage`.
- **Access and licences:** licences don't restrict downloads for any track
  at the moment, module or WAV/FLAC: anyone who can access a track can
  download it (see "Licence download terms aren't enforced" in
  KNOWN_ISSUES.md). So rendering downloads in the browser doesn't widen
  access today. It does limit what could be enforced later. With browser
  playback, anyone who can play a module track has the module, so for module
  tracks a licence that forbids downloads or stem sharing could only ever be
  advisory: the site could hide the buttons, but not stop someone rendering
  the stems themselves. WAV/FLAC tracks only send an MP3 for playback, so
  the server could still withhold their lossless files and stems.
- **Memory:** a 6-minute stereo WAV is about 63 MB. Stems are therefore
  downloaded one at a time at first.
- **Later:** a zip of all stems (streamed to disk where the browser allows,
  otherwise built one file at a time), and FLAC through a WebAssembly encoder
  loaded only when needed.

### Forks

A fork of a module track keeps the module, and its stems keep their channel
numbers. Replacing or adding a stem uploads audio as now, and that stem gets
an audio URL and no channel.

- **Playback:** the engine plays the channels that still belong to the fork.
  Replaced and deleted channels stay muted. Audio stems play as buffers on
  the same `AudioContext` clock, started at the same moment as the engine.
- **Regenerating the full track:** the media service renders the module with
  only the fork's channels unmuted, then mixes in its audio stems.
- **Downloads:** downloading an audio stem works as now. Downloading a
  module-channel stem renders it in the browser.
- **Original module download:** for a fork, this is the upstream module, not
  the fork's audio. The page should say so.

## Phases

Each phase can be released on its own. A feature flag (`module-player`,
which uses the existing `FeatureFlag` and `UserFeature` tables) controls
whether the browser uses the new player, so it can be tried on your account
before everyone else's.

### Phase 0: spike (done)

Settled the unknowns before building anything (see "Phase 0 results"):

- [x] Build libopenmpt for WebAssembly with the interactive extension
  exported, and check that one build runs in Node, in a Web Worker and in an
  AudioWorklet (Chrome and Firefox).
- [x] Work out the rule that decides which channels get a stem, and check
  it against every production track's stems.
- [x] Test seeking across every production module, and choose an approach.
- [x] Measure render speed on a desktop and on the server.
- [x] Measure render speed and playback CPU on a phone (Pixel 6a).
- [ ] Check that it all works in Safari on an iPhone. Skipped for lack of
  one; see "Risks".

### Phase 1: engine package (done)

- `packages/module-engine`: the build script (`native/build.sh`), the pinned
  WebAssembly build (`wasm/engine.mjs`), the TypeScript wrapper and the
  shared settings. The build is reproducible, and it's committed, so CI and
  development don't need Emscripten.
- The wrapper also records seek checkpoints while rendering, and seeks with
  a pre-roll (see "Seeking"), so the browser player can use the same code.
- The Node entry point loads the ES module through `wasm/load.cjs`, because
  the media service compiles to CommonJS. It works on Node 18, which the
  production images use. The browser entry point comes with phase 3.
- Tests in Node use two small modules written for the tests
  (`test/fixtures/make-fixtures.mjs`). They check the channel count,
  duration and mono detection, that muting a channel removes it from the
  mix, that rendering is repeatable, and that seeking with a pre-roll gives
  exactly the audio of a render from the start.

### Phase 2: media service pipeline (done)

- Uploads, the re-render CLI and the on-demand WAV/FLAC downloads all render
  with libopenmpt now: `convertModuleToWAV` in
  `packages/media/src/services/module-converter.ts` keeps its shape, so the
  MP3 encoding and waveforms are unchanged. Nothing calls milkycli or Schism
  Tracker any more; phase 6 removes them from the image.
- Uploads still get stem MP3s, so playback doesn't change for anyone. Each
  stem records its channel, and each track its engine version and seek
  checkpoints (migration `20261214000000_add_module_render_fields`, which
  only adds columns). Forks copy all three.
- **The MP3s stay CBR for now** (320 kbps for the full track, 192 for stems),
  and only mono modules get mono MP3s. The current player keeps the full
  track and stems in step by seeking each, and seeking in a VBR MP3 is less
  exact. The full track moves to VBR when the new player takes over
  (phase 5).
- **Rendering runs on the event loop,** not in a worker thread: each render
  takes about a second at most on the server, and the converter yields
  between renders, so HTTP requests and BullMQ's job locks aren't held up.
  A worker thread is worth adding if renders get longer.
- The re-render CLI matches stems by channel, or by name ("Track 05") for
  stems rendered before channels were recorded. A channel with sound and no
  stem gets a new one. **A stem whose channel has no sound in the new render
  keeps its old audio** and its charge, rather than losing its audio, so the
  current player can still play it; the CLI reports it. That never happened
  in phase 0's comparison of the 25 production tracks. A track with a renamed
  stem and no recorded channel is refused, as its channel isn't known.
- A stem download renders just that stem's channel.
- Integration tests use the real engine, with the test modules from
  `packages/module-engine/test/fixtures`.

### Phase 3: browser player (done, without a flag)

There's no feature flag: the module player plays every module track it can,
which is any track rendered with libopenmpt (`Track.renderEngine`) whose
stems all have a channel. Other tracks, and browsers without AudioWorklet
(or outside a secure context), keep the MP3 players. Until phase 5
re-renders the production tracks, only new uploads qualify.

- **The engine in the browser:** `@wavtopia/module-engine/worklet` is the
  AudioWorklet processor, bundled by Vite as an ES module worker (2.5 MB).
  `@wavtopia/module-engine/shared` has what the page needs to talk to it,
  so the page's own bundle doesn't include the engine. The processor's
  logic is in `PlayerCore`, which is tested in Node with the real engine.
- **Seeking** renders the pre-roll in slices of about 2 ms per audio block,
  so a seek never holds up the audio thread; the pre-roll is silent. Its
  length adapts to how fast the device renders (at least 30 s).
- **The page:** `packages/frontend/src/pages/TrackDetails/module-player/`.
  `ModulePlaybackProvider` sits outside the MP3 players, so changing mode
  doesn't reload it. Waveforms are drawn on a canvas from the stored peaks,
  as wavesurfer draws them, since wavesurfer is built around a media element.
  The clock follows the processor's position reports and the audio
  context's clock, allowing for the output latency.
- **The two modes are views of one player:**
  - Preview plays one source at a time: the full mix, or one stem's channel.
    The position is shared, so switching between stems carries on at the
    same point. A stem's solo button previews it.
  - Sync works as the old sync player did: the full track's play button
    plays or pauses the whole mix, and each stem's adds that stem to a
    layer of stems playing in step, or takes it out. A solo plays one stem,
    over either.
- **Play counts** use `usePlayUsage`, as the MP3 players do: for whatever
  is heard, which is the full track when the whole mix plays, or else each
  stem heard (previewed, layered or soloed).
- **The module** comes from `GET /api/track/:id/module`, which checks access
  and records no download.
- **If the engine fails to load,** the page falls back to the MP3 players.
- **Forks with audio stems** (stems with no channel) still use the MP3
  players. Mixing module channels with audio stems is left for later; there
  are no forks in production.
- **Tested** in headless Chrome against a local copy of production, with
  four tracks re-rendered: play, pause, seeking, switching modes and solo.

### Phase 4: browser downloads (done)

- **WAV downloads** of the full track and of each stem, for tracks the module
  player can play, render in a Web Worker
  (`@wavtopia/module-engine/render-worker`) and show their progress on the
  button. Escape (4:42) takes about 1.5 s on a desktop. They no longer call
  the media service's convert-audio route.
- **The same samples as the server:** the code that collects rendered audio
  and writes 16-bit WAVs (`src/wav.ts`) moved from the media service into
  module-engine, and both use it. A browser download is byte for byte the
  same as a render in Node.
- **Mono or stereo** as the module plays, as the media service renders them.
- **Stem lengths:** when the song ends, libopenmpt renders until the notes
  still sounding have died away. A stem therefore ends when its own channel
  does, a little before the full track in some songs (in Escape, 277.9 s
  against 281.9 s). Every stem starts at the same point, so they still line
  up. The media service's stored stems are the same.
- **Download counts** are recorded through the usage routes, with format
  WAV.
- **FLAC downloads** render in the browser too, with libFLAC 1.5.0 built to
  WebAssembly (`wasm/flac.mjs`, 178 KB, loaded only for a FLAC). It encodes
  as it renders, so the song is never held uncompressed. The files decode to
  exactly the samples of the WAV render. Escape's full track takes about
  1.8 s on a desktop. The bytes differ from the media service's FLACs
  (FFmpeg's encoder), but the audio is the same.
- **Later:** zips of all stems.
- The render worker carries its own copy of the engine (2.5 MB, loaded only
  when downloading), separate from the player's AudioWorklet.

### Phase 5: switch over and clean up

1. Re-render all module tracks with the updated CLI, starting with a dry run.
2. Turn the flag on for everyone. Keep the old stem files until you've
   tested the new player and are happy with it, so the old player can be
   switched back on if needed.
3. Then delete the old stem files, clear their URLs and refund the stem
   charges. This step is destructive, so it's run only when you say so (see
   "Data model").

### Phase 6: remove the old pipeline

- Remove:
  - milkycli and Schism Tracker
  - `Dockerfile.tools` and the `deps/` submodules
  - the module branches of `module-converter.ts` and of the WAV/FLAC
    conversion queue
  - the feature flag
- Update AGENTS.md, the README and DEPLOYING.md.

### Phase 7 (separate): Cloudflare

Afterwards, storage is the modules, full-track MP3s, cover art and any
WAV/FLAC uploads, well within R2's free 10 GB. Three things need handling:

- **Upload size.** Cloudflare's free plan rejects request bodies over
  100 MB when it proxies a site, and the upload limit is 500 MB
  (`packages/backend/src/middleware/upload.ts`). Either serve the API from a
  subdomain that Cloudflare doesn't proxy, or upload straight to R2 with
  presigned PUT URLs.
- **Bucket policies.** R2 doesn't support them, so the storage service's
  `setBucketPolicy` call at startup has to go.
- **Download URLs.** `getFileUrl` rewrites MinIO presigned URLs to
  `/storage/` for nginx. With R2 it would hand out R2 presigned URLs
  instead.

## Risks

- **Building libopenmpt ourselves.** We maintain an Emscripten build. To
  reduce this, the build is pinned and scripted, and the binary is committed
  or published as an artifact, so normal development doesn't need
  Emscripten.
- **Slow phones.** Playback or download rendering may be too heavy. Phase 0
  measures this. The MP3 fallback means a slow phone can always play the
  track.
- **Output changes between libopenmpt versions.** The version is pinned and
  stored per track, and the CLI re-renders tracks after an upgrade.
- **Timing differences in XM.** libopenmpt's slightly different tempo means
  stored audio and playback can only match if both come from libopenmpt,
  which this plan ensures.
- **Safari is untested.** Chrome and Firefox work, on a desktop and on
  Android, but nothing here has run in Safari. Check on an iPhone or a Mac before phase 5 switches the player
  on for everyone; until then the flag only shows it to chosen accounts, and
  the MP3 fallback still works.
- **Seeking.** See "Seeking". A seek can miss a long drone that started
  before the pre-roll, until that channel's next note. On a slow phone the
  pre-roll is shorter, so this is more likely there.
- **Download counts are easier to inflate.** They're reported by the
  browser after it renders a download, not recorded by the server as it
  serves a file.
- **Browser support.** AudioWorklet and WebAssembly are supported in all
  current browsers. Older ones fall back to the MP3 without stem controls.

## Out of scope

- Editing modules in the browser.
- Formats other than XM, IT, S3M and MOD. libopenmpt reads many more, but
  uploads stay limited to these for now.
