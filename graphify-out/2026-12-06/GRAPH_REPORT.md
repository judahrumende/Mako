# Graph Report - Automaton clone  (2026-12-06)

## Corpus Check
- 265 files · ~1,077,343 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 3995 nodes · 10506 edges · 220 communities (186 shown, 34 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 822 edges (avg confidence: 0.84)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `1ad6e13a`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- database.ts
- server.ts
- onlinepay-walkthrough.js
- job-walkthrough.js
- a
- enhanced-retriever.ts
- JobStore
- injection-defense.ts
- soul.test.ts
- work.js
- fleetDirectory
- business-playbook.ts
- status.ts
- revenue-goals.js
- task-graph.ts
- AutomatonDatabase
- better-sqlite3
- Dashboard widget backgrounds and layout
- worker.ts
- Archipelago user-flow audit
- spend-tracker.ts
- MemoryIngestionPipeline
- home.js
- Implementation and gates
- Archipelago business skill catalog
- om
- dependencies
- CompressionEngine
- local-loop.ts
- manual-payments.js
- Archipelago architecture
- cli/package.json
- MetricsCollector
- OPENCODE-REDESIGN-HANDOFF.md
- agent-context-aggregator.ts
- agent.js
- chief-forecast-visual.js
- schema.ts
- agent-home-surface-body.md
- cd
- src-dashboard-public-home-html.md
- .addEventListener
- compilerOptions
- First paid report plan
- observability.test.ts
- Local agent setup implementation
- Restore earlier dashboard
- guide.js
- context-manager.ts
- Agent portfolio product plan
- fullscreen-agent-setup.todo.md
- Grow Archipelago revenue from paid, verified work
- features/README.md
- Cloud office
- ff
- Operate Archipelago
- first-paid-report.todo.md
- it
- Agent banking plan
- sales.ts
- Home redesign plan
- workspace-reads.ts
- package.json
- Archipelago revenue and first-launch implementation plan
- workspace-setup.js
- local-config.ts
- Nt
- demo-data.ts
- Add role-based skills and workflow learning to Archipelago
- dashboard.js
- business-skills-rank.py
- commercial-pilot-input.ts
- First launch and customer work, button by button
- Fleet setup ideas
- fix-guide.js
- src/types.ts
- agent-money-setup.todo.md
- AgentTracker
- Archipelago product
- workspace-pages.js
- Payments implementation
- scripts
- k
- verify-commercial-pilot.mjs
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- Research for the Archipelago revenue and launch plan
- S1
- business-skills-expansion.todo.md
- cli/tsconfig.json
- Ni
- Browse an agent workspace
- launch.sh
- exports
- backup-restore.sh script
- ContextManager
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- chief-of-staff-plan.md
- Commercial pilot design
- keywords
- setup-check.mjs
- Constitution
- memory.test.ts
- revenue-milestones.todo.md
- agent-revenue-growth-plan.md
- agent-dashboard-cleanup.todo.md
- revenue-launch-research.md
- bin
- verify-dashboard-audit.mjs
- chief-of-staff.todo.md
- run.js
- manual-payments.todo.md
- verify-skill.todo.md
- workspace-sidebar.js
- ur
- revenue-build.todo.md
- _1
- Report order payment gate
- episodic.ts
- _i
- archipelago.sh
- backup-restore.mjs
- Dashboard audit follow-up
- ci-and-fleet-restore.todo.md
- revenue-launch.todo.md
- package-macos.sh
- OpenRouter GLM 5.3 Flash cutover
- jh
- prove-mutation.mjs
- event-stream.ts
- openrouter-glm-cutover.todo.md
- verify-standalone.mjs
- business-playbooks.todo.md
- Formal verification skill for report-order payment gate
- workspace-ui.js
- it
- compression-engine.ts
- Archipelago Pass 1 handoff
- t
- py
- one-setup-revenue.todo.md
- strict-revenue-build.todo.md
- el
- fm
- task-graph.test.ts
- workspace-shell.js
- Archipelago workspace redesign plan
- onlinepay.ts
- workspace-agent.js
- Archipelago sidebar redesign plan
- u
- Scene.tsx
- Archipelago visual workspace plan
- ingestion.ts
- ld
- Archipelago workspace redesign handoff
- cy
- business-skills-inventory.py
- src-dashboard-public-workspace-view-html.md
- Verify Archipelago
- Archipelago project memory
- vy
- react-dom
- @solana/web3.js
- tailwindcss
- @types/better-sqlite3
- Archipelago guided workspace plan
- S
- LearnedSkills
- .addEventListener
- b
- attention.ts
- onlinepay-walkthrough/Scene.tsx
- Run the commercial pilot
- yc
- wa
- Archipelago workspace
- OnlinePay checkout example
- retrieval.ts
- em
- Lt
- KnowledgeStore
- working.ts
- RelationshipMemoryManager
- revenue-milestones.ts
- loadHome
- 9. Inbox, Work, Finance, Settings and Help
- Archipelago
- chief-forecast/mount.tsx
- memory/types.ts
- workspace-sales.js
- context.ts
- chief-forecast/REHEARSAL.md
- rs
- Hc
- ze
- role-skills.ts
- pretty-sink.ts
- Gn
- zu
- la
- nn

## God Nodes (most connected - your core abstractions)
1. `better-sqlite3` - 64 edges
2. `S()` - 63 edges
3. `b()` - 61 edges
4. `el()` - 56 edges
5. `fleetDirectory()` - 52 edges
6. `u()` - 50 edges
7. `jh()` - 48 edges
8. `JobStore` - 48 edges
9. `AutomatonDatabase` - 48 edges
10. `k()` - 46 edges

## Surprising Connections (you probably didn't know these)
- `ym()` --indirect_call--> `Ya()`  [INFERRED]
  src/dashboard/public/chief-forecast-visual.js → src/dashboard/public/onlinepay-walkthrough.js
- `j1()` --indirect_call--> `Jn()`  [INFERRED]
  src/dashboard/public/job-walkthrough.js → src/dashboard/public/onlinepay-walkthrough.js
- `ln()` --indirect_call--> `Xf()`  [INFERRED]
  src/dashboard/public/onlinepay-walkthrough.js → src/dashboard/public/job-walkthrough.js
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → src/dashboard/public/workspace-pages.js
- `AgentFinances` --calls--> `withFinance()`  [EXTRACTED]
  src/dashboard/agent-service.ts → src/manual-finance.ts

## Import Cycles
- None detected.

## Communities (220 total, 34 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.02
Nodes (70): agentCacheGet(), agentCacheGetValid(), applyMigrations(), checkpointWAL(), claimInboxMessages(), consumeNextWakeEvent(), createDatabase(), DatabaseType (+62 more)

### Community 1 - "server.ts"
Cohesion: 0.09
Nodes (41): businessPlaybookCatalog(), proposalReview(), agentPagePattern, assets, dashboardRunsEnabled(), handleRequest(), jobPagePattern, proposalPagePattern (+33 more)

### Community 2 - "onlinepay-walkthrough.js"
Cohesion: 0.03
Nodes (97): Id(), _1(), _3(), a1(), A2(), Ao(), b0(), b3() (+89 more)

### Community 3 - "job-walkthrough.js"
Cohesion: 0.03
Nodes (71): Cs(), e0(), Ai(), bd(), Bf(), Bo(), Br(), Ca() (+63 more)

### Community 4 - "a"
Cohesion: 0.12
Nodes (63): am(), bg(), Bs(), cf(), _d(), dd(), de(), di() (+55 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.10
Nodes (34): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+26 more)

### Community 6 - "JobStore"
Cohesion: 0.07
Nodes (35): SkillVersion, work(), ProposalApproval, AgentDetail, AgentFinances, AgentJob, AgentSummary, CreateAgentPayload (+27 more)

### Community 7 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.10
Nodes (41): createLogger(), computeGenesisAlignment(), createDefaultSoul(), createHash(), loadCurrentSoul(), logger, parseLegacy(), parseList() (+33 more)

### Community 9 - "work.js"
Cohesion: 0.19
Nodes (34): approvedPair(), button(), byId(), cents(), chooseFiles(), csv(), dollars(), download() (+26 more)

### Community 10 - "fleetDirectory"
Cohesion: 0.12
Nodes (41): hasVerifiedArtifact(), openWorkspace(), entries(), locate(), notifyPendingReview(), agentOperation(), browseWorkspace(), object() (+33 more)

### Community 11 - "business-playbook.ts"
Cohesion: 0.09
Nodes (41): BusinessProposal, BUSINESS_PLAYBOOKS, BusinessPlaybook, commonDeliver, commonDiscover, commonScale, fundedCases, methodNames (+33 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "revenue-goals.js"
Cohesion: 0.12
Nodes (22): amount(), basis, dates, dollars, fields, form, goalBar(), list (+14 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.15
Nodes (27): areDependenciesSatisfied(), assignTask(), blockDependentsForFailedTask(), buildLocalReferenceMap(), completeTask(), CycleTask, decomposeGoal(), DecomposeTaskInput (+19 more)

### Community 16 - "better-sqlite3"
Cohesion: 0.07
Nodes (35): better-sqlite3, BankDetails, Budget, cents(), financeStore(), Purchase, Receipt, text() (+27 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "worker.ts"
Cohesion: 0.08
Nodes (41): openRouterKeySource(), providerOptions(), readOpenRouterKey(), assignKey(), DashboardRun, chiefPlaybookInstructions(), formatBusinessAssignment(), completedResponse() (+33 more)

### Community 19 - "Archipelago user-flow audit"
Cohesion: 0.15
Nodes (12): Archipelago user-flow audit, Audit setup and safety, Blocked or incomplete, Confirmed defect, Evidence availability, First pass, Inconclusive, Overall coverage limits (+4 more)

### Community 20 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.16
Nodes (3): MemoryIngestionPipeline, AgentTurn, ToolCallResult

### Community 23 - "home.js"
Cohesion: 0.05
Nodes (51): agentsTab, amount, applyMissionIdea(), type(), back, budget, calendarMonthLabel, cancel (+43 more)

### Community 24 - "Implementation and gates"
Cohesion: 0.09
Nodes (20): Hosting comparison, Implementation and gates, Inference cost and limits, PR 1 · Establish the baseline, PR 2 · Route inference and reconcile spend, PR 3 · Run without Conway and remove its integrations, PR 4 · Stop paying for idle loops and choose the cheapest passing model, PR 5 · Deploy and prove the restore (+12 more)

### Community 25 - "Archipelago business skill catalog"
Cohesion: 0.11
Nodes (18): 10. Agent-assisted online store, 11. Sponsorships, ads, and featured listings, 12. Leads, negotiation support, and referral fees, 13. Game jams and other project prizes, 14. Freelance jobs and escrowed tasks, 15. x402 paid endpoints, 16. Market research and simulated trading, 17. Grants, gifts, and token treasury receipts (+10 more)

### Community 26 - "om"
Cohesion: 0.21
Nodes (21): Dc(), Fh(), g0(), $h(), Ha(), om(), pt(), qn() (+13 more)

### Community 27 - "dependencies"
Cohesion: 0.06
Nodes (33): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+25 more)

### Community 28 - "CompressionEngine"
Cohesion: 0.23
Nodes (6): buildHeuristicSummary(), CompressionEngine, normalizeContent(), normalizeTokenCount(), estimateTokens(), StreamEvent

### Community 29 - "local-loop.ts"
Cohesion: 0.14
Nodes (24): buildContextMessages(), formatMemoryBlock(), truncateToolResult(), argumentsFor(), LocalTool, Progress, runLocalAutomaton(), initialMessages() (+16 more)

### Community 30 - "manual-payments.js"
Cohesion: 0.30
Nodes (16): agent, cents(), control(), dollars, draftId, element(), fields(), formField() (+8 more)

### Community 32 - "cli/package.json"
Cohesion: 0.08
Nodes (24): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, description, devDependencies (+16 more)

### Community 33 - "MetricsCollector"
Cohesion: 0.13
Nodes (11): AlertEngine, createDefaultAlertRules(), getMetrics(), labelKey(), MetricsCollector, AlertEvent, AlertRule, AlertSeverity (+3 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.14
Nodes (30): attemptDetails(), billingLinks, browse(), button(), changeAgent(), dateTime, element(), id (+22 more)

### Community 37 - "chief-forecast-visual.js"
Cohesion: 0.03
Nodes (89): ac(), ad(), ae(), As(), b1(), bd(), bg(), Bv() (+81 more)

### Community 38 - "schema.ts"
Cohesion: 0.06
Nodes (26): Database, KNOWLEDGE_CATEGORIES, KnowledgeStats, toKnowledgeUpdate(), deleteKnowledge(), deserializeKnowledgeStoreRow(), getKnowledgeByCategory(), insertKnowledge() (+18 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "cd"
Cohesion: 0.13
Nodes (47): Af(), ao(), bs(), cd(), a(), c(), F(), g() (+39 more)

### Community 43 - "src-dashboard-public-home-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 44 - ".addEventListener"
Cohesion: 0.07
Nodes (33): kl(), a3(), Af(), b1(), Dr(), e3(), eg(), _g() (+25 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (22): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+14 more)

### Community 46 - "First paid report plan"
Cohesion: 0.40
Nodes (4): First paid report plan, Implementation shape, Options researched, What blocks the first sale

### Community 47 - "observability.test.ts"
Cohesion: 0.13
Nodes (12): getGlobalLogLevel(), setGlobalLogLevel(), StructuredLogger, deserializeMetricSnapshotRow(), metricsGetLatest(), metricsGetSnapshots(), metricsInsertSnapshot(), metricsPruneOld() (+4 more)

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

### Community 55 - "features/README.md"
Cohesion: 0.12
Nodes (12): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features, Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV) (+4 more)

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "ff"
Cohesion: 0.10
Nodes (39): Ve(), Ba(), $c(), c1(), cl(), _d(), Da(), df() (+31 more)

### Community 60 - "Operate Archipelago"
Cohesion: 0.15
Nodes (13): Accept card payments with Westpac OnlinePay, Assign reviewed skills to a fleet role, Configure a local agent, Enable unattended work, Import, back up, and roll back state, Invoice a customer in AUD, Learn a supplier-report workflow, Operate Archipelago (+5 more)

### Community 62 - "it"
Cohesion: 0.11
Nodes (36): Ai(), Ar(), Ce(), ch(), cm(), dn(), eu(), Gl() (+28 more)

### Community 63 - "Agent banking plan"
Cohesion: 0.22
Nodes (9): Agent banking plan, Funds and permissions, PR 1: Wallet setup and receiving, PR 2: Owner transfers and spending controls, PR 3: USD bank funding and cash-out, PR 4: Delegated agent spending, PR 5: Live pilot, Provider decision (+1 more)

### Community 64 - "sales.ts"
Cohesion: 0.09
Nodes (72): checkReplies(), fields(), prepareReport(), salesDecisions(), salesService(), issueCatalogOrder(), addSalesLead(), approvedSalesOrder() (+64 more)

### Community 65 - "Home redesign plan"
Cohesion: 0.29
Nodes (6): Alternatives and ownership, Composition and theme, Execution, Home redesign plan, Job and hierarchy, Verification

### Community 66 - "workspace-reads.ts"
Cohesion: 0.23
Nodes (11): fleetIds(), groupFilters, JobCursor, JobGroup, JobRow, readAgent(), workspaceJob(), workspaceJobPreviews() (+3 more)

### Community 67 - "package.json"
Cohesion: 0.11
Nodes (17): description, engines, node, homepage, license, main, name, packageManager (+9 more)

### Community 68 - "Archipelago revenue and first-launch implementation plan"
Cohesion: 0.17
Nodes (12): Archipelago revenue and first-launch implementation plan, Commercial build order and stop rules, Commercial dashboard, accounting, and capacity, Defaults and delivery sequence, Files, mapping, and delivered reports, First launch, guidance, and drafts, How the pieces fit, Orders, records, and browser actions (+4 more)

### Community 69 - "workspace-setup.js"
Cohesion: 0.08
Nodes (46): amountCents(), chiefMission(), investmentForecast(), money(), recommendedFunds(), applyIdeas(), back, bankFields (+38 more)

### Community 72 - "local-config.ts"
Cohesion: 0.13
Nodes (16): BusinessAssignment, createLocalAgent(), createDashboardServer(), startDashboardServer(), legacyDirectory(), AgentConfig, createConfiguredAgent(), integer() (+8 more)

### Community 73 - "Nt"
Cohesion: 0.09
Nodes (36): ad(), ba(), Ca(), da(), fh(), Fr(), Fu(), Fv() (+28 more)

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
Cohesion: 0.07
Nodes (56): account(), compare(), pilotUsage, readFile(), runCommercialPilot(), commercialPilot(), fulfillment(), read() (+48 more)

### Community 79 - "First launch and customer work, button by button"
Cohesion: 0.22
Nodes (9): Connect optional features only when needed, Create the first real audit, Explore another way to earn, First launch and customer work, button by button, Handle a correction or refund, Open the app, Run a funded implementation, Try the sample (+1 more)

### Community 80 - "Fleet setup ideas"
Cohesion: 0.50
Nodes (3): Fleet setup ideas, Shape, Verification evidence

### Community 81 - "fix-guide.js"
Cohesion: 0.31
Nodes (12): diagnose(), fixNotice(), node(), noticeFor(), openFixGuide(), check(), openSteps(), render() (+4 more)

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (75): PolicyDecisionRow, AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig (+67 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "workspace-pages.js"
Cohesion: 0.20
Nodes (35): agents(), attentionRows(), checklist(), help(), home(), inbox(), jobGroups, jobRow() (+27 more)

### Community 87 - "Payments implementation"
Cohesion: 0.50
Nodes (3): Execution note, Payments implementation, Verification

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 89 - "k"
Cohesion: 0.16
Nodes (20): fc(), ft(), He(), id(), il(), k(), Ki(), la() (+12 more)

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

### Community 95 - "S1"
Cohesion: 0.11
Nodes (33): ps(), Ac(), al(), b1(), bu(), Cu(), dd(), dl() (+25 more)

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "Ni"
Cohesion: 0.26
Nodes (11): As(), bi(), Ci(), Ei(), Fs(), mt(), Ni(), Pi() (+3 more)

### Community 99 - "Browse an agent workspace"
Cohesion: 0.33
Nodes (5): Browse an agent workspace, Driving it with Playwright and HTTP, Gotchas, How to get to it (user POV), Sub-features

### Community 100 - "launch.sh"
Cohesion: 0.50
Nodes (4): ARCHIPELAGO_OPEN_BROWSER, check_runtime(), PORT, launch.sh script

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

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

### Community 112 - "memory.test.ts"
Cohesion: 0.10
Nodes (19): Database, deserializeProcedural(), logger, ProceduralMemoryManager, Database, deserializeSemantic(), logger, SemanticMemoryManager (+11 more)

### Community 114 - "agent-revenue-growth-plan.md"
Cohesion: 0.18
Nodes (8): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation, Build in verifiable units, Data and ownership, Give Archipelago workers researched business playbooks, Research and constraints

### Community 116 - "revenue-launch-research.md"
Cohesion: 0.14
Nodes (11): Commercial pilot checklist, How an actual order earns money without an owner click, Implementation and acceptance, One setup for the Chief of Staff to run a business, Proposed configuration for the one-time setup, Research and provider decisions, What works in this checkout, Follow-up draft (+3 more)

### Community 117 - "bin"
Cohesion: 0.50
Nodes (4): bin, archipelago, automaton, conway-automaton

### Community 118 - "verify-dashboard-audit.mjs"
Cohesion: 0.29
Nodes (5): fixture, incoming, listeners, release, root

### Community 120 - "run.js"
Cohesion: 0.11
Nodes (23): agentSelect, answers, confirmation, drafts, form, loadAvailability(), makePrompt(), params (+15 more)

### Community 123 - "workspace-sidebar.js"
Cohesion: 0.18
Nodes (24): openDrawer(), initializeSidebar(), changeSaved(), group(), itemLink(), openSearch(), pinControl(), refresh() (+16 more)

### Community 124 - "ur"
Cohesion: 0.13
Nodes (28): am(), Ba(), Bf(), _c(), cg(), Di(), Du(), F0() (+20 more)

### Community 126 - "_1"
Cohesion: 0.09
Nodes (40): _1(), a1(), aa(), Bc(), cn(), cs(), Dc(), $e() (+32 more)

### Community 127 - "Report order payment gate"
Cohesion: 0.29
Nodes (6): Coverage and limits, Keep the check in sync, Property, Read failures, Report order payment gate, Run the check

### Community 128 - "episodic.ts"
Cohesion: 0.24
Nodes (5): Database, deserializeEpisodic(), EpisodicMemoryManager, logger, EpisodicMemoryEntry

### Community 129 - "_i"
Cohesion: 0.11
Nodes (23): ye(), ad(), ds(), Ga(), _i(), io(), ju(), nd() (+15 more)

### Community 130 - "archipelago.sh"
Cohesion: 0.62
Nodes (6): fail(), install_dependencies(), is_node22(), node(), run_pnpm(), archipelago.sh script

### Community 131 - "backup-restore.mjs"
Cohesion: 0.35
Nodes (10): agentFiles, copyFleet(), fleetEntries(), add(), tree(), fleetFiles, fleetManifest(), main() (+2 more)

### Community 139 - "OpenRouter GLM 5.3 Flash cutover"
Cohesion: 0.50
Nodes (3): Implementation plan, OpenRouter GLM 5.3 Flash cutover, Routing decision

### Community 144 - "jh"
Cohesion: 0.10
Nodes (44): _a(), ah(), Bl(), Br(), cd(), cs(), Do(), Dt() (+36 more)

### Community 145 - "prove-mutation.mjs"
Cohesion: 0.40
Nodes (4): repository, restored, scratch, skillDirectory

### Community 146 - "event-stream.ts"
Cohesion: 0.13
Nodes (12): buildReference(), buildSummary(), CompactionResult, Database, EventStream, EventType, toStreamEvent(), deserializeEventStreamRow() (+4 more)

### Community 148 - "verify-standalone.mjs"
Cohesion: 0.22
Nodes (12): answered, cli(), entry, env, exec, guard, home, jobs() (+4 more)

### Community 150 - "Formal verification skill for report-order payment gate"
Cohesion: 0.50
Nodes (3): Formal verification skill for report-order payment gate, Framing, Results

### Community 152 - "workspace-ui.js"
Cohesion: 0.18
Nodes (16): byId(), click(), display(), form, id, post(), upload(), changeKinds (+8 more)

### Community 153 - "it"
Cohesion: 0.15
Nodes (20): a0(), bs(), ca(), _f(), Ff(), it(), $l(), _m() (+12 more)

### Community 154 - "compression-engine.ts"
Cohesion: 0.11
Nodes (18): CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionMetrics, CompressionPlan, CompressionResult, ConversationCheckpoint, dedupeEvents() (+10 more)

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

### Community 156 - "t"
Cohesion: 0.10
Nodes (29): _0(), Al(), An(), bd(), be(), bo(), Ci(), Dy() (+21 more)

### Community 157 - "py"
Cohesion: 0.15
Nodes (13): by(), cr(), Fa(), g1(), h1(), k0(), py(), q1() (+5 more)

### Community 160 - "el"
Cohesion: 0.18
Nodes (31): load(), metric(), moneyReceivedTrend(), update(), params, receiptLine(), pick(), selected (+23 more)

### Community 161 - "fm"
Cohesion: 0.08
Nodes (51): ai(), b0(), Ci(), cm(), $e(), Ef(), En(), Es() (+43 more)

### Community 162 - "task-graph.test.ts"
Cohesion: 0.13
Nodes (17): injectTodoContext(), createGoal(), getGoalProgress(), goalRowToGoal(), TaskNode, TaskResult, insertGoal(), insertTask() (+9 more)

### Community 163 - "workspace-shell.js"
Cohesion: 0.15
Nodes (13): collapse, desktop, dock(), drawer, expand, menu, rail, restoreDrawer() (+5 more)

### Community 164 - "Archipelago workspace redesign plan"
Cohesion: 0.13
Nodes (15): 10. Frontend and data architecture, 11. Accessibility, language and recovery, 12. Delivery order and release criteria, 13. Planning decisions and evidence limits, 1. Product direction, 2. Current app and conversion map, 3. Sitemap and navigation, 4. Visual specification (+7 more)

### Community 165 - "onlinepay.ts"
Cohesion: 0.18
Nodes (25): checkOnlinePayInvoices(), checkoutUrl(), connect(), connection(), createInvoice(), Credentials, endpoints, identifier() (+17 more)

### Community 166 - "workspace-agent.js"
Cohesion: 0.22
Nodes (8): anchor, agentIdFromLocation(), id, params, path(), tabs, quiet, setCurrent()

### Community 167 - "Archipelago sidebar redesign plan"
Cohesion: 0.17
Nodes (11): Archipelago sidebar redesign plan, Desktop composition, Direction, Implementation notes, Implementation order and acceptance, Panel · actions and recent work, Rail · stable destinations, Records, recents, and pins (+3 more)

### Community 168 - "u"
Cohesion: 0.11
Nodes (61): ag(), bh(), bm(), br(), cf(), dm(), Dr(), Ec() (+53 more)

### Community 169 - "Scene.tsx"
Cohesion: 0.20
Nodes (6): container, initial, JobWalkthrough(), labels, poster, Scene

### Community 170 - "Archipelago visual workspace plan"
Cohesion: 0.18
Nodes (11): 1. Jobs · A timeline that responds to actual work, 2. Work · Make “What changed” the result, 3. Finance · Show the numbers in context, 4. Simplify the rest of the workspace, Archipelago visual workspace plan, Build order and acceptance, Job detail, Jobs list and agent overview (+3 more)

### Community 171 - "ingestion.ts"
Cohesion: 0.14
Nodes (14): EnhancedQuery, EnhancedRetriever, isRecord(), toOptionalString(), toStringArray(), Contradiction, Database, ERROR_PATTERNS (+6 more)

### Community 172 - "ld"
Cohesion: 0.17
Nodes (13): gs(), Hd(), Ic(), jc(), ld(), Md(), Oc(), Pt() (+5 more)

### Community 173 - "Archipelago workspace redesign handoff"
Cohesion: 0.25
Nodes (8): Archipelago workspace redesign handoff, Earlier design documents, Empty states and practice job, Finance and the StageShow walkthrough, Guided setup, jobs, and supplier reports, Run the workspace locally, Shared layout and sidebar, Verification

### Community 174 - "cy"
Cohesion: 0.22
Nodes (19): Rt(), Bn(), cy(), Hu(), Jc(), jr(), m1(), mf() (+11 more)

### Community 175 - "business-skills-inventory.py"
Cohesion: 0.43
Nodes (5): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code.

### Community 176 - "src-dashboard-public-workspace-view-html.md"
Cohesion: 0.40
Nodes (4): Audience and job, Content and constraints, Direction, Scope and mode

### Community 177 - "Verify Archipelago"
Cohesion: 0.29
Nodes (7): Cleanup, Doctor, Drive, Evidence, Helpers, Launch, Verify Archipelago

### Community 178 - "Archipelago project memory"
Cohesion: 0.50
Nodes (3): Archipelago project memory, Local verification, Workspace redesign (2026-12-06)

### Community 179 - "vy"
Cohesion: 0.20
Nodes (18): bm(), df(), En(), gy(), Is(), ks(), Lo(), Lr() (+10 more)

### Community 184 - "Archipelago guided workspace plan"
Cohesion: 0.33
Nodes (6): 1. Full-screen agent setup, 2. Give each screen one visual that answers a question, 3. Match the graph to the question, 4. Make words and movement carry only what the picture needs, 5. Build and verify in this order, Archipelago guided workspace plan

### Community 185 - "S"
Cohesion: 0.07
Nodes (51): _0(), by(), cv(), cy(), Ea(), Fn(), Fo(), fr() (+43 more)

### Community 187 - ".addEventListener"
Cohesion: 0.11
Nodes (23): Av(), ay(), Bo(), cl(), cr(), Go(), hr(), jr() (+15 more)

### Community 188 - "b"
Cohesion: 0.10
Nodes (36): Le(), b(), Cu(), ed(), F0(), F1(), fd(), gr() (+28 more)

### Community 189 - "attention.ts"
Cohesion: 0.33
Nodes (9): assignee(), estimateTokens(), formatDollars(), formatGoalSection(), formatTaskLine(), generateTodoMd(), getTasksByGoal(), GoalRow (+1 more)

### Community 190 - "onlinepay-walkthrough/Scene.tsx"
Cohesion: 0.22
Nodes (6): container, initial, messages, OnlinePayWalkthrough(), poster, Scene

### Community 191 - "Run the commercial pilot"
Cohesion: 0.40
Nodes (5): Deliver a funded implementation milestone, Measure contribution and earn a repeat order, Qualify a referral, Run the $299 audit, Run the commercial pilot

### Community 192 - "yc"
Cohesion: 0.09
Nodes (24): _1(), ar(), Be(), c0(), c1(), Cn(), dh(), Dl() (+16 more)

### Community 193 - "wa"
Cohesion: 0.35
Nodes (14): Af(), f1(), Gt(), hm(), Lt(), mf(), Nf(), nm() (+6 more)

### Community 194 - "Archipelago workspace"
Cohesion: 0.40
Nodes (5): Archipelago workspace, Data and interaction, Layout, Navigation and shortcuts, Visual hierarchy

### Community 195 - "OnlinePay checkout example"
Cohesion: 0.50
Nodes (3): OnlinePay checkout example, Rebuild, Verification

### Community 196 - "retrieval.ts"
Cohesion: 0.19
Nodes (7): MemoryBudgetManager, Database, logger, MemoryRetriever, DEFAULT_MEMORY_BUDGET, MemoryBudget, MemoryRetrievalResult

### Community 197 - "em"
Cohesion: 0.11
Nodes (24): An(), bu(), d1(), em(), fy(), g1(), Gc(), Ht() (+16 more)

### Community 198 - "Lt"
Cohesion: 0.27
Nodes (16): as(), bf(), c3(), d3(), ei(), f3(), g3(), h3() (+8 more)

### Community 199 - "KnowledgeStore"
Cohesion: 0.31
Nodes (4): isKnowledgeCategory(), KnowledgeStore, toKnowledgeEntry(), addKnowledge()

### Community 200 - "working.ts"
Cohesion: 0.14
Nodes (11): estimateTokens(), estimateTurnTokens(), completeGoal(), reviewMemory(), setGoal(), Database, deserializeWorkingMemory(), logger (+3 more)

### Community 201 - "RelationshipMemoryManager"
Cohesion: 0.23
Nodes (5): Database, deserializeRelationship(), logger, RelationshipMemoryManager, RelationshipMemoryEntry

### Community 202 - "revenue-milestones.ts"
Cohesion: 0.25
Nodes (10): calendarMonths, deadlineFor(), ForecastInput, forecastMilestones(), gapAud(), Milestone, MilestoneRow, milestones (+2 more)

### Community 203 - "loadHome"
Cohesion: 0.18
Nodes (19): agentRow(), agentUrl(), checkDashboard(), checkOfficeSave(), keepFleetCurrent(), loadHome(), loadOfficeTasks(), moveOfficePage() (+11 more)

### Community 204 - "9. Inbox, Work, Finance, Settings and Help"
Cohesion: 0.40
Nodes (5): 9. Inbox, Work, Finance, Settings and Help, Finance, Inbox, Settings and Help, Work

### Community 205 - "Archipelago"
Cohesion: 0.40
Nodes (4): Archipelago, License, Local dashboard and invoices, Start with an offline fixture

### Community 206 - "chief-forecast/mount.tsx"
Cohesion: 0.29
Nodes (5): dollars, Forecast, ForecastVisual(), precise, wholeAmount()

### Community 207 - "memory/types.ts"
Cohesion: 0.18
Nodes (11): classifyTurn(), COMMUNICATION_TOOLS, DEFAULT_INGESTION_CONFIG, ERROR_KEYWORDS, MAINTENANCE_TOOLS, MemoryIngestionConfig, PRODUCTIVE_TOOLS, STRATEGIC_TOOLS (+3 more)

### Community 208 - "workspace-sales.js"
Cohesion: 0.56
Nodes (10): action(), connectionPanels(), external(), field(), form(), leadPanel(), load(), perform() (+2 more)

### Community 209 - "context.ts"
Cohesion: 0.22
Nodes (5): MAX_TOOL_RESULT_SIZE, summarizeTurns(), DEFAULT_TOKEN_BUDGET, InferenceClient, TokenBudget

### Community 211 - "rs"
Cohesion: 0.20
Nodes (10): D0(), ds(), Et(), hl(), In(), Pi(), qh(), Re() (+2 more)

### Community 212 - "Hc"
Cohesion: 0.36
Nodes (9): co(), dt(), Gd(), Hc(), Pa(), Pd(), pl(), Ta() (+1 more)

### Community 213 - "ze"
Cohesion: 0.25
Nodes (7): ay(), hf(), Kv(), mh(), p1(), Tc(), ze()

### Community 214 - "role-skills.ts"
Cohesion: 0.46
Nodes (7): ApprovedSkill, object(), pinSkillRole(), roleForAgent(), sha256(), skill(), string()

### Community 215 - "pretty-sink.ts"
Cohesion: 0.43
Nodes (6): accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink()

### Community 216 - "Gn"
Cohesion: 0.40
Nodes (3): Gn(), jn(), wr()

### Community 217 - "zu"
Cohesion: 0.50
Nodes (4): m3(), ue(), e(), zu()

## Knowledge Gaps
- **848 isolated node(s):** `skillDirectory`, `repository`, `scratch`, `restored`, `name` (+843 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **34 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `jobs()` connect `workspace-pages.js` to `el`, `better-sqlite3`?**
  _High betweenness centrality (0.341) - this node is a cross-community bridge._
- **Why does `reopen()` connect `better-sqlite3` to `workspace-pages.js`?**
  _High betweenness centrality (0.341) - this node is a cross-community bridge._
- **Why does `better-sqlite3` connect `better-sqlite3` to `episodic.ts`, `server.ts`, `database.ts`, `backup-restore.mjs`, `enhanced-retriever.ts`, `JobStore`, `soul.test.ts`, `fleetDirectory`, `business-playbook.ts`, `task-graph.ts`, `worker.ts`, `event-stream.ts`, `verify-standalone.mjs`, `spend-tracker.ts`, `compression-engine.ts`, `task-graph.test.ts`, `onlinepay.ts`, `schema.ts`, `ingestion.ts`, `attention.ts`, `sales.ts`, `workspace-reads.ts`, `package.json`, `retrieval.ts`, `local-config.ts`, `RelationshipMemoryManager`, `working.ts`, `commercial-pilot-input.ts`, `role-skills.ts`, `memory.test.ts`?**
  _High betweenness centrality (0.288) - this node is a cross-community bridge._
- **What connects `skillDirectory`, `repository`, `scratch` to the rest of the system?**
  _848 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.023870967741935485 - nodes in this community are weakly interconnected._
- **Should `server.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.09250693802035152 - nodes in this community are weakly interconnected._
- **Should `onlinepay-walkthrough.js` be split into smaller, more focused modules?**
  _Cohesion score 0.02699662542182227 - nodes in this community are weakly interconnected._