# Graph Report - Automaton clone  (2026-12-05)

## Corpus Check
- 216 files · ~996,684 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 2195 nodes · 4379 edges · 159 communities (134 shown, 25 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 167 edges (avg confidence: 0.82)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- agent-service.ts
- database-search-wildcard.test.ts
- credentials.ts
- ingestion.ts
- enhanced-retriever.ts
- JobStore
- injection-defense.ts
- soul.test.ts
- work.js
- agentDirectory
- business-playbook.ts
- status.ts
- revenue-goals.js
- task-graph.ts
- AutomatonDatabase
- orders.ts
- Dashboard widget backgrounds and layout
- openrouter.ts
- Archipelago user-flow audit
- spend-tracker.ts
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
- memory.test.ts
- event-stream.ts
- agent-home-surface-body.md
- compression-engine.ts
- src-dashboard-public-home-html.md
- createDatabase
- compilerOptions
- First paid report plan
- local-config.ts
- Local agent setup implementation
- Restore earlier dashboard
- guide.js
- context-manager.ts
- Agent portfolio product plan
- fullscreen-agent-setup.todo.md
- Grow Archipelago revenue from paid, verified work
- Run and schedule jobs
- Cloud office
- worker.ts
- Operate Archipelago
- first-paid-report.todo.md
- features/README.md
- Agent banking plan
- Create an agent
- Home redesign plan
- Archipelago
- package.json
- Archipelago revenue and first-launch implementation plan
- schema.ts
- Archipelago Pass 2 handoff
- revenue-milestones.ts
- demo-data.ts
- Add role-based skills and workflow learning to Archipelago
- dashboard.js
- business-skills-rank.py
- commercial-pilot-input.ts
- First launch and customer work, button by button
- Fleet setup ideas
- Verify Archipelago
- src/types.ts
- agent-money-setup.todo.md
- AgentTracker
- Archipelago product
- memory/types.ts
- Payments implementation
- scripts
- agentUrl
- verify-commercial-pilot.mjs
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- Research for the Archipelago revenue and launch plan
- loadHome
- business-skills-expansion.todo.md
- cli/tsconfig.json
- ContextManager
- Browse an agent workspace
- launch.sh
- exports
- backup-restore.sh script
- episodic.ts
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- chief-of-staff-plan.md
- Commercial pilot design
- keywords
- setup-check.mjs
- Constitution
- context.ts
- revenue-milestones.todo.md
- agent-revenue-growth-plan.md
- agent-dashboard-cleanup.todo.md
- revenue-launch-research.md
- bin
- verify-dashboard-audit.mjs
- chief-of-staff.todo.md
- onlyBuiltDependencies
- manual-payments.todo.md
- verify-skill.todo.md
- repository
- retrieval.ts
- revenue-build.todo.md
- better-sqlite3
- Report order payment gate
- working.ts
- Run the commercial pilot
- archipelago.sh
- backup-restore.mjs
- Dashboard audit follow-up
- ci-and-fleet-restore.todo.md
- revenue-launch.todo.md
- package-macos.sh
- OpenRouter GLM 5.3 Flash cutover
- inbox-processing.test.ts
- prove-mutation.mjs
- Supplier price-change audit
- openrouter-glm-cutover.todo.md
- deserializeModelRegistryRow
- business-playbooks.todo.md
- Formal verification skill for report-order payment gate
- deserializeAgentCacheRow
- database-transactions.test.ts
- deserializeWakeEventRow
- Archipelago Pass 1 handoff
- deserializeMetricSnapshotRow
- deserializeOnchainTxRow
- PolicyDecisionRow

## God Nodes (most connected - your core abstractions)
1. `better-sqlite3` - 58 edges
2. `AutomatonDatabase` - 48 edges
3. `JobStore` - 45 edges
4. `agentDirectory()` - 37 edges
5. `MemoryIngestionPipeline` - 36 edges
6. `work()` - 35 edges
7. `createDatabase()` - 35 edges
8. `loadAgent()` - 32 edges
9. `fleetDirectory()` - 31 edges
10. `main()` - 31 edges

## Surprising Connections (you probably didn't know these)
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → scripts/verify-standalone.mjs
- `skill()` --indirect_call--> `digest()`  [INFERRED]
  src/skills/role-skills.ts → src/dashboard/business-review.ts
- `orderTerms()` --calls--> `audCents()`  [EXTRACTED]
  src/orders.ts → src/manual-finance.ts
- `AssembledContext` --references--> `ChatMessage`  [EXTRACTED]
  src/memory/context-manager.ts → src/types.ts
- `start()` --calls--> `createDashboardServer()`  [EXTRACTED]
  src/__tests__/business-playbook-dashboard.test.ts → src/dashboard/server.ts

## Import Cycles
- None detected.

## Communities (159 total, 25 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.03
Nodes (20): DatabaseType, deserializeHeartbeatHistoryRow(), deserializeHeartbeatScheduleRow(), deserializeInferenceCostRow(), deserializeLifecycleEventRow(), deserializeRelationshipRow(), deserializeWorkingMemoryRow(), getHeartbeatHistory() (+12 more)

### Community 1 - "agent-service.ts"
Cohesion: 0.10
Nodes (21): LearnedSkills, SkillVersion, AgentDetail, AgentFinances, AgentJob, AgentSummary, CreateAgentPayload, FleetOverview (+13 more)

### Community 2 - "database-search-wildcard.test.ts"
Cohesion: 0.13
Nodes (13): deserializeEpisodicRow(), deserializeProceduralRow(), deserializeSemanticRow(), episodicGetRecent(), episodicInsert(), episodicSearch(), proceduralGet(), proceduralSearch() (+5 more)

### Community 3 - "credentials.ts"
Cohesion: 0.28
Nodes (15): openRouterKeySource(), providerOptions(), readOpenRouterKey(), agentOperation(), object(), checkCredential(), checkKeyAssignment(), configuredCredential() (+7 more)

### Community 4 - "ingestion.ts"
Cohesion: 0.11
Nodes (15): Database, ERROR_PATTERNS, logger, MarketSignal, normalizeErrorType(), Database, deserializeRelationship(), logger (+7 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.07
Nodes (47): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+39 more)

### Community 6 - "JobStore"
Cohesion: 0.15
Nodes (7): work(), assertWorkerLease(), WorkerLease, main(), markInboxFailed(), markInboxProcessed(), JobStore

### Community 7 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.08
Nodes (45): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code., computeGenesisAlignment(), createDefaultSoul(), createHash() (+37 more)

### Community 9 - "work.js"
Cohesion: 0.18
Nodes (35): approvedPair(), button(), byId(), cents(), csv(), dollars(), download(), element() (+27 more)

### Community 10 - "agentDirectory"
Cohesion: 0.14
Nodes (36): notifyPendingReview(), renderBusinessPlaybook(), WorkflowLesson, officeSaveStatus(), businessAssignmentFor(), digest(), ProposalApproval, reviewWorkerProposal() (+28 more)

### Community 11 - "business-playbook.ts"
Cohesion: 0.08
Nodes (36): BusinessProposal, BUSINESS_PLAYBOOKS, BusinessPlaybook, commonDeliver, commonDiscover, commonScale, fundedCases, methodNames (+28 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "revenue-goals.js"
Cohesion: 0.13
Nodes (17): amount(), basis, dates, dollars, fields, form, list, loadRevenueGoals() (+9 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.06
Nodes (70): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, Progress, runLocalAutomaton(), initialMessages() (+62 more)

### Community 16 - "orders.ts"
Cohesion: 0.06
Nodes (38): answered, cli(), entry, env, exec, guard, home, jobs() (+30 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "openrouter.ts"
Cohesion: 0.15
Nodes (15): inspect(), { version }, ChatOptions, checkSpendingReservation(), createOpenRouter(), InferenceStop, initializeUsage(), object() (+7 more)

### Community 19 - "Archipelago user-flow audit"
Cohesion: 0.15
Nodes (12): Archipelago user-flow audit, Audit setup and safety, Blocked or incomplete, Confirmed defect, Evidence availability, First pass, Inconclusive, Overall coverage limits (+4 more)

### Community 20 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.08
Nodes (18): MemoryIngestionPipeline, Database, isKnowledgeCategory(), KNOWLEDGE_CATEGORIES, KnowledgeStats, KnowledgeStore, toKnowledgeEntry(), toKnowledgeUpdate() (+10 more)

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
Cohesion: 0.19
Nodes (15): applyMissionIdea(), type(), cancel, clearSetupError(), closeSetup(), finishMissionIdea(), openSetup(), renderBusinessReview() (+7 more)

### Community 27 - "dependencies"
Cohesion: 0.05
Nodes (41): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+33 more)

### Community 28 - "CompressionEngine"
Cohesion: 0.22
Nodes (7): buildHeuristicSummary(), CompressionEngine, normalizeContent(), normalizeTokenCount(), plusOneMs(), estimateTokens(), StreamEvent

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
Cohesion: 0.33
Nodes (5): Brand assets, Components, Design system: Archipelago, Layout, Profiles

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.06
Nodes (64): attemptDetails(), billingLinks, browse(), button(), changeAgent(), dateTime, element(), id (+56 more)

### Community 37 - "memory.test.ts"
Cohesion: 0.14
Nodes (11): Database, deserializeProcedural(), logger, ProceduralMemoryManager, Database, forget(), noteAboutAgent(), recallProcedure() (+3 more)

### Community 38 - "event-stream.ts"
Cohesion: 0.13
Nodes (13): buildReference(), buildSummary(), CompactionResult, Database, EventStream, EventType, toStreamEvent(), deserializeEventStreamRow() (+5 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "compression-engine.ts"
Cohesion: 0.12
Nodes (16): CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionMetrics, CompressionPlan, CompressionResult, ConversationCheckpoint, dedupeEvents() (+8 more)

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

### Community 47 - "local-config.ts"
Cohesion: 0.23
Nodes (12): BusinessAssignment, legacyDirectory(), AgentConfig, createConfiguredAgent(), initializeAgent(), integer(), jobDefaults, NewAgentInput (+4 more)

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

### Community 55 - "Run and schedule jobs"
Cohesion: 0.33
Nodes (5): Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV), Run and schedule jobs, Sub-features

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "worker.ts"
Cohesion: 0.12
Nodes (22): assignKey(), DashboardRun, hasVerifiedArtifact(), openWorkspace(), entries(), locate(), browseWorkspace(), heldWorkerLock (+14 more)

### Community 60 - "Operate Archipelago"
Cohesion: 0.17
Nodes (12): Assign reviewed skills to a fleet role, Configure a local agent, Enable unattended work, Import, back up, and roll back state, Invoice a customer in AUD, Learn a supplier-report workflow, Operate Archipelago, Review an agent purchase (+4 more)

### Community 63 - "Agent banking plan"
Cohesion: 0.22
Nodes (9): Agent banking plan, Funds and permissions, PR 1: Wallet setup and receiving, PR 2: Owner transfers and spending controls, PR 3: USD bank funding and cash-out, PR 4: Delegated agent spending, PR 5: Live pilot, Provider decision (+1 more)

### Community 64 - "Create an agent"
Cohesion: 0.33
Nodes (5): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features

### Community 65 - "Home redesign plan"
Cohesion: 0.29
Nodes (6): Alternatives and ownership, Composition and theme, Execution, Home redesign plan, Job and hierarchy, Verification

### Community 66 - "Archipelago"
Cohesion: 0.40
Nodes (4): Archipelago, License, Local dashboard and invoices, Start with an offline fixture

### Community 67 - "package.json"
Cohesion: 0.17
Nodes (11): description, engines, node, homepage, license, main, name, packageManager (+3 more)

### Community 68 - "Archipelago revenue and first-launch implementation plan"
Cohesion: 0.17
Nodes (12): Archipelago revenue and first-launch implementation plan, Commercial build order and stop rules, Commercial dashboard, accounting, and capacity, Defaults and delivery sequence, Files, mapping, and delivered reports, First launch, guidance, and drafts, How the pieces fit, Orders, records, and browser actions (+4 more)

### Community 69 - "schema.ts"
Cohesion: 0.10
Nodes (15): MIGRATION_V10, MIGRATION_V11, MIGRATION_V2, MIGRATION_V3, MIGRATION_V4, MIGRATION_V4_ALTER, MIGRATION_V4_ALTER2, MIGRATION_V4_ALTER_INBOX_MAX_RETRIES (+7 more)

### Community 72 - "Archipelago Pass 2 handoff"
Cohesion: 0.40
Nodes (4): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation

### Community 73 - "revenue-milestones.ts"
Cohesion: 0.25
Nodes (10): calendarMonths, deadlineFor(), ForecastInput, forecastMilestones(), gapAud(), Milestone, MilestoneRow, milestones (+2 more)

### Community 74 - "demo-data.ts"
Cohesion: 0.23
Nodes (12): DemoAgent, DemoAgentState, demoDate, DemoLedgerEntry, DemoPortfolio, getDemoPortfolio(), assetByWork, CompletedWorkspaceTask (+4 more)

### Community 75 - "Add role-based skills and workflow learning to Archipelago"
Cohesion: 0.25
Nodes (8): Add role-based skills and workflow learning to Archipelago, Design, Example assignment for a paid app, First runtime slice, Implementation sequence and acceptance, Learn automatically without cloning skills, Reproduce the catalog, Research and current behavior

### Community 76 - "dashboard.js"
Cohesion: 0.09
Nodes (40): answer(), createChatView(), drawChat(), refreshComposer(), speak(), stopSpeaking(), stopVoice(), sync() (+32 more)

### Community 77 - "business-skills-rank.py"
Cohesion: 0.27
Nodes (7): active_lines(), canonical(), catalog(), expanded_roles(), expansion_map(), Bind the reviewed role map to exact GitHub files and render the catalog., source_skill()

### Community 78 - "commercial-pilot-input.ts"
Cohesion: 0.09
Nodes (46): account(), compare(), pilotUsage, readFile(), runCommercialPilot(), commercialPilot(), fulfillment(), read() (+38 more)

### Community 79 - "First launch and customer work, button by button"
Cohesion: 0.22
Nodes (9): Connect optional features only when needed, Create the first real audit, Explore another way to earn, First launch and customer work, button by button, Handle a correction or refund, Open the app, Run a funded implementation, Try the sample (+1 more)

### Community 80 - "Fleet setup ideas"
Cohesion: 0.50
Nodes (3): Fleet setup ideas, Shape, Verification evidence

### Community 81 - "Verify Archipelago"
Cohesion: 0.29
Nodes (7): Cleanup, Doctor, Drive, Evidence, Helpers, Launch, Verify Archipelago

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (73): AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig, ChildLifecycleEventRow (+65 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "memory/types.ts"
Cohesion: 0.20
Nodes (10): COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS, TurnClassificationRule (+2 more)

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
Cohesion: 0.13
Nodes (15): devDependencies, playwright, tsx, @types/node, @types/react, @types/react-dom, typescript, vitest (+7 more)

### Community 92 - "portfolio-surface-brief.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 93 - "src-dashboard-index-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 94 - "Research for the Archipelago revenue and launch plan"
Cohesion: 0.33
Nodes (6): Buyer, exports, and pricing, First launch and accessibility, Local evidence, Payment, delivery, and repeat operations, Questions the build and pilot must answer, Research for the Archipelago revenue and launch plan

### Community 95 - "loadHome"
Cohesion: 0.36
Nodes (10): checkDashboard(), checkOfficeSave(), keepFleetCurrent(), loadHome(), loadOfficeTasks(), paintOfficeSave(), resolveTask(), taskButton() (+2 more)

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "ContextManager"
Cohesion: 0.21
Nodes (4): OpenRouterClient, ContextManager, ChatMessage, InferenceResponse

### Community 99 - "Browse an agent workspace"
Cohesion: 0.40
Nodes (5): Browse an agent workspace, Driving it with Playwright and HTTP, Gotchas, How to get to it (user POV), Sub-features

### Community 100 - "launch.sh"
Cohesion: 0.50
Nodes (4): ARCHIPELAGO_OPEN_BROWSER, check_runtime(), PORT, launch.sh script

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 103 - "episodic.ts"
Cohesion: 0.22
Nodes (6): Database, deserializeEpisodic(), EpisodicMemoryManager, logger, reviewMemory(), EpisodicMemoryEntry

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 106 - "chief-of-staff-plan.md"
Cohesion: 0.17
Nodes (10): Build and verify in order, Chief of Staff first, Dashboard and settings, Ownership and decisions, What exists and what needs to change, Delivery order, How expansion should work, Profile and Settings layout (+2 more)

### Community 107 - "Commercial pilot design"
Cohesion: 0.33
Nodes (5): Choose the smallest build, Commercial pilot design, Measure the test without mistaking activity for sales, Research and commercial tests, Run the experiment

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 112 - "context.ts"
Cohesion: 0.22
Nodes (5): MAX_TOOL_RESULT_SIZE, summarizeTurns(), DEFAULT_TOKEN_BUDGET, InferenceClient, TokenBudget

### Community 114 - "agent-revenue-growth-plan.md"
Cohesion: 0.31
Nodes (4): Build in verifiable units, Data and ownership, Give Archipelago workers researched business playbooks, Research and constraints

### Community 117 - "bin"
Cohesion: 0.50
Nodes (4): bin, archipelago, automaton, conway-automaton

### Community 118 - "verify-dashboard-audit.mjs"
Cohesion: 0.29
Nodes (5): fixture, incoming, listeners, release, root

### Community 120 - "onlyBuiltDependencies"
Cohesion: 0.67
Nodes (3): pnpm, onlyBuiltDependencies, esbuild

### Community 123 - "repository"
Cohesion: 0.67
Nodes (3): repository, type, url

### Community 124 - "retrieval.ts"
Cohesion: 0.19
Nodes (7): MemoryBudgetManager, Database, logger, MemoryRetriever, DEFAULT_MEMORY_BUDGET, MemoryBudget, MemoryRetrievalResult

### Community 126 - "better-sqlite3"
Cohesion: 0.10
Nodes (23): better-sqlite3, createLocalAgent(), businessPlaybookCatalog(), proposalReview(), assets, createDashboardServer(), dashboardRunsEnabled(), handleRequest() (+15 more)

### Community 127 - "Report order payment gate"
Cohesion: 0.29
Nodes (6): Coverage and limits, Keep the check in sync, Property, Read failures, Report order payment gate, Run the check

### Community 128 - "working.ts"
Cohesion: 0.15
Nodes (10): estimateTokens(), estimateTurnTokens(), completeGoal(), setGoal(), Database, deserializeWorkingMemory(), logger, WorkingMemoryManager (+2 more)

### Community 129 - "Run the commercial pilot"
Cohesion: 0.40
Nodes (5): Deliver a funded implementation milestone, Measure contribution and earn a repeat order, Qualify a referral, Run the $299 audit, Run the commercial pilot

### Community 130 - "archipelago.sh"
Cohesion: 0.62
Nodes (6): fail(), install_dependencies(), is_node22(), node(), run_pnpm(), archipelago.sh script

### Community 131 - "backup-restore.mjs"
Cohesion: 0.35
Nodes (10): agentFiles, copyFleet(), fleetEntries(), add(), tree(), fleetFiles, fleetManifest(), main() (+2 more)

### Community 139 - "OpenRouter GLM 5.3 Flash cutover"
Cohesion: 0.50
Nodes (3): Implementation plan, OpenRouter GLM 5.3 Flash cutover, Routing decision

### Community 144 - "inbox-processing.test.ts"
Cohesion: 0.40
Nodes (3): claimInboxMessages(), getUnprocessedInboxCount(), resetInboxToReceived()

### Community 145 - "prove-mutation.mjs"
Cohesion: 0.40
Nodes (4): repository, restored, scratch, skillDirectory

### Community 146 - "Supplier price-change audit"
Cohesion: 0.50
Nodes (4): Follow-up draft, Forwardable offer, Sample for forwarding, Supplier price-change audit

### Community 148 - "deserializeModelRegistryRow"
Cohesion: 0.50
Nodes (4): deserializeModelRegistryRow(), modelRegistryGet(), modelRegistryGetAll(), modelRegistryGetAvailable()

### Community 150 - "Formal verification skill for report-order payment gate"
Cohesion: 0.50
Nodes (3): Formal verification skill for report-order payment gate, Framing, Results

### Community 152 - "deserializeAgentCacheRow"
Cohesion: 0.67
Nodes (3): agentCacheGet(), agentCacheGetValid(), deserializeAgentCacheRow()

### Community 154 - "deserializeWakeEventRow"
Cohesion: 0.67
Nodes (3): consumeNextWakeEvent(), deserializeWakeEventRow(), getUnconsumedWakeEvents()

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

### Community 156 - "deserializeMetricSnapshotRow"
Cohesion: 0.67
Nodes (3): deserializeMetricSnapshotRow(), metricsGetLatest(), metricsGetSnapshots()

### Community 157 - "deserializeOnchainTxRow"
Cohesion: 0.67
Nodes (3): deserializeOnchainTxRow(), onchainTxGetAll(), onchainTxGetByHash()

### Community 158 - "PolicyDecisionRow"
Cohesion: 0.67
Nodes (3): PolicyDecisionRow, PolicyAction, RiskLevel

## Knowledge Gaps
- **693 isolated node(s):** `skillDirectory`, `repository`, `scratch`, `restored`, `name` (+688 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **25 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `better-sqlite3` connect `better-sqlite3` to `working.ts`, `agent-service.ts`, `database.ts`, `backup-restore.mjs`, `credentials.ts`, `enhanced-retriever.ts`, `ingestion.ts`, `database-search-wildcard.test.ts`, `soul.test.ts`, `agentDirectory`, `task-graph.ts`, `orders.ts`, `openrouter.ts`, `spend-tracker.ts`, `MemoryIngestionPipeline`, `database-transactions.test.ts`, `semantic.ts`, `memory.test.ts`, `event-stream.ts`, `compression-engine.ts`, `local-config.ts`, `worker.ts`, `schema.ts`, `commercial-pilot-input.ts`, `episodic.ts`, `onlyBuiltDependencies`, `retrieval.ts`?**
  _High betweenness centrality (0.133) - this node is a cross-community bridge._
- **Why does `onlyBuiltDependencies` connect `onlyBuiltDependencies` to `better-sqlite3`?**
  _High betweenness centrality (0.054) - this node is a cross-community bridge._
- **Why does `pnpm` connect `onlyBuiltDependencies` to `package.json`?**
  _High betweenness centrality (0.054) - this node is a cross-community bridge._
- **What connects `skillDirectory`, `repository`, `scratch` to the rest of the system?**
  _693 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.03346901854364541 - nodes in this community are weakly interconnected._
- **Should `agent-service.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.10483870967741936 - nodes in this community are weakly interconnected._
- **Should `database-search-wildcard.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.13333333333333333 - nodes in this community are weakly interconnected._