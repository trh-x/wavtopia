// A small FLAC encoder around libFLAC, for downloads rendered in the browser.
// It encodes 16-bit audio into memory: start, feed it interleaved samples,
// finish, then read the file. The encoder seeks back at the end to fill in
// the STREAMINFO block (total samples and the audio's MD5), so the output is
// kept in a buffer it can rewrite.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten/emscripten.h>
#include <FLAC/stream_encoder.h>

typedef struct {
  FLAC__StreamEncoder *encoder;
  uint8_t *data;
  size_t length;   // bytes written so far (the file's length)
  size_t position; // where the next write goes
  size_t capacity;
  int failed;
} wt_flac;

static FLAC__StreamEncoderWriteStatus write_callback(
    const FLAC__StreamEncoder *encoder, const FLAC__byte buffer[], size_t bytes,
    uint32_t samples, uint32_t current_frame, void *client_data) {
  (void)encoder; (void)samples; (void)current_frame;
  wt_flac *flac = client_data;
  size_t end = flac->position + bytes;
  if (end > flac->capacity) {
    size_t capacity = flac->capacity ? flac->capacity : 1 << 20;
    while (capacity < end) capacity *= 2;
    uint8_t *grown = realloc(flac->data, capacity);
    if (!grown) {
      flac->failed = 1;
      return FLAC__STREAM_ENCODER_WRITE_STATUS_FATAL_ERROR;
    }
    flac->data = grown;
    flac->capacity = capacity;
  }
  memcpy(flac->data + flac->position, buffer, bytes);
  flac->position = end;
  if (end > flac->length) flac->length = end;
  return FLAC__STREAM_ENCODER_WRITE_STATUS_OK;
}

static FLAC__StreamEncoderSeekStatus seek_callback(
    const FLAC__StreamEncoder *encoder, FLAC__uint64 offset, void *client_data) {
  (void)encoder;
  wt_flac *flac = client_data;
  if (offset > flac->length) return FLAC__STREAM_ENCODER_SEEK_STATUS_ERROR;
  flac->position = (size_t)offset;
  return FLAC__STREAM_ENCODER_SEEK_STATUS_OK;
}

static FLAC__StreamEncoderTellStatus tell_callback(
    const FLAC__StreamEncoder *encoder, FLAC__uint64 *offset, void *client_data) {
  (void)encoder;
  *offset = ((wt_flac *)client_data)->position;
  return FLAC__STREAM_ENCODER_TELL_STATUS_OK;
}

// Starts an encoder for 16-bit audio. Returns NULL if libFLAC can't.
EMSCRIPTEN_KEEPALIVE
wt_flac *wt_flac_create(int channels, int sample_rate, int compression_level) {
  wt_flac *flac = calloc(1, sizeof(wt_flac));
  if (!flac) return NULL;
  flac->encoder = FLAC__stream_encoder_new();
  if (!flac->encoder) {
    free(flac);
    return NULL;
  }
  FLAC__StreamEncoder *e = flac->encoder;
  int ok = FLAC__stream_encoder_set_channels(e, channels) &&
           FLAC__stream_encoder_set_bits_per_sample(e, 16) &&
           FLAC__stream_encoder_set_sample_rate(e, sample_rate) &&
           FLAC__stream_encoder_set_compression_level(e, compression_level);
  // The encoder always records the audio's MD5 in STREAMINFO.
  if (!ok || FLAC__stream_encoder_init_stream(e, write_callback, seek_callback,
                                              tell_callback, NULL, flac) !=
                 FLAC__STREAM_ENCODER_INIT_STATUS_OK) {
    FLAC__stream_encoder_delete(e);
    free(flac);
    return NULL;
  }
  return flac;
}

// Encodes `frames` frames of interleaved samples (one int32 per sample,
// holding a 16-bit value). Returns 1 on success.
EMSCRIPTEN_KEEPALIVE
int wt_flac_process(wt_flac *flac, const int32_t *samples, int frames) {
  return !flac->failed &&
         FLAC__stream_encoder_process_interleaved(flac->encoder, samples, frames);
}

// Finishes the file. Returns 1 on success.
EMSCRIPTEN_KEEPALIVE
int wt_flac_finish(wt_flac *flac) {
  return FLAC__stream_encoder_finish(flac->encoder) && !flac->failed;
}

EMSCRIPTEN_KEEPALIVE
uint8_t *wt_flac_data(wt_flac *flac) { return flac->data; }

EMSCRIPTEN_KEEPALIVE
size_t wt_flac_length(wt_flac *flac) { return flac->length; }

EMSCRIPTEN_KEEPALIVE
void wt_flac_destroy(wt_flac *flac) {
  FLAC__stream_encoder_delete(flac->encoder);
  free(flac->data);
  free(flac);
}
