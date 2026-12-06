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

if ! cmake -S "${ROOT}/native/gtui" -B "${BUILD_DIR}" -DCMAKE_BUILD_TYPE=Release; then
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
