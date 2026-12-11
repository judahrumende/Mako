# Execution and inference maintainability audit

**Verdict: ISSUES.** Four structural issues warrant changes. The most important is that the provider usage ledger has two independent writers implementing the same accounting lifecycle. The Worker also owns too many decisions about admission, execution, and recovery. No runtime failure was established by this review.

## Revision and method

- Base HEAD: `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4`, confirmed with `git rev-parse HEAD` before and after the review.
- Live-tree review on 2026-12-11. The working tree was being edited concurrently by another session. Re-inventoried the slice at approximately 16:20 local time, re-read the changed model catalog and new `src/inference/provider-capabilities.ts`, and re-ran the selected tests and typecheck. Findings refer to observed working-tree line numbers, not an immutable snapshot.
- Included both untracked inference modules, `approved-model-spending.ts` and `provider-capabilities.ts`, and the untracked spending-policy test. The provider-capabilities extraction addresses the monetary-provider readiness duplication between the Chief model catalog and agent summary. That duplication is not an outstanding finding.
- Scope: all production files in `src/agent/` and `src/inference/`, `src/state/jobs.ts`, `src/state/subagents.ts`, `src/state/chief-activity.ts`, `src/dispatch-lock.ts`, and `src/supervisor.ts`. Followed relevant call sites in `src/local-config.ts`, `src/dashboard/`, `src/state/conversation-files.ts`, `src/types.ts`, and `src/order-operations.ts` to establish ownership.
- Used `graphify query` for navigation, then source reads, Git comparisons, and `rg` to inspect actual relationships. The graph is an index, not authoritative evidence. Line counts come from reading each file and counting `splitlines()` in Python, compared with `git show HEAD:<path>`. No production file crosses the 1,000-line threshold.
- Inspected all 32 files for responsibilities and coupling, with detailed reads of the live Worker, provider, JobStore, Subagent, conversation-tool, and dispatcher paths. Inspected the legacy injection-defense module's export and function inventory and references rather than reviewing individual detector rules. Mapped relevant tests by imports and test cases, with detailed reads of the six executed test files and the ChatGPT plan integration test.
- This is a maintainability audit. The findings describe observed structural debt and inferred maintenance consequences. They do not assert untested defects. No code edits, live provider requests, or real payments were performed.

## 1. High: give the provider usage ledger a single owner

**Observed.** `src/inference/openrouter.ts:47-214` owns schema migrations, two kinds of spending window, accounting reports, unsettled-attempt detection, and owner reconciliation. It also defines the shared `InferenceStop`, `ProviderUnavailable`, and `OpenRouterClient` contracts at `:11-20` and `:240-257`. `src/inference/chatgpt.ts:5,76-94` imports its ledger, budget, and client contracts from the OpenRouter implementation. `src/state/jobs.ts:4,107,322-337` imports the same module and reads the ledger directly to account for cumulative job usage.

Both adapters then implement their own writes to the same `provider_usage` table:

| Lifecycle step | OpenRouter | Responses (ChatGPT/OpenAI API) |
| --- | --- | --- |
| Check budget and insert pending attempt | `src/inference/openrouter.ts:264-291` | `src/inference/chatgpt.ts:148-174` |
| Track in-flight reservations | `src/inference/openrouter.ts:263,356,419` | `src/inference/chatgpt.ts:94,175,236` |
| Record definitive rejection | `src/inference/openrouter.ts:365-372` | `src/inference/chatgpt.ts:184-193` |
| Record usage/identity | `src/inference/openrouter.ts:373-395` | `src/inference/chatgpt.ts:194-211` |
| Mark a usable answer | `src/inference/openrouter.ts:399-409` | `src/inference/chatgpt.ts:212-228` |
| Classify and record unresolved outcomes | `src/inference/openrouter.ts:411-420` | `src/inference/chatgpt.ts:229-237` |

The two adapters intentionally differ in pricing, estimation, model validation and charge semantics. For example, OpenRouter reserves its configured ceiling and uses the pinned provider's reported cost. Luna reserves its token-count estimate with conservative rates. ChatGPT plan usage can have a confirmed answer and no confirmed monetary charge. Those distinctions belong in the adapters and budget policy. The repetition of SQL status transitions, attempt ownership checks, and finalization does not.

**Why this matters.** An accounting change currently needs coordinated edits in both transports and potentially JobStore recovery. The coupling is already visible in the working-tree changes to `openrouter.ts:47-214` and the new `approved-model-spending.ts:2`, which depends on OpenRouter's named `MonthlyBudget` for a different provider. A reader cannot tell what bookkeeping is provider-independent from the module boundary. The inferred risk is divergent status, token or cost recording as a third execution path evolves. The tests currently pass.

**Simpler ownership.** Extract the existing shared ledger operations into a provider-neutral state module such as `src/state/provider-usage.ts`, and migrate the current call sites. Have the ledger own schema initialization, attempt insertion, settlement, answered status, reconciliation, and common reads, with one typed representation of an attempt and its outcome. Use the existing `assertUsageResolved` semantics and client-local ownership of in-flight reservations. Introduce a provider-neutral client contract alongside the existing `InferenceClient` definition rather than using the name `OpenRouterClient` for every adapter. Keep each transport responsible for its own request shape, rates, response validation, and decisions that depend on provider guarantees.

Keep the immediate SQLite transaction around the authoritative budget check and insertion of the reservation. For Luna, retain the recheck after the asynchronous token-count request. Preserve partial reported evidence, the distinction between actual and answered, nullable subscription cost, and unresolved attempts that need owner reconciliation. Do not combine daily/lifetime spending windows with monthly and approved business-plan limits just to share SQL. Do not share the live-attempt set across independent clients.

**Verification.** Retain the full assertions in `openrouter.test.ts:15-119`, `approved-model-spending.test.ts:33-165`, and `parallel-subagents.test.ts:24-226`. These respectively cover pinned model and billed evidence, legacy spending policy and definitive versus ambiguous plan rejection, and both adapters' concurrent reservations. Before changing the tables or writer, compare final attempt rows and owner review states for a rejected request, a confirmed billed response, a response without confirmed usage, and a subscription answer with unknown cash charge. The six executed test files listed below establish passing current behavior. Add any missing cross-provider invariants as tests during the refactor.

**Change origin.** The ledger duplication predates HEAD. The current spending-policy and failure-class changes increase the value of extracting the shared contract. They do not prove a new accounting fault.

## 2. High: model dispatch, claim, and execution mode explicitly

**Observed.** `src/agent/worker.ts:55-61` uses an optional `DashboardRun` whose `kind` can itself be absent, alongside a separate `unattended` Boolean. These flags and separately stored file-work scope determine which job is claimed, which provider runs, which tools are available, and which recovery policy applies. The function `runClaimedWork` occupies `:85-311` (227 physical lines). It reads and recovers the job, manages database and signal lifetimes, checks payment and spending authority, verifies business assignments, determines execution mode, writes telemetry, constructs an inference client, runs the work, commits output, and handles retry and review.

The execution categories are real and distinct. The dashboard direct-run path at `src/dashboard/server.ts:637` calls `work` with a request ID and no `kind`. Chief and Worker conversations supply a kind at `src/dashboard/chief-service.ts:228-235`. Conversation admission saves file-work authority independently in `src/dashboard/conversation-admission.ts:130-140`. A regular or scheduled job is represented by the absence of `dashboardRun`.

- `src/agent/worker.ts:63-79` chooses key and shared-account lock behavior from the configured provider and optional selection. After the claim, `:158-220` derives file scope, bounded-work status, selected provider, and fallback availability. `src/inference/approved-model-spending.ts:9-35` is a useful new source of monetary policy. The later extraction at `src/inference/provider-capabilities.ts:8-39` centralizes readiness and the `canAuthorizeWork` projection, now consumed by `src/inference/chief-models.ts:23-49` and `src/dashboard/agent-service.ts:193-209`. This addresses provider-capability ownership in the read paths. Neither helper makes the actual run mode or claim result explicit.
- `src/agent/worker.ts:102-113` reads an existing supervised job, checks its prompt, and returns its state on a replay. `src/state/jobs.ts:340-352` repeats the existing-job and prompt checks. `claimDashboardJob` can return a previously existing terminal Job, and its return type is identical to a fresh running claim. The Worker therefore needs the preliminary check before treating the returned Job as runnable.
- `src/agent/worker.ts:221-277` branches between authorized conversation tools and `runLocalAutomaton`. `src/agent/local-loop.ts:17-38,59-77` encodes a no-tools draft mode as another optional flag on a tool-capable runner. The reader must know that the second mode still covers regular jobs, direct dashboard drafts, and text-only conversations.
- `src/agent/worker.ts:165-179,234-240,259-262,291-299` separately manages stream drafts, activity callbacks, and final draft cleanup. It writes a `chief_response_draft` SQL deletion itself even though `src/state/chief-activity.ts:41-54,80-89` owns this table. The local and conversation paths also differ in whether activity writes are wrapped as best-effort. That is a visible difference in error handling, not a proven failing run.

**Why this matters.** The Worker is the sole production caller of `claimDashboardJob` and `claim` (`rg` confirmed the call sites), yet the pair spreads claim protocol and execution policy across two modules. Extending a mode requires retaining all the implicit relationships in scope, lock selection, provider selection, instructions, and retry policy. The current change to `boundedWork` in `worker.ts:185-190` is one example of why a Boolean expression becomes a difficult place to encode business rules. The new normalized spending policy is progress and should be retained.

**Simpler ownership.** Give `JobStore` a claim result that distinguishes a newly acquired running claim, a replay receipt, and no dispatch. Keep its existing immediate transaction and exact prompt identity check. Characterize the current different check order in `claimDashboardJob` and `runClaimedWork` first. Preserve queued direct-dashboard requests as replays, while queued conversations can acquire a claim. The Worker then receives an unambiguous result and can delete the duplicate pre-read/replay branch. Normalize the three actual work modes near the worker entry boundary: regular queue execution, a supervised text draft, or authorized conversation work. Separate the origin and unattended/manual dispatch properties where they produce different stop behavior. Derive conversation authority from the durable `FileWorkScope`, never from a request flag alone.

Use the normalized mode and `ApprovedModelSpending` once to choose the actual inference client and its allowed fallback. Reuse the new provider-capabilities boundary for readiness where appropriate, without treating a read-time result as dispatch authority or removing later checks. Preserve the current lock order, pre-claim busy response, credential assignment timing, and rechecks under the acquired locks. In particular, do not move OpenRouter key admission past job claiming or replace it with a connection probe. The Worker should retain lease, deadline, stop, and terminal-outcome ownership. Move text-only execution behind a dedicated text-draft function, leaving the existing local and conversation executors distinct because they have different tool and checkpoint guarantees. Let the activity store own the draft lifecycle and operation recording through a small job-scoped interface; characterize the existing telemetry error behavior before changing it.

Keep all existing report settlement, funded-worker, delegation, role/skill, pause, request ceiling, manual review, and job-chain checks. Do not reinterpret a legacy standalone ChatGPT agent as authorized for paid work. Avoid a general-purpose runner framework: these are concrete modes with different responsibilities.

**Verification.** `jobs.test.ts:17-29,79-124,156-189` checks atomic completion, lease ownership, replay, and recovery. `parallel-execution.test.ts:29-100,102-204,207-276,278-350` asserts independent Workers, the fleet limit, busy key handling, and serialized shared-account refresh. `approved-model-spending.test.ts:80-165` covers bounded versus subscription policy and the same saved delegation spending ceiling. Add a table-driven claim contract test for fresh claim, exact replay, mismatched prompt, pause, and busy. Use `chatgpt-plan.test.ts:168-240,303-343` for explicit model selection, unknown charge, and fallback behavior when implementing the refactor. All payment and owner-review integration cases remain acceptance tests.

**Change origin.** The mixed claim return, flag-based runner, and draft telemetry ownership predate HEAD. The new spending-policy and provider-capabilities centralization in the working tree removes duplicated policy and readiness logic. This finding is narrowed to the remaining claim and execution-mode structure in `runClaimedWork`.

## 3. Medium-high: unify Subagent result delivery and checkpoint eligibility

**Observed.** `src/agent/background-subagents.ts` grew from 62 lines at HEAD to 161 lines. This is partly a good change: the parent execution loop, automatic collection, and drainage now have a specific owner. The lifecycle still has three representations of the same in-process delivery state. `:32-50` keeps a `pending` map, a `ready` map containing completed members of `pending`, and a separate retained fatal `failure`. `:65-73` removes a collected result from both maps, with error checking before removal. `:100-121` handles awaited spawns and appends fulfilled tool messages in call order. `:124-159` handles automatic synthesis and checkpoints only after collection.

The actual helper lives in `src/agent/subagent-tool.ts:79-154`. It records admission and completion through `src/state/subagents.ts:63-94`, returns a serialized JSON result string, and separately decides to await the work or register it in the parent lifecycle. The parent lifecycle stores that same serialized string in an `Outcome` with a second copy of the Subagent ID. Its options type is derived from the tool constructor at `background-subagents.ts:11-15`, the tool derives its options from `conversationFileExecutor` at `subagent-tool.ts:11-21`, and the parent conversation derives its options from the lifecycle function at `conversation-tools.ts:23-25`. This signature chain makes it difficult to discover the actual contract for executing a claimed conversation.

The checkpoint boundary also spans owners. `background-subagents.ts:157-158` calls `subagentCheckpointRequest` in `src/state/subagents.ts:40-48`. That helper inspects the provider ledger to find a later answered, accounted child request; `JobStore.saveCheckpoint` at `src/state/jobs.ts:392-406` queries the chosen ID again, sets `usage_row`, and clears the effect marker. In addition, `background-subagents.ts:39-41` supplies a live output-separation predicate through `conversation-tools.ts:41-43` to `conversation-files.ts:54-60`, whose conflict checks use the durable file-operation records in `src/state/conversation-files.ts:80-86`.

**Why this matters.** Child execution state and delivery state are different, legitimate concepts. A helper can have produced a durable result while its parent has not collected it. Accounting and file ownership are separate again. The current structure leaves the rules that keep these concepts synchronized spread across the maps, serialized strings, callbacks, and SQL helper. Adding a new completion reason, return mode, or checkpoint rule requires an edit across these files. This is a maintenance consequence of the design, not evidence of lost work; the current background and parallel Subagent tests pass.

**Simpler ownership.** Keep the parent lifecycle owner introduced in the working tree. Represent each accepted uncollected helper once, with an explicit in-flight or completed result state and completion order. Keep fatal error precedence and drainage in that same owner. The durable Subagent row must continue to describe execution, while collection remains a parent-local concept. Use typed admitted/result/blocked values internally and serialize the existing JSON tool result and acceptance acknowledgement at the tool protocol boundary. The default awaited mode and background mode should use the same child outcome value.

Give the parent executor a named, explicit conversation execution context rather than deriving its signature backwards through tool constructors. Keep the existing per-child capability selection, evidence attribution, and revalidation in the respective tool and state modules. Do not broaden a child's registry to the parent's registry.

Put selection and validation of the accounted checkpoint watermark together in JobStore and the ledger ownership from finding 1. Preserve the precise current rule for eligible child request IDs and the transaction that clears the effect marker only after checkpointing the correct response. The lifecycle must still permit checkpoints only after all accepted results are accounted for and handed off, and it must drain all started work before the worker releases its claim resources. Leave durable output path ownership in the file store and expose an explicit parent write-separation policy from the lifecycle. Preserve existing synchronous and background output-conflict semantics.

**Verification.** `background-subagents.test.ts:27-219` exercises exact-ID and next-result collection, completion order, premature final responses, child failure, parent errors, pause/deadline, and shared call and spending limits. It also verifies checkpoint availability only at the correct point (`:96-108,195-208`). `:221-314` tests streaming draft replacement and valid Responses input for synthesis. `parallel-subagents.test.ts:24-143` covers awaited helpers, the capacity limit, conflicting outputs, and ambiguous/rejected requests. `subagents.test.ts:341` covers durable interruption during recovery, and `subagent-capabilities.test.ts:31` covers bounded inherited access. Re-run those fixtures, and compare helper records, tool outputs, parent final state, attempts, and checkpoint payloads. Preserve the existing two-child active limit, collection ordering, no nested helpers, permission checks, and the shared parent budget.

**Change origin.** The current working tree concentrates parent lifecycle behavior in `background-subagents.ts`, a positive change compared with HEAD. The next simplification is to make its state explicit and delete redundant representation. The checkpoint request selection and separate durable evidence store already existed at HEAD.

## 4. Medium: stop using public error text as JobStore lifecycle data

**Observed.** `src/state/jobs.ts:54-58` defines owner resolution by testing whether `job.error` exactly equals `"Resolved by operator."`. `:423-435` stores that string in the `error` column, records a `reviewResolved` transition, and commits inbox state. `src/dashboard/job-execution-evidence.ts:103` needs the string-derived result when projecting owner resolution. The existing transition table already records the distinct event.

Similarly, `src/state/jobs.ts:438-450` makes an operator-triggered retry depend on `error LIKE '% returned HTTP 429.'` as well as the actual failed job, effect marker, and rejected-attempt evidence. The retry is used by the report-order command in `src/order-operations.ts:189-194`. The provider-specific error strings are constructed in `src/inference/openrouter.ts:365-372` and `src/inference/chatgpt.ts:184-193`. `src/agent/worker.ts:279-289` derives an interruption action from the typed `InferenceStop.kind`, but persists only the description and the resulting action.

**Why this matters.** A change to a user-facing sentence can change whether a report job is considered retryable. The owner-resolution case is also a second encoding of a durable event. The string dependencies are facts. A future wording change breaking a retry is a plausible consequence and was not reproduced.

**Simpler ownership.** Preserve the existing descriptive `error` text and all current owner-resolution and retry rules. Give JobStore an explicit resolution and failure reason contract, persisted transactionally with the job's state. Reuse the existing `reviewResolved` transition for owner-resolution evidence where available. Retain the text-based recognition for legacy rows at the read boundary. For retry eligibility, propagate a structured definitive-throttle reason from the provider response and preserve the actual charge/effect checks. The migration should retain old rows and existing display text. Once callers consume the typed result, delete string interpretation from normal new-record paths.

Do not automatically retry throttled supervised work, unconfirmed requests, effects, or any other cases previously requiring review. Keep owner approval and the report-payment gate independent of model request eligibility.

**Verification.** `jobs.test.ts:144-153` demonstrates the present string-dependent retry directly. `:60-77,79-102` protects the settled checkpoint and effect/recovery rules. `delegation-records.test.ts:167` and `job-execution-evidence.test.ts:19,140` protect owner-resolved versus committed output and older optional evidence. Extend tests to assert identical outcomes on legacy and newly typed failure/owner-resolution records, including that changing only the display description does not change a new record's retry eligibility. Check payment-gate regression tests and the existing report-order retry command against those outcomes.

**Change origin.** Both string-based decisions are present in HEAD. This is pre-existing structural debt.

## Coverage and file inventory

At the approximately 16:20 local-time recheck, the inventory contains 32 production files and 5,376 physical lines. Fifteen tracked files have modifications, two files are untracked/new, and the other fifteen are unchanged against HEAD. The largest file is the legacy injection defense module, at 520 lines; the next largest is JobStore, at 494. File size alone did not determine the findings.

| File | Lines now | HEAD | Review focus |
| --- | ---: | ---: | --- |
| `src/agent/background-subagents.ts` | 161 | 62 | Parent loop, delivery, drain, checkpoints |
| `src/agent/context.ts` | 344 | 344 | Context construction, token/turn budgeting, truncation |
| `src/agent/conversation-files.ts` | 102 | 102 | File evidence, execution, output separation |
| `src/agent/conversation-mail-tools.ts` | 141 | 141 | Tool parsing, scoped operation evidence |
| `src/agent/conversation-sources.ts` | 69 | 69 | Source access and citation handling |
| `src/agent/conversation-tools.ts` | 102 | 174 | Parent registry, executor construction |
| `src/agent/delegated-file-tools.ts` | 73 | 73 | Verified output inspection, evidence ownership |
| `src/agent/delegation-tools.ts` | 116 | 97 | Delegation context and bounded history adapter |
| `src/agent/injection-defense.ts` | 520 | 520 | Symbol inventory and references |
| `src/agent/learned-skills.ts` | 83 | 83 | Version pinning and verified outcome commit |
| `src/agent/local-loop.ts` | 297 | 297 | Text-only execution vs regular tool loop |
| `src/agent/ordinary-mail-authority.ts` | 49 | 80 | Durable authority and conservative intent checks |
| `src/agent/ordinary-mail-send.ts` | 75 | 75 | Exact draft coordination and outcome handling |
| `src/agent/provider.ts` | 56 | 56 | Fixture transport and credential source |
| `src/agent/spend-tracker.ts` | 148 | 148 | Legacy policy accounting and window aggregation |
| `src/agent/subagent-tool.ts` | 156 | 157 | Child admission, execution, typed outcome opportunity |
| `src/agent/worker.ts` | 311 | 312 | Worker admission, leases, provider and execution mode |
| `src/agent/workspace.ts` | 140 | 140 | Shared file operations and storage boundaries |
| `src/inference/approved-model-spending.ts` | 35 | New | Central preference and approved monetary policy |
| `src/inference/chatgpt-session.ts` | 270 | 252 | Account/session lifecycle and shared storage |
| `src/inference/chatgpt.ts` | 240 | 240 | Responses request/usage lifecycle |
| `src/inference/chief-models.ts` | 56 | 61 | Model catalog using shared readiness |
| `src/inference/credentials.ts` | 183 | 183 | Provider credential verification and assignment |
| `src/inference/openai-session.ts` | 49 | 52 | Shared API connection handling |
| `src/inference/openrouter.ts` | 423 | 410 | Shared ledger and concrete provider implementation |
| `src/inference/provider-capabilities.ts` | 39 | New | Monetary provider readiness and authorization projection |
| `src/inference/subagent-model.ts` | 60 | 60 | Bounded provider and capability selection |
| `src/state/chief-activity.ts` | 152 | 165 | Activity and provisional-response storage |
| `src/state/jobs.ts` | 494 | 494 | Claim, transition, scheduling, checkpoints, recovery |
| `src/state/subagents.ts` | 121 | 122 | Durable helper records and evidence |
| `src/dispatch-lock.ts` | 79 | 79 | Agent-scoped Worker, fleet, and shared account locks |
| `src/supervisor.ts` | 232 | 228 | Due work selection and dispatcher observation |

Relevant test coverage surveyed under `src/__tests__/`:

| Area | Files or cases inspected for relevance |
| --- | --- |
| Provider policy and attempt lifecycle | `openrouter.test.ts`, `chatgpt-plan.test.ts`, `approved-model-spending.test.ts`, `parallel-execution.test.ts`, `parallel-subagents.test.ts` |
| Job lifecycle and recovery | `jobs.test.ts`, `autonomy.test.ts`, `growth-review.test.ts`, `run-detail.test.ts`, `job-execution-evidence.test.ts`, `workspace-activity.test.ts`, `conversation-admission.test.ts` |
| Parent and child execution | `background-subagents.test.ts`, `subagents.test.ts`, `subagent-capabilities.test.ts`, `delegated-business-acceptance.test.ts` |
| Scope and effect authority | `conversation-files.test.ts`, `delegated-files.test.ts`, `delegation-records.test.ts`, `automatic-delegation.test.ts`, `delegation-follow-ups.test.ts`, `conversation-mail.test.ts`, `ordinary-mail-send.test.ts`, `conversation-research.test.ts`, `conversation-sources.test.ts`, `report-order-pay-gate.test.ts` |
| Shared and legacy helpers | `workspace.test.ts`, `spend-tracker.test.ts`, `injection-defense.test.ts`, `memory.test.ts`, `conversation-memory.test.ts` |

The test case inventory is not a full test-code review. No assessment of the whole dashboard, every integration, or live provider behavior is implied.

## Verification performed

Node v22.23.5, as required for the installed SQLite binary. All six selected files were inspected before execution: they use in-memory/disposable SQLite, mocked providers, and loopback fixtures. The browser in `parallel-execution.test.ts` disallows non-local page requests for its UI check. Each test uses temporary state and cleans up its own fixture directory. No live connection was used.

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm exec vitest run --no-cache src/__tests__/jobs.test.ts src/__tests__/openrouter.test.ts src/__tests__/approved-model-spending.test.ts src/__tests__/parallel-subagents.test.ts src/__tests__/background-subagents.test.ts src/__tests__/parallel-execution.test.ts
PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm typecheck
```

Results: the six-file suite passed all 52 tests at 16:20:02 local time, after the provider-capabilities extraction was observed. The earlier five-file run passed 48 tests, and the separate parallel-execution run passed 4 tests; the combined rerun is the current result. Typecheck passed again. Logged owner-attention messages in parallel-execution are expected by the cases exercising the pause, spending limit, and provider-key assignment checks. No full-suite run or proposed-remedy implementation was performed.

## Remediation order

1. Move the shared ledger and client contract, with tests proving equivalent attempt records and reservation behavior. Preserve provider-specific policy.
2. Make JobStore claims and Worker execution modes explicit, migrating the existing dispatch entry points and retaining locks and authority checks.
3. Simplify the parent Subagent lifecycle and move checkpoint watermark ownership into the JobStore and ledger boundary. Retain the distinct on-disk execution records.
4. Move terminal reason/owner resolution to durable typed evidence, keeping the legacy read fallback and all safe retry gates.

The ordering follows model-the-domain and type-system-discipline: normalize lifecycle data before changing its consumers, and make terminal receipts and fresh claims distinct. Minimize-reader-load favors one canonical owner for ledger writes and explicit execution inputs over another wrapper layer. The new spending normalizer and provider-capabilities module, shared workspace executor, atomic JobStore transitions, and job-scoped locks are useful existing boundaries. Build on them.
