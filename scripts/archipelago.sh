#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

fail() {
  code=$1
  shift
  printf '\n%s\n\nFix it: %s\n' "$1" "$2" >&2
  printf 'Setup help: %s/Setup Help.html [%s]\n' "$PWD" "$code" >&2
  if [ "${ARCHIPELAGO_OPEN_BROWSER:-0}" = 1 ] && [ -x /usr/bin/open ]; then
    url=$(printf '%s' "$PWD/Setup Help.html" | LC_ALL=C od -An -v -tx1 | tr -d ' \n' | sed 's/../%&/g; s/%2f/\//g')
    /usr/bin/open "file://$url#$code" 2>/dev/null || /usr/bin/open "$PWD/Setup Help.html" 2>/dev/null || :
  fi
  exit 1
}

is_node22() {
  [ -n "$1" ] && "$1" -e 'process.exit(process.versions.node.split(".")[0] === "22" ? 0 : 1)' 2>/dev/null
}

node_bin=${ARCHIPELAGO_NODE:-$(command -v node || :)}
if [ -z "${ARCHIPELAGO_NODE:-}" ] && ! is_node22 "$node_bin"; then
  for candidate in /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node /usr/local/bin/node /opt/homebrew/bin/node "${NVM_DIR:-$HOME/.nvm}"/versions/node/v22.*/bin/node; do
    if is_node22 "$candidate"; then
      node_bin=$candidate
      break
    fi
  done
fi
if ! is_node22 "$node_bin"; then
  if version=$("${node_bin:-node}" --version 2>/dev/null); then
    fail node-version "Archipelago needs Node.js 22. Terminal found $version." "Switch this project to Node.js 22, then reopen the launcher."
  fi
  fail node-missing "Node.js was not found." "Install Node.js 22, then reopen the launcher."
fi
PATH="$(dirname "$node_bin"):$PATH"
export PATH
node() { "$node_bin" "$@"; }

[ -r package.json ] && [ -r pnpm-lock.yaml ] && [ -r src/dashboard/public/home.html ] ||
  fail project "This Archipelago project is incomplete." "Open the full project folder and run its launcher."
package_manager=$(node -p 'require("./package.json").packageManager')
run_pnpm() {
  if command -v pnpm >/dev/null 2>&1 && [ "$(pnpm --version 2>/dev/null)" = "${package_manager#pnpm@}" ]; then
    pnpm "$@"
  elif command -v npm >/dev/null 2>&1; then
    npm exec --yes --package "$package_manager" -- pnpm "$@"
  else
    return 127
  fi
}
install_dependencies() {
  result=0
  run_pnpm install --frozen-lockfile || result=$?
  case "$result" in
    0) return ;;
    127) fail manager "The project package manager could not start." "Install the pinned pnpm version or repair npm." ;;
    *) fail install "Archipelago could not install its dependencies." "Check your internet connection and free disk space, then try again." ;;
  esac
}

if [ "${1:-}" = dashboard ] || [ "${1:-}" = doctor ]; then
  case "${PORT:-4173}" in
    *[!0-9]*|?????????*) fail port-invalid "The dashboard port is invalid." "Set PORT to a number from 1 to 65535, or remove it." ;;
  esac
  port=${PORT:-4173}
  if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    fail port-invalid "The dashboard port is invalid." "Set PORT to a number from 1 to 65535, or remove it."
  fi
  if [ ! -e node_modules/playwright/package.json ] || [ ! -e node_modules/tsx/package.json ] || [ ! -e node_modules/better-sqlite3/package.json ]; then
    if [ "$1" = doctor ]; then fail dependencies "Archipelago's dependencies are missing." "Run Start Archipelago.command to install them."; fi
    install_dependencies
  fi
  PORT=$port
  export PORT
  result=0
  node scripts/setup-check.mjs "$1" || result=$?
  case "$result" in
    0) ;;
    20) fail database "Archipelago's local database could not start." "Rebuild better-sqlite3 with the same Node.js 22 used to launch Archipelago." ;;
    21) fail storage "Archipelago cannot write to its data folder." "Check that the disk has free space and the current Mac user can write to the folder." ;;
    23) fail port-busy "The dashboard port is already in use." "Check for an existing Archipelago tab, or launch with PORT=4174." ;;
    22) fail storage "Archipelago's data path is not a real folder." "Choose a private folder on this Mac. Leave existing data in place." ;;
    *) fail startup "Archipelago could not finish its setup check." "Rerun the launcher. If it stops again, share the short error code, not API keys." ;;
  esac
  if [ "${ARCHIPELAGO_BROWSER_ISOLATION:-docker}" = docker ]; then
    PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
    if [ "$1" = doctor ] || [ -n "${ARCHIPELAGO_FIXTURE_URL:-}" ]; then
      ./scripts/setup-isolated-browser.sh --check 2>/dev/null ||
        printf 'Isolated browser setup pending. The native launcher will prepare it.\n'
    elif ! ./scripts/setup-isolated-browser.sh; then
      printf 'Isolated browser unavailable. Check Colima and Docker. Other dashboard features can still run.\n' >&2
    fi
  else
    # Check the pinned headless shell without launching a browser or touching user profiles.
    shell_dir=$(node node_modules/playwright/cli.js install --dry-run --only-shell chromium | sed -n 's/^ *Install location: *//p' | head -1)
    if [ -z "$shell_dir" ] || [ ! -f "$shell_dir/INSTALLATION_COMPLETE" ]; then
      if [ "$1" = doctor ] || [ -n "${ARCHIPELAGO_FIXTURE_URL:-}" ]; then
        printf 'Agent browser is not installed. Run pnpm exec playwright install --only-shell chromium.\n'
      elif ! run_pnpm exec playwright install --only-shell chromium; then
        printf 'Agent browser unavailable. Other dashboard features can still run.\n' >&2
      fi
    fi
  fi
  if [ "$1" = doctor ]; then
    printf 'Setup checks passed. Run: ./scripts/archipelago.sh dashboard\n'
    exit 0
  fi
  result=0
  node --import tsx src/dashboard/server.ts || result=$?
  case "$result" in
    0|130|143) exit "$result" ;;
    98) fail port-busy "The dashboard port is already in use." "Check for an existing Archipelago tab, or launch with PORT=4174." ;;
    *) fail startup "The dashboard did not start." "Run the setup check before starting it again." ;;
  esac
fi

if [ "${1:-}" = repair-database ]; then
  run_pnpm rebuild better-sqlite3 ||
    fail database "Archipelago could not rebuild its database dependency." "If the build asks for macOS command line tools, install them and retry."
  exec "$PWD/scripts/archipelago.sh" doctor
fi

install_dependencies
run_pnpm build || fail build "Archipelago could not finish building." "Run the setup check, then retry the build with Node.js 22."

if [ "$#" -gt 0 ]; then
  exec "$node_bin" dist/index.js "$@"
fi
echo "Archipelago built. Run: node dist/index.js --help"
