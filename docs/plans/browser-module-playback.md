# Plan: play module tracks in the browser with libopenmpt

Status: decisions made, December 2026. Phase 0 decides whether to go ahead.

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
12. **Seeking:** a row table worked out when the track is processed, so a
    seek lands exactly where the waveform shows (see "Seeking"). This
    depends on phase 0 showing that jumping to a row restores the same state
    as playing up to it. If it doesn't, the fallback is libopenmpt's own
    seeking.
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
   has any sound. The rendered channel audio is then discarded. Which
   channels get a stem needs a rule of our own. Today milkycli and Schism
   Tracker decide which channels get a file (Escape has 16 channels but 14
   stems), and nothing in our code removes silent ones. The rule could be
   "channels with at least one note" or "channels above a level threshold";
   phase 0 works out which matches today's stems.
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
volume slides and effects that started earlier. libopenmpt handles this by
running the song's pattern logic from the start up to the seek point,
without rendering audio, so channel state is restored.

**What a test showed.** In December 2026, libopenmpt 0.7.13 sought to 4
points in each of Dub One, Pure Evil, Clinical Rhythmz and Escape (16 seeks
in all). The results were compared with a straight-through render:

- **Notes started before the seek point kept playing.** The level in the half
  second after each seek was within 0.1 dB of the straight-through render in
  15 of the 16 cases. The other case, in Dub One, was within 1.2 dB. Where
  the two renders could be lined up, they matched closely (errors of -20 to
  -40 dB). Turning `seek.sync_samples` on or off made no difference in these
  cases.
- **The position is off by up to a row.** libopenmpt starts playing at the
  start of a row. The audio after a seek lined up with the straight-through
  render at a point up to about 100 ms away from the position libopenmpt
  reported. That's roughly one row at these tempos. The stored waveforms and
  the full-track MP3 come from straight-through renders, so a seek can play
  audio up to a row away from what the waveform shows at the playhead.

These were only 16 seeks. A forum report describes a long sample that
didn't play after a seek, which `seek.sync_samples` fixed. Pattern loops and
other unusual effects haven't been tested.

**Chosen approach: a row table.** When the media service renders the
full track, it also records the sample position where each row starts
(libopenmpt reports the current order and row as it renders). The table is
stored with the track: a few thousand numbers. To seek, the player finds the
last row that starts before the target, jumps to it with
`set_position_order_row`, then renders and throws away the samples up to
the exact target. Seeks then land on the same timeline as the waveform and
the MP3, to the sample, as long as jumping to a row restores the same state
as playing up to it. Phase 0 checks this on every production module.

**Fallback, if phase 0 rules the row table out.** Use libopenmpt's own seeking and move the playhead
to the position it reports. This needs no stored data, but the playhead can
be up to a row away from the waveform. That matters more for forks, whose
audio stems play on the straight-through timeline and would be up to a row
out of step with the module channels after a seek.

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

### Phase 0: spike (1–2 days)

Settle the unknowns before building anything:

- Build libopenmpt (0.7.x or 0.8.x) for WebAssembly with the interactive
  extension exported. Check that one build runs in Node, in a Web Worker and
  in an AudioWorklet.
- Check that rendering one channel alone matches today's stem split. Today's
  stems are named by channel (milkycli `-multi-track`, Schism Tracker
  `%c`). Map each production track's stems to channel numbers, and work out
  the rule that decides which channels get a stem (see "Media service").
- Test seeking across every production module (see "Seeking"): seek every
  few seconds and compare the result with a straight-through render. That
  includes the row-table approach, and modules with pattern loops and long
  samples.
- Measure render speed on a mid-range phone and on the server.
- Measure CPU use while playing a 32-channel module on a phone.

The spike's result decides whether to go ahead.

### Phase 1: engine package

- `packages/module-engine`: the build script, the pinned WebAssembly binary,
  the TypeScript wrapper and the shared settings.
- Tests in Node:
  - a small module in `test/fixtures` (with a licence that allows it, or
    one written for the tests)
  - checks of channel count, duration and mono detection
  - a check that rendering with a channel muted removes that channel
  - a check that rendering twice gives identical output
- CI builds or downloads the pinned binary, so it isn't rebuilt every run.

### Phase 2: media service pipeline

- Run the new conversion job when a new module track is uploaded. This
  doesn't change playback for anyone, because uploads still get stems.
  The difference is that the stems come from libopenmpt, with a stored
  channel.
- Add the `Stem.channel` and `Track.renderEngine` migrations.
- Update the re-render CLI (`packages/media/src/cli/rerender-track.ts`) to
  re-render existing tracks with libopenmpt and set `Stem.channel`. It keeps
  stem IDs and stats, as now. Stems are matched by channel number, not
  position, because libopenmpt may find sound on a slightly different set of
  channels. An existing stem with no matching channel keeps its row and
  stats but gets no audio; the CLI reports it, and its owner can delete it.
  A channel with sound and no existing stem gets a new stem.
- Integration tests use the real engine, which doesn't need faking because
  it's WebAssembly. The MinIO fake stays.

### Phase 3: browser player, behind the flag

- The module player context, the AudioWorklet, the clock and the mute mask.
- Waveforms connected to the player, and the MP3 fallback.
- Forks: playing module channels and audio stems together.
- Tests:
  - unit tests for the mute and solo logic and the clock, written to run
    without an AudioWorklet so they work in jsdom
  - the engine itself is covered by phase 1's tests

### Phase 4: browser downloads, behind the flag

- WAV downloads of the full track and single stems, from a Web Worker, with
  progress.
- Usage recording.
- Download buttons for module tracks stop calling the media service's
  convert-audio route.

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
- **Seeking.** See "Seeking". Without the row table, a seek can land up to
  about 100 ms away from where the waveform shows.
- **Download counts are easier to inflate.** They're reported by the
  browser after it renders a download, not recorded by the server as it
  serves a file.
- **Browser support.** AudioWorklet and WebAssembly are supported in all
  current browsers. Older ones fall back to the MP3 without stem controls.

## Out of scope

- Editing modules in the browser.
- Formats other than XM, IT, S3M and MOD. libopenmpt reads many more, but
  uploads stay limited to these for now.
