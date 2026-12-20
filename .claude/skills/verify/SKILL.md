---
name: verify
description: "Drive Archipelago's local dashboard and CLI from disposable state. Use to verify agent setup, workspace browsing, jobs, scheduling, spend, and manually confirmed report orders after a change."
---

# Verify Archipelago

Read the [feature map](features/README.md). Drive the entry point the operator uses. The dashboard is the primary interactive surface. Use the built CLI for execution, scheduling, and orders.

## Launch

From the repository root, use Node.js 22 and run `./scripts/archipelago.sh` once to install locked dependencies and build both CLI packages. Do not build concurrently in the same checkout. Use a separate checkout if another run needs a different build.

Run the following blocks in one Bash session. Each instance gets a new home, a loopback port assigned by the OS, and a named Playwright session. The launch invokes the same dashboard entry point as `pnpm demo:portfolio` directly so `$DASH_PID` is the listener. Pass no real provider keys, wallets, paid flags, or connector configuration.

```bash
set -euo pipefail
ROOT="$PWD"
BASE="${TMPDIR:-/tmp}"
RUN="$(mktemp -d "${BASE%/}/archipelago-verify.XXXXXX")"
EVIDENCE="$(mktemp -d "${BASE%/}/archipelago-proof.XXXXXX")"
BROWSER_SESSION="$(basename "$RUN")"
mkdir -m 700 "$RUN/home" "$RUN/fleet"
printf 'Evidence: %s\n' "$EVIDENCE"

browse() { (cd "$EVIDENCE" && playwright-cli -s="$BROWSER_SESSION" "$@"); }
verify_env() { env -i PATH="$PATH" HOME="$RUN/home" TMPDIR="$RUN" ARCHIPELAGO_HOME="$RUN/fleet" "$@"; }
cli() { verify_env node "$ROOT/dist/index.js" "$@"; }
cleanup() {
  if [ "${BROWSER_STARTED:-0}" = 1 ]; then browse close >>"$EVIDENCE/browser.log" 2>&1 || true; fi
  if [ -n "${DASH_PID:-}" ]; then
    kill "$DASH_PID" 2>/dev/null || true
    wait "$DASH_PID" 2>/dev/null || true
  fi
  rm -rf -- "$RUN"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cat >"$RUN/loopback.mjs" <<'JS'
const fetchLocal = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") {
    console.error(`Verification blocked outbound fetch to ${url.hostname}`);
    throw new Error("Verification allows only loopback fetches.");
  }
  return fetchLocal(input, { ...init, redirect: "error" });
};
JS
env -i PATH="$PATH" HOME="$RUN/home" TMPDIR="$RUN" ARCHIPELAGO_HOME="$RUN/fleet" \
  PORT=0 NODE_OPTIONS="--import=$RUN/loopback.mjs" \
  node --import tsx src/dashboard/server.ts >"$EVIDENCE/dashboard.log" 2>&1 &
DASH_PID=$!
for _ in $(seq 1 100); do
  ORIGIN="$(sed -n 's/^Archipelago dashboard ready at //p' "$EVIDENCE/dashboard.log")"
  [ -z "$ORIGIN" ] || break
  kill -0 "$DASH_PID"
  sleep 0.1
done
test -n "$ORIGIN"
export ORIGIN
```

## Doctor

Run this before the first action and whenever behavior looks off. Require the active listener to be the process started by this run. The app uses loopback rather than a login session. Loading the HTML and Home script checks the UI runtime. Before the first mutation, the fleet API and `cli list` both list zero agents.

```bash
(
  set -e
  test "$(lsof -nP -t -a -p "$DASH_PID" -iTCP:"${ORIGIN##*:}" -sTCP:LISTEN)" = "$DASH_PID"
  test "$(cli --version)" = "Archipelago v$(node -p 'require("./package.json").version')"
  curl --noproxy '*' -fsS "$ORIGIN/" -o "$EVIDENCE/home.html"
  grep -q 'id="workspace-view"' "$EVIDENCE/home.html"
  curl --noproxy '*' -fsS "$ORIGIN/workspace-pages.js" -o "$EVIDENCE/workspace-pages.js"
  test -s "$EVIDENCE/workspace-pages.js"
  curl --noproxy '*' -fsS "$ORIGIN/api/agents" -o "$EVIDENCE/fleet-doctor.json"
  cli list >"$EVIDENCE/cli-fleet-doctor.json"
  node --input-type=module - "$EVIDENCE/fleet-doctor.json" "$EVIDENCE/cli-fleet-doctor.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [fleet, cliAgents] = process.argv.slice(2).map(file => JSON.parse(readFileSync(file, "utf8")));
assert.equal(fleet.totals.count, fleet.agents.length);
assert.deepEqual(fleet.agents.map(a => a.id).sort(), cliAgents.map(a => a.id).sort());
console.log(`Doctor OK: ${fleet.agents.length} agents`);
JS
) >"$EVIDENCE/doctor.log" 2>&1
cat "$EVIDENCE/doctor.log"
```

## Drive

For browser features, open a disposable Playwright browser, block routes outside the run's origin, then go to the dashboard:

```bash
BROWSER_STARTED=1
browse open about:blank >>"$EVIDENCE/browser.log" 2>&1
browse run-code "async page => page.route('**/*', route => route.request().url().startsWith('$ORIGIN/') ? route.continue() : route.abort())" >>"$EVIDENCE/browser.log" 2>&1
browse goto "$ORIGIN/" >>"$EVIDENCE/browser.log" 2>&1
```

Use the browser selectors or CLI invocations in the matching [feature recipe](features/README.md). Do not click **Test key**, **Test model**, or **Replace key** as part of setup verification. Those operations call provider services.

## Evidence

Record the feature ID, entry point, commands, exit status, and output in `$EVIDENCE`. Capture the action and the result. For UI actions, save a Playwright snapshot and screenshot and confirm persistence by reopening the screen or reading the CLI or API. For jobs and orders, verify the durable record or file alongside the visible output. Never substitute a database write or a mocked app endpoint for the user action. Check that any external dependencies are fixtures and report the untested live paths.

## Cleanup

On exit or failure, the traps close this run's browser, stop only its dashboard PID, and delete its scratch home and fleet. To check cleanup before ending the session:

```bash
cleanup
trap - EXIT INT TERM
test ! -d "$RUN"
test -s "$EVIDENCE/doctor.log"
if kill -0 "$DASH_PID" 2>/dev/null; then exit 1; fi
ls -l "$EVIDENCE"
```

## Helpers

Use `browse` for the named Playwright session and `cli` for the disposable fleet. Use `verify_env node scripts/verify-standalone.mjs --fleet --reports` to drive the built CLI with local inference and fixture bank records. The script starts and owns its own fleet inside `$RUN`.
