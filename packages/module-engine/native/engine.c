// A thin wrapper around libopenmpt. It exposes the interactive extension's
// channel muting, which libopenmpt only offers through a table of function
// pointers, as plain exported functions. Everything else is called through
// libopenmpt's own C API (see the exports in build.sh).
#include <stdint.h>
#include <stdlib.h>
#include <emscripten/emscripten.h>
#include <libopenmpt/libopenmpt.h>
#include <libopenmpt/libopenmpt_ext.h>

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

EMSCRIPTEN_KEEPALIVE
int wt_set_channel_mute(wt_engine *engine, int32_t channel, int mute) {
  return engine->interactive.set_channel_mute_status(engine->ext, channel, mute);
}

EMSCRIPTEN_KEEPALIVE
int wt_get_channel_mute(wt_engine *engine, int32_t channel) {
  return engine->interactive.get_channel_mute_status(engine->ext, channel);
}
