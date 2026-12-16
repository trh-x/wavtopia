#!/usr/bin/env bash
# Builds libopenmpt, native/engine.c and native/internals.cpp to WebAssembly, as wasm/engine.mjs:
# one ES module, with the wasm inlined, that loads in Node, a Web Worker and an
# AudioWorklet.
#
# The output is committed, so only run this to change the engine (and then
# bump ENGINE_VERSION in src/version.ts). Needs Docker, with the "default"
# context.
set -euo pipefail

LIBOPENMPT_VERSION=0.8.10
LIBOPENMPT_SHA256=95073a10d33d0ed4352f41b68edccb9636002d2626f9fd2e00b191fcaabdd876
EMSDK_IMAGE=emscripten/emsdk:7.0.5
# libopenmpt's own default is -Oz; -O2 renders faster.
OPT=-O2

here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
build="$here/build"
src="$build/libopenmpt-$LIBOPENMPT_VERSION+release"
mkdir -p "$build"

if [ "$(docker context show)" != "default" ]; then
  echo "The Docker context is $(docker context show), not default." >&2
  exit 1
fi

tarball="$build/libopenmpt-$LIBOPENMPT_VERSION.tar.gz"
if [ ! -f "$tarball" ]; then
  curl -sfL -o "$tarball.part" \
    "https://lib.openmpt.org/files/libopenmpt/src/libopenmpt-$LIBOPENMPT_VERSION%2Brelease.makefile.tar.gz"
  mv "$tarball.part" "$tarball"
fi
echo "$LIBOPENMPT_SHA256  $tarball" | sha256sum -c --quiet

rm -rf "$src"
tar xzf "$tarball" -C "$build"
sed -i -E "s/^(CXXFLAGS|CFLAGS|LDFLAGS)( *\+= *)-O[0-9sz]+$/\1\2$OPT/" \
  "$src/build/make/config-emscripten.mk"

exports=(
  _malloc _free
  _wt_create _wt_destroy _wt_module _wt_seed_random
  _wt_set_channel_mute _wt_get_channel_mute
  _openmpt_get_string _openmpt_free_string
  _openmpt_module_get_num_channels _openmpt_module_get_duration_seconds
  _openmpt_module_read_interleaved_float_stereo
  _openmpt_module_set_position_order_row
  _openmpt_module_get_current_order _openmpt_module_get_current_row
  _openmpt_module_get_metadata _openmpt_module_set_repeat_count
  _openmpt_module_ctl_set_text
  _openmpt_module_set_render_param _openmpt_module_get_render_param
)
exports_csv=$(IFS=,; echo "${exports[*]}")

docker run --rm -u "$(id -u):$(id -g)" -v "$pkg:/w" \
  -w "/w/native/build/libopenmpt-$LIBOPENMPT_VERSION+release" \
  "$EMSDK_IMAGE" sh -c "
    set -e
    make -j\$(nproc) CONFIG=emscripten EMSCRIPTEN_TARGET=wasm \
      STATIC_LIB=1 SHARED_LIB=0 EXAMPLES=0 TEST=0 OPENMPT123=0 bin/libopenmpt.a >/dev/null
    # internals.cpp uses libopenmpt's internals, so it needs the flags the library
    # was compiled with
    flags=\$(make -s CONFIG=emscripten EMSCRIPTEN_TARGET=wasm \
      STATIC_LIB=1 SHARED_LIB=0 EXAMPLES=0 TEST=0 OPENMPT123=0 \
      --eval='wt-flags: ; @echo WTFLAGS \$(CPPFLAGS) \$(CXXFLAGS)' wt-flags | sed -n 's/^WTFLAGS //p')
    em++ \$flags -c /w/native/internals.cpp -o /w/native/build/internals.o
    emcc $OPT -flto -I. -c /w/native/engine.c -o /w/native/build/engine.o
    em++ $OPT -flto /w/native/build/engine.o /w/native/build/internals.o bin/libopenmpt.a -o /w/wasm/engine.mjs \
      -sENVIRONMENT=web,worker,node -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createEngine \
      -sSINGLE_FILE=1 -sWASM_ASYNC_COMPILATION=0 -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 \
      -sDISABLE_EXCEPTION_CATCHING=0 \
      -sEXPORTED_FUNCTIONS=$exports_csv \
      -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,UTF8ToString,stringToNewUTF8
  "
ls -l "$pkg/wasm/engine.mjs"
sha256sum "$pkg/wasm/engine.mjs"
