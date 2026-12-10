# Graph Report - Automaton clone  (2026-12-03)

## Corpus Check
- 195 files · ~972,312 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 2046 nodes · 4082 edges · 133 communities (116 shown, 17 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 162 edges (avg confidence: 0.82)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- logger.ts
- database-search-wildcard.test.ts
- injection-defense.ts
- RelationshipMemoryManager
- enhanced-retriever.ts
- JobStore
- spend-tracker.ts
- soul.test.ts
- worker.ts
- local-config.ts
- better-sqlite3
- status.ts
- revenue-goals.js
- task-graph.ts
- AutomatonDatabase
- orders.ts
- Dashboard widget backgrounds and layout
- event-stream.ts
- credentials.ts
- compression-engine.ts
- MemoryIngestionPipeline
- home.js
- Implementation and gates
- Archipelago business skill catalog
- submitSetup
- dependencies
- CompressionEngine
- semantic.ts
- manual-payments.js
- ARCHITECTURE.md
- cli/package.json
- observability.test.ts
- Design system: Archipelago
- agent-context-aggregator.ts
- agent.js
- memory/tools.ts
- models.ts
- agent-home-surface-body.md
- schema.ts
- src-dashboard-public-home-html.md
- safeJsonParse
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
- Create an agent
- Operate Archipelago
- first-paid-report.todo.md
- retrieval.ts
- Agent banking plan
- Run the commercial pilot
- Home redesign plan
- Archipelago
- package.json
- inbox-processing.test.ts
- ContextManager
- composer-assets.ts
- revenue-milestones.ts
- demo-data.ts
- Add role-based skills and workflow learning to Archipelago
- dashboard.js
- business-skills-rank.py
- commercial-pilot-input.ts
- working.ts
- Fleet setup ideas
- server.ts
- src/types.ts
- agent-money-setup.todo.md
- AgentTracker
- Archipelago product
- jobs.ts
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
- memory.test.ts
- Archipelago Pass 2 handoff
- exports
- backup-restore.sh script
- features/README.md
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- chief-of-staff-plan.md
- Commercial pilot design
- keywords
- setup-check.mjs
- Constitution
- Revenue goals, expansion, and account navigation
- revenue-milestones.todo.md
- agent-dashboard-cleanup.todo.md
- commercial-pilot.todo.md
- bin
- repository
- chief-of-staff.todo.md
- memory/types.ts
- manual-payments.todo.md
- verify-skill.todo.md
- archipelago.sh
- episodic.ts
- Archipelago Pass 1 handoff

## God Nodes (most connected - your core abstractions)
1. `better-sqlite3` - 57 edges
2. `AutomatonDatabase` - 48 edges
3. `JobStore` - 43 edges
4. `MemoryIngestionPipeline` - 36 edges
5. `createDatabase()` - 36 edges
6. `work()` - 35 edges
7. `agentDirectory()` - 33 edges
8. `main()` - 31 edges
9. `fleetDirectory()` - 29 edges
10. `loadAgent()` - 29 edges

## Surprising Connections (you probably didn't know these)
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → scripts/verify-standalone.mjs
- `orderTerms()` --calls--> `audCents()`  [EXTRACTED]
  src/orders.ts → src/manual-finance.ts
- `AssembledContext` --references--> `ChatMessage`  [EXTRACTED]
  src/memory/context-manager.ts → src/types.ts
- `startServer()` --calls--> `createDashboardServer()`  [EXTRACTED]
  src/__tests__/dashboard-server.test.ts → src/dashboard/server.ts
- `estimateTokens()` --calls--> `createTokenCounter()`  [EXTRACTED]
  src/agent/context.ts → src/memory/context-manager.ts

## Import Cycles
- None detected.

## Communities (133 total, 17 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.03
Nodes (44): agentCacheGet(), agentCacheGetValid(), applyMigrations(), consumeNextWakeEvent(), DatabaseType, deserializeAgentCacheRow(), deserializeChild(), deserializeHeartbeatHistoryRow() (+36 more)

### Community 1 - "logger.ts"
Cohesion: 0.50
Nodes (3): getGlobalLogLevel(), setGlobalLogLevel(), LOG_LEVEL_PRIORITY

### Community 2 - "database-search-wildcard.test.ts"
Cohesion: 0.17
Nodes (10): deserializeEpisodicRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralUpsert(), semanticGet(), semanticGetByCategory() (+2 more)

### Community 3 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 4 - "RelationshipMemoryManager"
Cohesion: 0.19
Nodes (6): Database, deserializeRelationship(), logger, RelationshipMemoryManager, noteAboutAgent(), RelationshipMemoryEntry

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.08
Nodes (43): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+35 more)

### Community 6 - "JobStore"
Cohesion: 0.17
Nodes (5): work(), main(), markInboxFailed(), markInboxProcessed(), JobStore

### Community 7 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.08
Nodes (45): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code., computeGenesisAlignment(), createDefaultSoul(), createHash() (+37 more)

### Community 9 - "worker.ts"
Cohesion: 0.08
Nodes (32): directProviderOptions(), fixtureTransport(), providerOptions(), assignKey(), DashboardRun, checkKeyAssignment(), createProviderChain(), createProviderClient() (+24 more)

### Community 10 - "local-config.ts"
Cohesion: 0.17
Nodes (26): notifyPendingReview(), defaults, getRevenueGoals(), openSettings(), parseTargets(), readSettings(), saveRevenueTargets(), agentDirectory() (+18 more)

### Community 11 - "better-sqlite3"
Cohesion: 0.13
Nodes (21): better-sqlite3, hasVerifiedArtifact(), openWorkspace(), entries(), locate(), browseWorkspace(), manualPayments(), audCents() (+13 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "revenue-goals.js"
Cohesion: 0.14
Nodes (17): amount(), basis, dates, dollars, fields, form, list, loadRevenueGoals() (+9 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.05
Nodes (76): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, Progress, runLocalAutomaton(), initialMessages() (+68 more)

### Community 16 - "orders.ts"
Cohesion: 0.07
Nodes (34): answered, cli(), entry, env, exec, guard, home, jobs() (+26 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "event-stream.ts"
Cohesion: 0.13
Nodes (13): buildReference(), buildSummary(), CompactionResult, Database, EventStream, EventType, toStreamEvent(), deserializeEventStreamRow() (+5 more)

### Community 19 - "credentials.ts"
Cohesion: 0.23
Nodes (19): readOpenRouterKey(), agentOperation(), object(), officeSaveStatus(), checkCredential(), configuredCredential(), credentialStatus(), endpoints (+11 more)

### Community 20 - "compression-engine.ts"
Cohesion: 0.11
Nodes (17): CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionMetrics, CompressionPlan, CompressionResult, ConversationCheckpoint, dedupeEvents() (+9 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.07
Nodes (19): MemoryIngestionPipeline, Database, isKnowledgeCategory(), KNOWLEDGE_CATEGORIES, KnowledgeStats, KnowledgeStore, toKnowledgeEntry(), toKnowledgeUpdate() (+11 more)

### Community 23 - "home.js"
Cohesion: 0.05
Nodes (36): agentsTab, amount, back, budget, calendarMonthLabel, closeSidebar, dialog, dollars (+28 more)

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
Cohesion: 0.05
Nodes (41): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+33 more)

### Community 28 - "CompressionEngine"
Cohesion: 0.22
Nodes (6): buildHeuristicSummary(), CompressionEngine, normalizeContent(), normalizeTokenCount(), estimateTokens(), StreamEvent

### Community 29 - "semantic.ts"
Cohesion: 0.23
Nodes (8): Database, deserializeSemantic(), logger, SemanticMemoryManager, recallFacts(), rememberFact(), SemanticCategory, SemanticMemoryEntry

### Community 30 - "manual-payments.js"
Cohesion: 0.30
Nodes (16): agent, cents(), control(), dollars, draftId, element(), fields(), formField() (+8 more)

### Community 32 - "cli/package.json"
Cohesion: 0.08
Nodes (24): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, description, devDependencies (+16 more)

### Community 33 - "observability.test.ts"
Cohesion: 0.07
Nodes (23): AlertEngine, createDefaultAlertRules(), StructuredLogger, getMetrics(), labelKey(), MetricsCollector, accent, formatMessage() (+15 more)

### Community 34 - "Design system: Archipelago"
Cohesion: 0.20
Nodes (10): Brand assets, Colors, Components, Design system: Archipelago, Do's and Don'ts, Elevation & Depth, Layout, Overview (+2 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.06
Nodes (64): attemptDetails(), billingLinks, browse(), button(), changeAgent(), dateTime, element(), id (+56 more)

### Community 37 - "memory/tools.ts"
Cohesion: 0.16
Nodes (11): Database, deserializeProcedural(), logger, ProceduralMemoryManager, Database, forget(), recallProcedure(), saveProcedure() (+3 more)

### Community 38 - "models.ts"
Cohesion: 0.08
Nodes (31): headings, ModelPicker(), updateConfiguration(), ModelPickerProps, ModelPreviewPanel(), providerIcons, Benchmark, benchmarkDate (+23 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "schema.ts"
Cohesion: 0.09
Nodes (18): CREATE_TABLES, MIGRATION_V10, MIGRATION_V11, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V4_ALTER, MIGRATION_V4_ALTER2 (+10 more)

### Community 43 - "src-dashboard-public-home-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 44 - "safeJsonParse"
Cohesion: 0.14
Nodes (14): deserializeHeartbeatEntry(), deserializeInstalledTool(), deserializeProceduralRow(), deserializeSessionSummaryRow(), deserializeSkill(), deserializeTaskGraphRow(), deserializeToolCall(), deserializeTurn() (+6 more)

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
Cohesion: 0.14
Nodes (14): AssembledContext, CompactedContext, CompactedEventReference, ContextAssemblyParams, ContextBudget, createTokenCounter(), enforceLruLimit(), EventType (+6 more)

### Community 52 - "Agent portfolio product plan"
Cohesion: 0.10
Nodes (20): Agent portfolio product plan, Approval boundary, Definition of done, Dependencies, Major risks and decisions, Money model, Outcome, PR-1: Define portfolio records and prove provider billing boundaries (+12 more)

### Community 54 - "Grow Archipelago revenue from paid, verified work"
Cohesion: 0.25
Nodes (8): Choose the first offer, Decide when to fund each of the 17 methods, Grow Archipelago revenue from paid, verified work, Implementation order and acceptance, Sell the result, Unit economics and decisions, What the reported businesses actually show, What to improve in the agents

### Community 55 - "agent-service.ts"
Cohesion: 0.10
Nodes (22): LearnedSkills, SkillVersion, AgentDetail, AgentFinances, AgentJob, AgentSummary, CreateAgentPayload, FleetOverview (+14 more)

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "Create an agent"
Cohesion: 0.33
Nodes (5): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features

### Community 60 - "Operate Archipelago"
Cohesion: 0.17
Nodes (12): Assign reviewed skills to a fleet role, Configure a local provider agent, Enable unattended work, Import, back up, and roll back state, Invoice a customer in AUD, Learn a supplier-report workflow, Operate Archipelago, Review an agent purchase (+4 more)

### Community 62 - "retrieval.ts"
Cohesion: 0.11
Nodes (14): estimateTokens(), estimateTurnTokens(), MAX_TOOL_RESULT_SIZE, summarizeTurns(), MemoryBudgetManager, Database, logger, MemoryRetriever (+6 more)

### Community 63 - "Agent banking plan"
Cohesion: 0.22
Nodes (9): Agent banking plan, Funds and permissions, PR 1: Wallet setup and receiving, PR 2: Owner transfers and spending controls, PR 3: USD bank funding and cash-out, PR 4: Delegated agent spending, PR 5: Live pilot, Provider decision (+1 more)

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
Cohesion: 0.17
Nodes (11): description, engines, node, homepage, license, main, name, packageManager (+3 more)

### Community 68 - "inbox-processing.test.ts"
Cohesion: 0.40
Nodes (3): claimInboxMessages(), getUnprocessedInboxCount(), resetInboxToReceived()

### Community 69 - "ContextManager"
Cohesion: 0.23
Nodes (3): OpenRouterClient, ContextManager, ChatMessage

### Community 72 - "composer-assets.ts"
Cohesion: 0.33
Nodes (6): pnpm, onlyBuiltDependencies, esbuild, buildComposerAssets(), ComposerAssets, getComposerAssets()

### Community 73 - "revenue-milestones.ts"
Cohesion: 0.25
Nodes (10): calendarMonths, deadlineFor(), ForecastInput, forecastMilestones(), gapAud(), Milestone, MilestoneRow, milestones (+2 more)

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

### Community 81 - "server.ts"
Cohesion: 0.23
Nodes (13): createLocalAgent(), getDemoPortfolio(), assets, createDashboardServer(), dashboardRunsEnabled(), handleRequest(), publicDirectory, readJsonBody() (+5 more)

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (74): PolicyDecisionRow, AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig (+66 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "jobs.ts"
Cohesion: 0.13
Nodes (17): assertWorkerLease(), heldWorkerLock, withFleetLock(), withWorkerLock(), WorkerLease, inspect(), { version }, OPENROUTER_MODEL (+9 more)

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
Cohesion: 0.36
Nodes (10): checkDashboard(), checkOfficeSave(), keepFleetCurrent(), loadHome(), loadOfficeTasks(), paintOfficeSave(), resolveTask(), taskButton() (+2 more)

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "Run and schedule jobs"
Cohesion: 0.33
Nodes (5): Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV), Run and schedule jobs, Sub-features

### Community 99 - "memory.test.ts"
Cohesion: 0.22
Nodes (6): Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType(), classifyTurn()

### Community 100 - "Archipelago Pass 2 handoff"
Cohesion: 0.40
Nodes (4): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 103 - "features/README.md"
Cohesion: 0.20
Nodes (7): Fulfill a paid report, Archipelago verification map, Browse an agent workspace, Driving it with Playwright and HTTP, Gotchas, How to get to it (user POV), Sub-features

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 106 - "chief-of-staff-plan.md"
Cohesion: 0.25
Nodes (5): Build and verify in order, Chief of Staff first, Dashboard and settings, Ownership and decisions, What exists and what needs to change

### Community 107 - "Commercial pilot design"
Cohesion: 0.33
Nodes (5): Choose the smallest build, Commercial pilot design, Measure the test without mistaking activity for sales, Research and commercial tests, Run the experiment

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 112 - "Revenue goals, expansion, and account navigation"
Cohesion: 0.40
Nodes (5): Delivery order, How expansion should work, Profile and Settings layout, Revenue goals, expansion, and account navigation, What Home measures

### Community 117 - "bin"
Cohesion: 0.50
Nodes (4): bin, archipelago, automaton, conway-automaton

### Community 118 - "repository"
Cohesion: 0.67
Nodes (3): repository, type, url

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
- **626 isolated node(s):** `name`, `version`, `description`, `type`, `main` (+621 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **17 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `database-search-wildcard.test.ts`, `RelationshipMemoryManager`, `enhanced-retriever.ts`, `spend-tracker.ts`, `soul.test.ts`, `worker.ts`, `local-config.ts`, `task-graph.ts`, `orders.ts`, `episodic.ts`, `event-stream.ts`, `credentials.ts`, `compression-engine.ts`, `MemoryIngestionPipeline`, `semantic.ts`, `memory/tools.ts`, `schema.ts`, `backup-restore.mjs`, `agent-service.ts`, `retrieval.ts`, `composer-assets.ts`, `commercial-pilot-input.ts`, `working.ts`, `server.ts`, `jobs.ts`, `memory.test.ts`?**
  _High betweenness centrality (0.144) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `composer-assets.ts` to `better-sqlite3`?**
  _High betweenness centrality (0.064) - this node is a cross-community bridge._
- **Why does `pnpm` connect `composer-assets.ts` to `package.json`?**
  _High betweenness centrality (0.064) - this node is a cross-community bridge._
- **Are the 10 inferred relationships involving `createDatabase()` (e.g. with `deserializeChild()` and `deserializeHeartbeatEntry()`) actually correct?**
  _`createDatabase()` has 10 INFERRED edges - model-reasoned connections that need verification._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _626 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.026617826617826617 - nodes in this community are weakly interconnected._
- **Should `enhanced-retriever.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07686932215234102 - nodes in this community are weakly interconnected._