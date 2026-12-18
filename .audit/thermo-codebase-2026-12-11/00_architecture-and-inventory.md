# Architecture and measured inventory

## Reviewed snapshot

This review covers `main` at `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4` plus the working tree, including untracked implementation and test files. The working tree was already dirty at the start, and another session continued editing it during the review. The results describe observed source versions, not an immutable commit or one atomic test snapshot. This is a whole-codebase quality assessment, so preexisting problems count even if the current changes did not introduce them.

`inventory.mjs` enumerates tracked and non-ignored untracked files in `src`, `packages`, `scripts`, `.github`, the launchers, top-level build/test configuration, and the design kit. It counts physical lines, records individual source hashes, and derives a relative JavaScript/TypeScript import graph with the installed TypeScript parser. The graph excludes tests, reference examples, generated walkthrough bundles, explicit type-only imports/exports and external package imports. It includes literal dynamic imports, which are reported separately from static imports. It cannot establish runtime call frequency, dynamic targets computed at runtime, or HTML and CSS dependencies. The graph is a structural measurement.

Reproduce the inventory from the repository root:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH node .audit/thermo-codebase-2026-12-11/inventory.mjs
```

The initial result is `inventory.json`. `inventory-during-review.json` captures a subsequent measurement, in which 12 files had changed and `src/inference/provider-capabilities.ts` had been added. `inventory-final.json` records a later check: 20 files had changed from the first measurement and one new file was present. The last count is 319 source, test, tooling and reference files and 78,172 physical lines. It found seven application or test files above the size threshold (eight including the reference kit). The initial metrics below remain useful for comparison, but `home.js`, in particular, has already been reduced from 1,005 to 574 lines.

| Scope | Files | Physical lines |
|---|---:|---:|
| Runtime source | 123 | 30,470 |
| Browser code and markup, including copied styles | 64 | 19,306 |
| Tests and test helpers | 71 | 20,070 |
| Entry points and tooling | 40 | 4,162 |
| Reference design kit | 20 | 3,829 |
| Generated walkthrough assets | 6 | 264 |

The first five rows comprise 318 files and 77,837 physical lines. The six generated assets are bundled/minified, and their line counts do not represent implementation size. The browser count includes 621 lines of copied design kit and walkthrough styles. The reference kit count includes generated token styles and the standalone preview. The count is for code and markup file extensions, not all repository files; JSON manifests and plist files are also outside this metric, though the tooling review inspected them. The audit excludes dependency packages, compiled output, generated graph files, static media, prior audit drafts, and documentation prose from the code-size metric.

## A1. Execution, scheduling and dashboard services form a cyclic responsibility boundary

**Severity: P1. Observed structure.**

The import analysis covers 186 first-party JS/TS modules and 540 distinct resolved relative dependency edges. There are no strongly connected components in the static-only graph. When literal dynamic imports are included, there is one strongly connected component of 11 modules:

- `src/agent/conversation-tools.ts`
- `src/agent/delegation-tools.ts`
- `src/agent/worker.ts`
- `src/dashboard/chief-service.ts`
- `src/dashboard/conversation-admission.ts`
- `src/dashboard/conversation-memory.ts`
- `src/dashboard/conversation-prompt.ts`
- `src/dashboard/delegation-service.ts`
- `src/dashboard/sales-service.ts`
- `src/dashboard/workspace-reads.ts`
- `src/supervisor.ts`

The later inventory measured 187 modules and 543 edges after additional source changes. The same 11-module component was present; the static-only graph still had no cycle.

For example, `src/supervisor.ts:109-119` dispatches a Worker via a dynamic import. The Worker imports the supervisor for `fleetPaused` at `src/agent/worker.ts:15`; the supervisor also owns simple fleet directory enumeration and pause marker operations at `src/supervisor.ts:53-72`. The Worker imports delegation execution policy from `src/dashboard/delegation-service.ts` at `src/agent/worker.ts:26`. That service imports `agentIds` and `fleetPaused` from the supervisor at `src/dashboard/delegation-service.ts:5`. The Chief conversation dispatch also dynamically loads the Worker at `src/dashboard/chief-service.ts:228-235`. Worker delegation tools bring Chief conversation read/presentation code into the execution layer at `src/agent/delegation-tools.ts:2-5`.

This is a dependency cycle across capabilities, not a demonstrated module-loader bug. The deferred imports avoid static initialization cycles. They do not establish one owner of scheduling, conversation execution, or fleet state. The direction is reversed: execution code requires functions in a folder that also owns dashboard HTTP and presentation services. Ten resolved import edges run from `src/agent`, `src/inference`, or `src/state` into `src/dashboard`; all ten in this snapshot come from `src/agent`. Independently, the HTTP server imports 30 first-party modules, the Worker imports 25, and the agent service imports 20. Fan-out alone is not a defect in an entry point; the combination with the cycle is what matters.

### Structural remedy

Move the three fleet-wide pure directory/pause operations and the dispatcher observation record functions into a small fleet state module. These names should no longer be supplied by the supervisor. Separate conversation/delegation persistence and orchestration from dashboard projections. Existing `conversation-admission.ts`, `conversation-records.ts`, `delegation-records.ts`, and `job-execution-evidence.ts` are the useful starting seams. Move domain services consumed by both execution and HTTP to domain-owned modules. Keep the current HTTP JSON projection at the dashboard boundary. Move worker history queries to the conversation domain rather than making tool execution call a Chief overview service.

Then keep execution ingress in one application-level dispatcher, with explicit caller request variants for chat and queued work. The scheduler and HTTP entry points can call that dispatcher. The dispatcher calls the Worker. The Worker consumes lower-level policy and state modules but does not call schedule loops or dashboard projections.

Do not create an interface for every function or a generic event bus. The design goal is to delete the dependency cycle and redundant entry-point adapters using ordinary imports and a small number of cohesive domain functions.

Preserve current semantics: per-agent locks, fleet capacity, immutable conversation/message linkage, automatic wake-up, persisted approval and finance gates, replay rules, and partial-availability evidence. This is a proposed refactor, not a proven behavior change.

**Acceptance:** the inventory's combined import graph reports no cycles between these domains, and no `src/agent` module imports HTTP or browser-facing projections. Run the repository's existing conversation/delegation/worker tests and integrated fixture. Confirm first submission and explicit replay use the same stable job IDs; confirm that dispatch, approvals, and recovery follow the same persisted state.

## A2. The initial 1,000-line limit identified eight application and test modules

**Severity: P2 for existing size debt; individual responsibilities determine priority.**

| File | HEAD lines | Initial review lines |
|---|---:|---:|
| `src/state/database.ts` | 2,540 | 2,540 |
| `src/dashboard/public/dashboard.css` | 1,586 | 1,586 |
| `src/dashboard/public/workspace-chief.js` | 1,507 | 1,410 |
| `src/types.ts` | 1,179 | 1,179 |
| `src/__tests__/memory.test.ts` | 1,109 | 1,109 |
| `src/sales.ts` | 1,103 | 1,103 |
| `src/__tests__/observability.test.ts` | 1,095 | 1,095 |
| `src/dashboard/public/home.js` | 1,005 | 1,005 |

The reference kit also has one 1,011-line `styles/workspace.css` file. It is separate from the runtime browser code and already exceeded the threshold at HEAD.

No application or test file had crossed 1,000 lines from HEAD at the initial measurement. The Chief page had lost 97 lines. During the review, `home.js` also dropped below the threshold and the Chief page lost seven more lines. These are evidence of recent improvement. HEAD comparison was computed using `git show HEAD:<path>` and a physical-line count.

The quality standard should apply to future changes. Decompose modules for cohesive ownership first, then enforce the threshold against existing baselines. Do not split by arbitrary line ranges or move a single large function into a pass-through helper just to satisfy the limit. Detailed findings in the remaining reports explain where to split this code.

## Reference design kit

The design kit is already a useful source of truth for tokens. `src/dashboard/public/workspace-theme.css:1-3` directly imports its generated token, asset and component styles. `design-reference/archipelago-design-system/scripts/generate-tokens.mjs:56-85` produces the token and theme files from a single JSON source and can check expected output without writing it.

The responsive values are still repeated across the token generator's outputs, reference CSS media queries, example JavaScript and host matchMedia calls. For example, the kit's `styles/theme.css:81-83`, `styles/workspace.css:75-104`, and `examples/workspace.js:297,375,457` contain the same three breakpoints in different consumers. The runtime uses a host adapter and its own corresponding media queries (`src/dashboard/public/workspace-agents.js:595,698`, `src/dashboard/public/workspace-chief.js:47`). This is a low-priority maintenance concern, not evidence of a current visual defect. CSS custom properties cannot be used directly in ordinary media-query conditions, so if responsive thresholds change, generate shared media-query constants where useful or validate the existing copies against the token source in a small check. Do not add a new framework to resolve three constants.

Verification: `npm run check` under Node 22 in `design-reference/archipelago-design-system` passed. It checked 108 tokens, 75 Tailwind aliases, three responsive breakpoints, and the work/source presentation fixture assertions. The check does not render the host UI or verify parity across breakpoints.

## Verification scope

The production TypeScript check (`pnpm typecheck`) passed under Node `v22.23.5`, both before the full test run and after the later inventory. `tsconfig.json:19-20` excludes tests, and `allowJs` is not enabled. The browser JavaScript is therefore not covered by the production typecheck.

The complete Vitest run used a disposable `ARCHIPELAGO_HOME` and no supplied live provider credentials. It passed 748 tests and failed three of 751 across 70 test files. All three failures were 1,000 ms polling assertions in browser scenarios. The raw log is `test-output.log`.

A serial rerun passed all six tests in the three failed files:

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/__tests__/chatgpt-plan.test.ts \
  src/__tests__/conversation-recovery-ui.test.ts \
  src/__tests__/delegated-business-acceptance.test.ts
```

See `rerun-output.log`. That result supports a load-sensitive failure hypothesis. It does not prove the exact cause or make the original full-suite run green. Since the source was changing concurrently, it also cannot exclude a source change as a contributor. Review the evidence from both runs before treating the three assertions as confirmed flaky tests.

A later complete run passed **760 of 760 tests across 70 files**, using a separate disposable home under Node 22:

```sh
pnpm exec vitest run --maxWorkers=3 --minWorkers=3
```

See `bounded-suite.log`. The test count grew during the concurrent work. The run began before the final inventory was recorded. This establishes a successful complete run of the later working tree with bounded concurrency, not a test of every exact final inventory hash or an explanation of the earlier default-concurrency failure.

This report does not present a performance benchmark, visual regression comparison, live provider test, or proof that the proposed architecture is implemented. Its findings are source-level design issues supported by the dependency measurement and direct inspection.
