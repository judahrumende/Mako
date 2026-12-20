# Dashboard backend and conversations maintainability audit

**Verdict: ISSUES.** Five structural findings. The goal is to simplify the dashboard backend, conversation lifecycle, Delegation, and Worker approval while preserving current receipts, authority, spending limits, evidence, and recovery behavior.

## Scope and baseline

- HEAD: `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4`.
- Reviewed the actual checkout on December 11, 2026, including modified and untracked TypeScript files and tests. HEAD is a comparison point, not the reviewed artifact. Other sessions share this working tree, so this is a source inspection during the audit window rather than an immutable snapshot. Re-read `server.ts`, `agent-service.ts`, `delegation-service.ts`, and the expanded `dashboard-server.test.ts` after concurrent edits; updated the citations and measurements. The newer shared provider capability calculation and connection recovery link do not resolve the findings below.
- Enumerated all 25 top-level `src/dashboard/*.ts` files. Deep-read the 16 files in the table below. Cross-checked Job persistence, file provenance, activity, agent configuration, Worker dispatch, growth accounting, and delegation tool callers. Other commercial handlers, inference internals, and browser components are outside this slice, except where they call or establish contracts for the reviewed code.
- The review is static. It does not establish a runtime failure, a security exploit, or a measured latency regression. The proposed changes have not been implemented or tested.

### Size measurements

Physical lines, including whitespace and comments. `New` means the path does not exist in HEAD; the untracked source was included in the review and totals.

| `src/dashboard/` | HEAD | Current |
| --- | ---: | ---: |
| `server.ts` | 937 | 954 |
| `workspace-reads.ts` | 568 | 495 |
| `chief-service.ts` | 568 | 323 |
| `conversation-admission.ts` | New | 145 |
| `conversation-records.ts` | New | 152 |
| `conversation-prompt.ts` | New | 47 |
| `conversation-memory.ts` | 175 | 175 |
| `delegation-service.ts` | 436 | 298 |
| `delegation-records.ts` | New | 245 |
| `delegated-files.ts` | 127 | 122 |
| `job-execution-evidence.ts` | New | 204 |
| `work-sessions.ts` | 155 | 155 |
| `agent-service.ts` | 408 | 425 |
| `agent-operations.ts` | 105 | 105 |
| `business-review.ts` | 152 | 154 |
| `workspace-shell.ts` | 119 | 119 |
| Total | 3,750 | 4,118 |

The five new modules contain 793 lines. The tracked paths in this slice shed 425 lines overall. The net increase is 368 lines, about 9.8%. No file in the slice crosses 1,000 lines. The giant-file concern is concentrated in `server.ts`. The adjacent, preexisting `src/state/database.ts` is 2,540 lines and falls outside the assigned primary review.

## Findings

### B1. High: Worker approval has no single durable creation lifecycle

**Evidence.** Worker approval has two persistence authorities and only an in-process compensation path:

- `src/dashboard/agent-service.ts:373-392` validates the provider, acquires the fleet Worker approval lock, and scans `agent.json` records for the proposal ID.
- `src/dashboard/agent-service.ts:395-416` calls `businessAssignmentFor`, then attempts to create the agent; its catch at `:419-422` calls `releaseFailedGrowthWorker`.
- `src/dashboard/business-review.ts:108-129` appears to build a business assignment but also reserves real growth capital at `:123-124`. It revalidates the proposal fingerprint, selected plan, and approved lessons before that effect.
- `src/dashboard/growth-service.ts:211-230` reserves capital in a Finance transaction and later releases a failed reservation if the target directory is absent. `src/growth-accounting.ts:49-52,197-203` makes the proposal, target agent, and funded reference individually unique, and allows release only when recorded actual cents are zero.
- `src/local-config.ts:170-227` publishes the new agent through a temporary directory and final rename. That directory transaction is independent of the Finance commit.
- `src/dashboard/chief-service.ts:124-145` reads the Finance commitments and then separately scans agent configuration for completed Worker creation. The duplicate guard at `agent-service.ts:384-387` uses only the newer config association. The old Finance association remains necessary for existing records.

The reservation row represents committed funds but has no creation phase or durable record of the approved creation intent. The process can stop after the reservation commits and before the directory rename. The catch cannot run after process termination. The funded reference remains allocated, while the proposal view requires an existing Worker directory before showing a creation. Subsequent review sees changed growth authority and fingerprint. This is a static failure window supported by the ordering and uniqueness constraints. I did not interrupt a process to reproduce it. A search for `releaseFailedWorker`, `releaseFailedGrowthWorker`, `reserveGrowthWorker`, `growth_worker_commitments`, and `proposalJobId` found the release path in the creation catch and the explicit accounting functions, but no analogous creation reconciler.

**Remedy.** Make Worker approval one recoverable operation owned by the creation service. Separate the pure result of reviewing an approval from the reservation effect. Persist the identity of the approved proposal, target agent, selected plan, fingerprint, and reservation as a durable creation record. Reuse the existing unique commitment whenever capital is required, and retain equivalent durable identity for approvals that require no growth allocation. Keep the current per-fleet lock and the atomic directory publish. A single lookup should classify an approval as awaiting creation, confirmed created, or requiring owner resolution. Reconciliation should compare the actual agent's recorded proposal and assignment against the intent before confirming creation. Route uncertain or incompatible state to the existing owner decision path; do not automatically refund a commitment or create a new Worker on an ambiguous outcome. Retry only the already approved operation after checking the current financial and provider authority. Keep the original accounting rules and do not store credentials in the creation record.

The structural gain is removal of ad hoc duplicate detection and the separate completion inference in `linkedWorkers`. An approval record becomes the common source for setup recovery and the Chief's proposed-agent decisions. Adapt the historical Finance link and config-only link in one compatibility reader. The `ProposalApproval` declared in `business-review.ts:23-27` also omits `method` and `plan`, unlike the canonical parsed contract in `src/business-playbook.ts:217-235`. Delete the duplicate type and pass the already parsed approval to a typed review/creation boundary.

**Tradeoff and verification.** This is a small state protocol across two stores, not a cross-database transaction. Its benefit is durable recovery, not fewer immediate lines. Reuse the successful design of the Chief's intent-first Delegation protocol, without creating a generic workflow engine. The existing `src/__tests__/business-playbook-dashboard.test.ts:55-183` checks explicit plan/lesson approval, stored proposal ID, duplicate rejection, and removal from Chief attention. It runs with a fixture and does not exercise a reservation interrupted before agent publication. `src/__tests__/business-mcp-sales.test.ts:388-395` checks capital reservation and rejection of a competing reservation. A follow-up implementation needs a disposable funded fixture with interruption at the reservation and publication boundaries, followed by reconciliation and duplicate approval checks. Preserve legacy and no-allocation paths. The underlying sequence exists in HEAD (`business-review.ts:106-121`, `agent-service.ts:378-403`); the working tree has improved the duplicate protection and persisted proposal identity.

### B2. High: The conversation turn has several competing interpretations of the message-to-Job relation

**Evidence.** The new `conversation-admission.ts:86-144` atomically saves a message, creates or selects its Work session, queues its Job, and registers file authority when applicable. `conversation-records.ts:105-152` owns stable IDs, message lookup, visible titles, and unlinked messages. These are good changes. However, the rest of the product still independently reconstructs the same relation:

| Caller and current line | Interpretation |
| --- | --- |
| `conversation-admission.ts:117-124` | A message with no Job or a queued/running Job is outstanding unless it has a dispatch error. This controls both per-chat and queue admission. |
| `chief-service.ts:211-225` | Dispatch selects messages without a Job and due or running Jobs, excluding dispatch errors. |
| `chief-service.ts:148-178` | Transcript displays a missing Job as failed or queued, with manually defaulted evidence and a separate `jobExists` flag. |
| `conversation-records.ts:130-151` | A legacy unlinked message can count as undispatched; blocked messages are optionally returned. |
| `work-sessions.ts:47-69` | An active session includes an unlinked message without a dispatch error or a Job in queued/running/needs-review. Chief Delegations also keep work active. |
| `workspace-reads.ts:198-262,415-446` | Conversation context selects linked Jobs through a prefix join. Activity manually constructs pseudo-Job summaries for legacy pending messages and adds a separate count. |
| `conversation-memory.ts:62-82,128-137` | Historical recall independently joins messages with Jobs and maps missing state to failed or not dispatched. |
| `delegation-records.ts:153-163,205-210` | Revision evidence and original instructions reconstruct the same link with literal prefixes. |

Seven direct `LEFT JOIN agent_jobs` statements in these files reconstruct the link, plus the equivalent `LEFT JOIN evidence j` in Work sessions. Other callers use the reverse prefix lookup or SQL string expressions for titles. There is no single typed representation of the possible message records. A reader needs to remember that `dispatchError`, a missing Job, file-work registration, and a Job's actual state jointly determine the meaning of a message.

The consequences are already visible in the implementation. The pending message shape at `workspace-reads.ts:416-423` copies many of the evidence defaults from `jobExecutionEvidence`. `conversation-memory.ts:135` invents a separate status string for the same state. The distinct queue and session policies are intentional. In particular, a Job needing owner review keeps its Work session active without adding an ordinary outstanding queue item. Sharing their entire predicates would change behavior.

The write invariants are also split. `delegation-service.ts:257-265` independently writes a synthetic Chief result message, queues its follow-up Job, registers file work, and updates the conversation timestamp within a transaction. It has different authority and replay requirements from an owner message. It nevertheless implements the same atomic persistence sequence.

**Remedy.** Complete the existing `conversation-records.ts` extraction. Introduce one query and typed projection of a saved turn: a linked message and its actual Job, an undispatched legacy message with its saved prompt, or a recorded blocked instruction with its error. Keep each query's required cursor and ordering, and keep derived policies explicit, such as `isOutstanding`, `keepsSessionOpen`, or eligibility for immediate dispatch. Implement the legacy missing-Job interpretation only in that projection. The rest of the code should consume the same evidence and identity, through narrow record queries and presentation functions. Add one internal transaction-local primitive to persist a new linked turn and file-work registration. Call it after the existing admission or verified-result policy has authorized the write. Do not route a Worker result or automatic Chief review through owner-message validation or grant authority from the result text.

This should remove the duplicate prefix joins, the repeated synthetic evidence defaults, and the copied linked-turn write sequence. Do not add a second persisted Job state to the message. Do not turn all legacy messages automatically into dispatchable Jobs, or create a Job for a blocked revision. The stable IDs, exact request routing, legacy saved prompt, independently scoped file authority, and current queue and revision limits must survive. The useful `jobExecutionEvidence` extraction already supplies the correct projection for real Jobs.

One related read-boundary improvement belongs in this change: `conversation-prompt.ts:11-32` gets its active, review, and finished context from three calls to the paged dashboard Jobs list, then filters supervised Jobs after pagination. This couples saved prompt content to route page size and public summary changes. Give the prompt builder a named supporting-context query over the same canonical job records. Preserve today's selection order and bounds initially; a change to which records appear in the prompt requires its own behavior decision.

**Tradeoff and verification.** A common record relation should not eagerly materialize an entire history. Preserve SQL pagination, scope filters, and batched detail reads. `src/__tests__/conversation-admission.test.ts:33-90,117-183` covers exact retry, rollback after a failed authority write, queue limits, old unlinked messages, and blocked revisions with no Job/file scope. `src/__tests__/job-execution-evidence.test.ts:19-138,173-219` covers cross-view evidence and transcript cursors. `src/__tests__/workspace-activity.test.ts:15-98` covers complete counts independent of list limits. `src/__tests__/conversation-memory.test.ts:78-114` covers bounded recall and Business separation. These provide a strong regression suite; add a shared turn-state table test before migrating callers. The underlying duplication is present in HEAD (then in `chief-service.ts`, `workspace-reads.ts`, `work-sessions.ts`, and `conversation-memory.ts`). The current working tree has moved some of it into `conversation-records.ts`, but has not fully established ownership.

### B3. High: Observation and schema initialization share the same entry points

**Evidence.** There are two materially different approaches to read access:

- `src/dashboard/workspace-reads.ts:37-46` opens an existing agent database read-only and takes a SQLite read transaction. `jobExecutionEvidence` and the optional evidence readers explicitly handle missing historical tables and columns.
- `src/dashboard/conversation-records.ts:61-90` opens a writable database, performs conversation DDL and repeated column inspection, initializes activity and file Work, and initializes/backfills Work sessions on every entry. `src/dashboard/chief-service.ts:112-121,183-208,283-291` invokes that function for GET-equivalent list, transcript, and overview operations. `src/state/conversation-files.ts:29-37` takes an immediate migration transaction even when neither added column is missing. `src/dashboard/work-sessions.ts:25-39` can generate new historical session IDs before reading them.
- `src/dashboard/agent-service.ts:167-196,290-320` opens `createDatabase` in the fleet and agent detail reads. `src/state/database.ts:78-116` initializes WAL, runs an integrity check, executes the schema, applies migrations, and records the version. Both read paths also instantiate an initializing `JobStore`. `src/state/jobs.ts:102-167` shows the extra usage and Job schema initialization transaction.
- `src/dashboard/conversation-records.ts:35-58` already implements a genuinely read-only owner receipt. `src/__tests__/conversation-admission.test.ts:139-161` explicitly checks that querying a legacy receipt does not mutate the schema.
- Agent directory enumeration is repeated in `agent-service.ts:149-156`, `workspace-reads.ts:52-61`, and `src/supervisor.ts:53-60`. The first and third sort IDs; the workspace reader catches missing-directory errors while preserving other errors. The common agent summary and detail calculations also duplicate the UTC period boundaries, usage, and running/queued state at `agent-service.ts:180-222,306-363`. The newer `providerCapabilities` at `:193-196` already centralizes capability and credential observations for its specific purpose; use that helper rather than adding another policy calculator.

These are normal polling paths, not just setup. `src/dashboard/public/workspace-chief.js:929` schedules active refreshes at one second, and `workspace-agents.js:828` schedules refreshes every 2.5 seconds. Database migration, compatibility handling, and projection have mixed ownership. A read that checks an old record can report something different depending on whether another read has already initialized the schema. A display request can contend with actual agent writes for a SQLite write lock. These statements follow from the explicit immediate transactions and open modes. No lock timing or latency measurement was made.

**Remedy.** Make agent initialization and migration explicit, and expose a read-only agent snapshot that opens an existing database once and runs a read transaction. New agent creation should initialize the conversation schema before publishing the directory. Existing fleets need a versioned, idempotent upgrade under a controlled storage-initialization path; do not generate fresh session identities on every read or destructively migrate existing records. Preserve stable historical session IDs, old nullable evidence columns, and the receipt's no-mutation contract. For an unavailable storage migration, retain readable old history where supported and report missing evidence distinctly from a confirmed empty result. Write/dispatch callers continue to acquire their existing locks and can ensure the required schema before an authoritative change.

Use the common read snapshot in fleet overview, exact agent detail, conversation queries, and workspace read projections. Place shared agent fact derivation next to that reader, then project only the fields each existing endpoint exposes. Move the canonical inventory enumeration out of the supervisor or reuse it while retaining each caller's error contract. Do not open a second storage layer per Job. Keep cross-agent failure isolation and per-evidence coverage. This avoids both repeating schema inspection for each query and a new collection of generic wrappers.

**Tradeoff and verification.** Removing write initialization from status reads needs a deliberate pre-existing database upgrade path. Simply swapping `new Database` flags would break first-ever conversation reads and older databases. Existing read-only queries show how to retain records without inventing missing timestamps. `src/__tests__/job-execution-evidence.test.ts:140-170` removes optional tables/columns and expects legacy results to remain readable. `src/__tests__/workspace-activity.test.ts:58-90,176-188` checks stale observations and partial history. Verify fresh fleet read, historical imports, old receipts before migration, an interrupted migration, and simultaneous normal reads while a Writer claims a Job. Verify that GET-equivalent reads do not create state or acquire write transactions after successful initialization. This pattern is present at HEAD; the current split moves it from `chief-service.ts` into `conversation-records.ts` without changing ownership of schema initialization.

### B4. Medium-high: Delegation stores delivery, execution, and notification progress as one mutable state

**Evidence.** The intent-first mechanism is sound and should stay. `src/dashboard/delegation-service.ts:125-172` commits a stable Chief intent before admitting work to a separate Worker database. `src/dashboard/delegation-records.ts:113-126` obtains the Worker message/session link. The problem is how later progress is modeled:

- `delegation-records.ts:10-35,39-53` has one nullable row type for pending intent, accepted or blocked Worker instructions, job progress, terminal output, and review notification. `workerConversationId`, `workerSessionId`, `error`, and `output` are nullable regardless of `state`.
- `delegation-service.ts:78-119` has a general `update` function with optional link data and `COALESCE`. `activateRecorded` first attempts admission, then separately checks whether a blocked revision needs a non-executing Worker transcript entry. The second operation exists to retain rejected revision instructions across database boundaries.
- `delegation-service.ts:190-219` synthesizes job progress on every read, maps a paused queued or needs-review Job into `waiting`, and maps stale or unreadable execution to a public `unconfirmed` status. The same `observe` routine feeds the reconciliation loop at `:280-291`.
- `delegation-service.ts:268-293` needs an SQL disjunction over outstanding states, terminal outcomes without their result message, and blocked revisions without their Worker mirror. It calls `activateRecorded` for all of these, even though only some of those rows can need activation. Result notification is atomic at `:257-265` with a deterministic separate result-message ID.
- `delegation-records.ts:176-203` imports a direct owner instruction by verifying its recorded Worker identity and lineage and creating a new Delegation record. This is another legitimate way to arrive at a linked assignment.

There are three distinct facts: whether the instruction was accepted or blocked, the latest observed Worker execution, and whether the Chief has received the outcome. The current row can represent them but forces every caller to remember the nullable combinations. A blocked revision can still need a mirror in the Worker transcript. A completed Worker job still needs to wait for its originating Chief Job to reach a terminal state before notification. An unavailable Worker read is not proof that the assignment ceased running. Conflating these facts makes the conditions at `activateRecorded` and `reconcileDelegations` necessary and makes later revision support easy to entangle with dispatch.

**Remedy.** Use the existing records to derive a typed Delegation progress value. Represent an unresolved intent, a blocked instruction with optional required transcript mirror, a verified Worker link, and a recorded terminal outcome with receipt status. Derive current running/waiting/unconfirmed display state separately from the durable delivery and notification facts. For reconciliation, select the pending action from those facts, and apply exactly that action: admit or confirm a Worker link, mirror a blocked revision without a Job, observe the linked Job, or commit the terminal result and review. Move the existing link/receipt-specific writes into those operations and remove the generic nullable `update` API. Preserve the stored last-confirmed observation and its timestamp, because session activity and recovery depend on it. Use the same projection for Chief conversation cards and reconciliation, with identical public status values. Initially retain the existing physical tables; a destructive row redesign is unnecessary.

The simplification comes from representing the next action directly instead of running the activation and observation pipeline against every possible row. It can remain a small discriminated union and a function, without a general state machine library. Preserve original and revision identities, per-message assignment and revision ceilings, `beforeEffect`, authorization checks, independent Worker databases, owner instruction precedence, and exact job/lineage evidence. The current `delegated-files.ts:21-45,84-121` and `src/state/conversation-files.ts:64-78` correctly distinguish historical output references from readable current content. Reuse their verification; a terminal Delegation output must never replace current-file provenance.

**Tradeoff and verification.** Cross-store recovery necessarily remains multi-step. Avoid replacing the intent-first protocol with a long transaction across Worker and Chief stores. `src/__tests__/delegation-records.test.ts:86-125` simulates the loss of the Chief link after Worker admission and checks exactly one notification. The tests at `:127-165` require a blocked stale revision to appear without a Job or file authority and preserve the owner's intervening instruction. `:167-217` checks owner resolution separately from a committed result, and `:253-278` requires current-file provenance even for older output references. `src/__tests__/delegation-follow-ups.test.ts:22` and the integrated delegated-business fixture cover the whole flow. A later refactor should run these and test a failure between terminal observation and notification. This structure is preexisting in HEAD (`delegation-service.ts:184-224,326-436`). The current work moved records and authority evidence into `delegation-records.ts` and consolidated Chief intent submission. The remaining issue is the lifecycle model, rather than file size.

### B5. Medium-high: The HTTP dispatcher is a 643-line ordered chain with duplicated endpoint policy

**Evidence.** `src/dashboard/server.ts:171-813` is 643 physical lines. A lexical count of its current source yields 45 top-level `if (` branches, 17 calls to `sameLocalOrigin(request)`, 21 literal host-regex checks against `request.headers.host`, 36 `catch` tokens, 20 calls to `readJsonBody(request`, and 12 `.test(message)` classifiers. HEAD's corresponding handler is 633 lines with the same counts. These are simple source counts, not cyclomatic complexity or performance metrics.

The server owns asset registration and page routing (`:30-148`), HTTP transport (`:150-164,815-850`), all feature endpoint dispatch (`:171-813`), three background loops (`:852-919`), and native launch (`:923-954`). In the current change, exact owner receipt recovery had to be added to both the Chief route tree and Worker conversation route tree (`:177-240`). Both trees perform origin checks, request admission, inference readiness, receipt reads, and dispatch error formatting. They call the same admission and record helpers. Yet the paths, success payloads, unsupported action responses, and error-string regexes are handwritten separately. `ConversationRejected` gives these endpoints a useful explicit type, but other error selection and status codes still depend on textual regexes and exact messages.

The same guard/body/catch pattern repeats through Connectors, Sales, OnlinePay, Work, and Payments (`:257-279,414-426,463-476,499-514`). It is hard to see the complete contract for an endpoint without tracing the order of every earlier condition. `workspaceRoute` and `workspace-shell.ts:90-119` also adapt two forms of page document, and the server has to know which form and page assets apply. The compatibility adapter is small and currently earns its keep. It should be outside the API dispatcher, rather than prompting a rewrite of the legacy HTML.

**Remedy.** Keep `node:http`. Extract explicit domain route groups and one conversation route implementation parameterized by the authorized agent identity and route-specific response mapping. Maintain the Chief and Worker URL aliases. Keep the Chief-only profile/overview actions separate where the payload differs. Centralize the existing local-read and local-mutation admission checks, JSON limits, response encoding, and method matching. Retain route-specific authorization and callback rules; do not replace them with a less restrictive generic policy. The existing static asset allowlist can live beside the page route and shell wrapping code. Put the periodic dispatch/reconciliation lifecycle beside the supervisor, leaving server creation responsible for starting and closing it.

Replace the prose classifiers gradually with existing explicit domain errors or a typed expected rejection/result that the route maps to an HTTP status and current owner-safe text. Unexpected failures remain distinct from definitive rejection, especially in conversation admission. The important gain is one place to change a conversation endpoint, one visible access contract per route group, and no dependence on unrelated domains' match order. A new framework or a large declarative router configuration is unnecessary.

**Tradeoff and verification.** Preserve both existing path aliases, exact receipt semantics, current status/payload distinctions, URL and body validation, method handling, security headers, streaming downloads, callback restrictions, fixture guards, and all payment and approval checks. In particular, `src/__tests__/dashboard-server.test.ts:65-117` checks normal page navigation, content headers, method and origin behavior; `:396-457` checks exact receipts even when provider readiness changes and confirms agent-scoped history. The newer tests at `:210-394` cover Classic setup routes, Chief and Worker capability parity, and the connected capped API requirement while preserving text model selections. Domain fixture tests separately exercise commercial, connector, payment, and worker behavior. Retain those tests and add an endpoint contract matrix before changing the shared router. The structural problem predates this work, and `server.ts` is now 46 lines short of 1,000. Decompose it before another feature is added to the chain.

## Other source observations

The new `job-execution-evidence.ts` is a useful shared implementation. It scopes connector evidence, distinguishes unavailable from not applicable, separates provisional output from committed results, and supports batched detail reads (`:44-98,100-138,158-203`). The new cross-view tests explicitly exercise these properties. I would retain that module rather than replace it with separate per-page readers. Likewise, Work session selection (`work-sessions.ts:105-150`) has explicit routing and lineage decisions. Its conservative matching, explicit selection, and inactivity policy belong together.

`delegated-files.ts` and `state/conversation-files.ts` form a useful evidence boundary: files reported as historically written are different from verified bytes at the current path. The boundary should remain intact. `workspace-shell.ts` is cohesive and stays well below the file-size threshold. The business review fingerprint and exact lesson selection should also remain; B1 concerns the reservation/create lifecycle, not weakening the approval requirements.

## Recommended sequence

1. Make Worker approval recovery explicit (B1), retaining the accounting hold and existing owner checks.
2. Introduce the canonical turn relation and transaction-local persistence boundary (B2). Migrate current callers in one pass, using the new admission and execution evidence tests as the base.
3. Move schema initialization out of ordinary observation and consolidate agent facts (B3). Cover legacy records before switching read handles.
4. Simplify Delegation reconciliation around the delivery, observed execution, and notification facts (B4). This follows the common turn projection so it does not introduce a second one.
5. Decompose the HTTP dispatcher and alias handlers (B5) in behavior-preserving route groups, with endpoint contract tests.

The important principles were Model the Domain (B2 and B4 use explicit facts instead of nullable-state combinations), Make Operations Idempotent (B1 and B4 reconcile saved intent), Boundary Discipline (B3 and B5 separate storage/HTTP concerns from domain operations), Type System Discipline (B1 and B2 use canonical parsed contracts), Minimize Reader Load (B3 and B5 put ownership in one callable boundary), and Laziness Protocol (reuse existing identity and evidence records rather than adding parallel models).

## Commands and verification record

The commands below were read-only. All line references in the findings refer to the current source at review time.

```sh
git rev-parse HEAD
git status --short --untracked-files=all -- src/dashboard/*.ts src/state/*.ts src/__tests__
graphify query "Dashboard HTTP server routing workspace read models conversation admission records prompt Chief delegation delegated files work sessions agent service business review shell state boundaries"
git diff --stat -- src/dashboard/*.ts src/state/*.ts
git show HEAD:src/dashboard/chief-service.ts
git show HEAD:src/dashboard/delegation-service.ts
git show HEAD:src/dashboard/agent-service.ts
git show HEAD:src/dashboard/business-review.ts
rg -n 'reserveWorker\(|releaseFailedWorker\(|growth_worker_commitments|proposalJobId|type ProposalApproval|interface ProposalApproval' src --glob '*.ts'
rg -n 'withConversationAgent|initializeWorkSessions|initializeConversationFiles|initializeChiefActivity|initializeDelegations|chief_messages|jobExecutionEvidence' src/dashboard src/state src/agent
```

The graph query returned a broad, truncated 1,280-node subgraph. I used it for orientation, then read the actual files and caller/test references. The graph is not the source of line counts or proof of current behavior.

To reproduce the size and dispatcher measurements, run this equivalent read-only script from the repository root:

```python
from pathlib import Path
import re
import subprocess

for path in sorted(Path("src/dashboard").glob("*.ts")):
    old = subprocess.run(["git", "show", f"HEAD:{path}"],
                         capture_output=True, text=True)
    print(len(path.read_text().splitlines()),
          len(old.stdout.splitlines()) if old.returncode == 0 else "new",
          path)

path = Path("src/dashboard/server.ts")
for label, text in [("current", path.read_text()), ("HEAD", subprocess.check_output(
        ["git", "show", f"HEAD:{path}"], text=True))]:
    lines = text.splitlines()
    first = next(i for i, line in enumerate(lines) if "async function handleRequest(" in line)
    end = next(i for i, line in enumerate(lines) if "function sameLocalOrigin(" in line) - 1
    handler = "\n".join(lines[first:end])
    print(label, end - first)
    for pattern in [r"^  if \(", r"sameLocalOrigin\(request\)",
                    r"\.test\(request\.headers\.host", r"\bcatch\b",
                    r"readJsonBody\(request", r"\.test\(message\)"]:
        print(pattern, len(re.findall(pattern, handler, re.M)))
```

I read the existing admission, execution evidence, Delegation, dashboard server, activity, conversation memory, and business approval tests as evidence. I did not run Vitest, typecheck, browser fixtures, servers, live providers, or any external connection. No application code or state was modified. The audit records maintainability findings and proposed verification, not a passing or failing runtime test result.
