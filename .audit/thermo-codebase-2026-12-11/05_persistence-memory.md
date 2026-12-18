# Persistence, memory, and supporting runtime audit

**Verdict: ISSUES.** Four structural findings. The strongest is the second implementation of the same memory tables. A local SQLite probe demonstrates divergent results. The schema lifecycle and the partly connected memory pipeline also increase the cost of maintaining currently reachable job execution. The newer conversation evidence modules have comparatively clear ownership.

## Scope and revision

- Main HEAD: `835b3a4e0abc863eb14a1061ef3b66abf6e1aae4` (`docs: use GitHub for issue and PRD tracking`).
- Audited the current working tree, including the changes in `src/state/conversation-files.ts` and `src/state/conversation-research.ts`. The state directory also has changes in `chief-activity.ts` and `subagents.ts`, which I consulted at their boundaries.
- Assigned scope: `src/state/{database,schema,conversation-files,conversation-research,delegated-file-reads}.ts`, `src/types.ts`, all files in `src/{memory,soul,orchestration,observability,skills}/`, and `src/alerts.ts`. Traced callers in the dashboard, worker, CLI, supervisor, and integrations.
- The findings concern existing architecture. The pending batching and attribution changes in the evidence modules do not create the larger persistence issues.
- No app edits, external service calls, or access to the owner's SQLite files. The only written artifact is this report.

## Inventory and reachability

Thirty-seven TypeScript files, 12,461 physical lines, including comments and blank lines. A TypeScript AST traversal from `src/index.ts` and `src/dashboard/server.ts` found runtime import paths to 23 modules. The remaining 14 modules total 4,248 lines. A runtime import path establishes that the module is reachable; it does not establish that every export is called. Conversely, absence of a path does not establish that published APIs or external scripts are unused.

| File | Lines | Observed use |
| --- | ---: | --- |
| `state/database.ts` | 2,540 | Agent setup, CLI, worker, agent detail, order operations, sales, memory. 112 exported functions and nine exported row types or status types. |
| `state/schema.ts` | 681 | `createDatabase` and migration fixtures. |
| `state/conversation-files.ts` | 135 | Admission, file tools, connector scope, delegation, history, job evidence, and Subagents. |
| `state/conversation-research.ts` | 290 | Shared research allowance, Brave search, source reads and references, job evidence. |
| `state/delegated-file-reads.ts` | 41 | Executed delegated-output inspection records and their UI associations. |
| `types.ts` | 1,179 | Shared provider, persistence, memory, and legacy runtime contracts. 120 exported declarations. |
| `memory/agent-context-aggregator.ts` | 278 | Test references only. |
| `memory/budget.ts` | 111 | Local-loop `MemoryRetriever`. |
| `memory/compression-engine.ts` | 848 | Tests only; no runtime import path. |
| `memory/context-manager.ts` | 545 | `createTokenCounter` is called by `agent/context.ts`. No production constructor call to `ContextManager` found. |
| `memory/enhanced-retriever.ts` | 728 | Tests only; no runtime import path. |
| `memory/episodic.ts` | 182 | Local-loop ingestion and retrieval. |
| `memory/event-stream.ts` | 205 | Ingestion appends market signals and contradictions. Other consumers are in disconnected code or tests. |
| `memory/ingestion.ts` | 780 | Local-loop post-turn transaction. |
| `memory/knowledge-store.ts` | 236 | Ingestion reads, writes, and prunes derived facts; other retrieval and compression consumers are disconnected. |
| `memory/procedural.ts` | 128 | Local-loop procedure retrieval. No live memory-tool writer found. Existing rows are still readable. |
| `memory/relationship.ts` | 144 | Local-loop retrieval and ingestion. |
| `memory/retrieval.ts` | 88 | Local-loop initial context. |
| `memory/semantic.ts` | 175 | Local-loop error and fact memory. |
| `memory/tools.ts` | 293 | Tests only; no runtime import path. |
| `memory/types.ts` | 155 | `classifyTurn` in ingestion. |
| `memory/working.ts` | 174 | Ingestion and retrieval. |
| `soul/model.ts` | 349 | Soul tools and reflection; tests. No runtime import path. |
| `soul/reflection.ts` | 177 | No runtime import path or external source reference found. |
| `soul/tools.ts` | 139 | Reflection and tests. No runtime import path. |
| `soul/validator.ts` | 204 | Soul tools and tests. No runtime import path. |
| `orchestration/attention.ts` | 82 | Tests only; no runtime import path. |
| `orchestration/task-graph.ts` | 700 | Tests only; no runtime import path. Goal persistence itself is used by the local loop. |
| `orchestration/types.ts` | 27 | No imports found. |
| `observability/alerts.ts` | 174 | Metrics alert engine; tests only. |
| `observability/logger.ts` | 117 | Database and memory diagnostics. |
| `observability/metrics.ts` | 162 | Tests and types for the detached alert engine. No runtime import path. |
| `observability/pretty-sink.ts` | 87 | No imports found. |
| `skills/catalog-report.ts` | 113 | Order intake, sales, local-loop report creation and worker verification. |
| `skills/role-skills.ts` | 115 | Worker role binding, tool filtering, and approved skill access in the local loop. |
| `skills/supplier-export.ts` | 41 | Order inputs, commercial pilots, sales, and workspace comparison. |
| `alerts.ts` | 38 | Supervisor dynamically imports `notifyPendingReview`. Delivers recorded job alerts. |

All paths in the inventory are relative to `src/`. The classifications are based on source imports, symbol references, and the execution decisions below. They do not measure how frequently a configured fleet takes each path.

### Keep the established distinctions

- The worker chooses the conversation tool loop for jobs with recorded file-work scope (`src/agent/worker.ts:221-245`). Other jobs enter `runLocalAutomaton` (`:246-277`). Its draft-only branch exits before memory initialization (`src/agent/local-loop.ts:59-77`). Generic, non-draft jobs still execute the old memory pipeline (`:78-82`, `:220-245`, `:285-293`). Verified catalog jobs bypass memory retrieval, but the shared loop still ingests their turns. Do not label that entire subsystem dead.
- Chat memory is a separate, bounded historical evidence query over messages, jobs, and file references (`src/dashboard/conversation-memory.ts:62-101`, `:128-175`). Chief supervision and Worker isolation are explicit. The conversation path must retain those constraints. Folding it into the five-tier local-loop memory abstraction would erase a meaningful boundary.
- `src/state/conversation-files.ts:55-78` owns pending operations, outcomes, and the latest recorded digest. `src/dashboard/delegated-files.ts:21-45`, `:97-121` associates recorded output with delegation identity and verifies current bytes. `src/state/delegated-file-reads.ts:12-40` records and projects inspection without copying those authority rules. The new `fileWorkRecords` and pure `fileWorkActivity` seam is useful (`conversation-files.ts:88-109`). Preserve the evidence semantics and independent availability checks in `src/dashboard/job-execution-evidence.ts:100-139`, `:158-200`.
- `src/skills/catalog-report.ts:59-113` is a shared deterministic comparison and verification seam. Its legacy and stable sorting modes and contract-derived fingerprint matter to saved orders. `src/skills/role-skills.ts:88-115` pins approved role and input fingerprints and verifies skill file hashes. These are compact, live abstractions. Do not merge them with the historic DB skill CRUD or procedural memory just because all three use the word "skill".
- The root alert module is distinct from the unused metrics rule engine. `src/supervisor.ts:183-185` calls `notifyPendingReview`; `src/alerts.ts:9-35` reads the durable job alert queue written by `src/state/jobs.ts:471`. The older rules in `src/observability/alerts.ts:11-96` consume a different conceptual metric stream. Deleting or merging the root alert implementation would change active review notification behavior.

## Findings

### 1. High: Five memory tiers each have two SQL owners with different contracts

`src/state/database.ts:1754-2068` implements memory SQL and row mapping for working, episodic, semantic, procedural, and relationship memory, plus session summaries. The five live manager modules in `src/memory/` repeat most of the first five tiers in 803 physical lines. For example, `database.ts:1754-1816` and `memory/working.ts:23-159` insert, query, update, delete, prune, and expire the same working-memory records. Both contain separate deserializers (`database.ts:2027-2031`, `working.ts:162-174`).

The duplication has already changed behavior. The manager recalculates `token_count` when content changes (`working.ts:75-80`). The raw helper only changes the token count if the caller supplies it (`database.ts:1777-1791`). The semantic manager returns the existing row ID after an upsert (`memory/semantic.ts:32-62`); the raw helper always returns its newly generated ULID, even when a conflict leaves the existing ID intact (`database.ts:1884-1895`). The raw episodic and semantic searches escape backslashes as well as SQL LIKE wildcard characters (`database.ts:1837-1843`, `:1905-1915`). The manager searches escape only percentages and underscores (`episodic.ts:75-89`, `semantic.ts:83-104`). Fixing a helper is insufficient to fix the live reader.

The in-memory probe confirmed that `SemanticMemoryManager.store` returns the same ID for repeated updates, and `semanticUpsert` returns a different ID while the stored record still has its original ID. This is a demonstrated persisted-identity defect. The probe changed a working-memory entry from one character to 1,200 characters. The helper left its token count at 1; the manager's content update produced 300. The latter is a demonstrated contract divergence, because the raw helper deliberately supports caller-supplied token counts. Consolidation must preserve that distinction unless the public contract is explicitly changed.

Production uses the manager APIs through `MemoryIngestionPipeline` and `MemoryRetriever` (`local-loop.ts:79-82`, `ingestion.ts:95-101`, `retrieval.ts:32-38`). Of the 31 exported functions in the memory-helper section, six had non-defining references elsewhere in `src`, all in `src/__tests__/database-search-wildcard.test.ts`. The others had no references found. However, `package.json` explicitly exports `./state/database.js`, which makes removal of those functions a compatibility decision.

**Remedy.** Give each memory tier one SQL owner, preferably the live per-tier module. Derive a typed row shape and the allowed update fields there. Place the shared statement implementations, ID-return policy, literal search escaping, and JSON decoding in that owner. Have the published raw helpers delegate to those statements where compatibility requires the existing function names or arguments. Keep session-summary functions separate because none of the five managers is their obvious owner. The manager entry methods can still calculate defaults and token counts. The helper accepts explicit counts for callers with that contract. Any choice to change an observed ID or error return must be explicit and tested. Internally migrate callers to one API, then remove duplicate SQL, mappers, and exception handling. This can eliminate most of the duplicated implementation without any table migration.

Verify repeated upserts and persisted identity, working-memory count updates, literal search queries, null JSON fields, malformed saved JSON, retention, and previously stored rows across both public surfaces. Keep IDs, schema, confidence, and expiry semantics. Migrate the relevant helper tests to check the same canonical behavior as the managers. Do not delete the package subpath or legacy rows on the strength of the import scan.

### 2. High: A recorded agent schema version does not describe the installed agent schema

`src/state/database.ts` is 2,540 lines. `createDatabase` includes connection setup, integrity checks, migrations, 40-plus bound methods, and an unstructured raw database handle (`:78-116`, `:521-564`). Then the file adds 112 exports including the memory helpers, goal storage, legacy heartbeat, inference, child lifecycle, registry, and metrics operations. The umbrella interface in `src/types.ts:350-427` repeats this broad surface and exposes `raw`. The root types module has another 1,179 lines. These are two files above the 1,000-line review threshold. A simple split by line count would leave the underlying lifecycle problem intact.

`SCHEMA_VERSION` is 11 (`src/state/schema.ts:8`). The migration runner records versions for the old schema and accepts broad `ALTER` errors as likely duplicate columns (`database.ts:569-638`). Actual agent jobs and usage tables are initialized independently in `new JobStore(db)` (`src/state/jobs.ts:100-166`). `withConversationAgent` opens a different writable connection and creates conversation tables, seven compatibility columns, activity, file-work, and Work-session tables on entry (`src/dashboard/conversation-records.ts:61-89`). It is called by both conversation reads (`src/dashboard/chief-service.ts:112-121`, `:183-208`) and transactional admission (`src/dashboard/conversation-admission.ts:86-144`). The worker initializes activity again (`src/agent/worker.ts:166`). Mail and Subagent setup happen in their tool constructors (`src/agent/conversation-mail-tools.ts:82`, `src/agent/subagent-tool.ts:81`). Delegated reads create a table at the first recorded read (`src/state/delegated-file-reads.ts:12-20`). Several readers then have to check table and column existence before accessing the same DB.

This is observable without loading a fleet. I opened an in-memory DB using `createDatabase`, then constructed `JobStore`, then called `initializeConversationFiles`. The non-internal table counts were respectively 37, 44, and 46. The version stayed 11 in all three snapshots. The base DB lacked both `agent_jobs` and `conversation_file_work`; installing jobs did not install file scope. The last step was only a schema experiment, not a complete conversation DB fixture. Normal conversation setup creates its own referenced tables.

The problem is the absence of a lifecycle boundary for domains that share one SQLite file. Each caller has to know which other subsystem has already opened the file and whether a read path may create or migrate tables. New features routinely replicate the initialization and legacy-column checks. `workspace-reads.ts:37-46` already uses a genuinely read-only connection, and `JobStore(db, false)` explicitly supports old evidence rows through `jobEvidenceFields` (`jobs.ts:60-64`, `:102-105`). Those distinctions are valuable; they also demonstrate why a globally mandatory write on every read is wrong.

**Remedy.** Define one agent DB lifecycle for new setup and authorized writable opens. Build it from ordered, domain-owned migration functions. The dependency order must include base tables, usage and jobs, conversations and Work sessions, file scope, then dependent evidence. Use a distinct new migration boundary after version 11; preserve historical migration code and table names. Adopt existing partially initialized schemas by inspecting actual columns, indexes, and table definitions once in the upgrade. An unexpected migration error should fail the transaction rather than publish a successful schema version. Keep genuine read-only opens, which need explicit legacy and unavailable projections until an authorized upgrade occurs. Do not couple the independently scoped fleet `research.db`, finance DB, or other private connector stores to this migration.

With that boundary, make `createDatabase` a connection and lifecycle entry point. Move goal storage, memory, inbox, legacy history, and other repositories beside their owners. Migrate current callers to their narrow DB contracts; use the existing public export as the compatibility entry point. Move feature types out of `types.ts` in the same sequence, deriving them from their domain modules and preserving required re-exports. Do not create a universal repository class. The useful narrow modules under `src/state/` already show how to divide ownership. The end state should remove repeated initialization from normal reads and hot tool calls, preserve the read-only behavior, and make the 2,540-line file mostly compositional.

Verify fresh agent setup, opening fixtures at old versions and at version 11 with subsets of modern tables, concurrent upgrade attempts, migrations that fail midway, backups and restores, read-only browsing, replay-safe message and job admission, and every existing CLI entry point. Assert preservation of durable IDs, checkpoints, pending effects, evidence attribution, and old unverified digests. Keep separate failure semantics for optional activity and evidence; a telemetry problem must not become a paid work retry.

### 3. Medium: The active memory pipeline writes a partially disconnected second memory system

`src/memory/ingestion.ts:108-132` always calls six stages after a completed local-loop turn. The secondary market-signal stage (`:266-303`) searches its own knowledge store, updates facts, emits market signals and contradiction events, and prunes knowledge. These are live writes. Its classifier can consider ordinary tool text containing price or demand words to be market data (`:382-393`, `:454-484`). The live reader in `src/memory/retrieval.ts:24-75` reads five different tables. It has no `KnowledgeStore` or `EventStream` input. `EnhancedRetriever` and `CompressionEngine`, which would consume these records, have no runtime import path from the dashboard or CLI. The `ContextManager` class has no production constructor call. The only currently used entry in that file is `createTokenCounter` (`src/agent/context.ts:18`, `:41`).

I ingested a synthetic successful `read_file` result containing a benign price sentence. The in-memory DB acquired one new `knowledge_store` row, one `event_stream` row, and one `episodic_memory` row. `MemoryRetriever.retrieve` still returned only working, episodic, semantic, procedural, relationship, and total-token fields. This verifies write-without-corresponding-live-recall behavior. It does not establish that every kind of market data is absent from episodic summaries.

The 780-line ingestion class mixes the actively retrieved memory, this disconnected projection, and dedicated branches tied to older tools such as `check_credits`, `check_usdc_balance`, `discover_agents`, `send_message`, and `sleep` (`ingestion.ts:650-689`, `:696-743`, `:745-779`). The local-loop registry instead constructs its available tool map at `src/agent/local-loop.ts:86-210`. Some branches can still handle historical messages or imported tool results. They are not evidence that the old autonomous runtime is currently enabled.

**Remedy.** Separate the local-loop memory lifecycle from the secondary market projection. Preserve existing writes, heuristics, and transaction ordering initially. Keep one short ingestion orchestration with typed tool-result input, the actively retrieved tiers, and an explicit call to a separately owned historical market projection. Move classification, contradiction processing, and its storage together. The duplicate normalized-key search in `ingestion.ts:188-219`, `:283-297` can use one classification of the matching rows within the existing transaction. Extract the standalone token counter from `ContextManager` so the live context builder does not import an unused context assembly responsibility. Re-export it for existing consumers as needed.

That separation identifies the decision about the 4,248 unrooted lines. If market knowledge has a supported product reader, give it an explicit entry point and cover real scoped retrieval. If it is retained for historical analysis, move it behind an explicit lifecycle or compatibility boundary. Any change to future derived writes is a product behavior decision and must account for exported APIs and existing data. Neither the graph nor the fixture justifies dropping persisted rows or silently replacing current conversation memory with enhanced retrieval. Verify the generic local job, the draft-only branch, the deterministic report path, and the conversation tool path independently.

### 4. Medium: Research admission requires rebuilding the dashboard source history

`src/state/conversation-research.ts:145-195` reads searches, discoveries, and all attempt columns, re-derives source IDs, merges discoveries, and attaches all attempts or marks them unassociated. The pending working-tree changes improve its query count and make the combined evidence snapshot share search rows (`:202-218`). Keep that improvement. `jobExecutionEvidence` is a legitimate consumer of the complete projection (`src/dashboard/job-execution-evidence.ts:60-87`).

However, `inScope` (`conversation-research.ts:220-226`) also calls the same rich projection. Both `reserveSourceRead` (`:238-255`) and `citeSource` (`:270-290`) run it within immediate transactions to validate one source and one operation. A read reservation reconstructs every attempt and page excerpt for a job merely to count read attempts and obtain the discovered URLs. A citation reconstructs the same arrays to locate a single confirmed read and count citations. The actual live tool adapters invoke these methods on each read or citation (`src/agent/conversation-sources.ts:37-56`, `:59-68`). Even after read or reference limits are reached, blocked operations are recorded, so the amount of reconstructed evidence is not bounded by the number of successful reads.

There is another boundary leak: `withResearch` (`conversation-research.ts:38-91`) opens a writable fleet DB, creates tables and checks migration columns for even a read of the current allowance or a dashboard history snapshot (`:102-105`, `:164-167`, `:197-218`). All existing private-file checks and serialized allowance reservations are meaningful. The issue is the coupling of initialization, authority decisions, and history assembly.

**Remedy.** Keep one fleet research store. Separate its authorized setup and migration from checked read snapshots. Model the work identity (`agentId`, `conversationId`, `jobId`) as a shared domain type instead of importing a file-work concept in the research store. Give admission a small query for scoped discoveries and their stable source IDs, a count of read operations, and an exact confirmed-read lookup for citations. Reuse those scoped discovery rules in the history projection. The current ID is a hash of scope and URL (`:29-32`); it can be derived from a projected URL set without loading excerpts, or persisted in a new checked index with a compatible backfill. Do not alter existing source markers or IDs. Keep full search history, duplicate discovery associations, blocked and unassociated attempts, excerpts, and Subagent IDs in the dashboard projection. This removes projection work from write transactions and keeps presentation changes independent of admission.

Preserve immediate transaction semantics for the daily search allowance, read-attempt accounting, reference limits, exact job and conversation binding, authorization revocation behavior, and uncertain outcomes. Keep old `research.db` files readable. Verify local fixtures covering paginated evidence, repeated discoveries, blocked attempts, citations, missing legacy attribution, and partial source availability. No external research request is needed to test this seam.

## Suggested remediation order

1. Consolidate memory SQL and row contracts. This offers measurable simplification without a data migration.
2. Establish the agent DB upgrade boundary and move domain repositories and types incrementally. Preserve the public compatibility entry point while migrating live callers.
3. Separate the live memory ingestion contract and historical market projection; inventory published or external consumers before any retirement.
4. Narrow the research write queries and preserve the newly shared evidence snapshot. Keep the existing delegation and file evidence ownership.

The principles that shaped these choices are Type System Discipline (one typed persisted model rather than duplicated casts and column maps), Minimize Reader Load (one SQL owner and an explicit schema lifecycle), and Boundary Discipline (read-only snapshots and scoped admission distinct from migrations and rendering).

## Measurement and verification

Commands run from the repository root. Counts are source measurements, not runtime performance estimates.

- `git rev-parse HEAD`, `git status --short -- src/state src/types.ts src/memory src/soul src/orchestration src/observability src/skills src/alerts.ts`, and `git diff --stat HEAD --` with the same paths. Confirmed current revision and working-tree changes.
- `wc -l src/state/{database,schema,conversation-files,conversation-research,delegated-file-reads}.ts src/types.ts src/memory/*.ts src/soul/*.ts src/orchestration/*.ts src/observability/*.ts src/skills/*.ts src/alerts.ts`. Produced the inventory above.
- `graphify query 'How do AgentDatabase state schema, persistence, conversation files and research, memory, soul, orchestration and observability connect to the normal execution paths and legacy CLI?'`. Returned 923 nodes before truncation. Used it for navigation; checked paths and line numbers against current source.
- `rg -n '^(export |function |interface |type |class |const )' src/state/database.ts` and corresponding inventories for each module. A Python scan counted physical lines, 112 `export function` declarations in `database.ts`, 99 occurrences of the word `any`, and 31 `deserialize...(row: any)` mappers. Counts include type assertions and comments where applicable; they support ownership analysis and are not independent defect counts. The memory helper reference counts came from matching each exported function name in lines 1754-2024 against other `src/**/*.ts` files.
- A Node 22 TypeScript AST scan (`node --input-type=module`, `ts.createSourceFile`, `ts.forEachChild`) traversed non-type local imports and exports and literal `import()` calls. It excluded `src/__tests__`, resolved relative `.js` specifiers to `.ts`, and followed the graph from `src/index.ts` and `src/dashboard/server.ts`. Found 23/37 reachable modules. Cross-checked symbol references with `rg` in `src` and `scripts`.
- Two local probes using `PATH=/opt/homebrew/opt/node@22/bin:$PATH node --import tsx --input-type=module` with inline heredoc. Both used `createDatabase(':memory:')` and closed the connection. No provider, network, file-work, or fleet operations executed. The significant observed results are recorded in findings 1-3. Core probe actions for reproduction:

```ts
const conn = createDatabase(":memory:");
const db = conn.raw;
const semantic = new SemanticMemoryManager(db);
const id = semantic.store({ category: "environment", key: "memo", value: "a", source: "test" });
const updated = semantic.store({ category: "environment", key: "memo", value: "b", source: "test" });
const helper = semanticUpsert(db, {
	category: "environment", key: "memo", value: "c", source: "test",
	confidence: 1, embeddingKey: null, lastVerifiedAt: null,
});
// id === updated; id !== helper; semantic.get("environment", "memo")?.id === id.
const working = new WorkingMemoryManager(db);
const w = working.add({ sessionId: "session", content: "a", contentType: "note" });
wmUpdate(db, w, { content: "longer text ".repeat(100) });
// working.getBySession("session")[0].tokenCount === 1.
working.update(w, { content: "longer text ".repeat(100) });
// working.getBySession("session")[0].tokenCount === 300.
const tableCount = () => db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().get();
const version = () => db.prepare("SELECT MAX(version) FROM schema_version").pluck().get();
// tableCount() === 37; version() === 11.
new JobStore(db);
// tableCount() === 44; version() === 11.
initializeConversationFiles(db);
// tableCount() === 46; version() === 11.
conn.close();
```

The probe imports come from `src/state/database.ts`, `src/memory/semantic.ts`, `src/memory/working.ts`, `src/state/jobs.ts`, and `src/state/conversation-files.ts`. The ingestion probe additionally imported `MemoryIngestionPipeline` and `MemoryRetriever` and compared the store row counts and retrieval keys after one synthetic turn.

**Limits.** This is a structural source audit, supported by the two in-memory probes. I did not run the full test suite, a dashboard, a fleet migration, or any inference, mail, or research request. I did not test concurrent migration or failure injection. I did not prove that external consumers of the package are absent. The root reachability analysis cannot guarantee dynamically loaded modules outside literal imports or actual runtime branch coverage. The recommendations describe future work; none are implemented.
