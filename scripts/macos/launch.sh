#!/bin/sh
set -eu

macos=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
cd "$macos/../Resources"
check_runtime() {
  "$macos/node" -e 'const db = new (require("better-sqlite3"))(":memory:"); db.prepare("select 1").get(); db.close()'
}

if [ "${1:-}" = --check ]; then
  check_runtime
  exit
fi

if ! check_runtime; then
  /usr/bin/open "$PWD/Setup Help.html"
  exit 1
fi

export PORT=0
export ARCHIPELAGO_OPEN_BROWSER="${ARCHIPELAGO_OPEN_BROWSER:-1}"
exec "$macos/node" dist/dashboard/server.js
