# Graph Report - Automaton clone  (2026-12-03)

## Corpus Check
- 191 files · ~969,271 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 2032 nodes · 4046 edges · 133 communities (113 shown, 20 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 159 edges (avg confidence: 0.82)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- observability.test.ts
- database-search-wildcard.test.ts
- injection-defense.ts
- ingestion.ts
- enhanced-retriever.ts
- JobStore
- spend-tracker.ts
- soul.test.ts
- direct-providers.ts
- local-config.ts
- knowledge-store.ts
- status.ts
- revenue-goals.js
- task-graph.ts
- AutomatonDatabase
- orders.ts
- Dashboard widget backgrounds and layout
- local-loop.ts
- worker.ts
- openrouter.ts
- MemoryIngestionPipeline
- home.js
- Implementation and gates
- Archipelago business skill catalog
- submitSetup
- dependencies
- compression-engine.ts
- semantic.ts
- EnhancedRetriever
- ARCHITECTURE.md
- cli/package.json
- MetricsCollector
- Design system: Archipelago
- agent-context-aggregator.ts
- agent.js
- memory.test.ts
- models.ts
- agent-home-surface-body.md
- enhanced-retriever.test.ts
- src-dashboard-public-home-html.md
- createDatabase
- compilerOptions
- First paid report plan
- backup-restore.mjs
- Local agent setup implementation
- Restore earlier dashboard
- guide.js
- context-manager.ts
- Agent portfolio product plan
- fullscreen-agent-setup.todo.md
- Grow Archipelago revenue from paid, verified work
- agent-service.ts
- Cloud office
- features/README.md
- Operate Archipelago
- first-paid-report.todo.md
- retrieval.ts
- Agent banking plan
- Run the commercial pilot
- Home redesign plan
- Archipelago
- package.json
- inbox-processing.test.ts
- memory-retrieval.test.ts
- onlyBuiltDependencies
- revenue-milestones.ts
- demo-data.ts
- Add role-based skills and workflow learning to Archipelago
- dashboard.js
- business-skills-rank.py
- commercial-pilot-input.ts
- working.ts
- Fleet setup ideas
- context.ts
- src/types.ts
- agent-money-setup.todo.md
- AgentTracker
- Archipelago product
- better-sqlite3
- Payments implementation
- scripts
- agentUrl
- verify-commercial-pilot.mjs
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- Verify Archipelago
- loadHome
- business-skills-expansion.todo.md
- cli/tsconfig.json
- Run and schedule jobs
- Fulfill a paid report
- DOCUMENTATION.md
- exports
- backup-restore.sh script
- Browse an agent workspace
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- role-skills.ts
- Commercial pilot design
- keywords
- setup-check.mjs
- Constitution
- pretty-sink.ts
- revenue-milestones.todo.md
- react
- agent-dashboard-cleanup.todo.md
- commercial-pilot.todo.md
- react-dom
- tailwindcss
- tweetnacl
- memory/types.ts
- yaml
- insertTestMessage
- archipelago.sh
- episodic.ts
- Archipelago Pass 1 handoff

## God Nodes (most connected - your core abstractions)
1. `better-sqlite3` - 59 edges
2. `AutomatonDatabase` - 48 edges
3. `JobStore` - 43 edges
4. `MemoryIngestionPipeline` - 36 edges
5. `createDatabase()` - 36 edges
6. `work()` - 35 edges
7. `fleetDirectory()` - 32 edges
8. `main()` - 31 edges
9. `agentDirectory()` - 30 edges
10. `loadAgent()` - 28 edges

## Surprising Connections (you probably didn't know these)
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → scripts/verify-standalone.mjs
- `startServer()` --calls--> `createDashboardServer()`  [EXTRACTED]
  src/__tests__/dashboard-server.test.ts → src/dashboard/server.ts
- `reopen()` --calls--> `createPaymentClaims()`  [EXTRACTED]
  src/__tests__/orders.test.ts → src/payment-claims.ts
- `estimateTokens()` --calls--> `createTokenCounter()`  [EXTRACTED]
  src/agent/context.ts → src/memory/context-manager.ts
- `RunOptions` --references--> `OpenRouterClient`  [EXTRACTED]
  src/agent/local-loop.ts → src/inference/openrouter.ts

## Import Cycles
- None detected.

## Communities (133 total, 20 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.03
Nodes (46): agentCacheGet(), agentCacheGetValid(), consumeNextWakeEvent(), DatabaseType, deserializeAgentCacheRow(), deserializeHeartbeatHistoryRow(), deserializeHeartbeatScheduleRow(), deserializeInferenceCostRow() (+38 more)

### Community 1 - "observability.test.ts"
Cohesion: 0.13
Nodes (12): getGlobalLogLevel(), setGlobalLogLevel(), StructuredLogger, deserializeMetricSnapshotRow(), metricsGetLatest(), metricsGetSnapshots(), metricsInsertSnapshot(), metricsPruneOld() (+4 more)

### Community 2 - "database-search-wildcard.test.ts"
Cohesion: 0.13
Nodes (13): deserializeEpisodicRow(), deserializeProceduralRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralGet(), proceduralSearch() (+5 more)

### Community 3 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 4 - "ingestion.ts"
Cohesion: 0.13
Nodes (11): Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType(), Database, deserializeRelationship(), logger (+3 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.16
Nodes (24): ABBREVIATION_EXPANSIONS, categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, Database, dedupeCategories(), dedupeStrings(), enhanceQuery() (+16 more)

### Community 6 - "JobStore"
Cohesion: 0.16
Nodes (7): work(), getAgentDetail(), summaryFor(), tokenTotal(), markInboxFailed(), markInboxProcessed(), JobStore

### Community 7 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.08
Nodes (46): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code., createLogger(), computeGenesisAlignment(), createDefaultSoul() (+38 more)

### Community 9 - "direct-providers.ts"
Cohesion: 0.11
Nodes (21): createProviderChain(), createProviderClient(), DirectChatOptions, object(), paceNvidia(), parseToolCalls(), ProviderChainOptions, ProviderDefinition (+13 more)

### Community 10 - "local-config.ts"
Cohesion: 0.15
Nodes (30): notifyPendingReview(), browseWorkspace(), defaults, getRevenueGoals(), openSettings(), parseTargets(), readPayments(), readSettings() (+22 more)

### Community 11 - "knowledge-store.ts"
Cohesion: 0.13
Nodes (15): Database, isKnowledgeCategory(), KNOWLEDGE_CATEGORIES, KnowledgeStats, KnowledgeStore, toKnowledgeEntry(), toKnowledgeUpdate(), deleteKnowledge() (+7 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "revenue-goals.js"
Cohesion: 0.14
Nodes (17): amount(), basis, dates, dollars, fields, form, list, loadRevenueGoals() (+9 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.08
Nodes (56): assignee(), estimateTokens(), formatDollars(), formatGoalSection(), formatTaskLine(), generateTodoMd(), injectTodoContext(), areDependenciesSatisfied() (+48 more)

### Community 16 - "orders.ts"
Cohesion: 0.05
Nodes (38): answered, cli(), entry, env, exec, guard, home, jobs() (+30 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "local-loop.ts"
Cohesion: 0.22
Nodes (15): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, Progress, runLocalAutomaton(), initialMessages() (+7 more)

### Community 19 - "worker.ts"
Cohesion: 0.14
Nodes (27): directProviderOptions(), fixtureTransport(), providerOptions(), readOpenRouterKey(), assignKey(), DashboardRun, hasVerifiedArtifact(), openWorkspace() (+19 more)

### Community 20 - "openrouter.ts"
Cohesion: 0.14
Nodes (17): SkillVersion, AgentJob, inspect(), main(), { version }, ChatOptions, jobAttempts(), object() (+9 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.16
Nodes (3): MemoryIngestionPipeline, AgentTurn, ToolCallResult

### Community 23 - "home.js"
Cohesion: 0.05
Nodes (35): agentsTab, amount, back, budget, calendarMonthLabel, closeSidebar, dialog, dollars (+27 more)

### Community 24 - "Implementation and gates"
Cohesion: 0.09
Nodes (20): Hosting comparison, Implementation and gates, Inference cost and limits, PR 1 · Establish the baseline, PR 2 · Route inference and reconcile spend, PR 3 · Run without Conway and remove its integrations, PR 4 · Stop paying for idle loops and choose the cheapest passing model, PR 5 · Deploy and prove the restore (+12 more)

### Community 25 - "Archipelago business skill catalog"
Cohesion: 0.11
Nodes (18): 10. Agent-assisted online store, 11. Sponsorships, ads, and featured listings, 12. Leads, negotiation support, and referral fees, 13. Game jams and other project prizes, 14. Freelance jobs and escrowed tasks, 15. x402 paid endpoints, 16. Market research and simulated trading, 17. Grants, gifts, and token treasury receipts (+10 more)

### Community 26 - "submitSetup"
Cohesion: 0.26
Nodes (13): applyMissionIdea(), type(), cancel, clearSetupError(), closeSetup(), finishMissionIdea(), openSetup(), renderMissionIdeas() (+5 more)

### Community 27 - "dependencies"
Cohesion: 0.06
Nodes (33): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+25 more)

### Community 28 - "compression-engine.ts"
Cohesion: 0.06
Nodes (37): OpenRouterClient, buildHeuristicSummary(), CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionEngine, CompressionMetrics, CompressionPlan (+29 more)

### Community 29 - "semantic.ts"
Cohesion: 0.23
Nodes (8): Database, deserializeSemantic(), logger, SemanticMemoryManager, recallFacts(), rememberFact(), SemanticCategory, SemanticMemoryEntry

### Community 30 - "EnhancedRetriever"
Cohesion: 0.20
Nodes (10): categoryMatchScore(), clamp01(), EnhancedRetriever, frequencyScore(), isRecord(), recencyScore(), toOptionalString(), toStringArray() (+2 more)

### Community 32 - "cli/package.json"
Cohesion: 0.07
Nodes (26): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, viem, description (+18 more)

### Community 33 - "MetricsCollector"
Cohesion: 0.13
Nodes (11): AlertEngine, createDefaultAlertRules(), getMetrics(), labelKey(), MetricsCollector, AlertEvent, AlertRule, AlertSeverity (+3 more)

### Community 34 - "Design system: Archipelago"
Cohesion: 0.18
Nodes (10): Brand assets, Colors, Components, Design system: Archipelago, Do's and Don'ts, Elevation & Depth, Layout, Overview (+2 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.06
Nodes (61): attemptDetails(), billingLinks, browse(), button(), changeAgent(), dateTime, element(), id (+53 more)

### Community 37 - "memory.test.ts"
Cohesion: 0.14
Nodes (11): Database, deserializeProcedural(), logger, ProceduralMemoryManager, Database, forget(), noteAboutAgent(), recallProcedure() (+3 more)

### Community 38 - "models.ts"
Cohesion: 0.08
Nodes (31): headings, ModelPicker(), updateConfiguration(), ModelPickerProps, ModelPreviewPanel(), providerIcons, Benchmark, benchmarkDate (+23 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "enhanced-retriever.test.ts"
Cohesion: 0.18
Nodes (5): EnhancedQuery, ExtractedFact, KnowledgeCategory, MIGRATION_V10, MIGRATION_V5

### Community 43 - "src-dashboard-public-home-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 44 - "createDatabase"
Cohesion: 0.10
Nodes (19): applyMigrations(), checkpointWAL(), createDatabase(), deserializeChild(), deserializeHeartbeatEntry(), deserializeInboxMessage(), deserializeInstalledTool(), deserializeModification() (+11 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (22): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+14 more)

### Community 46 - "First paid report plan"
Cohesion: 0.40
Nodes (4): First paid report plan, Implementation shape, Options researched, What blocks the first sale

### Community 49 - "Restore earlier dashboard"
Cohesion: 0.50
Nodes (3): Refactoring playbook, Restore earlier dashboard, Work

### Community 50 - "guide.js"
Cohesion: 0.18
Nodes (11): command, copy, copyStatus, guides, incoming, node, render(), reopen (+3 more)

### Community 51 - "context-manager.ts"
Cohesion: 0.10
Nodes (17): AssembledContext, CompactedContext, CompactedEventReference, ContextAssemblyParams, ContextBudget, ContextManager, createTokenCounter(), enforceLruLimit() (+9 more)

### Community 52 - "Agent portfolio product plan"
Cohesion: 0.10
Nodes (20): Agent portfolio product plan, Approval boundary, Definition of done, Dependencies, Major risks and decisions, Money model, Outcome, PR-1: Define portfolio records and prove provider billing boundaries (+12 more)

### Community 54 - "Grow Archipelago revenue from paid, verified work"
Cohesion: 0.25
Nodes (8): Choose the first offer, Decide when to fund each of the 17 methods, Grow Archipelago revenue from paid, verified work, Implementation order and acceptance, Sell the result, Unit economics and decisions, What the reported businesses actually show, What to improve in the agents

### Community 55 - "agent-service.ts"
Cohesion: 0.09
Nodes (29): LearnedSkills, AgentDetail, AgentSummary, CreateAgentPayload, createLocalAgent(), FleetOverview, getFleetOverview(), localAgentIds() (+21 more)

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "features/README.md"
Cohesion: 0.22
Nodes (6): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features, Archipelago verification map

### Community 60 - "Operate Archipelago"
Cohesion: 0.13
Nodes (15): Assign reviewed skills to a fleet role, Automate an established delivery flow, Configure a local provider agent, Enable unattended work, Fund the pilot, Import, back up, and roll back state, Learn a supplier-report workflow, Operate Archipelago (+7 more)

### Community 62 - "retrieval.ts"
Cohesion: 0.17
Nodes (9): estimateTokens(), estimateTurnTokens(), MemoryBudgetManager, Database, logger, MemoryRetriever, DEFAULT_MEMORY_BUDGET, MemoryBudget (+1 more)

### Community 63 - "Agent banking plan"
Cohesion: 0.12
Nodes (14): Agent banking plan, Funds and permissions, PR 1: Wallet setup and receiving, PR 2: Owner transfers and spending controls, PR 3: USD bank funding and cash-out, PR 4: Delegated agent spending, PR 5: Live pilot, Provider decision (+6 more)

### Community 64 - "Run the commercial pilot"
Cohesion: 0.18
Nodes (9): Deliver a funded implementation milestone, Measure contribution and earn a repeat order, Qualify a referral, Run the $299 audit, Run the commercial pilot, Follow-up draft, Forwardable offer, Sample for forwarding (+1 more)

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

### Community 69 - "memory-retrieval.test.ts"
Cohesion: 0.17
Nodes (9): calculateMemoryBudget(), clampNumber(), ScoredMemoryRetrievalResult, CREATE_TABLES, MIGRATION_V9_ALTER_CHILDREN_ROLE, NOW, OLD, RECENT (+1 more)

### Community 72 - "onlyBuiltDependencies"
Cohesion: 0.67
Nodes (3): pnpm, onlyBuiltDependencies, esbuild

### Community 73 - "revenue-milestones.ts"
Cohesion: 0.25
Nodes (10): calendarMonths, deadlineFor(), ForecastInput, forecastMilestones(), gapUsd(), Milestone, MilestoneRow, milestones (+2 more)

### Community 74 - "demo-data.ts"
Cohesion: 0.24
Nodes (11): DemoAgent, DemoAgentState, demoDate, DemoLedgerEntry, DemoPortfolio, assetByWork, CompletedWorkspaceTask, islandSites (+3 more)

### Community 75 - "Add role-based skills and workflow learning to Archipelago"
Cohesion: 0.25
Nodes (8): Add role-based skills and workflow learning to Archipelago, Design, Example assignment for a paid app, First runtime slice, Implementation sequence and acceptance, Learn automatically without cloning skills, Reproduce the catalog, Research and current behavior

### Community 76 - "dashboard.js"
Cohesion: 0.08
Nodes (42): answer(), createChatView(), drawChat(), refreshComposer(), showPicker(), speak(), stopSpeaking(), stopVoice() (+34 more)

### Community 77 - "business-skills-rank.py"
Cohesion: 0.27
Nodes (7): active_lines(), canonical(), catalog(), expanded_roles(), expansion_map(), Bind the reviewed role map to exact GitHub files and render the catalog., source_skill()

### Community 78 - "commercial-pilot-input.ts"
Cohesion: 0.09
Nodes (38): account(), compare(), openLedger(), pilotUsage, readFile(), runCommercialPilot(), commercialPilot(), read() (+30 more)

### Community 79 - "working.ts"
Cohesion: 0.17
Nodes (8): completeGoal(), setGoal(), Database, deserializeWorkingMemory(), logger, WorkingMemoryManager, WorkingMemoryEntry, WorkingMemoryType

### Community 80 - "Fleet setup ideas"
Cohesion: 0.50
Nodes (3): Fleet setup ideas, Shape, Verification evidence

### Community 81 - "context.ts"
Cohesion: 0.22
Nodes (5): MAX_TOOL_RESULT_SIZE, summarizeTurns(), DEFAULT_TOKEN_BUDGET, InferenceClient, TokenBudget

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (74): PolicyDecisionRow, AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig (+66 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "better-sqlite3"
Cohesion: 0.11
Nodes (24): better-sqlite3, AgentFinances, assertWorkerLease(), heldWorkerLock, withFleetLock(), WorkerLease, connector(), orderCommand() (+16 more)

### Community 87 - "Payments implementation"
Cohesion: 0.50
Nodes (3): Execution note, Payments implementation, Verification

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 89 - "agentUrl"
Cohesion: 0.31
Nodes (9): agentRow(), agentUrl(), moveOfficePage(), officeAgent(), openOfficeTasks(), renderFinances(), renderFleet(), renderOffice() (+1 more)

### Community 90 - "verify-commercial-pilot.mjs"
Cohesion: 0.31
Nodes (8): common, entry, home, inHome(), payment, record(), run(), write()

### Community 91 - "devDependencies"
Cohesion: 0.15
Nodes (13): devDependencies, tsx, @types/node, @types/react, @types/react-dom, typescript, vitest, tsx (+5 more)

### Community 92 - "portfolio-surface-brief.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 93 - "src-dashboard-index-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 94 - "Verify Archipelago"
Cohesion: 0.29
Nodes (7): Cleanup, Doctor, Drive, Evidence, Helpers, Launch, Verify Archipelago

### Community 95 - "loadHome"
Cohesion: 0.39
Nodes (8): checkDashboard(), keepFleetCurrent(), loadHome(), loadOfficeTasks(), resolveTask(), taskButton(), taskElement(), taskForm()

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "Run and schedule jobs"
Cohesion: 0.33
Nodes (5): Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV), Run and schedule jobs, Sub-features

### Community 99 - "Fulfill a paid report"
Cohesion: 0.33
Nodes (5): Driving it with the standalone CLI verifier, Fulfill a paid report, Gotchas, How to get to it (user POV), Sub-features

### Community 100 - "DOCUMENTATION.md"
Cohesion: 0.28
Nodes (4): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 103 - "Browse an agent workspace"
Cohesion: 0.33
Nodes (5): Browse an agent workspace, Driving it with Playwright and HTTP, Gotchas, How to get to it (user POV), Sub-features

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 106 - "role-skills.ts"
Cohesion: 0.46
Nodes (7): ApprovedSkill, object(), pinSkillRole(), roleForAgent(), sha256(), skill(), string()

### Community 107 - "Commercial pilot design"
Cohesion: 0.33
Nodes (5): Choose the smallest build, Commercial pilot design, Measure the test without mistaking activity for sales, Research and commercial tests, Run the experiment

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 112 - "pretty-sink.ts"
Cohesion: 0.43
Nodes (6): accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink()

### Community 120 - "memory/types.ts"
Cohesion: 0.18
Nodes (10): COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS, TurnClassificationRule (+2 more)

### Community 130 - "archipelago.sh"
Cohesion: 0.62
Nodes (6): fail(), install_dependencies(), is_node22(), node(), run_pnpm(), archipelago.sh script

### Community 145 - "episodic.ts"
Cohesion: 0.22
Nodes (6): Database, deserializeEpisodic(), EpisodicMemoryManager, logger, reviewMemory(), EpisodicMemoryEntry

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

## Knowledge Gaps
- **622 isolated node(s):** `name`, `version`, `description`, `type`, `main` (+617 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **20 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `database-search-wildcard.test.ts`, `ingestion.ts`, `enhanced-retriever.ts`, `spend-tracker.ts`, `soul.test.ts`, `direct-providers.ts`, `local-config.ts`, `knowledge-store.ts`, `task-graph.ts`, `orders.ts`, `episodic.ts`, `worker.ts`, `openrouter.ts`, `compression-engine.ts`, `semantic.ts`, `memory.test.ts`, `enhanced-retriever.test.ts`, `createDatabase`, `backup-restore.mjs`, `retrieval.ts`, `memory-retrieval.test.ts`, `onlyBuiltDependencies`, `commercial-pilot-input.ts`, `working.ts`, `role-skills.ts`?**
  _High betweenness centrality (0.163) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `onlyBuiltDependencies` to `better-sqlite3`?**
  _High betweenness centrality (0.066) - this node is a cross-community bridge._
- **Why does `pnpm` connect `onlyBuiltDependencies` to `package.json`?**
  _High betweenness centrality (0.066) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `createDatabase()` (e.g. with `deserializeChild()` and `deserializeHeartbeatEntry()`) actually correct?**
  _`createDatabase()` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _622 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.028140013726835965 - nodes in this community are weakly interconnected._
- **Should `observability.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.12666666666666668 - nodes in this community are weakly interconnected._