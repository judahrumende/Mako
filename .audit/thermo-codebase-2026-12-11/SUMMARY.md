# Archipelago whole-codebase quality review

**Verdict: structural changes required.** Archipelago has useful domain-owned stores and strong scenario coverage. Its central maintainability problem is that job, conversation, payment and evidence state are still interpreted in several parts of the application. The next refactor should consolidate those decisions where their records are owned. Splitting long files alone will leave the same problem in smaller pieces. The six subsystem reports contain 27 findings, including overlapping issues; this summary ranks 11 remediation priorities.

## Scope and confidence

Reviewed the current `main` working tree based on `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4`. Six subsystem reviews cover the dashboard backend, browser workspace, agent execution and inference, commerce, persistence and memory, and CLI and verification tooling. The initial inventory counted 318 source, test, tooling and reference files with 77,837 physical lines, excluding dependencies, generated walkthrough bundles, binaries, and historical audit artifacts. The separate design reference kit is included in that count. The review is risk-based: reviewers inventoried their assigned slices and inspected the major responsibilities and their callers. It is not a line-by-line correctness or security certification.

The working tree was already dirty and changed during the audit. The source measurements and findings describe versions actually observed during the review. A later inventory counted 319 files and 78,172 lines. Recent improvements such as the conversation admission and job evidence extraction, the provider capability extraction, and the reduction of `home.js` are recognized in the reports.

See [architecture and inventory](00_architecture-and-inventory.md) for scope, dependency measurement, initial file-size baseline and verification limitations.

## Highest-priority findings

### 1. Fix Job identity in the Jobs list

`src/dashboard/public/workspace-pages.js:62-96` uses a row's navigation URL as its DOM identity. Two distinct Jobs can belong to the same conversation and therefore share a destination. An isolated Chromium reproduction with two Jobs showed the row count grow from two to five after three identical refreshes. Key the existing list reconciliation by the agent ID and Job ID, and keep the conversation destination separate. The same identity rule should replace the positional record patching in agent details. [Browser finding 1](02_browser-workspace.md).

### 2. Establish a one-way execution dependency boundary

`src/agent/worker.ts`, `src/supervisor.ts`, and the dashboard conversation services form a dependency cycle when literal dynamic imports are included. The later import scan found 187 modules, 543 relative edges, and one component of 11 modules. The static-only graph has no cycles, so this is a responsibility problem rather than evidence of a module-loader failure. Execution calls dashboard-owned domain services, which in turn call execution or the supervisor. Move fleet facts, conversation and delegation policies, and other execution dependencies to cohesive domain modules. Keep dispatch in an application entry point, and make the dashboard consume domain operations and produce HTTP projections. [Evidence and proposed architecture](00_architecture-and-inventory.md#a1-execution-scheduling-and-dashboard-services-form-a-cyclic-responsibility-boundary).

### 3. Give provider usage accounting one owner

`src/inference/openrouter.ts` and `src/inference/chatgpt.ts` independently implement the pending reservation, rejection, settlement, usable-answer, and unresolved-attempt transitions in the same `provider_usage` table. The Responses adapter and `JobStore` also import provider-neutral accounting from the OpenRouter implementation. Extract the shared ledger and its attempt result types. Leave provider-specific estimation, rates, validation, definitive-rejection decisions, and budget windows with the current policies. This is more important than adding another provider adapter. [Execution finding 1](03_execution-inference.md).

### 4. Give the agent database one versioned schema lifecycle

`src/state/database.ts` is 2,540 lines and `src/types.ts` is 1,179. More importantly, schema version 11 does not fully identify the installed agent schema. An isolated in-memory probe found 37, 44, and 46 tables after successive domain initializers, all at version 11. Some dashboard GET paths run these initializers and migrations on writable connections. Make setup and authorized upgrades explicit, preserve old database compatibility, and give read-only snapshots their own contract. Move the domain repositories and types out of the broad database module as their ownership becomes clear. [Persistence finding 2](05_persistence-memory.md) and [backend finding B3](01_backend-conversations.md).

### 5. Consolidate duplicated memory SQL

The five memory tiers have SQL ownership in both `src/state/database.ts` and the individual memory managers. The independent probes confirmed a defect: the semantic helper returned a different ID from the persisted row on an upsert. A working-memory text replacement also demonstrated a contract difference, leaving the token count at 1 through the raw helper versus 300 through the manager. The raw helper supports caller-supplied counts. Give each tier one SQL implementation and retain the published database API and deliberate differences through adapters where necessary. [Persistence finding 1](05_persistence-memory.md).

### 6. Make active payment eligibility finance-owned

`src/card-settlement.ts`, `src/manual-finance.ts`, `src/growth-accounting.ts`, `src/orders.ts` and `src/order-operations.ts` each reconstruct parts of the same authoritative payment state. They already disagree on the exact shape of the read predicates, although valid current records are expected to agree under current write constraints. A single active order-payment relation, evaluated at a consistent time, should underlie order admission, continued execution, delivery and acceptance. Keep historical transactions and cash reporting separate. [Commerce finding 1](04_commerce-integrations.md).

### 7. Make Worker approval recoverable across persistence boundaries

`src/dashboard/business-review.ts` reserves capital before `src/dashboard/agent-service.ts` publishes the configured Worker. A catch can release a failed reservation, but the intent is not durably recorded across the reservation and directory publication boundary. This leaves a source-supported interruption window. Model the approved creation as a durable operation, reuse the same identity during reconciliation, and retain owner resolution for ambiguous states. The potential failure is inferred from the write sequence, not reproduced in a running fleet. [Backend finding B1](01_backend-conversations.md).

### 8. Finish the shared conversation turn model

The new conversation admission and evidence modules are worthwhile. Seven direct SQL joins in five dashboard modules still rebuild the message-to-Job relation, and Work sessions have another equivalent join. Transcript rendering, outstanding checks, dispatcher selection, and historical recall assign separate meanings to missing Jobs and dispatch errors. Model a saved turn once and derive each policy from it. Preserve the deliberate distinction between queue admission, legacy messages and an active Work session awaiting review. Then make Delegation reconciliation operate on typed delivery, execution and notification facts. [Backend findings B2 and B4](01_backend-conversations.md).

### 9. Normalize Job claims and execution modes

`src/agent/worker.ts` combines an optional run object, an optional kind, an unattended flag, and separate saved file scope to determine the effective mode. `JobStore.claimDashboardJob` can return either an acquired claim or an earlier terminal Job in the same type. The Worker repeats the replay lookup before claiming. Return an explicit claim, replay or unavailable result from `JobStore`, and make the three actual execution modes explicit. Keep the recent spending and provider capability extractions. This removes duplicate claim checks and makes recovery and authority easier to follow. [Execution finding 2](03_execution-inference.md).

### 10. Replace internal calls through the order CLI

`src/order-operations.ts` exports `runOrders(agent, args): Promise<unknown>`. Dashboard sales, finance, checkout and the supervisor build strings for that CLI API and then decode values which the order store already types. Expose the typed operations directly and keep CLI parsing as an adapter. This eliminates repeated shape checks and command encoding without changing the operator interface. [Commerce finding 2](04_commerce-integrations.md).

### 11. Give execution presentation and Chief overview observation shared browser owners

Chief, Worker, Job detail and Agents each map the same server execution evidence into different presentation states. The shared evidence retention utility is progress, but those callers still disagree on provisional and terminal output interpretation. In the embedded Chief route, Agents, Chief and the sidebar also maintain three independent pollers for `/api/chief/overview`. Keep server-owned facts, normalize the display decisions once, and have one document-scoped overview observer share the current observation and last confirmed record. Separate job-specific reads and deliberate Chief/Worker admission differences. [Browser findings 2-4](02_browser-workspace.md).

## Other significant design problems

The commerce report identifies display strings used as durable sales terms, full reporting projections used inside finance authority decisions, and pending Business tools operations whose kinds are embedded in messages. Use structured persisted facts and legacy parsers while preserving pinned approval text, historical IDs, and allowance policy.

The execution review also found overlapping in-process Subagent delivery state in two maps, checkpoint selection spread across three owners, and Job retry reasons derived from display error text. Use a typed helper outcome while retaining separate durable execution evidence, and persist structured lifecycle outcomes with legacy compatibility. Both changes should preserve current child limits, collection order, checkpoint and owner review rules.

The browser inventory found an older demo entry point and four supporting modules totaling 852 lines with no observed page route. Check that no independent consumer needs the raw assets before removing that entire frontend. Keep Classic, the guided setup, the practice walkthrough, and the real finance views. The duplicate Classic setup was removed during the audit and is no longer a finding.

The CLI report identifies inconsistent fleet directory enumeration in six modules, provider mode inferred from arrays and optional caps, and repeated verification fixture lifecycles. The fleet path owner should be the one place which validates and enumerates agent directories, while callers retain intentional ordering and availability policies.

The persistence review found a secondary market-memory write path without a corresponding active retrieval path, and 14 modules totaling 4,248 lines with no observed import path from the two runtime roots in that slice. That is a retirement investigation, not permission to delete exported APIs or stored data. Research admission also reconstructs full evidence histories while holding write transactions. Separate narrow authority queries from complete evidence presentation.

The HTTP handler is another major size concern. `src/dashboard/server.ts` is 954 lines, its ordered API dispatch function alone occupies 643 lines, and multiple aliases independently implement the same endpoint flow. Extract domain route groups and one conversation route implementation with explicit transport contracts. Retain the existing `node:http` and HTTP responses instead of adding a router framework.

## Target ownership

The architecture does not need a framework rewrite. The existing domain seams provide most of the structure necessary for the end state.

| Decision or record | Single owner | Consumers |
|---|---|---|
| Fleet identity, membership and pause | Fleet state and path functions | Scheduler, HTTP, CLI, growth and conversation reads |
| Agent schema installation | Versioned agent DB initialization and domain migrations | Setup, authorized writable opens |
| Message, Job and work-session linkage | Conversation records and JobStore | Conversation admission, dispatch, history, Delegation |
| Provider attempts and reservation settlement | Provider-neutral usage ledger | OpenRouter, Responses, JobStore, diagnostics |
| Active report payment entitlement | Finance ledger | Orders, delivery, paid job admission, growth |
| Order commands | Typed order operations | CLI and dashboard adapters |
| Browser navigation, transcript and drafts | Browser conversation controller | Chief and Worker page rendering |

Move existing functions toward these owners before introducing new APIs. Every shared decision should have one source, with deliberate policy differences represented explicitly by the return type or caller. A new generic repository, workflow engine, router or event bus would add concepts without resolving the current ownership conflicts.

## Recommended sequence

1. Fix the reproduced Jobs row identity defect as a focused change, and establish baseline characterization and reliable local verification. Separate test fixture lifetime from scenario assertions.
2. Address the demonstrated persistence discrepancies, provider ledger duplication, and finance eligibility duplication. Require the current usage, persisted-state recovery, and payment-gate tests on every migration.
3. Make the schema lifecycle explicit, then migrate read-only snapshots and domain repositories.
4. Create a durable Worker approval operation, make Job claims and execution modes explicit, and finish the common conversation turn and Delegation model.
5. Move domain-owned services out of the dashboard dependency direction and centralize fleet state and execution ingress.
6. Expose typed commerce operations, and migrate persisted sales and connector operation models one at a time.
7. Consolidate browser evidence presentation, overview observation, and composer eligibility. Decompose the large dashboard route and page modules around their cohesive responsibilities, after removing duplicated state.
8. Assess the legacy modules with no observed live import path, then retire them only after checking compatibility and persisted data use.

Keep each phase independently reviewable and verify its observable behavior before starting the next. Existing monetary limits, permissions, owner approval, payment settlement, stable replay identities, partial-evidence states and backward compatibility are part of the behavior contract.

The review applies **Minimize Reader Load** to duplicate state ownership, **Boundary Discipline** to CLI/HTTP and storage boundaries, and **Type System Discipline** to ambiguous claims and persisted outcomes. **Build the Lever** supplied the repeatable inventory; **Prove It Works** required the in-memory and browser checks. **Guard the Context Window** motivated the subsystem partition, and **Explain the Number** keeps physical source counts separate from unmeasured complexity or latency.

## Detailed reports

| Report | Coverage |
|---|---|
| [00 Architecture and inventory](00_architecture-and-inventory.md) | Dependency direction, file size, scope, and verification |
| [01 Backend and conversations](01_backend-conversations.md) | HTTP, approval, turn records, Delegation, job evidence |
| [02 Browser workspace](02_browser-workspace.md) | Browser state, rendering, and component ownership |
| [03 Execution and inference](03_execution-inference.md) | Worker and Subagent lifecycle, provider accounting |
| [04 Commerce and integrations](04_commerce-integrations.md) | Payment, orders, sales, growth, provider integrations |
| [05 Persistence and memory](05_persistence-memory.md) | Schema, memory SQL, runtime reachability, research records |
| [06 CLI, tooling and tests](06_cli-tooling-tests.md) | CLI, configuration, launcher, backup and test infrastructure |

## Verification

- Production TypeScript checks passed under Node 22, both initially and after the later inventory.
- First full suite: 748 passed, three failed, 751 tests total, across 70 files ([raw log](test-output.log)).
- The failing files passed all six tests when rerun with one worker ([raw log](rerun-output.log)). The original failures were short browser polling assertions. The source changed during the review, so the rerun is evidence of a successful isolated run and does not prove why the first run failed.
- Later complete suite with three workers: **760 passed of 760, across 70 files** ([raw log](bounded-suite.log)). The test count increased as another session added regression coverage. This was not a test of an immutable set of final file hashes.
- The design kit's token and presentation checks passed.
- The commerce reviewer ran 35 passing selected tests. The persistence reviewer and parent independently confirmed the memory and schema divergences on in-memory databases.
- The execution reviewer passed 52 selected tests and repeated the production typecheck after the provider capability extraction.
- The browser reviewer passed syntax checks on 37 authored JavaScript files and 12 selected fixture tests, then reproduced the Jobs list identity problem with a local Chromium fixture. The parent reproduced the same row counts with [probe-jobs-rows.mjs](probe-jobs-rows.mjs).

No production source or existing test was changed by this review. The proposed refactors are not implemented.

## Independent evidence check

A seventh reviewer checked the report, source citations, inventory hashes and test logs. It confirmed the overall verdict and the first-place Jobs defect. Its six flags concerned a browser example constrained by the server contract, the claim and pilot payment distinctions, copied styles in the inventory, a join count, and the difference between a demonstrated defect and a contract divergence. Those were corrected in the reports. The reviewers inherited the configured model; model diversity was not established. The raw test logs are ignored by Git, so include them if sharing the audit outside this working directory.
