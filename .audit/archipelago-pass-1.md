# Archipelago Pass 1 handoff

## Baseline

- Starting commit: `1ad6e13a3cb25a388893a6b2a0a9172b532ac6e8`. The baseline used the dirty checkout, including the local dashboard, revenue, Conway top-up, and orchestration work.
- Environment: macOS, Node `v22.23.5`, and the manifest's pnpm `10.28.1`. `pnpm install --frozen-lockfile` and `pnpm build` passed before source edits.
- Baseline `pnpm test` reported 69 of 70 test files before stalling. It was stopped after more than six minutes. The unreported suite was `src/__tests__/context-hardening.test.ts`; that suite also timed out when run separately after the conversion.
- Baseline failures: five in `command-injection.test.ts`, twelve in `skills-hardening.test.ts`, and one in `memory/knowledge-store.test.ts`. The first two suites use URL pathnames as filesystem paths and fail when the checkout's space becomes `%20`. Both suites passed all 132 tests in a space-free scratch copy of the converted source. `KnowledgeStore > add persists all entry fields` still receives `null` where it expects an entry.

Local Vitest logs are in the OpenCode temp directory under `archipelago-baseline-tests.log`, `archipelago-pass1-final-tests.log`, and `archipelago-context-isolated.log`.

## Pass 1 changes

- `package.json`, `packages/cli/package.json`, and `pnpm-lock.yaml` use `@archipelago/runtime` and `@archipelago/cli`. The runtime provides `archipelago`; the creator package provides `archipelago-cli`. The stale npm lockfile was removed. The pinned pnpm version and dependency resolutions are unchanged.
- `packages/cli/src/` uses the new runtime exports and declaration module names. Both commands print their own manifest version. `src/index.ts`, `src/revenue-cli.ts`, and `src/setup/` use Archipelago in their help, setup, and status copy.
- `scripts/archipelago.sh` replaces the old installer. It builds the current checkout using the pinned pnpm version and forwards optional arguments to the built runtime. It does not run Git. The original `LICENSE` and `Copyright (c) 2026 Conway` notice are unchanged and present in both tarballs.
- `src/self-mod/upstream.ts`, `src/heartbeat/tasks.ts`, and `src/agent/tools.ts` disable runtime fetch and apply by default. The hard-reset tool was removed. The inherited review and apply tools still use `origin/main` when an operator opts in after verifying their Archipelago remote.
- `src/replication/spawn.ts` no longer clones the upstream checkout by default. Both child install paths require `ARCHIPELAGO_CHILD_REPOSITORY` and use the Archipelago installer. With no repository set, the call fails before provisioning a sandbox. The check validates the URL format. It does not verify ownership or pin a revision.
- `README.md`, `DOCUMENTATION.md`, and `ARCHITECTURE.md` direct setup and rebuilds to the current checkout. Historical upstream issue links and attribution remain. `PRODUCT.md` now names Archipelago; `DESIGN.md` already did. CI uses the pinned pnpm install and checks the built command output. The release workflow continues to run checks without a publish step.

## Verification

- Frozen install, workspace build, typecheck, and 142 focused tests passed. The focused suites cover the dashboard, revenue, replication, tool checks, Conway client, top-up circuit breaker, and orchestrator.
- Both final tarballs installed together into a scratch project. Their only command shims were `archipelago` and `archipelago-cli`; both identified themselves as Archipelago for `--help` and `--version`. An earlier packaged smoke test also confirmed that creator `status` resolved the runtime package.
- The final built revenue CLI issued and listed an unpaid invoice in a temporary home using a read-only Base RPC call. See `archipelago-pass1-revenue.log` in the OpenCode temp directory.
- The installer built successfully with pinned pnpm on `PATH` and with its `npm exec` fallback. A fresh scratch checkout also built and packed with no old aliases. On a first workspace install, pnpm warns that the runtime entry is not built yet; use `node dist/index.js` from the checkout or `archipelago` from the installed package.
- The live `pnpm demo:portfolio` command returned HTTP 200 for Home, an agent page, the demo API, the model-picker script and stylesheet, and the sky asset. See `archipelago-pass1-dashboard.log` in the OpenCode temp directory.
- The broader run with `context-hardening.test.ts` excluded completed with 1,629 passing tests and the same 18 baseline failures. GitHub Actions was not run. The inherited CI workflow treats a Vitest timeout as success, so a green run would not prove that all suites completed.
- `graphify update .` regenerated `graphify-out/` and rotated its same-day generated snapshot.

## Pass 2 and repository ownership

No destination was supplied. `origin` still points to `Conway-Research/automaton`. Verify the owner and access of the intended Archipelago repository before replacing `origin`. Repository and homepage package fields can be added once the destination is known. No commits, pushes, or publishes were made. The new installer and existing untracked dashboard and revenue files must be included when preparing the first Archipelago commit.

Conway-specific runtime code remains in these areas:

| Location | Remaining dependency |
| --- | --- |
| `src/conway/`, `src/survival/`, `src/inference/` | Conway client, credits and top-ups, and provider routing and survival logic tied to Conway credits |
| `src/identity/provision.ts`, `src/config.ts`, `src/setup/`, `src/index.ts` | Conway API key provisioning, endpoint defaults, and first-run bootstrap. `conway-automaton` is still the API key label sent to Conway. |
| `src/agent/`, `src/heartbeat/`, `src/orchestration/`, `src/replication/` | Conway sandbox, status reporting, child lifecycle, and inherited runtime identity and prompts |
| `src/registry/`, `src/social/`, `packages/cli/src/commands/fund.ts` | Agent discovery and communication, and Conway credit transfer. Review against the product's isolation requirements. |
| `src/identity/wallet.ts`, `src/config.ts`, `src/revenue-cli.ts` | Existing `~/.automaton` state, `automaton.json`, and `AUTOMATON_*` settings still work. Plan a compatibility migration before renaming these. |

Pass 2 owns the provider and runtime changes, agent isolation, and budget enforcement. Live child bootstrapping was not tested. It still uses the sandbox distribution's `nodejs` package, which may be older than the installer's Node 20 minimum. Verify the existing test failures independently of that work. The dashboard currently uses synthetic data; its status and finances are not evidence of live agent isolation, spend caps, or revenue.
