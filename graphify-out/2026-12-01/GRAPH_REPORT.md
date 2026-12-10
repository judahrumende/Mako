# Graph Report - Automaton clone  (2026-12-01)

## Corpus Check
- 117 files · ~722,564 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 1403 nodes · 2759 edges · 83 communities (77 shown, 6 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 111 edges (avg confidence: 0.82)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- EnhancedRetriever
- database-search-wildcard.test.ts
- spend-tracker.ts
- observability.test.ts
- enhanced-retriever.ts
- deserializeHeartbeatScheduleRow
- MetricsCollector
- soul/tools.ts
- verify-standalone.mjs
- enhanced-retriever.test.ts
- injection-defense.ts
- status.ts
- memory.test.ts
- task-graph.ts
- AutomatonDatabase
- StructuredLogger
- better-sqlite3
- openrouter.ts
- memory-retrieval.test.ts
- inbox-processing.test.ts
- backup-restore.mjs
- MemoryIngestionPipeline
- deserializeAgentCacheRow
- Implementation and gates
- deserializeWakeEventRow
- deserializeMetricSnapshotRow
- dependencies
- compression-engine.ts
- SemanticMemoryManager
- deserializeOnchainTxRow
- ARCHITECTURE.md
- cli/package.json
- deserializeRelationshipRow
- Design system: Archipelago
- agent-context-aggregator.ts
- deserializeSessionSummaryRow
- memory/tools.ts
- models.ts
- knowledge-store.ts
- schema.ts
- deserializeModelRegistryRow
- createDatabase
- compilerOptions
- revenue.ts
- context-manager.ts
- Agent portfolio product plan
- Operate Archipelago
- context.ts
- package.json
- memory/types.ts
- demo-data.ts
- dashboard.js
- src/types.ts
- AgentTracker
- Archipelago product
- PolicyDecisionRow
- scripts
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- cli/tsconfig.json
- exports
- backup-restore.sh script
- pretty-sink.ts
- Fix: "Automaton makes no money" + money-losing topup loop
- keywords
- Constitution
- working.ts
- files
- archipelago.sh
- EpisodicMemoryManager
- RelationshipMemoryManager
- Archipelago Pass 1 handoff

## God Nodes (most connected - your core abstractions)
1. `AutomatonDatabase` - 48 edges
2. `better-sqlite3` - 44 edges
3. `MemoryIngestionPipeline` - 36 edges
4. `createDatabase()` - 28 edges
5. `CompressionEngine` - 27 edges
6. `JobStore` - 23 edges
7. `KnowledgeStore` - 21 edges
8. `main()` - 19 edges
9. `ToolCallResult` - 19 edges
10. `sanitizeInput()` - 18 edges

## Surprising Connections (you probably didn't know these)
- `startServer()` --calls--> `createDashboardServer()`  [EXTRACTED]
  src/__tests__/dashboard-server.test.ts → src/dashboard/server.ts
- `estimateTokens()` --calls--> `createTokenCounter()`  [EXTRACTED]
  src/agent/context.ts → src/memory/context-manager.ts
- `RunOptions` --references--> `AutomatonDatabase`  [EXTRACTED]
  src/agent/local-loop.ts → src/types.ts
- `work()` --calls--> `runLocalAutomaton()`  [EXTRACTED]
  src/agent/worker.ts → src/agent/local-loop.ts
- `work()` --calls--> `createDatabase()`  [EXTRACTED]
  src/agent/worker.ts → src/state/database.ts

## Import Cycles
- None detected.

## Communities (83 total, 6 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.03
Nodes (14): DatabaseType, deserializeHeartbeatHistoryRow(), deserializeInferenceCostRow(), deserializeLifecycleEventRow(), deserializeWorkingMemoryRow(), getHeartbeatHistory(), GoalStatus, InboxMessageRow (+6 more)

### Community 1 - "EnhancedRetriever"
Cohesion: 0.20
Nodes (10): categoryMatchScore(), clamp01(), EnhancedRetriever, frequencyScore(), isRecord(), recencyScore(), toOptionalString(), toStringArray() (+2 more)

### Community 2 - "database-search-wildcard.test.ts"
Cohesion: 0.13
Nodes (13): deserializeEpisodicRow(), deserializeProceduralRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralGet(), proceduralSearch() (+5 more)

### Community 3 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 4 - "observability.test.ts"
Cohesion: 0.16
Nodes (11): AlertEngine, createDefaultAlertRules(), getGlobalLogLevel(), setGlobalLogLevel(), metricsInsertSnapshot(), metricsPruneOld(), AlertEvent, AlertRule (+3 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.16
Nodes (24): ABBREVIATION_EXPANSIONS, categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, Database, dedupeCategories(), dedupeStrings(), enhanceQuery() (+16 more)

### Community 6 - "deserializeHeartbeatScheduleRow"
Cohesion: 0.67
Nodes (3): deserializeHeartbeatScheduleRow(), getHeartbeatSchedule(), getHeartbeatTask()

### Community 7 - "MetricsCollector"
Cohesion: 0.22
Nodes (5): getMetrics(), labelKey(), MetricsCollector, MetricEntry, MetricType

### Community 8 - "soul/tools.ts"
Cohesion: 0.10
Nodes (40): computeGenesisAlignment(), createDefaultSoul(), createHash(), loadCurrentSoul(), logger, parseLegacy(), parseList(), parseSections() (+32 more)

### Community 9 - "verify-standalone.mjs"
Cohesion: 0.23
Nodes (11): answered, cli(), entry, env, exec, guard, home, jobs() (+3 more)

### Community 10 - "enhanced-retriever.test.ts"
Cohesion: 0.18
Nodes (5): EnhancedQuery, ExtractedFact, KnowledgeCategory, MIGRATION_V10, MIGRATION_V5

### Community 11 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "memory.test.ts"
Cohesion: 0.22
Nodes (6): Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType(), classifyTurn()

### Community 14 - "task-graph.ts"
Cohesion: 0.06
Nodes (66): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, runLocalAutomaton(), text(), openWorkspace() (+58 more)

### Community 17 - "better-sqlite3"
Cohesion: 0.20
Nodes (12): better-sqlite3, Database, logger, Database, logger, Database, logger, Database (+4 more)

### Community 18 - "openrouter.ts"
Cohesion: 0.08
Nodes (44): Continuation, providerOptions(), assignKey(), work(), assertWorkerLease(), heldWorkerLock, withFleetLock(), withWorkerLock() (+36 more)

### Community 19 - "memory-retrieval.test.ts"
Cohesion: 0.25
Nodes (6): calculateMemoryBudget(), clampNumber(), ScoredMemoryRetrievalResult, NOW, OLD, RECENT

### Community 20 - "inbox-processing.test.ts"
Cohesion: 0.40
Nodes (3): claimInboxMessages(), getUnprocessedInboxCount(), resetInboxToReceived()

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.16
Nodes (3): MemoryIngestionPipeline, AgentTurn, ToolCallResult

### Community 23 - "deserializeAgentCacheRow"
Cohesion: 0.67
Nodes (3): agentCacheGet(), agentCacheGetValid(), deserializeAgentCacheRow()

### Community 24 - "Implementation and gates"
Cohesion: 0.09
Nodes (20): Hosting comparison, Implementation and gates, Inference cost and limits, PR 1 · Establish the baseline, PR 2 · Route inference and reconcile spend, PR 3 · Run without Conway and remove its integrations, PR 4 · Stop paying for idle loops and choose the cheapest passing model, PR 5 · Deploy and prove the restore (+12 more)

### Community 25 - "deserializeWakeEventRow"
Cohesion: 0.67
Nodes (3): consumeNextWakeEvent(), deserializeWakeEventRow(), getUnconsumedWakeEvents()

### Community 26 - "deserializeMetricSnapshotRow"
Cohesion: 0.67
Nodes (3): deserializeMetricSnapshotRow(), metricsGetLatest(), metricsGetSnapshots()

### Community 27 - "dependencies"
Cohesion: 0.09
Nodes (23): @base-ui/react, chalk, esbuild, js-tiktoken, dependencies, @base-ui/react, better-sqlite3, chalk (+15 more)

### Community 28 - "compression-engine.ts"
Cohesion: 0.06
Nodes (38): RunOptions, OpenRouterClient, buildHeuristicSummary(), CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionEngine, CompressionMetrics (+30 more)

### Community 29 - "SemanticMemoryManager"
Cohesion: 0.28
Nodes (6): deserializeSemantic(), SemanticMemoryManager, recallFacts(), rememberFact(), SemanticCategory, SemanticMemoryEntry

### Community 30 - "deserializeOnchainTxRow"
Cohesion: 0.67
Nodes (3): deserializeOnchainTxRow(), onchainTxGetAll(), onchainTxGetByHash()

### Community 32 - "cli/package.json"
Cohesion: 0.07
Nodes (27): @archipelago/runtime, bin, archipelago-cli, dependencies, @archipelago/runtime, description, devDependencies, tsx (+19 more)

### Community 33 - "deserializeRelationshipRow"
Cohesion: 0.67
Nodes (3): deserializeRelationshipRow(), relationshipGet(), relationshipGetTrusted()

### Community 34 - "Design system: Archipelago"
Cohesion: 0.18
Nodes (10): Brand assets, Colors, Components, Design system: Archipelago, Do's and Don'ts, Elevation & Depth, Layout, Overview (+2 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "deserializeSessionSummaryRow"
Cohesion: 0.67
Nodes (3): deserializeSessionSummaryRow(), sessionSummaryGet(), sessionSummaryGetRecent()

### Community 37 - "memory/tools.ts"
Cohesion: 0.19
Nodes (8): deserializeProcedural(), ProceduralMemoryManager, Database, forget(), recallProcedure(), saveProcedure(), ProceduralMemoryEntry, ProceduralStep

### Community 38 - "models.ts"
Cohesion: 0.08
Nodes (31): headings, ModelPicker(), updateConfiguration(), ModelPickerProps, ModelPreviewPanel(), providerIcons, Benchmark, benchmarkDate (+23 more)

### Community 39 - "knowledge-store.ts"
Cohesion: 0.13
Nodes (15): Database, isKnowledgeCategory(), KNOWLEDGE_CATEGORIES, KnowledgeStats, KnowledgeStore, toKnowledgeEntry(), toKnowledgeUpdate(), deleteKnowledge() (+7 more)

### Community 40 - "schema.ts"
Cohesion: 0.12
Nodes (16): CREATE_TABLES, MIGRATION_V11, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V4_ALTER, MIGRATION_V4_ALTER2, MIGRATION_V4_ALTER_INBOX_MAX_RETRIES (+8 more)

### Community 41 - "deserializeModelRegistryRow"
Cohesion: 0.50
Nodes (4): deserializeModelRegistryRow(), modelRegistryGet(), modelRegistryGetAll(), modelRegistryGetAvailable()

### Community 44 - "createDatabase"
Cohesion: 0.12
Nodes (16): applyMigrations(), checkpointWAL(), createDatabase(), deserializeChild(), deserializeHeartbeatEntry(), deserializeInboxMessage(), deserializeInstalledTool(), deserializeModification() (+8 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (22): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+14 more)

### Community 50 - "revenue.ts"
Cohesion: 0.12
Nodes (13): legacyDirectory(), BaseRevenueReader, runRevenueCommand(), createBaseRevenueReader(), createRevenueLedger(), Invoice, InvoiceTerms, PaymentReceipt (+5 more)

### Community 51 - "context-manager.ts"
Cohesion: 0.10
Nodes (17): AssembledContext, CompactedContext, CompactedEventReference, ContextAssemblyParams, ContextBudget, ContextManager, createTokenCounter(), enforceLruLimit() (+9 more)

### Community 52 - "Agent portfolio product plan"
Cohesion: 0.10
Nodes (20): Agent portfolio product plan, Approval boundary, Definition of done, Dependencies, Major risks and decisions, Money model, Outcome, PR-1: Define portfolio records and prove provider billing boundaries (+12 more)

### Community 60 - "Operate Archipelago"
Cohesion: 0.17
Nodes (10): Import, back up, and roll back state, Operate Archipelago, Run a two-agent pilot, Schedule and inspect jobs, Start the supervisor with launchd, Verify invoices independently, Archipelago, Dashboard and invoices (+2 more)

### Community 62 - "context.ts"
Cohesion: 0.13
Nodes (9): estimateTokens(), estimateTurnTokens(), MAX_TOOL_RESULT_SIZE, summarizeTurns(), MemoryBudgetManager, MemoryRetriever, InferenceClient, MemoryBudget (+1 more)

### Community 67 - "package.json"
Cohesion: 0.12
Nodes (15): bin, archipelago, description, engines, node, license, main, name (+7 more)

### Community 69 - "memory/types.ts"
Cohesion: 0.18
Nodes (10): COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS, TurnClassificationRule (+2 more)

### Community 74 - "demo-data.ts"
Cohesion: 0.12
Nodes (22): buildComposerAssets(), ComposerAssets, getComposerAssets(), DemoAgent, DemoAgentState, demoDate, DemoLedgerEntry, DemoPortfolio (+14 more)

### Community 76 - "dashboard.js"
Cohesion: 0.08
Nodes (49): answer(), createChatView(), drawChat(), refreshComposer(), showPicker(), speak(), stopSpeaking(), stopVoice() (+41 more)

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (77): AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig, ChildLifecycleEventRow (+69 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "PolicyDecisionRow"
Cohesion: 0.67
Nodes (3): PolicyDecisionRow, PolicyAction, RiskLevel

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 91 - "devDependencies"
Cohesion: 0.15
Nodes (13): devDependencies, tsx, @types/node, @types/react, @types/react-dom, typescript, vitest, tsx (+5 more)

### Community 92 - "portfolio-surface-brief.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 93 - "src-dashboard-index-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 103 - "pretty-sink.ts"
Cohesion: 0.31
Nodes (7): accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink(), LogEntry

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 108 - "keywords"
Cohesion: 0.50
Nodes (4): keywords, autonomous-agent, local-scheduler, openrouter

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 120 - "working.ts"
Cohesion: 0.15
Nodes (9): completeGoal(), reviewMemory(), setGoal(), Database, deserializeWorkingMemory(), logger, WorkingMemoryManager, WorkingMemoryEntry (+1 more)

### Community 125 - "files"
Cohesion: 0.33
Nodes (6): files, dist, constitution.md, scripts/launchd, src/dashboard/composer, src/dashboard/public

### Community 145 - "EpisodicMemoryManager"
Cohesion: 0.31
Nodes (3): deserializeEpisodic(), EpisodicMemoryManager, EpisodicMemoryEntry

### Community 150 - "RelationshipMemoryManager"
Cohesion: 0.22
Nodes (4): deserializeRelationship(), RelationshipMemoryManager, noteAboutAgent(), RelationshipMemoryEntry

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

## Knowledge Gaps
- **370 isolated node(s):** `name`, `version`, `description`, `type`, `main` (+365 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **6 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `database-search-wildcard.test.ts`, `spend-tracker.ts`, `enhanced-retriever.ts`, `soul/tools.ts`, `enhanced-retriever.test.ts`, `memory.test.ts`, `task-graph.ts`, `openrouter.ts`, `memory-retrieval.test.ts`, `backup-restore.mjs`, `compression-engine.ts`, `memory/tools.ts`, `knowledge-store.ts`, `schema.ts`, `createDatabase`, `revenue.ts`, `package.json`, `working.ts`?**
  _High betweenness centrality (0.173) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `package.json` to `better-sqlite3`?**
  _High betweenness centrality (0.114) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `createDatabase()` (e.g. with `deserializeChild()` and `deserializeHeartbeatEntry()`) actually correct?**
  _`createDatabase()` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _370 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.034972677595628415 - nodes in this community are weakly interconnected._
- **Should `database-search-wildcard.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.13333333333333333 - nodes in this community are weakly interconnected._
- **Should `spend-tracker.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.12315270935960591 - nodes in this community are weakly interconnected._