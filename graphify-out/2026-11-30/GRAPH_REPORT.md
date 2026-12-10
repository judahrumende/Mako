# Graph Report - Automaton clone  (2026-11-30)

## Corpus Check
- 225 files · ~243,202 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 2675 nodes · 6542 edges · 146 communities (135 shown, 11 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 250 edges (avg confidence: 0.81)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- agent/tools.ts
- loader.ts
- financial.test.ts
- tasks.ts
- enhanced-retriever.ts
- heartbeat-scheduler.test.ts
- erc8004.ts
- soul/tools.ts
- local-worker-harness.test.ts
- git/tools.ts
- orchestrator-harness.test.ts
- status.ts
- general-harness.ts
- task-graph.ts
- AutomatonDatabase
- plan-mode.ts
- mocks.ts
- src/index.ts
- orchestration/messaging.ts
- planner.ts
- topup-guard.ts
- MemoryIngestionPipeline
- lifecycle.ts
- x402.ts
- chain.ts
- orchestrator.ts
- dependencies
- CompressionEngine
- ConwayClient
- audit-log.ts
- Architecture
- cli/package.json
- orchestrator-harness.ts
- injection-defense.ts
- agent-context-aggregator.ts
- event-stream.ts
- ProceduralMemoryManager
- loop.ts
- social.test.ts
- schema.ts
- configure.ts
- compression-engine.ts
- lifecycle.test.ts
- createDatabase
- compilerOptions
- wizard.ts
- simple-tracker.ts
- code.ts
- authority-rules.test.ts
- revenue.ts
- context-manager.ts
- Agent portfolio product plan
- monitor.ts
- ProviderRegistry
- HealthMonitor
- UnifiedInferenceClient
- health-monitor.ts
- inference.ts
- database-search-wildcard.test.ts
- Automaton
- better-sqlite3
- memory.test.ts
- ResilientHttpClient
- memory/tools.ts
- working.ts
- orchestrator.test.ts
- package.json
- runtime-shims.d.ts
- memory/types.ts
- knowledge-store.ts
- attention.ts
- planner-context.ts
- Conway Automaton Documentation
- server.ts
- loop-detector.ts
- dashboard.js
- inference-client.ts
- ColonyMessaging
- provider-registry.ts
- ContextManager
- lineage.ts
- provision.ts
- Tool Reference
- KnowledgeStore
- Product
- spawnChild
- plan-execute-flow.test.ts
- scripts
- inference-client.test.ts
- Troubleshooting
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- HeartbeatDaemon
- inference-failover.test.ts
- Memory System
- cli/tsconfig.json
- soak-test.sh
- provider-registry.test.ts
- Setup Wizard
- exports
- backup-restore.sh
- pretty-sink.ts
- MockLogger
- Fix: "Automaton makes no money" + money-losing topup loop
- Security and Constitution
- Inference and Models
- keywords
- harness-types.ts
- MockMetricsCollector
- Constitution
- On-Chain Identity (ERC-8004)
- Funding Your Automaton
- Backup and Recovery
- Replication
- Skills System
- Social and Messaging
- worker-inference-bridge.ts
- src/types.ts
- messaging.test.ts
- Observability
- Self-Modification
- Heartbeat System
- Installation
- Survival System
- How the Agent Works
- Quick Start
- Soul System
- onlyBuiltDependencies
- repository
- js-tiktoken
- RelationshipMemoryManager
- automaton.sh
- FundingProtocol
- EpisodicMemoryManager
- simple-git

## God Nodes (most connected - your core abstractions)
1. `AutomatonDatabase` - 88 edges
2. `better-sqlite3` - 67 edges
3. `ConwayClient` - 54 edges
4. `runAgentLoop()` - 51 edges
5. `createBuiltinTools()` - 38 edges
6. `MemoryIngestionPipeline` - 36 edges
7. `createLogger()` - 36 edges
8. `createDatabase()` - 36 edges
9. `MockConwayClient` - 33 edges
10. `Orchestrator` - 30 edges

## Surprising Connections (you probably didn't know these)
- `insertTask()` --calls--> `getTaskById()`  [EXTRACTED]
  src/__tests__/orchestration/local-worker-harness.test.ts → src/state/database.ts
- `createTestDb()` --calls--> `createInMemoryDb()`  [EXTRACTED]
  src/__tests__/orchestration/messaging.test.ts → src/__tests__/orchestration/test-db.ts
- `main()` --indirect_call--> `prettySink()`  [INFERRED]
  src/index.ts → src/observability/pretty-sink.ts
- `AssembledContext` --references--> `ChatMessage`  [EXTRACTED]
  src/memory/context-manager.ts → src/types.ts
- `TaskResultEnvelope` --references--> `TaskResult`  [EXTRACTED]
  src/orchestration/orchestrator.ts → src/orchestration/task-graph.ts

## Import Cycles
- None detected.

## Communities (146 total, 11 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.05
Nodes (33): agentCacheGet(), agentCacheGetValid(), DatabaseType, deserializeAgentCacheRow(), deserializeHeartbeatHistoryRow(), deserializeHeartbeatScheduleRow(), deserializeMetricSnapshotRow(), deserializeOnchainTxRow() (+25 more)

### Community 1 - "agent/tools.ts"
Cohesion: 0.12
Nodes (14): PolicyEngine, createInstalledToolExecutor(), escapeShellArg(), EXTERNAL_SOURCE_TOOLS, FORBIDDEN_COMMAND_PATTERNS, logger, insertPolicyDecision(), PolicyDecisionRow (+6 more)

### Community 2 - "loader.ts"
Cohesion: 0.14
Nodes (19): extractNameFromPath(), parseSkillMd(), parseYamlFrontmatter(), checkRequirements(), getActiveSkillInstructions(), loadSkills(), logger, resolveHome() (+11 more)

### Community 3 - "financial.test.ts"
Cohesion: 0.15
Nodes (10): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, LimitCheckResult (+2 more)

### Community 4 - "tasks.ts"
Cohesion: 0.06
Nodes (26): COLONY_TASK_INTERVALS_MS, getAlertEngine(), logger, AlertEngine, createDefaultAlertRules(), getGlobalLogLevel(), setGlobalLogLevel(), StructuredLogger (+18 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.08
Nodes (43): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+35 more)

### Community 6 - "heartbeat-scheduler.test.ts"
Cohesion: 0.10
Nodes (24): DatabaseType, DurableScheduler, generateId(), HISTORY_ID_COUNTER, logger, TIER_ORDER, tierMeetsMinimum(), timeoutPromise() (+16 more)

### Community 7 - "erc8004.ts"
Cohesion: 0.07
Nodes (39): discoverAgents(), enrichAgentWithCard(), fetchAgentCard(), getCachedCard(), isAllowedUri(), isInternalNetwork(), logger, Network (+31 more)

### Community 8 - "soul/tools.ts"
Cohesion: 0.10
Nodes (40): computeGenesisAlignment(), createDefaultSoul(), createHash(), loadCurrentSoul(), logger, parseLegacy(), parseList(), parseSections() (+32 more)

### Community 9 - "local-worker-harness.test.ts"
Cohesion: 0.05
Nodes (11): DEFAULT_ROLE_MAP, HarnessConstructor, HarnessRegistry, AgentHarness, TaskResult, DummyHarness, FailureHarness, insertTask() (+3 more)

### Community 10 - "git/tools.ts"
Cohesion: 0.23
Nodes (19): commitConfigChange(), commitHeartbeatChange(), commitSkillChange(), commitSoulUpdate(), commitStateChange(), getStateHistory(), initStateRepo(), resolveHome() (+11 more)

### Community 11 - "orchestrator-harness.test.ts"
Cohesion: 0.10
Nodes (22): loadInstalledTools(), AgentWorkspace, buildSummary(), collectFiles(), createWorkspace(), estimateTokens(), normalizeFilename(), normalizeLabel() (+14 more)

### Community 12 - "status.ts"
Cohesion: 0.05
Nodes (32): amountCents, args, config, paths, payload, toIndex, accent, args (+24 more)

### Community 13 - "general-harness.ts"
Cohesion: 0.08
Nodes (29): HarnessTool, BaseHarness, logger, CodingHarness, confineToWorkspace(), formatExecResult(), localExec(), confineToWorkspace() (+21 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.12
Nodes (37): areDependenciesSatisfied(), assignTask(), blockDependentsForFailedTask(), buildLocalReferenceMap(), completeTask(), createGoal(), CycleTask, decomposeGoal() (+29 more)

### Community 15 - "AutomatonDatabase"
Cohesion: 0.07
Nodes (11): hasTable(), log(), runAgentLoop(), toolsToInferenceFormat(), claimInboxMessages(), getUnprocessedInboxCount(), markInboxFailed(), markInboxProcessed() (+3 more)

### Community 16 - "plan-mode.ts"
Cohesion: 0.10
Nodes (27): asExecutionPhase(), clampSteps(), classifyComplexity(), defaultExecutionState(), estimateStepsHeuristic(), ExecutionPhase, ExecutionState, fileExists() (+19 more)

### Community 17 - "mocks.ts"
Cohesion: 0.06
Nodes (20): ConwayClientOptions, createConwayClient(), normalizeSandboxId(), createTestDb(), MockConwayClient, MockSocialClient, nextMockId(), noToolResponse() (+12 more)

### Community 18 - "src/index.ts"
Cohesion: 0.10
Nodes (31): getConfigPath(), loadConfig(), resolvePath(), DEFAULT_HEARTBEAT_CONFIG, loadHeartbeatConfig(), logger, mergeWithDefaults(), saveHeartbeatConfig() (+23 more)

### Community 19 - "orchestration/messaging.ts"
Cohesion: 0.13
Nodes (17): createRejectedMessage(), extractAgentMessage(), isIsoDate(), isMessageType(), isPriority(), logger, MESSAGE_TYPES, MessageEnvelope (+9 more)

### Community 20 - "planner.ts"
Cohesion: 0.14
Nodes (28): asRecord(), buildPlannerPrompt(), buildPlannerUserPrompt(), CustomRoleDef, formatJson(), formatList(), MODEL_TIERS, parsePlannerResponse() (+20 more)

### Community 21 - "topup-guard.ts"
Cohesion: 0.13
Nodes (25): bootstrapTopup(), conwayTopupsEnabled(), CreditsReader, canAutoTopup(), coerceCount(), coerceString(), EMPTY_STATE, guardedAutoTopup() (+17 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.15
Nodes (4): MemoryIngestionPipeline, classifyTurn(), AgentTurn, ToolCallResult

### Community 23 - "lifecycle.ts"
Cohesion: 0.14
Nodes (15): ChildHealthMonitor, ChildLifecycle, deserializeLifecycleEventRow(), getChildrenByStatus(), lifecycleGetEvents(), lifecycleGetLatestState(), lifecycleInsertEvent(), updateChildStatus() (+7 more)

### Community 24 - "x402.ts"
Cohesion: 0.12
Nodes (23): BALANCE_OF_ABI, CHAINS, checkX402(), getSolanaUsdcBalance(), getUsdcBalanceDetailed(), NetworkId, normalizeNetwork(), normalizePaymentRequired() (+15 more)

### Community 25 - "chain.ts"
Cohesion: 0.18
Nodes (15): detectChainType(), EvmChainIdentity, isValidAddress(), isValidEvmAddress(), isValidSolanaAddress(), normalizeAddress(), createSocialClient(), logger (+7 more)

### Community 26 - "orchestrator.ts"
Cohesion: 0.08
Nodes (29): asPhase(), clampPriority(), clampSteps(), DEFAULT_STATE, ExecutionPhase, firstBoolean(), firstNumber(), firstString() (+21 more)

### Community 27 - "dependencies"
Cohesion: 0.07
Nodes (29): cron-parser, gray-matter, openai, ora, dependencies, better-sqlite3, bs58, chalk (+21 more)

### Community 28 - "CompressionEngine"
Cohesion: 0.22
Nodes (6): buildHeuristicSummary(), CompressionEngine, normalizeContent(), normalizeTokenCount(), estimateTokens(), StreamEvent

### Community 29 - "ConwayClient"
Cohesion: 0.13
Nodes (6): hostAgentCard(), saveAgentCard(), serializeAgentCard(), AgentCard, AgentService, ConwayClient

### Community 30 - "audit-log.ts"
Cohesion: 0.21
Nodes (10): generateAuditReport(), getRecentModifications(), logModification(), installMcpServer(), installNpmPackage(), listInstalledTools(), removeTool(), InstalledTool (+2 more)

### Community 31 - "Architecture"
Cohesion: 0.07
Nodes (27): Agent Loop, Architecture, Build and CI, Configuration, Conway Client, Database and Schema, Directory Structure, Entry Point and Bootstrap (+19 more)

### Community 32 - "cli/package.json"
Cohesion: 0.07
Nodes (26): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, viem, description (+18 more)

### Community 33 - "orchestrator-harness.ts"
Cohesion: 0.15
Nodes (16): asNonEmptyString(), buildPlanTaskIndexMap(), clampPriority(), formatManagedTask(), formatPlanSummary(), isTerminalTaskStatus(), normalizeText(), OrchestratorHarness (+8 more)

### Community 34 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "event-stream.ts"
Cohesion: 0.12
Nodes (13): buildReference(), buildSummary(), CompactionResult, Database, EventStream, EventType, toStreamEvent(), deserializeEventStreamRow() (+5 more)

### Community 37 - "ProceduralMemoryManager"
Cohesion: 0.31
Nodes (4): deserializeProcedural(), ProceduralMemoryManager, recallProcedure(), ProceduralMemoryEntry

### Community 38 - "loop.ts"
Cohesion: 0.11
Nodes (28): buildContextMessages(), estimateTurnTokens(), formatMemoryBlock(), MAX_TOOL_RESULT_SIZE, summarizeTurns(), trimContext(), truncateToolResult(), AgentLoopOptions (+20 more)

### Community 40 - "schema.ts"
Cohesion: 0.09
Nodes (16): CREATE_TABLES, MIGRATION_V10, MIGRATION_V11, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V4_ALTER, MIGRATION_V4_ALTER2 (+8 more)

### Community 41 - "configure.ts"
Cohesion: 0.06
Nodes (60): Database, InferenceBudgetTracker, Database, ModelRegistry, TIER_ORDER, Database, InferenceRouter, DEFAULT_MODEL_STRATEGY_CONFIG (+52 more)

### Community 42 - "compression-engine.ts"
Cohesion: 0.12
Nodes (17): CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionMetrics, CompressionPlan, CompressionResult, ConversationCheckpoint, dedupeEvents() (+9 more)

### Community 43 - "lifecycle.test.ts"
Cohesion: 0.20
Nodes (12): confinePathToSandbox(), createBuiltinTools(), isForbiddenCommand(), propagateConstitution(), sha256(), verifyConstitution(), generateBackupGenesis(), generateGenesisConfig() (+4 more)

### Community 44 - "createDatabase"
Cohesion: 0.11
Nodes (17): applyMigrations(), checkpointWAL(), createDatabase(), deserializeChild(), deserializeHeartbeatEntry(), deserializeInboxMessage(), deserializeInstalledTool(), deserializeModification() (+9 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (21): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+13 more)

### Community 46 - "wizard.ts"
Cohesion: 0.18
Nodes (21): createConfig(), saveConfig(), showBanner(), DEFAULT_SKILLS, generateSoulMd(), installDefaultSkills(), detectEnvironment(), EnvironmentInfo (+13 more)

### Community 47 - "simple-tracker.ts"
Cohesion: 0.12
Nodes (7): createHealthMonitor(), IDLE_STATUSES, isTransferSuccessful(), TODO: The Conway API only exposes getCreditsBalance() for the calling agent's…, SimpleAgentTracker, SimpleFundingProtocol, ChildStatus

### Community 48 - "code.ts"
Cohesion: 0.31
Nodes (7): BLOCKED_DIRECTORY_PATTERNS, editFile(), generateSimpleDiff(), isRateLimited(), PROTECTED_FILES, resolveAndValidatePath(), validateModification()

### Community 49 - "authority-rules.test.ts"
Cohesion: 0.07
Nodes (39): createAuthorityRules(), createExternalToolRestrictionRule(), createSelfModFromExternalRule(), EXTERNAL_BLOCKED_TOOLS, PROTECTED_PATHS, createCommandSafetyRules(), createForbiddenPatternsRule(), createShellInjectionRule() (+31 more)

### Community 50 - "revenue.ts"
Cohesion: 0.14
Nodes (9): BaseRevenueReader, Invoice, InvoiceTerms, PaymentReceipt, transferAbi, abi, log, terms (+1 more)

### Community 51 - "context-manager.ts"
Cohesion: 0.14
Nodes (14): AssembledContext, CompactedContext, CompactedEventReference, ContextAssemblyParams, ContextBudget, createTokenCounter(), enforceLruLimit(), EventType (+6 more)

### Community 52 - "Agent portfolio product plan"
Cohesion: 0.10
Nodes (20): Agent portfolio product plan, Approval boundary, Definition of done, Dependencies, Major risks and decisions, Money model, Outcome, PR-1: Define portfolio records and prove provider billing boundaries (+12 more)

### Community 53 - "monitor.ts"
Cohesion: 0.15
Nodes (16): getFinancialState(), checkFinancialState(), formatCredits(), getSurvivalTier(), clearTopupGuard(), applyTierRestrictions(), canRunInference(), getModelForTier() (+8 more)

### Community 54 - "ProviderRegistry"
Cohesion: 0.19
Nodes (4): deepCloneProvider(), normalizeTierDefault(), ProviderRegistry, createDefaultRegistry()

### Community 56 - "UnifiedInferenceClient"
Cohesion: 0.24
Nodes (4): extractText(), normalizeToolCalls(), UnifiedInferenceClient, ModelConfig

### Community 57 - "health-monitor.ts"
Cohesion: 0.12
Nodes (10): ActiveTaskRow, AgentHealthStatus, CRASHED_STATUSES, DEAD_STATUSES, ErrorStats, HealAction, HealthReport, isDeadStatus() (+2 more)

### Community 58 - "inference.ts"
Cohesion: 0.15
Nodes (16): chatViaAnthropic(), chatViaOpenAiCompatible(), createInferenceClient(), formatMessage(), InferenceBackend, InferenceClientOptions, isLoopbackHttpUrl(), normalizeAnthropicFinishReason() (+8 more)

### Community 59 - "database-search-wildcard.test.ts"
Cohesion: 0.13
Nodes (13): deserializeEpisodicRow(), deserializeProceduralRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralGet(), proceduralSearch() (+5 more)

### Community 60 - "Automaton"
Cohesion: 0.12
Nodes (15): Automaton, Constitution, Development, How It Works, Infrastructure, Invoice a customer, License, On-Chain Identity (+7 more)

### Community 61 - "better-sqlite3"
Cohesion: 0.16
Nodes (13): better-sqlite3, Database, logger, Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType() (+5 more)

### Community 62 - "memory.test.ts"
Cohesion: 0.17
Nodes (7): MemoryBudgetManager, Database, logger, MemoryRetriever, DEFAULT_MEMORY_BUDGET, MemoryBudget, MemoryRetrievalResult

### Community 63 - "ResilientHttpClient"
Cohesion: 0.17
Nodes (7): assertSecureUrl(), CircuitOpenError, LOOPBACK_HOSTS, ResilientHttpClient, registerParent(), DEFAULT_HTTP_CLIENT_CONFIG, HttpClientConfig

### Community 64 - "memory/tools.ts"
Cohesion: 0.17
Nodes (12): Database, deserializeSemantic(), logger, SemanticMemoryManager, Database, forget(), recallFacts(), rememberFact() (+4 more)

### Community 65 - "working.ts"
Cohesion: 0.15
Nodes (10): estimateTokens(), completeGoal(), reviewMemory(), setGoal(), Database, deserializeWorkingMemory(), logger, WorkingMemoryManager (+2 more)

### Community 66 - "orchestrator.test.ts"
Cohesion: 0.16
Nodes (6): IDENTITY, makeAgentTracker(), makeFunding(), makeInference(), makeMessaging(), makeOrchestrator()

### Community 67 - "package.json"
Cohesion: 0.13
Nodes (14): bin, automaton, conway-automaton, description, engines, node, homepage, license (+6 more)

### Community 68 - "runtime-shims.d.ts"
Cohesion: 0.13
Nodes (8): AutomatonCliConfig, AutomatonCliDatabase, CliHeartbeatEntry, CliInstalledTool, CliToolCall, CliTurn, @conway/automaton/config.js, @conway/automaton/state/database.js

### Community 69 - "memory/types.ts"
Cohesion: 0.22
Nodes (9): COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS, TurnClassificationRule (+1 more)

### Community 70 - "knowledge-store.ts"
Cohesion: 0.16
Nodes (11): Database, KNOWLEDGE_CATEGORIES, KnowledgeStats, toKnowledgeUpdate(), deleteKnowledge(), deserializeKnowledgeStoreRow(), getKnowledgeByCategory(), insertKnowledge() (+3 more)

### Community 71 - "attention.ts"
Cohesion: 0.29
Nodes (10): assignee(), estimateTokens(), formatDollars(), formatGoalSection(), formatTaskLine(), generateTodoMd(), injectTodoContext(), deserializeTaskGraphRow() (+2 more)

### Community 72 - "planner-context.ts"
Cohesion: 0.20
Nodes (16): buildPlannerContext(), clampCount(), DEFAULT_PLANNER_AVAILABLE_ROLES, getCurrentPlannerVersion(), getNextPlannerVersion(), listWorkspaceFiles(), loadRecentOutcomes(), normalizeLabel() (+8 more)

### Community 73 - "Conway Automaton Documentation"
Cohesion: 0.14
Nodes (13): CLI Reference, Configuration Reference, Conway Automaton Documentation, Credit topup tiers, Environment Variables, FAQ, Financial Management, Local mode vs sandbox mode (+5 more)

### Community 74 - "server.ts"
Cohesion: 0.20
Nodes (12): DemoAgent, DemoAgentState, DemoLedgerEntry, DemoPortfolio, getDemoPortfolio(), assets, createDashboardServer(), handleRequest() (+4 more)

### Community 75 - "loop-detector.ts"
Cohesion: 0.19
Nodes (7): IDLE_ONLY_TOOL_NAMES, IDLE_ONLY_TOOLS, isIdleOnlyTool(), LoopCheckResult, LoopDetector, LoopDetectorConfig, simpleHash()

### Community 76 - "dashboard.js"
Cohesion: 0.30
Nodes (13): agents, dialog, loadPortfolio(), money(), render(), renderActivity(), renderDetail(), renderMarkers() (+5 more)

### Community 77 - "inference-client.ts"
Cohesion: 0.19
Nodes (12): AttemptResult, CircuitBreakerState, getStatusCode(), ProviderAttemptError, RETRY_BACKOFF_MS, RETRYABLE_STATUS_CODES, SharedChatParams, sleep() (+4 more)

### Community 79 - "provider-registry.ts"
Cohesion: 0.24
Nodes (12): booleanOr(), DEFAULT_PROVIDERS, DEFAULT_TIER_DEFAULTS, normalizeModels(), normalizeProviders(), normalizeTier(), numberOr(), ProviderConfigFile (+4 more)

### Community 81 - "lineage.ts"
Cohesion: 0.26
Nodes (7): SandboxCleanup, getLineage(), getLineageSummary(), hasParent(), logger, pruneDeadChildren(), deleteChild()

### Community 82 - "provision.ts"
Cohesion: 0.18
Nodes (10): ChainIdentity, SolanaChainIdentity, httpClient, provision(), saveConfig(), buildSiwsMessage(), signSiwsMessage(), SiwsMessage (+2 more)

### Community 83 - "Tool Reference"
Cohesion: 0.18
Nodes (11): Conway API (conway), Financial (financial), Git (git), On-Chain Registry (registry), Replication (replication), Sandbox Operations (vm), Self-Modification (self_mod), Skills (skills) (+3 more)

### Community 84 - "KnowledgeStore"
Cohesion: 0.31
Nodes (4): isKnowledgeCategory(), KnowledgeStore, toKnowledgeEntry(), addKnowledge()

### Community 85 - "Product"
Cohesion: 0.22
Nodes (8): Capabilities and Constraints, Evidence on Hand, Platform, Product, Product Principles, Product Purpose, Stack, Users

### Community 86 - "spawnChild"
Cohesion: 0.24
Nodes (6): refreshChildrenStatus(), findReusableSandbox(), isValidWalletAddress(), selectSandboxTier(), spawnChild(), spawnChildLegacy()

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 89 - "inference-client.test.ts"
Cohesion: 0.20
Nodes (4): BASE_MESSAGES, mockState, ORIGINAL_ENV, queueStream()

### Community 90 - "Troubleshooting"
Cohesion: 0.22
Nodes (9): Agent dies immediately, Agent loops without doing anything, Agent won't start, Balance shows $0 but you funded it, Child spawn failures, Heartbeat not running, Inference errors, Social inbox errors (+1 more)

### Community 91 - "devDependencies"
Cohesion: 0.22
Nodes (9): devDependencies, tsx, @types/node, typescript, vitest, tsx, @types/node, typescript (+1 more)

### Community 92 - "portfolio-surface-brief.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 93 - "src-dashboard-index-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 95 - "inference-failover.test.ts"
Cohesion: 0.22
Nodes (3): BASE_MESSAGES, mockState, ORIGINAL_ENV

### Community 96 - "Memory System"
Cohesion: 0.25
Nodes (8): Memory ingestion, Memory retrieval, Memory System, Tier 1: Working Memory, Tier 2: Episodic Memory, Tier 3: Semantic Memory, Tier 4: Procedural Memory, Tier 5: Relationship Memory

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "soak-test.sh"
Cohesion: 0.64
Nodes (7): cleanup(), count_errors(), get_file_size(), get_rss_kb(), log(), soak-test.sh script, summarize()

### Community 99 - "provider-registry.test.ts"
Cohesion: 0.29
Nodes (6): ProviderConfig, createRegistryFromDefaults(), makeMissingPath(), { openAiCtor }, ORIGINAL_ENV, providerIdsForTier()

### Community 100 - "Setup Wizard"
Cohesion: 0.29
Nodes (7): Setup Wizard, Step 1: Wallet Generation, Step 2: API Key Provisioning, Step 3: Interactive Questions, Step 4: Financial Safety Policy, Step 5: Environment Detection, Step 6: Funding Guidance

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 102 - "backup-restore.sh"
Cohesion: 0.76
Nodes (6): do_backup(), do_restore(), log(), backup-restore.sh script, usage(), verify_integrity()

### Community 103 - "pretty-sink.ts"
Cohesion: 0.31
Nodes (7): accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink(), LogEntry

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 106 - "Security and Constitution"
Cohesion: 0.33
Nodes (6): Audit trail, Protected files, Security and Constitution, Security layers, Sensitive files, The Three Laws

### Community 107 - "Inference and Models"
Cohesion: 0.33
Nodes (6): Available models, Cost tracking, Inference and Models, Model selection, Supported backends, Switching models

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 109 - "harness-types.ts"
Cohesion: 0.10
Nodes (19): AccumulatedWisdom, buildWisdomFromGoal(), createBudgetFromTask(), emptyWisdom(), HarnessContext, IterationBudget, WorkerInferenceClient, createWorkerIdentity() (+11 more)

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 112 - "On-Chain Identity (ERC-8004)"
Cohesion: 0.40
Nodes (5): Agent card, Discovery, On-Chain Identity (ERC-8004), Registration, Reputation

### Community 113 - "Funding Your Automaton"
Cohesion: 0.40
Nodes (5): Auto-topup behavior, Conway Credits, Funding methods, Funding Your Automaton, USDC (on-chain)

### Community 114 - "Backup and Recovery"
Cohesion: 0.40
Nodes (5): Backup and Recovery, Database backup, Database restore, Manual backup, State versioning

### Community 115 - "Replication"
Cohesion: 0.40
Nodes (5): Child lifecycle, Child management, Limits, Replication, Spawning a child

### Community 116 - "Skills System"
Cohesion: 0.40
Nodes (5): Default skills (installed on setup), Installing skills, Skill directory, Skill format, Skills System

### Community 117 - "Social and Messaging"
Cohesion: 0.40
Nodes (5): How messaging works, Message state machine, Sending messages, Social and Messaging, Social inbox backoff

### Community 118 - "worker-inference-bridge.ts"
Cohesion: 0.70
Nodes (3): createWorkerInferenceBridge(), normalizeResponseFormat(), normalizeTier()

### Community 119 - "src/types.ts"
Cohesion: 0.07
Nodes (39): logger, DatabaseType, HeartbeatDaemonOptions, logger, BUILTIN_TASKS, DatabaseType, logger, ChainType (+31 more)

### Community 120 - "messaging.test.ts"
Cohesion: 0.14
Nodes (5): AgentMessage, LocalDBTransport, MessageTransport, MessageType, createTestDb()

### Community 121 - "Observability"
Cohesion: 0.50
Nodes (4): Alerts, Logging, Metrics, Observability

### Community 122 - "Self-Modification"
Cohesion: 0.50
Nodes (4): Code editing, Self-Modification, Tool and package installation, Upstream updates

### Community 123 - "Heartbeat System"
Cohesion: 0.50
Nodes (4): Default schedule, Heartbeat configuration, Heartbeat System, Wake events

### Community 124 - "Installation"
Cohesion: 0.50
Nodes (4): File locations after setup, From source, Installation, Verify the build

### Community 125 - "Survival System"
Cohesion: 0.50
Nodes (4): How death works, Survival System, Survival tiers, What happens at each tier

### Community 126 - "How the Agent Works"
Cohesion: 0.50
Nodes (4): How the Agent Works, Idle detection, Loop detection, What the agent sees each turn

### Community 127 - "Quick Start"
Cohesion: 0.50
Nodes (4): Manual install, One-line install (Conway sandbox), Prerequisites, Quick Start

### Community 128 - "Soul System"
Cohesion: 0.50
Nodes (4): Soul history, Soul reflection, Soul structure (soul/v1), Soul System

### Community 129 - "onlyBuiltDependencies"
Cohesion: 0.67
Nodes (3): pnpm, onlyBuiltDependencies, esbuild

### Community 130 - "repository"
Cohesion: 0.67
Nodes (3): repository, type, url

### Community 132 - "RelationshipMemoryManager"
Cohesion: 0.19
Nodes (6): Database, deserializeRelationship(), logger, RelationshipMemoryManager, noteAboutAgent(), RelationshipMemoryEntry

### Community 143 - "FundingProtocol"
Cohesion: 0.22
Nodes (3): PlannerContextOptions, AgentTracker, FundingProtocol

### Community 144 - "EpisodicMemoryManager"
Cohesion: 0.31
Nodes (3): deserializeEpisodic(), EpisodicMemoryManager, EpisodicMemoryEntry

## Knowledge Gaps
- **573 isolated node(s):** `name`, `version`, `description`, `type`, `main` (+568 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **11 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `onlyBuiltDependencies`, `agent/tools.ts`, `financial.test.ts`, `RelationshipMemoryManager`, `enhanced-retriever.ts`, `heartbeat-scheduler.test.ts`, `soul/tools.ts`, `orchestrator-harness.test.ts`, `task-graph.ts`, `plan-mode.ts`, `src/index.ts`, `orchestration/messaging.ts`, `lifecycle.ts`, `orchestrator.ts`, `event-stream.ts`, `loop.ts`, `social.test.ts`, `schema.ts`, `configure.ts`, `compression-engine.ts`, `lifecycle.test.ts`, `createDatabase`, `simple-tracker.ts`, `authority-rules.test.ts`, `revenue.ts`, `health-monitor.ts`, `database-search-wildcard.test.ts`, `memory.test.ts`, `memory/tools.ts`, `working.ts`, `orchestrator.test.ts`, `knowledge-store.ts`, `attention.ts`, `planner-context.ts`, `plan-execute-flow.test.ts`, `harness-types.ts`, `src/types.ts`, `messaging.test.ts`?**
  _High betweenness centrality (0.069) - this node is a cross-community bridge._
- **Why does `AutomatonDatabase` connect `AutomatonDatabase` to `database.ts`, `agent/tools.ts`, `loader.ts`, `heartbeat-scheduler.test.ts`, `erc8004.ts`, `git/tools.ts`, `orchestrator-harness.test.ts`, `FundingProtocol`, `mocks.ts`, `src/index.ts`, `orchestration/messaging.ts`, `topup-guard.ts`, `ConwayClient`, `audit-log.ts`, `loop.ts`, `lifecycle.test.ts`, `createDatabase`, `simple-tracker.ts`, `code.ts`, `monitor.ts`, `health-monitor.ts`, `orchestrator.test.ts`, `ColonyMessaging`, `lineage.ts`, `spawnChild`, `src/types.ts`, `messaging.test.ts`?**
  _High betweenness centrality (0.033) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `onlyBuiltDependencies` to `better-sqlite3`?**
  _High betweenness centrality (0.032) - this node is a cross-community bridge._
- **Are the 17 inferred relationships involving `runAgentLoop()` (e.g. with `.initialize()` and `.route()`) actually correct?**
  _`runAgentLoop()` has 17 INFERRED edges - model-reasoned connections that need verification._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _573 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.04579124579124579 - nodes in this community are weakly interconnected._
- **Should `agent/tools.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.11724137931034483 - nodes in this community are weakly interconnected._