# Graph Report - Automaton clone  (2026-12-02)

## Corpus Check
- 164 files · ~946,188 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 1797 nodes · 3583 edges · 119 communities (102 shown, 17 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 149 edges (avg confidence: 0.82)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- credentials.ts
- database-search-wildcard.test.ts
- injection-defense.ts
- task-graph.test.ts
- enhanced-retriever.ts
- JobStore
- spend-tracker.ts
- soul.test.ts
- ingestion.ts
- better-sqlite3
- observability.test.ts
- status.ts
- jobs.ts
- task-graph.ts
- AutomatonDatabase
- verify-standalone.mjs
- Dashboard widget backgrounds and layout
- openrouter.ts
- agent-service.ts
- attention.ts
- MemoryIngestionPipeline
- home.js
- Implementation and gates
- Archipelago business skill catalog
- memory/types.ts
- dependencies
- compression-engine.ts
- semantic.ts
- knowledge-store.ts
- ARCHITECTURE.md
- cli/package.json
- observability/alerts.ts
- Design system: Archipelago
- agent-context-aggregator.ts
- agent.js
- memory.test.ts
- models.ts
- agent-home-surface-body.md
- role-skills.ts
- src-dashboard-public-home-html.md
- createDatabase
- compilerOptions
- First paid report plan
- backup-restore.mjs
- Local agent setup implementation
- Restore earlier dashboard
- MetricsCollector
- context-manager.ts
- Agent portfolio product plan
- fullscreen-agent-setup.todo.md
- Grow Archipelago revenue from paid, verified work
- pretty-sink.ts
- Cloud office
- Verify Archipelago
- Operate Archipelago
- first-paid-report.todo.md
- retrieval.ts
- schema.ts
- SpendTrackerInterface
- Home redesign plan
- Archipelago
- package.json
- inbox-processing.test.ts
- Run a paid report pilot
- onlyBuiltDependencies
- server.ts
- Add role-based skills and workflow learning to Archipelago
- dashboard.js
- business-skills-rank.py
- local-loop.ts
- deserializeModelRegistryRow
- deserializeHeartbeatScheduleRow
- worker.ts
- src/types.ts
- InferenceClient
- AgentTracker
- Archipelago product
- orders.ts
- deserializeMetricSnapshotRow
- scripts
- deserializeOnchainTxRow
- react
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- react-dom
- PolicyDecisionRow
- business-skills-expansion.todo.md
- cli/tsconfig.json
- tailwindcss
- tweetnacl
- Archipelago Pass 2 handoff
- exports
- backup-restore.sh script
- yaml
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- keywords
- Constitution
- working.ts
- archipelago.sh
- episodic.ts
- Archipelago Pass 1 handoff

## God Nodes (most connected - your core abstractions)
1. `better-sqlite3` - 56 edges
2. `AutomatonDatabase` - 48 edges
3. `JobStore` - 41 edges
4. `MemoryIngestionPipeline` - 36 edges
5. `createDatabase()` - 36 edges
6. `work()` - 32 edges
7. `main()` - 30 edges
8. `agentDirectory()` - 28 edges
9. `CompressionEngine` - 27 edges
10. `fleetDirectory()` - 25 edges

## Surprising Connections (you probably didn't know these)
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → scripts/verify-standalone.mjs
- `startServer()` --calls--> `createDashboardServer()`  [EXTRACTED]
  src/__tests__/dashboard-server.test.ts → src/dashboard/server.ts
- `estimateTokens()` --calls--> `createTokenCounter()`  [EXTRACTED]
  src/agent/context.ts → src/memory/context-manager.ts
- `RunOptions` --references--> `OpenRouterClient`  [EXTRACTED]
  src/agent/local-loop.ts → src/inference/openrouter.ts
- `RunOptions` --references--> `AutomatonDatabase`  [EXTRACTED]
  src/agent/local-loop.ts → src/types.ts

## Import Cycles
- None detected.

## Communities (119 total, 17 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.03
Nodes (23): agentCacheGet(), agentCacheGetValid(), consumeNextWakeEvent(), DatabaseType, deserializeAgentCacheRow(), deserializeHeartbeatHistoryRow(), deserializeInferenceCostRow(), deserializeLifecycleEventRow() (+15 more)

### Community 1 - "credentials.ts"
Cohesion: 0.29
Nodes (15): readOpenRouterKey(), agentOperation(), object(), withWorkerLock(), checkCredential(), configuredCredential(), credentialStatus(), endpoints (+7 more)

### Community 2 - "database-search-wildcard.test.ts"
Cohesion: 0.13
Nodes (13): deserializeEpisodicRow(), deserializeProceduralRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralGet(), proceduralSearch() (+5 more)

### Community 3 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 4 - "task-graph.test.ts"
Cohesion: 0.14
Nodes (15): createGoal(), getReadyTasks(), goalRowToGoal(), normalizeTaskResult(), TaskNode, TaskResult, taskRowToTaskNode(), deserializeGoalRow() (+7 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.08
Nodes (43): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+35 more)

### Community 6 - "JobStore"
Cohesion: 0.17
Nodes (5): work(), main(), markInboxFailed(), markInboxProcessed(), JobStore

### Community 7 - "spend-tracker.ts"
Cohesion: 0.18
Nodes (12): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+4 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.08
Nodes (46): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code., createLogger(), computeGenesisAlignment(), createDefaultSoul() (+38 more)

### Community 9 - "ingestion.ts"
Cohesion: 0.13
Nodes (11): Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType(), Database, deserializeRelationship(), logger (+3 more)

### Community 10 - "better-sqlite3"
Cohesion: 0.16
Nodes (32): better-sqlite3, notifyPendingReview(), createLocalAgent(), withFleetLock(), agentDirectory(), fleetDirectory(), legacyDirectory(), inspect() (+24 more)

### Community 11 - "observability.test.ts"
Cohesion: 0.15
Nodes (9): getGlobalLogLevel(), setGlobalLogLevel(), StructuredLogger, metricsInsertSnapshot(), metricsPruneOld(), LOG_LEVEL_PRIORITY, LogEntry, LogLevel (+1 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "jobs.ts"
Cohesion: 0.24
Nodes (8): assertWorkerLease(), heldWorkerLock, WorkerLease, Continuation, Job, JobState, JobUsage, Trigger

### Community 14 - "task-graph.ts"
Cohesion: 0.16
Nodes (26): areDependenciesSatisfied(), assignTask(), blockDependentsForFailedTask(), buildLocalReferenceMap(), completeTask(), CycleTask, decomposeGoal(), DecomposeTaskInput (+18 more)

### Community 16 - "verify-standalone.mjs"
Cohesion: 0.21
Nodes (13): answered, cli(), entry, env, exec, guard, home, jobs() (+5 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "openrouter.ts"
Cohesion: 0.08
Nodes (31): directProviderOptions(), fixtureTransport(), providerOptions(), createProviderChain(), createProviderClient(), DirectChatOptions, object(), paceNvidia() (+23 more)

### Community 19 - "agent-service.ts"
Cohesion: 0.12
Nodes (17): LearnedSkills, SkillVersion, AgentDetail, AgentFinances, AgentJob, AgentSummary, CreateAgentPayload, FleetOverview (+9 more)

### Community 20 - "attention.ts"
Cohesion: 0.19
Nodes (15): assignee(), estimateTokens(), formatDollars(), formatGoalSection(), formatTaskLine(), generateTodoMd(), injectTodoContext(), deserializeTaskGraphRow() (+7 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.11
Nodes (8): MemoryIngestionPipeline, isKnowledgeCategory(), KnowledgeStore, toKnowledgeEntry(), checkpointWAL(), addKnowledge(), AgentTurn, ToolCallResult

### Community 23 - "home.js"
Cohesion: 0.07
Nodes (38): agentRow(), agentsTab, agentUrl(), amount, back, calendarMonthLabel, cancel, closeSidebar (+30 more)

### Community 24 - "Implementation and gates"
Cohesion: 0.09
Nodes (20): Hosting comparison, Implementation and gates, Inference cost and limits, PR 1 · Establish the baseline, PR 2 · Route inference and reconcile spend, PR 3 · Run without Conway and remove its integrations, PR 4 · Stop paying for idle loops and choose the cheapest passing model, PR 5 · Deploy and prove the restore (+12 more)

### Community 25 - "Archipelago business skill catalog"
Cohesion: 0.11
Nodes (18): 10. Agent-assisted online store, 11. Sponsorships, ads, and featured listings, 12. Leads, negotiation support, and referral fees, 13. Game jams and other project prizes, 14. Freelance jobs and escrowed tasks, 15. x402 paid endpoints, 16. Market research and simulated trading, 17. Grants, gifts, and token treasury receipts (+10 more)

### Community 26 - "memory/types.ts"
Cohesion: 0.18
Nodes (10): COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS, TurnClassificationRule (+2 more)

### Community 27 - "dependencies"
Cohesion: 0.06
Nodes (33): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+25 more)

### Community 28 - "compression-engine.ts"
Cohesion: 0.06
Nodes (37): OpenRouterClient, buildHeuristicSummary(), CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionEngine, CompressionMetrics, CompressionPlan (+29 more)

### Community 29 - "semantic.ts"
Cohesion: 0.26
Nodes (7): Database, deserializeSemantic(), logger, SemanticMemoryManager, recallFacts(), SemanticCategory, SemanticMemoryEntry

### Community 30 - "knowledge-store.ts"
Cohesion: 0.15
Nodes (11): Database, KNOWLEDGE_CATEGORIES, KnowledgeStats, toKnowledgeUpdate(), deleteKnowledge(), deserializeKnowledgeStoreRow(), getKnowledgeByCategory(), insertKnowledge() (+3 more)

### Community 32 - "cli/package.json"
Cohesion: 0.07
Nodes (26): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, viem, description (+18 more)

### Community 33 - "observability/alerts.ts"
Cohesion: 0.25
Nodes (6): AlertEngine, createDefaultAlertRules(), AlertEvent, AlertRule, AlertSeverity, MetricSnapshot

### Community 34 - "Design system: Archipelago"
Cohesion: 0.18
Nodes (10): Brand assets, Colors, Components, Design system: Archipelago, Do's and Don'ts, Elevation & Depth, Layout, Overview (+2 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.18
Nodes (23): attemptDetails(), browse(), button(), changeAgent(), dateTime, element(), id, loadAgent() (+15 more)

### Community 37 - "memory.test.ts"
Cohesion: 0.14
Nodes (12): Database, deserializeProcedural(), logger, ProceduralMemoryManager, Database, forget(), noteAboutAgent(), recallProcedure() (+4 more)

### Community 38 - "models.ts"
Cohesion: 0.08
Nodes (31): headings, ModelPicker(), updateConfiguration(), ModelPickerProps, ModelPreviewPanel(), providerIcons, Benchmark, benchmarkDate (+23 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "role-skills.ts"
Cohesion: 0.46
Nodes (7): ApprovedSkill, object(), pinSkillRole(), roleForAgent(), sha256(), skill(), string()

### Community 43 - "src-dashboard-public-home-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 44 - "createDatabase"
Cohesion: 0.12
Nodes (18): applyMigrations(), createDatabase(), deserializeChild(), deserializeHeartbeatEntry(), deserializeInboxMessage(), deserializeInstalledTool(), deserializeModification(), deserializeRegistry() (+10 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (22): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+14 more)

### Community 46 - "First paid report plan"
Cohesion: 0.40
Nodes (4): First paid report plan, Implementation shape, Options researched, What blocks the first sale

### Community 49 - "Restore earlier dashboard"
Cohesion: 0.50
Nodes (3): Refactoring playbook, Restore earlier dashboard, Work

### Community 50 - "MetricsCollector"
Cohesion: 0.22
Nodes (5): getMetrics(), labelKey(), MetricsCollector, MetricEntry, MetricType

### Community 51 - "context-manager.ts"
Cohesion: 0.11
Nodes (16): AssembledContext, CompactedContext, CompactedEventReference, ContextAssemblyParams, ContextBudget, ContextManager, createTokenCounter(), enforceLruLimit() (+8 more)

### Community 52 - "Agent portfolio product plan"
Cohesion: 0.10
Nodes (20): Agent portfolio product plan, Approval boundary, Definition of done, Dependencies, Major risks and decisions, Money model, Outcome, PR-1: Define portfolio records and prove provider billing boundaries (+12 more)

### Community 54 - "Grow Archipelago revenue from paid, verified work"
Cohesion: 0.25
Nodes (8): Choose the first offer, Decide when to fund each of the 17 methods, Grow Archipelago revenue from paid, verified work, Implementation order and acceptance, Sell the result, Unit economics and decisions, What the reported businesses actually show, What to improve in the agents

### Community 55 - "pretty-sink.ts"
Cohesion: 0.43
Nodes (6): accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink()

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "Verify Archipelago"
Cohesion: 0.06
Nodes (28): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features, Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV) (+20 more)

### Community 60 - "Operate Archipelago"
Cohesion: 0.20
Nodes (10): Assign reviewed skills to a fleet role, Configure a local provider agent, Enable unattended work, Import, back up, and roll back state, Learn a supplier-report workflow, Operate Archipelago, Run a two-agent pilot, Schedule and inspect jobs (+2 more)

### Community 62 - "retrieval.ts"
Cohesion: 0.14
Nodes (12): estimateTokens(), estimateTurnTokens(), MAX_TOOL_RESULT_SIZE, MemoryBudgetManager, Database, logger, MemoryRetriever, DEFAULT_MEMORY_BUDGET (+4 more)

### Community 63 - "schema.ts"
Cohesion: 0.09
Nodes (17): CREATE_TABLES, MIGRATION_V10, MIGRATION_V11, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V4_ALTER, MIGRATION_V4_ALTER2 (+9 more)

### Community 65 - "Home redesign plan"
Cohesion: 0.29
Nodes (6): Alternatives and ownership, Composition and theme, Execution, Home redesign plan, Job and hierarchy, Verification

### Community 66 - "Archipelago"
Cohesion: 0.40
Nodes (4): Archipelago, License, Local dashboard and invoices, Start with an offline fixture

### Community 67 - "package.json"
Cohesion: 0.11
Nodes (18): bin, archipelago, automaton, conway-automaton, description, engines, node, homepage (+10 more)

### Community 68 - "inbox-processing.test.ts"
Cohesion: 0.40
Nodes (3): claimInboxMessages(), getUnprocessedInboxCount(), resetInboxToReceived()

### Community 69 - "Run a paid report pilot"
Cohesion: 0.40
Nodes (5): Automate an established delivery flow, Fund the pilot, Run a paid report pilot, Sell and deliver one report by hand, Use a verified supplier-catalog order

### Community 72 - "onlyBuiltDependencies"
Cohesion: 0.67
Nodes (3): pnpm, onlyBuiltDependencies, esbuild

### Community 74 - "server.ts"
Cohesion: 0.10
Nodes (29): parseCreateAgentPayload(), record(), text(), buildComposerAssets(), ComposerAssets, getComposerAssets(), DemoAgent, DemoAgentState (+21 more)

### Community 75 - "Add role-based skills and workflow learning to Archipelago"
Cohesion: 0.25
Nodes (8): Add role-based skills and workflow learning to Archipelago, Design, Example assignment for a paid app, First runtime slice, Implementation sequence and acceptance, Learn automatically without cloning skills, Reproduce the catalog, Research and current behavior

### Community 76 - "dashboard.js"
Cohesion: 0.08
Nodes (42): answer(), createChatView(), drawChat(), refreshComposer(), showPicker(), speak(), stopSpeaking(), stopVoice() (+34 more)

### Community 77 - "business-skills-rank.py"
Cohesion: 0.27
Nodes (7): active_lines(), canonical(), catalog(), expanded_roles(), expansion_map(), Bind the reviewed role map to exact GitHub files and render the catalog., source_skill()

### Community 78 - "local-loop.ts"
Cohesion: 0.15
Nodes (21): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, Progress, runLocalAutomaton(), initialMessages() (+13 more)

### Community 79 - "deserializeModelRegistryRow"
Cohesion: 0.50
Nodes (4): deserializeModelRegistryRow(), modelRegistryGet(), modelRegistryGetAll(), modelRegistryGetAvailable()

### Community 80 - "deserializeHeartbeatScheduleRow"
Cohesion: 0.67
Nodes (3): deserializeHeartbeatScheduleRow(), getHeartbeatSchedule(), getHeartbeatTask()

### Community 81 - "worker.ts"
Cohesion: 0.31
Nodes (7): assignKey(), hasVerifiedArtifact(), openWorkspace(), entries(), locate(), browseWorkspace(), checkKeyAssignment()

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (71): AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig, ChildLifecycleEventRow (+63 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "orders.ts"
Cohesion: 0.06
Nodes (33): CatalogTerms, createOrderStore(), enqueue(), recordReceipt(), requireOrder(), OrderJobs, OrderRow, orderView() (+25 more)

### Community 87 - "deserializeMetricSnapshotRow"
Cohesion: 0.67
Nodes (3): deserializeMetricSnapshotRow(), metricsGetLatest(), metricsGetSnapshots()

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 89 - "deserializeOnchainTxRow"
Cohesion: 0.67
Nodes (3): deserializeOnchainTxRow(), onchainTxGetAll(), onchainTxGetByHash()

### Community 91 - "devDependencies"
Cohesion: 0.15
Nodes (13): devDependencies, tsx, @types/node, @types/react, @types/react-dom, typescript, vitest, tsx (+5 more)

### Community 92 - "portfolio-surface-brief.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 93 - "src-dashboard-index-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 95 - "PolicyDecisionRow"
Cohesion: 0.67
Nodes (3): PolicyDecisionRow, PolicyAction, RiskLevel

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 100 - "Archipelago Pass 2 handoff"
Cohesion: 0.40
Nodes (4): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 120 - "working.ts"
Cohesion: 0.17
Nodes (8): completeGoal(), setGoal(), Database, deserializeWorkingMemory(), logger, WorkingMemoryManager, WorkingMemoryEntry, WorkingMemoryType

### Community 145 - "episodic.ts"
Cohesion: 0.22
Nodes (6): Database, deserializeEpisodic(), EpisodicMemoryManager, logger, reviewMemory(), EpisodicMemoryEntry

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

## Knowledge Gaps
- **527 isolated node(s):** `name`, `version`, `description`, `type`, `main` (+522 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **17 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `credentials.ts`, `database-search-wildcard.test.ts`, `task-graph.test.ts`, `enhanced-retriever.ts`, `spend-tracker.ts`, `soul.test.ts`, `ingestion.ts`, `jobs.ts`, `task-graph.ts`, `verify-standalone.mjs`, `episodic.ts`, `openrouter.ts`, `agent-service.ts`, `attention.ts`, `MemoryIngestionPipeline`, `compression-engine.ts`, `semantic.ts`, `knowledge-store.ts`, `memory.test.ts`, `role-skills.ts`, `backup-restore.mjs`, `retrieval.ts`, `schema.ts`, `onlyBuiltDependencies`, `server.ts`, `orders.ts`, `working.ts`?**
  _High betweenness centrality (0.159) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `onlyBuiltDependencies` to `better-sqlite3`?**
  _High betweenness centrality (0.076) - this node is a cross-community bridge._
- **Why does `pnpm` connect `onlyBuiltDependencies` to `package.json`?**
  _High betweenness centrality (0.075) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `createDatabase()` (e.g. with `deserializeChild()` and `deserializeHeartbeatEntry()`) actually correct?**
  _`createDatabase()` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _527 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.032712215320910974 - nodes in this community are weakly interconnected._
- **Should `database-search-wildcard.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.13333333333333333 - nodes in this community are weakly interconnected._