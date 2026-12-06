#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${ROOT}/build/gtui-gl"

command -v cmake >/dev/null 2>&1 || {
  echo "CMake is required. Install it with: sudo apt install cmake" >&2
  exit 1
}
command -v c++ >/dev/null 2>&1 || {
  echo "A C++20 compiler is required. Install it with: sudo apt install build-essential" >&2
  exit 1
}

# This is a desktop Linux renderer, not an Android cross-build. Some Android
# development environments export CXX globally; do not let that leak into
# this native desktop build. GTUI_CXX_COMPILER is the explicit override.
DEFAULT_CXX="$(command -v c++)"
if [[ -n "${GTUI_CXX_COMPILER:-}" ]]; then
  NATIVE_CXX="${GTUI_CXX_COMPILER}"
elif [[ "${CXX:-}" == *android* ]]; then
  NATIVE_CXX="${DEFAULT_CXX}"
  printf 'Detected Android cross-compiler in CXX; using native compiler: %s\\n' "${NATIVE_CXX}" >&2
else
  NATIVE_CXX="${CXX:-${DEFAULT_CXX}}"
fi

if ! command -v "${NATIVE_CXX}" >/dev/null 2>&1; then
  echo "C++ compiler not found: ${NATIVE_CXX}" >&2
  echo "Set GTUI_CXX_COMPILER to a native Linux compiler, e.g. /usr/bin/c++." >&2
  exit 1
fi

# CMake cannot change compilers inside an existing build directory. Clear the
# cache automatically when switching from a stale Android/cross compiler.
CACHE_FILE="${BUILD_DIR}/CMakeCache.txt"
if [[ -f "${CACHE_FILE}" ]]; then
  CACHED_CXX="$(sed -n -E 's/^CMAKE_CXX_COMPILER:(FILEPATH|STRING)=//p' "${CACHE_FILE}" | head -n 1)"
  if [[ -n "${CACHED_CXX}" ]]; then
    CACHED_REAL="$(readlink -f -- "${CACHED_CXX}" 2>/dev/null || printf '%s' "${CACHED_CXX}")"
    NATIVE_REAL="$(command -v "${NATIVE_CXX}" | xargs -r readlink -f)"
    if [[ "${CACHED_REAL}" != "${NATIVE_REAL}" ]]; then
      echo "C++ compiler changed; removing stale GTUI CMake build cache."
      rm -rf -- "${BUILD_DIR}"
    fi
  fi
fi

if ! cmake -S "${ROOT}/native/gtui" -B "${BUILD_DIR}" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER="${NATIVE_CXX}"; then
  cat >&2 <<'EOF'
GTUI OpenGL could not configure its build.
On Ubuntu 26.04 install the required development packages with:
  sudo apt update
  sudo apt install build-essential cmake pkg-config libsdl3-dev libgl-dev

SDL3 is detected through its CMake package when available, or through
pkg-config (module name: sdl3) on distributions that package it that way.
Check detection with:
  pkg-config --modversion sdl3
EOF
  exit 1
fi

cmake --build "${BUILD_DIR}" --parallel
exec "${BUILD_DIR}/gtui-gl" "$@"
