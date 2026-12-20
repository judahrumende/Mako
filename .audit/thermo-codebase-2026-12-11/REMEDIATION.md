# Remediation tracker

Baseline: `de3b14c6a7214647dad99a1e36db6295c9c63857`. The application source was clean in the primary checkout at the start. Other worktrees and graph changes predate this remediation.

**Final disposition: implemented and verified.** All 27 subsystem findings and both cross-cutting architecture findings have an implementation or an explicit compatibility disposition below. The independent integration reviewer identified three blockers; subsequent focused reviews and regressions verified their resolution. The final independent recheck returned PASS for the remaining legacy retirement branch. The latest full suite passed all 801 tests; the last narrow frontend correction passed its focused regression.

## Done predicate

Every audit finding has a disposition supported by source changes and a relevant check, or a specific unresolved reason. Preserve behavior and existing compatibility, monetary caps, settlement, permissions, approvals, durable identities, scoped evidence, and recovery. The Jobs reproduction must retain two rows, the semantic upsert must return the persisted ID, and the full integrated suite and typecheck must pass. Run the measured import inventory again and apply the thermo quality rubric to the final changes.

## Design

One possible shape is a generic workflow, repository and router framework. That would impose adapters across unrelated stores and duplicate the existing domain models. The chosen shape is the audit's direct domain-owned operations: a typed ledger, typed order and claim results, a common turn relation, explicit storage installation, and small browser projections. Preserve public adapters where existing compatibility requires them. Keep the payment and delivery lifecycles separate from approval presentation.

## Workflow

- [x] Read poteto principles and frame scope.
- [x] Design and dispatch separate worktrees for independent slices, with existing source tests and explicit ownership.
- [x] Verify and integrate each slice independently.
- [x] Integrate cross-domain migrations: fleet state and execution imports, explicit schema lifecycle, approval recovery, and remaining route decomposition.
- [x] Run the whole application verification and quality review. Compare measured inventory and report every remaining gap.
- [x] Record the decision trail and final disposition.

## Findings

| Audit | Expected outcome | Implementation and evidence |
|---|---|---|
| Browser 1 | Stable Job identity and no positional detail patch | Implemented in `workspace-ui.js`, `workspace-job-pages.js`, and `workspace-agent.js`; repeated same-conversation destinations, reorder, and status changes covered by `conversation-recovery-ui.test.ts`. Job API includes the linked conversation ID. |
| Browser 2 | One browser execution presentation | `workspace-run-activity.js` owns `executionPresentation`; Chief, Worker, Agent and Job views consume it. `workspace-browser-presentation.test.ts` covers committed and provisional results. |
| Browser 3 | One document-scoped Chief overview observation | `workspace-activity.js` owns shared observation and refresh; browser regression verifies reference retention and visibility recovery. |
| Browser 4 | One composer eligibility model, deliberate pause differences | Shared eligibility in `workspace-conversation.js`; browser tests cover new submissions, exact retry rejection, and intentional Chief/Worker pause policies. |
| Browser 5 | Retire unused demo modules with route/consumer proof | Old demo entry and supporting modules removed. Real workspace/practice and retired asset routes checked in `conversation-recovery-ui.test.ts`; both browser-engine audits pass. |
| Execution 1 | Provider-neutral ledger transitions | `state/provider-usage.ts` owns attempt reservation, rejection, settlement, unresolved evidence and charge reads; `inference/client.ts` owns common contracts. Targeted provider tests pass. |
| Execution 2 | Explicit claim result and execution mode | `state/jobs.ts` returns fresh/replay/blocked; `agent/execution-mode.ts` owns mode selection. Jobs tests and standalone crash/replay verification pass. |
| Execution 3 | One Subagent delivery model and checkpoint owner | `background-subagents.ts` and `state/subagents.ts` use typed outcomes and a single delivery path; real overlapping child requests and separate completion verified in browser. |
| Execution 4 | Structured Job reasons, legacy read compatibility | `state/jobs.ts` persists failure kind and resolution; linked turns and Delegation observations carry both. Owner-resolved and committed Worker results verified separately. |
| Commerce 1 | Finance-owned active payment evidence | `payment-evidence.ts` owns exact payment and active receipt relation; report-order gate trace and commercial pilot pass. |
| Commerce 2 | Typed order operations and thin CLI | Typed `order-operations.ts` called directly by consumers; standalone and commercial-pilot CLI verify the normal public entry points. |
| Commerce 3 | Structured sales terms and message purpose | `sales-store.ts` and `sales-orders.ts` own structured fields and compatibility reads; existing sales, demand and connector fixtures pass. |
| Commerce 4 | Narrow growth authorization facts and canonical references | `commerce/growth-service.ts` shares narrow facts among reservation, proposal review and creation recovery; exact payment, pilot period, existing commitment and cancellation checks covered by growth tests and commercial pilot. |
| Commerce 5 | Typed connector operation and reconciliation records | Typed pending operations in `integrations/business-sales.ts`; legacy persisted operation decoding and exact reconciliation checked by `business-sales-state.test.ts` and MCP fixture. |
| Persistence 1 | Single SQL owner per memory tier, stable semantic identity | Five manager modules own SQL; `state/database.ts` preserves published helper names. `memory-persistence.test.ts` verifies actual persisted IDs, literal search, and intentional token count differences. |
| Persistence 2 | Versioned agent schema lifecycle and explicit reads | Version 12 migration installs agent domains atomically, including historical evidence coverage. `agent-schema.test.ts` covers partial prior schema, retained jobs, rolled-back migration error, and missing historical evidence before and after migration; database contract/repositories and memory model extracted. |
| Persistence 3 | Separate secondary memory projection and review detached consumers | `memory/historical-market.ts` owns secondary projection; token counter and session summaries separate. Preserve historical derived writes and existing compatibility APIs because reachability alone cannot establish external consumers. |
| Persistence 4 | Narrow research authority queries and migration boundary | `state/conversation-research.ts` separates scope/count/confirmed-read queries and read snapshots from authorized migrations. Research persistence and source evidence tests pass. |
| Backend B1 | Recoverable Worker creation intent | `worker-approval.ts` owns its approval lock, commits intent and funding together, checks exact replay, and reconciles observed publication automatically. Funded fixture reserves, replays and publishes, and separately withdraws funding before publication; the owner retires that approval through the proposal page, retaining the closed commitment. Unfunded recovery and ambiguous publication are also covered. |
| Backend B2 | Shared linked-turn model and atomic persistence | `conversations/conversation-turns.ts` owns canonical relation/projection; records own atomic linked-turn persistence; supporting context no longer builds route evidence. Conversation admission, history, evidence and activity tests pass. |
| Backend B3 | Read-only observations and explicit schema initialization | `state/agent-snapshot.ts` provides read transactions, explicit startup upgrades and retry of unavailable upgrades; conversations, fleet agent details and Job reads use read-only paths. Historical evidence gaps survive missing-table installation. The Work session fixture explicitly upgrades its version 11 database. |
| Backend B4 | Explicit Delegation reconciliation facts | `conversations/delegation-records.ts` and `delegation-service.ts` distinguish intent, link, observation, blocked mirror and terminal receipt. Delegation record and follow-up tests pass. |
| Backend B5 | Domain route groups with shared adapter policies | `dashboard/server.ts` composes domain routes; shared HTTP contract and unified conversation aliases, separate page and runtime lifecycle. Dashboard route tests, Chromium and WebKit audits pass. |
| CLI 1 | Normalized provider mode and budget types | `local-config.ts` parses provider mode; approved model spending and CLI consume typed configuration. Provider-spending and standalone fixtures pass. |
| CLI 2 | Shared local verification fixture lifecycle | `scripts/verification-fixture.mjs` centralizes disposable fleet, guarded requests, local servers, and browser disposal; verification scripts exercise real application entry points. |
| CLI 3 | Canonical fleet enumeration and identity | `fleet-paths.ts` owns enumeration including ordering/missing-root policies; no production duplicate directory scans remain. |
| CLI 4 | Production schema fixture and deterministic cleanup | `test-database.ts` uses actual schema and `onTestFinished`; large memory/observability suites split; two stale integration fixture imports fixed and 29 cases pass. |
| Architecture A1 | Remove runtime/dashboard responsibility cycle | Runtime now imports domain services from `conversations/`, `jobs/`, `commerce/` and fleet state modules; inventory reports zero static or combined cycles and zero execution-to-dashboard imports. |
| Architecture A2 | Decompose oversized modules where cohesive boundaries justify it | Shared state removed before extraction. All application/test/tooling modules now below 1,000 physical lines. The separate reference kit's 1,011-line CSS is unchanged. |

These dispositions refer to the integrated source rather than the six isolated patches. The completion gate passed.

## Verification record

- Initial integrated suite: 85 tests across 12 files passed (`integration-first.log`).
- First full integration attempt: 770 tests passed, two files failed to load because they still imported the removed test-only orchestration fixture. Both migrated to `test-database.ts`; all 29 tests in those files passed on rerun.
- Production build and standalone CLI passed (`compile.log`, `standalone.log`).
- Browser verification: Chromium and WebKit dashboard audits; Agents workspace, file explorer, sidebar, Worker conversations, Work sessions, file work, Subagents and parallel Subagents. The Work session migration fixture was corrected to exercise an explicit historical upgrade; it passed on rerun.
- Commercial pilot CLI verified settlement, recurring work and restore (`verify-commercial-pilot.log`).
- Second complete integrated run: 799/799 tests across 82 files passed (`remediation-final-suite.log`).
- Complete run after historical coverage and automatic reconciliation: 800/800 tests passed (`remediation-closure-suite.log`).
- Latest full integrated run: 801/801 tests across 82 files passed (`remediation-verified-suite.log`). The final legacy retirement branch and its added assertions were verified in a subsequent focused run of six tests.
- Final TypeScript check, compilation and standalone CLI verification passed (`closure-compile.log`, `closure-standalone.log`).
- The reference kit checks passed. `graphify update .` completed after the final source changes (`graphify-final.log`).

## Independent review follow-up

The first integration reviewer confirmed the architectural changes and compatibility exports, and identified three closure blockers despite the passing suite:

1. Installing missing historical evidence tables made unavailable records appear confirmed empty. The version-12 migration now persists scoped historical coverage gaps and the Job evidence projection retains those gaps alongside any readable records.
2. A funded unpublished approval could become blocked without an owner resolution. The proposal route now classifies blocked authority; the owner can retire an unpublished, zero-actual-cost approval. Finance preserves its closed commitment and the exact approval record. An ambiguous publication cannot be retired.
3. Publication observed after a crash could remain durably unconfirmed without another creation POST. The dashboard reconciles matching published records under the same approval lock. The regression waits for the automatic completion without replaying a creation.

The focused storage, evidence, Worker proposal and funded commerce run passed all 13 tests after implementing these fixes. The production usage ledger no longer initializes its schema during provider construction. Historical recovery paths consume structured Job failure kinds where available and retain prose classification for old records and non-Job admission decisions.

The second review found that the inspector also needed scoped historical file and mail coverage, and that the pending approval page needed the same explicit retirement control as the blocked page. Both now use the shared coverage and retirement operations. The proposal authority check includes the revenue pause, and publication verification checks the saved agent's SQLite identity. The subsequent focused run passed all 14 tests, including the new before/after inspector migration case.

The final narrow review found the legacy provider setup branch returned before rendering retirement. That branch now uses the same review and retirement control. The browser regression verifies visibility of the control under the legacy-provider status, then resumes the exact approved setup. Six focused tests passed and the final independent reviewer returned PASS.

## Structural result

Measured with the same `inventory.mjs` script and inclusion rules used in the original review.

| Measurement | Audit baseline | Integrated remediation |
|---|---:|---:|
| Application/test/tooling files above 1,000 lines | 7 | 0 |
| Combined import cycles | 1 (11 modules) | 0 |
| Execution-to-dashboard imports | 10 | 0 |
| `state/database.ts` physical lines | 2,540 | 316 |
| `types.ts` physical lines | 1,179 | 891 |
| `dashboard/server.ts` physical lines | 954 | 66 |
| `dashboard/public/workspace-chief.js` physical lines | 1,403 | 884 |
| `sales.ts` physical lines | 1,103 | 640 |

The number of modules and import edges increased because responsibilities moved into smaller domain modules. Production runtime source grew from 30,548 to 31,644 physical lines, including the new durable approval and evidence coverage behavior. Browser source decreased from 18,870 to 18,113. Tests grew from 20,763 to 22,285. These counts measure source organization, not performance.

The retained public database helper names, legacy stored records, Classic frontend compatibility adapter, historical memory projection and reference kit are intentional compatibility boundaries. No published data or external-consumer API is retired solely because it has no observed internal caller.
