#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

command -v node >/dev/null 2>&1 || {
  echo "Node.js 22 or newer is required. Run the FILbot installer first." >&2
  exit 1
}

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 22 )); then
  echo "GTUI requires Node.js 22 or newer; found $(node -v)." >&2
  exit 1
fi

exec node src/gtui/index.js "$@"