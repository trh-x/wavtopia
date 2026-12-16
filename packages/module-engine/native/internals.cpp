// What engine.c needs that libopenmpt's API doesn't offer. This uses
// libopenmpt's internal headers, so it's compiled with the same flags as the
// library (see build.sh).
//
// - Repeatable random numbers. libopenmpt uses random numbers for random
//   volume, pan and filter swing, and for random vibrato, tremolo and
//   panbrello waveforms, and seeds them differently each time a module is
//   loaded.
// - Muting that only silences a channel. The API's muting stops processing the
//   channel: its envelopes, fades and vibrato stand still, and in S3M files
//   its effects (tempo changes, jumps) are ignored.
#include "common/stdafx.h"

#include "libopenmpt/libopenmpt_internal.h"
#include "libopenmpt/libopenmpt.h"
#include "libopenmpt/libopenmpt_impl.hpp"

#include "common/mptRandom.h"
#include "soundlib/Sndfile.h"

#include <algorithm>
#include <cstdint>
#include <memory>
#include <new>

// As defined in libopenmpt_c.cpp.
struct openmpt_module {
  openmpt_log_func logfunc;
  void *loguser;
  openmpt_error_func errfunc;
  void *erruser;
  int error;
  const char *error_message;
  openmpt::module_impl *impl;
};

namespace {

// The song and its random source are protected members. A derived class may
// name them, which gives a pointer to member that works on the base class.
struct module_access : openmpt::module_impl {
  static OpenMPT::CSoundFile &song(openmpt::module_impl &impl) {
    return *(impl.*(&module_access::m_sndFile));
  }
};
struct song_access : OpenMPT::CSoundFile {
  static OpenMPT::mpt::fast_prng &prng(OpenMPT::CSoundFile &song) {
    return song.*(&song_access::m_PRNG);
  }
};

// Spreads nearby keys (block numbers) over the whole range of seeds.
std::uint32_t mix(std::uint32_t x) {
  x += 0x9e3779b9u;
  x = (x ^ (x >> 16)) * 0x85ebca6bu;
  x = (x ^ (x >> 13)) * 0xc2b2ae35u;
  return x ^ (x >> 16);
}

} // namespace

// Resets the source that each new module, and any plugins in it, are seeded
// from, so that loading a module always gives the same result.
extern "C" void wt_reset_global_random(void) {
  using prng = OpenMPT::mpt::thread_safe_prng<OpenMPT::mpt::default_prng>;
  prng &global = OpenMPT::mpt::global_prng();
  global.~prng();
  new (&global) prng(OpenMPT::mpt::default_prng(1));
}

// Seeds the module's random source from `key`.
extern "C" void wt_seed_module(openmpt_module *mod, std::uint32_t key) {
  song_access::prng(module_access::song(*mod->impl)) =
      OpenMPT::mpt::fast_prng(mix(key));
}

// Call once after loading a module. Like Scream Tracker 3, libopenmpt ignores
// the effects of an S3M's muted channels, and with CHN_SYNCMUTE, its pattern
// loops. Turn that off, so that a channel rendered alone follows the same
// path through the song as the mix. The effects of channels that are off in
// the file must still do nothing, so empty those first.
extern "C" void wt_prepare_module(openmpt_module *mod) {
  OpenMPT::CSoundFile &song = module_access::song(*mod->impl);
  if (!song.m_playBehaviour[OpenMPT::kST3NoMutedChannels]) return;
  for (OpenMPT::CHANNELINDEX channel = 0; channel < song.GetNumChannels(); channel++) {
    if (!song.ChnSettings[channel].dwFlags[OpenMPT::CHN_MUTE]) continue;
    for (OpenMPT::PATTERNINDEX i = 0; i < song.Patterns.Size(); i++) {
      if (!song.Patterns.IsValidPat(i)) continue;
      auto &pattern = song.Patterns[i];
      for (OpenMPT::ROWINDEX row = 0; row < pattern.GetNumRows(); row++) {
        pattern.GetpModCommand(row, channel)->Clear();
      }
    }
  }
  song.m_playBehaviour.reset(OpenMPT::kST3NoMutedChannels);
}

// Mutes or unmutes a channel, and the notes still ringing from it on
// background channels. CHN_SYNCMUTE keeps the channel playing, at no volume.
// A channel that's off in the file (which CHN_MUTE marks) stays silent, as it
// is in the mix.
extern "C" void wt_mute_channel(openmpt_module *mod, std::int32_t channel, int mute) {
  OpenMPT::CSoundFile &song = module_access::song(*mod->impl);
  if (song.ChnSettings[channel].dwFlags[OpenMPT::CHN_MUTE]) return;
  const auto set = [mute](auto &flags) {
    flags.set(OpenMPT::CHN_SYNCMUTE, mute != 0);
  };
  set(song.ChnSettings[channel].dwFlags);
  set(song.m_PlayState.Chn[channel].dwFlags);
  for (std::size_t i = song.GetNumChannels(); i < song.m_PlayState.Chn.size(); i++) {
    auto &background = song.m_PlayState.Chn[i];
    if (background.nMasterChn == channel + 1) set(background.dwFlags);
  }
}
