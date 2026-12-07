#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

say() { printf '\n[ FILbot installer ] %s\n' "$*"; }
die() { printf '\n[ ERROR ] %s\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Linux" || "$(uname -s)" == "Darwin" ]] || die "This installer supports Linux and macOS only."
command -v curl >/dev/null 2>&1 || die "curl is required."
command -v git >/dev/null 2>&1 || die "git is required."
command -v npm >/dev/null 2>&1 || true

NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_OK="$(node -p 'const [major,minor]=process.versions.node.split(".").map(Number); Number(major>22 || (major===22 && minor>=13))' 2>/dev/null || echo 0)"
fi

if (( NODE_OK == 0 )); then
  say "Node.js 22.13+ is required; preparing NVM and Node.js 22."
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    tmp="$(mktemp)"
    trap 'rm -f "$tmp"' EXIT
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh -o "$tmp" || die "Could not download the pinned NVM installer."
    bash "$tmp"
    rm -f "$tmp"
    trap - EXIT
  fi
  [[ -s "$NVM_DIR/nvm.sh" ]] || die "NVM installation did not create $NVM_DIR/nvm.sh"
  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh"
  nvm install 22
  nvm use 22
fi

command -v node >/dev/null 2>&1 || die "Node.js is still unavailable."
command -v npm >/dev/null 2>&1 || die "npm is still unavailable."
NODE_OK="$(node -p 'const [major,minor]=process.versions.node.split(".").map(Number); Number(major>22 || (major===22 && minor>=13))')"
(( NODE_OK == 1 )) || die "Node.js 22.13 or newer is required; found $(node -v)."

printf 'Node.js: %s\n' "$(node -v)"
printf 'npm:     %s\n' "$(npm -v)"

say "Installing project dependencies."
npm install --no-audit --no-fund

say "Checking JavaScript syntax."
node --check src/scripts/connect.js
node --check src/behavior/direct-server-connection.js
node --check src/behavior/server-authorization.js
node --check tools/apply-pathfinder-patch.js
node --check tools/diagnose.js

say "Checking required runtime modules and Minecraft 1.20.4 data."
node <<'NODE'
const mineflayer = require('mineflayer')
const blessed = require('blessed')
const mcData = require('minecraft-data')('1.20.4')
if (typeof mineflayer.createBot !== 'function') throw new Error('Mineflayer createBot() is unavailable')
if (typeof blessed.screen !== 'function') throw new Error('Blessed screen() is unavailable')
if (!mcData) throw new Error('minecraft-data does not contain Minecraft 1.20.4')
console.log('Mineflayer, Blessed, and Minecraft 1.20.4 data: OK')
NODE

chmod +x "$ROOT/start" "$ROOT/install.sh"
touch "$ROOT/files/.gitkeep"

say "Installation completed. Run ./start --help for usage."
