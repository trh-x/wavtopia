// A thin wrapper around libopenmpt. It exposes channel muting and the seeding
// of random numbers as plain exported functions; internals.cpp implements what
// libopenmpt's API doesn't offer. Everything else is called through
// libopenmpt's own C API (see the exports in build.sh).
#include <stdint.h>
#include <stdlib.h>
#include <emscripten/emscripten.h>
#include <libopenmpt/libopenmpt.h>
#include <libopenmpt/libopenmpt_ext.h>

// In internals.cpp.
void wt_reset_global_random(void);
void wt_prepare_module(openmpt_module *mod);
void wt_mute_channel(openmpt_module *mod, int32_t channel, int mute);
void wt_seed_module(openmpt_module *mod, uint32_t key);

typedef struct {
  openmpt_module_ext *ext;
  openmpt_module *mod;
  openmpt_module_ext_interface_interactive interactive;
} wt_engine;

// Loads a module. Returns NULL if libopenmpt can't load it.
EMSCRIPTEN_KEEPALIVE
wt_engine *wt_create(const void *data, size_t size) {
  int error = 0;
  const char *message = NULL;
  wt_reset_global_random();
  openmpt_module_ext *ext = openmpt_module_ext_create_from_memory(
      data, size, NULL, NULL, NULL, NULL, &error, &message, NULL);
  if (message) openmpt_free_string(message);
  if (!ext) return NULL;
  wt_engine *engine = calloc(1, sizeof(wt_engine));
  if (!engine) {
    openmpt_module_ext_destroy(ext);
    return NULL;
  }
  engine->ext = ext;
  engine->mod = openmpt_module_ext_get_module(ext);
  if (!openmpt_module_ext_get_interface(ext, LIBOPENMPT_EXT_C_INTERFACE_INTERACTIVE,
                                        &engine->interactive,
                                        sizeof(engine->interactive))) {
    openmpt_module_ext_destroy(ext);
    free(engine);
    return NULL;
  }
  wt_prepare_module(engine->mod);
  return engine;
}

EMSCRIPTEN_KEEPALIVE
void wt_destroy(wt_engine *engine) {
  openmpt_module_ext_destroy(engine->ext);
  free(engine);
}

// The underlying openmpt_module, for libopenmpt's C API.
EMSCRIPTEN_KEEPALIVE
openmpt_module *wt_module(wt_engine *engine) { return engine->mod; }

// Seeds the random numbers the module uses from here on. The same key always
// gives the same numbers.
EMSCRIPTEN_KEEPALIVE
void wt_seed_random(wt_engine *engine, uint32_t key) {
  wt_seed_module(engine->mod, key);
}

// Silences a channel, which keeps playing. The caller checks its number.
EMSCRIPTEN_KEEPALIVE
void wt_set_channel_mute(wt_engine *engine, int32_t channel, int mute) {
  wt_mute_channel(engine->mod, channel, mute);
}

EMSCRIPTEN_KEEPALIVE
int wt_get_channel_mute(wt_engine *engine, int32_t channel) {
  return engine->interactive.get_channel_mute_status(engine->ext, channel);
}
