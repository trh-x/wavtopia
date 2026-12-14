#!/usr/bin/env bash
# Builds libFLAC and native/flac.c to WebAssembly, as wasm/flac.mjs: one ES
# module, with the wasm inlined, that encodes FLAC files in Node or a Web
# Worker. Downloads load it only when someone asks for a FLAC.
#
# The output is committed, so only run this to change the encoder. Needs
# Docker, with the "default" context.
set -euo pipefail

FLAC_VERSION=1.5.0
# From https://ftp.osuosl.org/pub/xiph/releases/flac/SHA256SUMS.txt
FLAC_SHA256=f2c1c76592a82ffff8413ba3c4a1299b6c7ab06c734dee03fd88630485c2b920
EMSDK_IMAGE=emscripten/emsdk:7.0.5
OPT=-O2

here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$here")
build="$here/build"
src="$build/flac-$FLAC_VERSION"
mkdir -p "$build"

if [ "$(docker context show)" != "default" ]; then
  echo "The Docker context is $(docker context show), not default." >&2
  exit 1
fi

tarball="$build/flac-$FLAC_VERSION.tar.xz"
if [ ! -f "$tarball" ]; then
  curl -sfL -o "$tarball.part" \
    "https://ftp.osuosl.org/pub/xiph/releases/flac/flac-$FLAC_VERSION.tar.xz"
  mv "$tarball.part" "$tarball"
fi
echo "$FLAC_SHA256  $tarball" | sha256sum -c --quiet

rm -rf "$src"
tar xJf "$tarball" -C "$build"

exports=(
  _malloc _free
  _wt_flac_create _wt_flac_process _wt_flac_finish _wt_flac_data
  _wt_flac_length _wt_flac_destroy
)
exports_csv=$(IFS=,; echo "${exports[*]}")

docker run --rm -u "$(id -u):$(id -g)" -v "$pkg:/w" -w "/w/native/build" \
  "$EMSDK_IMAGE" sh -c "
    set -e
    emcmake cmake -S flac-$FLAC_VERSION -B flac-build -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_C_FLAGS='$OPT' \
      -DBUILD_CXXLIBS=OFF -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF \
      -DBUILD_TESTING=OFF -DBUILD_DOCS=OFF -DINSTALL_MANPAGES=OFF \
      -DWITH_OGG=OFF -DWITH_FORTIFY_SOURCE=OFF -DWITH_STACK_PROTECTOR=OFF \
      -DENABLE_MULTITHREADING=OFF >/dev/null
    cmake --build flac-build --target FLAC -j\$(nproc) >/dev/null
    emcc $OPT -I flac-$FLAC_VERSION/include /w/native/flac.c \
      flac-build/src/libFLAC/libFLAC.a -o /w/wasm/flac.mjs \
      -sENVIRONMENT=web,worker,node -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createFlac \
      -sSINGLE_FILE=1 -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 \
      -sEXPORTED_FUNCTIONS=$exports_csv \
      -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP32
  "
cp "$src/COPYING.Xiph" "$pkg/wasm/flac.LICENSE"
ls -l "$pkg/wasm/flac.mjs"
sha256sum "$pkg/wasm/flac.mjs"
