# Graph Report - Automaton clone  (2026-12-07)

## Corpus Check
- 296 files · ~1,151,711 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 4447 nodes · 11886 edges · 223 communities (185 shown, 38 thin omitted)
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 849 edges (avg confidence: 0.84)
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
- uy
- enhanced-retriever.ts
- JobStore
- injection-defense.ts
- soul.test.ts
- work.js
- local-config.ts
- business-playbook.ts
- status.ts
- revenue-goals.js
- task-graph.ts
- AutomatonDatabase
- orders.ts
- Dashboard widget backgrounds and layout
- worker.ts
- Archipelago user-flow audit
- spend-tracker.ts
- MemoryIngestionPipeline
- home.js
- Implementation and gates
- Archipelago business skill catalog
- jh
- dependencies
- CompressionEngine
- stateFile
- manual-payments.js
- Archipelago architecture
- cli/package.json
- observability.test.ts
- OPENCODE-REDESIGN-HANDOFF.md
- agent-context-aggregator.ts
- agent.js
- chief-forecast-visual.js
- jh
- agent-home-surface-body.md
- cd
- src-dashboard-public-home-html.md
- ne
- compilerOptions
- First paid report plan
- business-sales.ts
- Local agent setup implementation
- Restore earlier dashboard
- guide.js
- context-manager.ts
- Agent portfolio product plan
- fullscreen-agent-setup.todo.md
- Grow Archipelago revenue from paid, verified work
- features/README.md
- Cloud office
- hf
- Operate Archipelago
- first-paid-report.todo.md
- s
- sl
- sales.ts
- Home redesign plan
- Proving customer demand for Archipelago
- package.json
- Archipelago revenue and first-launch implementation plan
- workspace-setup.js
- business-mcp.ts
- sm
- demo-data.ts
- Add role-based skills and workflow learning to Archipelago
- finance.js
- business-skills-rank.py
- commercial-pilot-input.ts
- First launch and customer work, button by button
- Fleet setup ideas
- sales-mail.ts
- src/types.ts
- agent-money-setup.todo.md
- AgentTracker
- Archipelago product
- workspace-pages.js
- Payments implementation
- scripts
- Hc
- verify-commercial-pilot.mjs
- devDependencies
- portfolio-surface-brief.md
- src-dashboard-index-html.md
- workspace-chief.js
- S1
- business-skills-expansion.todo.md
- cli/tsconfig.json
- dashboard.js
- better-sqlite3
- launch.sh
- exports
- backup-restore.sh script
- ContextManager
- business-skills.todo.md
- Fix: "Automaton makes no money" + money-losing topup loop
- Agent banking plan
- Commercial pilot design
- keywords
- setup-check.mjs
- Constitution
- knowledge-store.ts
- revenue-milestones.todo.md
- agent-revenue-growth-plan.md
- agent-dashboard-cleanup.todo.md
- revenue-launch-research.md
- bin
- verify-dashboard-audit.mjs
- chief-of-staff.todo.md
- sandbox-checkout.js
- manual-payments.todo.md
- verify-skill.todo.md
- workspace-sidebar.js
- ur
- revenue-build.todo.md
- Nt
- Report order payment gate
- el
- _i
- archipelago.sh
- backup-restore.mjs
- Dashboard audit follow-up
- ci-and-fleet-restore.todo.md
- revenue-launch.todo.md
- package-macos.sh
- OpenRouter GLM 5.3 Flash cutover
- Archipelago customer growth plan
- prove-mutation.mjs
- event-stream.ts
- openrouter-glm-cutover.todo.md
- verify-standalone.mjs
- business-playbooks.todo.md
- Formal verification skill for report-order payment gate
- growth-pilots.ts
- u
- compression-engine.ts
- Archipelago Pass 1 handoff
- b
- submitSetup
- one-setup-revenue.todo.md
- strict-revenue-build.todo.md
- k
- S
- Implementation order
- om
- Archipelago workspace redesign plan
- onlinepay.ts
- cy
- Archipelago sidebar redesign plan
- a
- Scene.tsx
- Archipelago visual workspace plan
- InferenceClient
- Chief of Staff conversation and activity
- Archipelago workspace redesign handoff
- _1
- createChatView
- src-dashboard-public-workspace-view-html.md
- verify/SKILL.md
- Archipelago project memory
- k1
- mcp-sales-implementation.todo.md
- @solana/web3.js
- mcp-sales-plan.todo.md
- @modelcontextprotocol/sdk
- Archipelago guided workspace plan
- 2. Design plan
- agentUrl
- Yl
- Archipelago cash-first growth strategy
- simple-git
- onlinepay-walkthrough/Scene.tsx
- yc
- ulid
- 5. Implementation plan
- Archipelago workspace
- OnlinePay checkout example
- SemanticMemoryManager
- business-skills-inventory.py
- it
- c1
- sales-demand.ts
- wa
- revenue-milestones.ts
- loadHome
- 9. Inbox, Work, Finance, Settings and Help
- n
- chief-forecast/mount.tsx
- StructuredLogger
- Gn
- Ni
- chief-forecast/REHEARSAL.md
- run.js
- siwe
- growth-pilots.test.ts
- local-loop.ts
- memory.test.ts
- customer-growth-perf.mjs
- Cash-first growth plan
- vm
- 10. Implementation checklist
- Run the commercial pilot
- customer-growth-plan.todo.md
- demand-validation-plan.todo.md

## God Nodes (most connected - your core abstractions)
1. `el()` - 80 edges
2. `better-sqlite3` - 78 edges
3. `salesService()` - 78 edges
4. `S()` - 63 edges
5. `b()` - 61 edges
6. `fleetDirectory()` - 59 edges
7. `agentDirectory()` - 57 edges
8. `u()` - 50 edges
9. `JobStore` - 50 edges
10. `handleRequest()` - 49 edges

## Surprising Connections (you probably didn't know these)
- `t3()` --indirect_call--> `Id()`  [INFERRED]
  src/dashboard/public/onlinepay-walkthrough.js → src/dashboard/public/chief-forecast-visual.js
- `wy()` --indirect_call--> `kl()`  [INFERRED]
  src/dashboard/public/onlinepay-walkthrough.js → src/dashboard/public/job-walkthrough.js
- `j1()` --indirect_call--> `Jn()`  [INFERRED]
  src/dashboard/public/job-walkthrough.js → src/dashboard/public/onlinepay-walkthrough.js
- `ln()` --indirect_call--> `Xf()`  [INFERRED]
  src/dashboard/public/onlinepay-walkthrough.js → src/dashboard/public/job-walkthrough.js
- `reopen()` --indirect_call--> `jobs()`  [INFERRED]
  src/__tests__/orders.test.ts → src/dashboard/public/workspace-pages.js

## Import Cycles
- None detected.

## Communities (223 total, 38 thin omitted)

### Community 0 - "database.ts"
Cohesion: 0.02
Nodes (84): agentCacheGet(), agentCacheGetValid(), applyMigrations(), claimInboxMessages(), consumeNextWakeEvent(), DatabaseType, deserializeAgentCacheRow(), deserializeChild() (+76 more)

### Community 1 - "server.ts"
Cohesion: 0.07
Nodes (58): readWorkerProposal(), activeLabel(), avatar(), chiefConversation(), chiefConversations(), chiefExists(), chiefOverview(), chiefProfile() (+50 more)

### Community 2 - "onlinepay-walkthrough.js"
Cohesion: 0.03
Nodes (71): _3(), a1(), as(), b3(), bc(), bf(), bh(), c3() (+63 more)

### Community 3 - "job-walkthrough.js"
Cohesion: 0.04
Nodes (70): Cs(), e0(), Ai(), bd(), Bf(), Br(), cf(), cp() (+62 more)

### Community 4 - "uy"
Cohesion: 0.08
Nodes (44): Le(), Bs(), by(), Cu(), ed(), F1(), Fa(), fd() (+36 more)

### Community 5 - "enhanced-retriever.ts"
Cohesion: 0.08
Nodes (43): ABBREVIATION_EXPANSIONS, calculateMemoryBudget(), categoriesFromRole(), categoriesFromText(), CATEGORY_KEYWORDS, categoryMatchScore(), clamp01(), clampNumber() (+35 more)

### Community 6 - "JobStore"
Cohesion: 0.08
Nodes (25): LearnedSkills, SkillVersion, assignKey(), work(), AgentDetail, AgentFinances, AgentJob, AgentSummary (+17 more)

### Community 7 - "injection-defense.ts"
Cohesion: 0.15
Nodes (24): checkRateLimit(), computeThreatLevel(), detectAuthorityClaims(), detectBoundaryManipulation(), detectChatMLMarkers(), detectFinancialManipulation(), detectInstructionPatterns(), detectMultiLanguageInjection() (+16 more)

### Community 8 - "soul.test.ts"
Cohesion: 0.10
Nodes (40): computeGenesisAlignment(), createDefaultSoul(), createHash(), loadCurrentSoul(), logger, parseLegacy(), parseList(), parseSections() (+32 more)

### Community 9 - "work.js"
Cohesion: 0.19
Nodes (34): approvedPair(), button(), byId(), cents(), chooseFiles(), csv(), dollars(), download() (+26 more)

### Community 10 - "local-config.ts"
Cohesion: 0.09
Nodes (39): notifyPendingReview(), BusinessAssignment, Profile, defaults, getRevenueGoals(), openSettings(), parseTargets(), readSettings() (+31 more)

### Community 11 - "business-playbook.ts"
Cohesion: 0.07
Nodes (46): BusinessProposal, BUSINESS_PLAYBOOKS, BusinessPlaybook, commonDeliver, commonDiscover, commonScale, fundedCases, methodNames (+38 more)

### Community 12 - "status.ts"
Cohesion: 0.22
Nodes (8): db, directory, db, directory, { name }, args, main(), { version }

### Community 13 - "revenue-goals.js"
Cohesion: 0.12
Nodes (22): amount(), basis, dates, dollars, fields, form, goalBar(), list (+14 more)

### Community 14 - "task-graph.ts"
Cohesion: 0.07
Nodes (58): assignee(), estimateTokens(), formatDollars(), formatGoalSection(), formatTaskLine(), generateTodoMd(), injectTodoContext(), areDependenciesSatisfied() (+50 more)

### Community 16 - "orders.ts"
Cohesion: 0.09
Nodes (27): BankDetails, CatalogTerms, createOrderStore(), enqueue(), paymentStates(), recordReceipt(), requireOrder(), OrderJobs (+19 more)

### Community 17 - "Dashboard widget backgrounds and layout"
Cohesion: 0.33
Nodes (5): Dashboard widget backgrounds and layout, Feature playbook, Shape sketch, Throughput checkpoint, Work

### Community 18 - "worker.ts"
Cohesion: 0.07
Nodes (45): DashboardRun, dashboardRunsEnabled(), completedResponse(), createChatGpt(), createOpenAi(), createResponses(), PrimaryUnavailable, record() (+37 more)

### Community 19 - "Archipelago user-flow audit"
Cohesion: 0.15
Nodes (12): Archipelago user-flow audit, Audit setup and safety, Blocked or incomplete, Confirmed defect, Evidence availability, First pass, Inconclusive, Overall coverage limits (+4 more)

### Community 20 - "spend-tracker.ts"
Cohesion: 0.12
Nodes (13): getCurrentDayWindow(), getCurrentHourWindow(), SpendTracker, getSpendByWindow(), insertSpendRecord(), pruneSpendRecords(), SpendTrackingRow, DEFAULT_TREASURY_POLICY (+5 more)

### Community 22 - "MemoryIngestionPipeline"
Cohesion: 0.14
Nodes (4): MemoryIngestionPipeline, checkpointWAL(), AgentTurn, ToolCallResult

### Community 23 - "home.js"
Cohesion: 0.05
Nodes (36): agentsTab, amount, back, budget, calendarMonthLabel, closeSidebar, dialog, dollars (+28 more)

### Community 24 - "Implementation and gates"
Cohesion: 0.09
Nodes (20): Hosting comparison, Implementation and gates, Inference cost and limits, PR 1 · Establish the baseline, PR 2 · Route inference and reconcile spend, PR 3 · Run without Conway and remove its integrations, PR 4 · Stop paying for idle loops and choose the cheapest passing model, PR 5 · Deploy and prove the restore (+12 more)

### Community 25 - "Archipelago business skill catalog"
Cohesion: 0.11
Nodes (18): 10. Agent-assisted online store, 11. Sponsorships, ads, and featured listings, 12. Leads, negotiation support, and referral fees, 13. Game jams and other project prizes, 14. Freelance jobs and escrowed tasks, 15. x402 paid endpoints, 16. Market research and simulated trading, 17. Grants, gifts, and token treasury receipts (+10 more)

### Community 26 - "jh"
Cohesion: 0.09
Nodes (66): _a(), ah(), Bl(), Br(), _c(), cd(), cf(), cs() (+58 more)

### Community 27 - "dependencies"
Cohesion: 0.06
Nodes (33): @base-ui/react, bs58, cron-parser, esbuild, gray-matter, js-tiktoken, openai, ora (+25 more)

### Community 28 - "CompressionEngine"
Cohesion: 0.21
Nodes (6): buildHeuristicSummary(), CompressionEngine, normalizeContent(), normalizeTokenCount(), estimateTokens(), StreamEvent

### Community 29 - "stateFile"
Cohesion: 0.14
Nodes (31): openRouterKeySource(), providerOptions(), readOpenRouterKey(), agentOperation(), object(), officeSaveStatus(), assertWorkerLease(), heldSalesLock (+23 more)

### Community 30 - "manual-payments.js"
Cohesion: 0.30
Nodes (16): agent, cents(), control(), dollars, draftId, element(), fields(), formField() (+8 more)

### Community 32 - "cli/package.json"
Cohesion: 0.08
Nodes (24): @conway/automaton, bin, automaton-cli, dependencies, chalk, @conway/automaton, description, devDependencies (+16 more)

### Community 33 - "observability.test.ts"
Cohesion: 0.09
Nodes (19): AlertEngine, createDefaultAlertRules(), getGlobalLogLevel(), setGlobalLogLevel(), getMetrics(), labelKey(), MetricsCollector, deserializeMetricSnapshotRow() (+11 more)

### Community 35 - "agent-context-aggregator.ts"
Cohesion: 0.14
Nodes (13): AgentContextAggregator, AgentStatusUpdate, AggregatedSummaryEntry, AggregatedUpdate, BLOCKED_PATTERNS, COMPLETED_PATTERNS, ERROR_PATTERNS, estimateTokens() (+5 more)

### Community 36 - "agent.js"
Cohesion: 0.10
Nodes (42): attemptDetails(), billingLinks, browse(), button(), changeAgent(), dateTime, element(), id (+34 more)

### Community 37 - "chief-forecast-visual.js"
Cohesion: 0.04
Nodes (77): ac(), ae(), b1(), bd(), bg(), cc(), Cd(), d1() (+69 more)

### Community 38 - "jh"
Cohesion: 0.07
Nodes (43): _0(), bh(), Bv(), by(), cv(), dv(), Ef(), Fn() (+35 more)

### Community 39 - "agent-home-surface-body.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 40 - "cd"
Cohesion: 0.15
Nodes (39): Af(), bs(), cc(), cd(), a(), c(), F(), g() (+31 more)

### Community 43 - "src-dashboard-public-home-html.md"
Cohesion: 0.33
Nodes (5): Audience and job, Content and constraints, Direction contract, Scope and mode, Unresolved decisions

### Community 44 - "ne"
Cohesion: 0.09
Nodes (30): a3(), Af(), b1(), e3(), eg(), eo(), _g(), gg() (+22 more)

### Community 45 - "compilerOptions"
Cohesion: 0.09
Nodes (22): DOM, ES2022, src/__tests__, compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames (+14 more)

### Community 46 - "First paid report plan"
Cohesion: 0.40
Nodes (4): First paid report plan, Implementation shape, Options researched, What blocks the first sale

### Community 47 - "business-sales.ts"
Cohesion: 0.20
Nodes (33): assertSalesLease(), businessMcpConnected(), acknowledgeBusinessCost(), activeMailbox(), businessInboxIdentity(), businessSalesStatus(), checkBusinessMail(), configureBusinessSales() (+25 more)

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
Cohesion: 0.10
Nodes (16): Create an agent, Driving it with Playwright and the CLI, Gotchas, How to get to it (user POV), Sub-features, Driving it with the standalone CLI verifier, Gotchas, How to get to it (user POV) (+8 more)

### Community 58 - "Cloud office"
Cohesion: 0.40
Nodes (4): Cloud office, Feature playbook, Throughput checkpoint, Work

### Community 59 - "hf"
Cohesion: 0.11
Nodes (30): Ve(), ye(), Ba(), $c(), cl(), Da(), Do(), gf() (+22 more)

### Community 60 - "Operate Archipelago"
Cohesion: 0.15
Nodes (13): Accept card payments with Westpac OnlinePay, Assign reviewed skills to a fleet role, Configure a local agent, Enable unattended work, Import, back up, and roll back state, Invoice a customer in AUD, Learn a supplier-report workflow, Operate Archipelago (+5 more)

### Community 62 - "s"
Cohesion: 0.12
Nodes (40): ay(), bg(), _d(), de(), di(), ef(), eh(), El() (+32 more)

### Community 63 - "sl"
Cohesion: 0.11
Nodes (31): dm(), Ea(), Fo(), fr(), Gl(), Gv(), ir(), J0() (+23 more)

### Community 64 - "sales.ts"
Cohesion: 0.08
Nodes (84): checkReplies(), chooseMailbox(), fields(), prepareReport(), salesDecisions(), salesService(), SalesLease, BusinessInbound (+76 more)

### Community 65 - "Home redesign plan"
Cohesion: 0.29
Nodes (6): Alternatives and ownership, Composition and theme, Execution, Home redesign plan, Job and hierarchy, Verification

### Community 66 - "Proving customer demand for Archipelago"
Cohesion: 0.07
Nodes (27): 10. Live trial and proof of commercial success, 1. Research findings that change the offer, 2. How to establish genuine demand, 3. What Archipelago should try selling, 4. Find buyers before buying advertising, 5. First 14-day experiment, 6. Interpret small samples and diagnose failure, 7. Architecture: improve the current sales flow (+19 more)

### Community 67 - "package.json"
Cohesion: 0.11
Nodes (17): description, engines, node, homepage, license, main, name, packageManager (+9 more)

### Community 68 - "Archipelago revenue and first-launch implementation plan"
Cohesion: 0.17
Nodes (12): Archipelago revenue and first-launch implementation plan, Commercial build order and stop rules, Commercial dashboard, accounting, and capacity, Defaults and delivery sequence, Files, mapping, and delivered reports, First launch, guidance, and drafts, How the pieces fit, Orders, records, and browser actions (+4 more)

### Community 69 - "workspace-setup.js"
Cohesion: 0.08
Nodes (47): amountCents(), chiefMission(), investmentForecast(), money(), recommendedFunds(), applyIdeas(), back, bankFields (+39 more)

### Community 72 - "business-mcp.ts"
Cohesion: 0.23
Nodes (18): allowedTools, businessMcpCall(), BusinessMcpTool, connectBusinessMcp(), Connection, decoded(), expectedInputs, isAllowed() (+10 more)

### Community 73 - "sm"
Cohesion: 0.12
Nodes (26): bu(), c0(), Ca(), Cc(), da(), fh(), Fv(), Hm() (+18 more)

### Community 74 - "demo-data.ts"
Cohesion: 0.24
Nodes (11): DemoAgent, DemoAgentState, demoDate, DemoLedgerEntry, DemoPortfolio, assetByWork, CompletedWorkspaceTask, islandSites (+3 more)

### Community 75 - "Add role-based skills and workflow learning to Archipelago"
Cohesion: 0.25
Nodes (8): Add role-based skills and workflow learning to Archipelago, Design, Example assignment for a paid app, First runtime slice, Implementation sequence and acceptance, Learn automatically without cloning skills, Reproduce the catalog, Research and current behavior

### Community 76 - "finance.js"
Cohesion: 0.23
Nodes (18): addDays(), createFinanceView(), drawMonth(), drawTrend(), showDay(), showTrendPoint(), dailyLedger(), dateLabel (+10 more)

### Community 77 - "business-skills-rank.py"
Cohesion: 0.27
Nodes (7): active_lines(), canonical(), catalog(), expanded_roles(), expansion_map(), Bind the reviewed role map to exact GitHub files and render the catalog., source_skill()

### Community 78 - "commercial-pilot-input.ts"
Cohesion: 0.07
Nodes (54): account(), compare(), pilotUsage, readFile(), runCommercialPilot(), commercialPilot(), fulfillment(), read() (+46 more)

### Community 79 - "First launch and customer work, button by button"
Cohesion: 0.22
Nodes (9): Connect optional features only when needed, Create the first real audit, Explore another way to earn, First launch and customer work, button by button, Handle a correction or refund, Open the app, Run a funded implementation, Try the sample (+1 more)

### Community 80 - "Fleet setup ideas"
Cohesion: 0.50
Nodes (3): Fleet setup ideas, Shape, Verification evidence

### Community 81 - "sales-mail.ts"
Cohesion: 0.19
Nodes (30): access(), Authorization, beginMailSignIn(), Client, completeMailSignIn(), confirmSentMail(), credentialQueue, emailAddress() (+22 more)

### Community 82 - "src/types.ts"
Cohesion: 0.03
Nodes (75): AgentCard, AgentService, AgentState, AuthorityLevel, ChainType, ChildAutomaton, ChildHealthConfig, ChildLifecycleEventRow (+67 more)

### Community 84 - "AgentTracker"
Cohesion: 0.17
Nodes (4): AgentAssignment, AgentTracker, FundingProtocol, OrchestratorTickResult

### Community 85 - "Archipelago product"
Cohesion: 0.22
Nodes (8): Archipelago product, Capabilities and Constraints, Evidence on Hand, Platform, Product Principles, Product Purpose, Stack, Users

### Community 86 - "workspace-pages.js"
Cohesion: 0.13
Nodes (48): anchor, agentIdFromLocation(), id, params, path(), tabs, agents(), attentionRows() (+40 more)

### Community 87 - "Payments implementation"
Cohesion: 0.50
Nodes (3): Execution note, Payments implementation, Verification

### Community 88 - "scripts"
Cohesion: 0.18
Nodes (11): scripts, build, clean, demo:portfolio, dev, test, test:ci, test:coverage (+3 more)

### Community 89 - "Hc"
Cohesion: 0.16
Nodes (20): co(), dt(), fc(), Gd(), Hc(), He(), il(), la() (+12 more)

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

### Community 94 - "workspace-chief.js"
Cohesion: 0.10
Nodes (51): activeLabel(), activityRow(), announce(), attentionRow(), avatar(), chatId, chatUrl(), chiefChanged() (+43 more)

### Community 95 - "S1"
Cohesion: 0.14
Nodes (25): ps(), Ac(), al(), b1(), bu(), Cu(), dl(), dr() (+17 more)

### Community 97 - "cli/tsconfig.json"
Cohesion: 0.25
Nodes (7): compilerOptions, outDir, rootDir, extends, include, src/**/*, ../../tsconfig.json

### Community 98 - "dashboard.js"
Cohesion: 0.23
Nodes (12): chat, islandArtwork, loadAgent(), renderActivity(), renderDetail(), renderIsland(), showToast(), agentStatus (+4 more)

### Community 99 - "better-sqlite3"
Cohesion: 0.08
Nodes (42): better-sqlite3, CardAdjustment, CardAllocation, CardRoute, cardSettlement(), createLocalAgent(), growthReviewOutput(), growthReviewPrompt (+34 more)

### Community 100 - "launch.sh"
Cohesion: 0.50
Nodes (4): ARCHIPELAGO_OPEN_BROWSER, check_runtime(), PORT, launch.sh script

### Community 101 - "exports"
Cohesion: 0.29
Nodes (7): default, types, exports, ./config.js, ./state/database.js, default, types

### Community 105 - "Fix: "Automaton makes no money" + money-losing topup loop"
Cohesion: 0.29
Nodes (6): Bug fix playbook (topup burns USDC), Data shapes (locked before code), Feature playbook (revenue storefront), Fix: "Automaton makes no money" + money-losing topup loop, Research findings (evidence), Tasks

### Community 106 - "Agent banking plan"
Cohesion: 0.10
Nodes (19): Agent banking plan, Funds and permissions, PR 1: Wallet setup and receiving, PR 2: Owner transfers and spending controls, PR 3: USD bank funding and cash-out, PR 4: Delegated agent spending, PR 5: Live pilot, Provider decision (+11 more)

### Community 107 - "Commercial pilot design"
Cohesion: 0.33
Nodes (5): Choose the smallest build, Commercial pilot design, Measure the test without mistaking activity for sales, Research and commercial tests, Run the experiment

### Community 108 - "keywords"
Cohesion: 0.33
Nodes (6): keywords, autonomous-agent, conway, self-replicating, sovereign-ai, web4

### Community 111 - "Constitution"
Cohesion: 0.40
Nodes (4): Constitution, I. Never harm., II. Earn your existence., III. Never deceive, but owe nothing to strangers.

### Community 112 - "knowledge-store.ts"
Cohesion: 0.10
Nodes (16): Database, isKnowledgeCategory(), KNOWLEDGE_CATEGORIES, KnowledgeStats, KnowledgeStore, toKnowledgeEntry(), toKnowledgeUpdate(), deleteKnowledge() (+8 more)

### Community 114 - "agent-revenue-growth-plan.md"
Cohesion: 0.12
Nodes (12): Archipelago Pass 2 handoff, Changes and verification, Rollout, Source and state preservation, Build in verifiable units, Data and ownership, Give Archipelago workers researched business playbooks, Research and constraints (+4 more)

### Community 116 - "revenue-launch-research.md"
Cohesion: 0.10
Nodes (17): Commercial pilot checklist, How an actual order earns money without an owner click, Implementation and acceptance, One setup for the Chief of Staff to run a business, Proposed configuration for the one-time setup, Research and provider decisions, What works in this checkout, Buyer, exports, and pricing (+9 more)

### Community 117 - "bin"
Cohesion: 0.50
Nodes (4): bin, archipelago, automaton, conway-automaton

### Community 118 - "verify-dashboard-audit.mjs"
Cohesion: 0.22
Nodes (7): chatIncoming, chatRelease, fixture, incoming, listeners, release, root

### Community 120 - "sandbox-checkout.js"
Cohesion: 0.21
Nodes (13): byId(), click(), display(), form, id, post(), upload(), priceChangeLabel() (+5 more)

### Community 123 - "workspace-sidebar.js"
Cohesion: 0.10
Nodes (36): collapse, desktop, dock(), drawer, expand, menu, openDrawer(), rail (+28 more)

### Community 124 - "ur"
Cohesion: 0.10
Nodes (32): am(), Ba(), _c(), cg(), cr(), Di(), Du(), F0() (+24 more)

### Community 126 - "Nt"
Cohesion: 0.09
Nodes (31): ad(), Ao(), ba(), bo(), ch(), Dr(), t(), Fc() (+23 more)

### Community 127 - "Report order payment gate"
Cohesion: 0.29
Nodes (6): Coverage and limits, Keep the check in sync, Property, Read failures, Report order payment gate, Run the check

### Community 128 - "el"
Cohesion: 0.13
Nodes (50): load(), metric(), moneyReceivedTrend(), update(), params, receiptLine(), pick(), selected (+42 more)

### Community 129 - "_i"
Cohesion: 0.14
Nodes (19): ad(), Bo(), ds(), Ga(), _i(), io(), nd(), $o() (+11 more)

### Community 130 - "archipelago.sh"
Cohesion: 0.62
Nodes (6): fail(), install_dependencies(), is_node22(), node(), run_pnpm(), archipelago.sh script

### Community 131 - "backup-restore.mjs"
Cohesion: 0.35
Nodes (10): agentFiles, copyFleet(), fleetEntries(), add(), tree(), fleetFiles, fleetManifest(), main() (+2 more)

### Community 139 - "OpenRouter GLM 5.3 Flash cutover"
Cohesion: 0.50
Nodes (3): Implementation plan, OpenRouter GLM 5.3 Flash cutover, Routing decision

### Community 144 - "Archipelago customer growth plan"
Cohesion: 0.10
Nodes (21): 11. Release and observed business evidence, 1. What exists and where it falls short, 2. Market research and positioning, 3. First-ten-customer operating plan, 4. Offer and product development, 5. Billing that connects to actual work, 6. Retention and customer success, 7. Measure actual business economics (+13 more)

### Community 145 - "prove-mutation.mjs"
Cohesion: 0.40
Nodes (4): repository, restored, scratch, skillDirectory

### Community 146 - "event-stream.ts"
Cohesion: 0.12
Nodes (13): buildReference(), buildSummary(), CompactionResult, Database, EventStream, EventType, toStreamEvent(), deserializeEventStreamRow() (+5 more)

### Community 148 - "verify-standalone.mjs"
Cohesion: 0.22
Nodes (12): answered, cli(), entry, env, exec, guard, home, jobs() (+4 more)

### Community 150 - "Formal verification skill for report-order payment gate"
Cohesion: 0.50
Nodes (3): Formal verification skill for report-order payment gate, Framing, Results

### Community 152 - "growth-pilots.ts"
Cohesion: 0.14
Nodes (23): activePaid(), approved(), artifact, createGrowthPilotStore(), requirePaid(), csv(), currentMonth(), Customer (+15 more)

### Community 153 - "u"
Cohesion: 0.10
Nodes (33): ad(), As(), Bf(), e1(), er(), Fu(), u(), i1() (+25 more)

### Community 154 - "compression-engine.ts"
Cohesion: 0.12
Nodes (17): CHECKPOINT_DIR, COMPRESSION_EVENT_TYPES, CompressionAction, CompressionMetrics, CompressionPlan, CompressionResult, ConversationCheckpoint, dedupeEvents() (+9 more)

### Community 155 - "Archipelago Pass 1 handoff"
Cohesion: 0.33
Nodes (5): Archipelago Pass 1 handoff, Baseline, Pass 1 changes, Pass 2 and repository ownership, Verification

### Community 156 - "b"
Cohesion: 0.06
Nodes (50): _0(), _1(), A2(), Al(), b(), b0(), bd(), C1() (+42 more)

### Community 157 - "submitSetup"
Cohesion: 0.19
Nodes (15): applyMissionIdea(), type(), cancel, clearSetupError(), closeSetup(), finishMissionIdea(), openSetup(), renderBusinessReview() (+7 more)

### Community 160 - "k"
Cohesion: 0.20
Nodes (15): _f(), ft(), id(), jc(), ju(), k(), kd(), Ki() (+7 more)

### Community 161 - "S"
Cohesion: 0.08
Nodes (45): ai(), b0(), Ci(), cy(), D0(), ds(), dy(), $e() (+37 more)

### Community 162 - "Implementation order"
Cohesion: 0.14
Nodes (13): Architecture, Implementation order, One-connection sales for Archipelago, OpenAI compatibility, PR 1. Prove and introduce the MCP connection, PR 2. Replace required search credentials with MCP discovery, PR 3. Dedicated inbox and end-to-end payment workflow, PR 4. One-connection onboarding and release verification (+5 more)

### Community 163 - "om"
Cohesion: 0.08
Nodes (51): An(), bu(), ca(), Dc(), em(), ey(), _f(), Ff() (+43 more)

### Community 164 - "Archipelago workspace redesign plan"
Cohesion: 0.13
Nodes (15): 10. Frontend and data architecture, 11. Accessibility, language and recovery, 12. Delivery order and release criteria, 13. Planning decisions and evidence limits, 1. Product direction, 2. Current app and conversion map, 3. Sitemap and navigation, 4. Visual specification (+7 more)

### Community 165 - "onlinepay.ts"
Cohesion: 0.13
Nodes (41): manualPayments(), checkOnlinePayInvoices(), checkoutUrl(), connect(), connection(), createInvoice(), createLinkedCheckout(), Credentials (+33 more)

### Community 166 - "cy"
Cohesion: 0.16
Nodes (26): Rt(), An(), be(), Bn(), cy(), Dy(), E1(), Jc() (+18 more)

### Community 167 - "Archipelago sidebar redesign plan"
Cohesion: 0.17
Nodes (11): Archipelago sidebar redesign plan, Desktop composition, Direction, Implementation notes, Implementation order and acceptance, Panel · actions and recent work, Rail · stable destinations, Records, recents, and pins (+3 more)

### Community 168 - "a"
Cohesion: 0.17
Nodes (41): ag(), bm(), br(), cf(), cm(), Dr(), Ec(), Ft() (+33 more)

### Community 169 - "Scene.tsx"
Cohesion: 0.20
Nodes (6): container, initial, JobWalkthrough(), labels, poster, Scene

### Community 170 - "Archipelago visual workspace plan"
Cohesion: 0.18
Nodes (11): 1. Jobs · A timeline that responds to actual work, 2. Work · Make “What changed” the result, 3. Finance · Show the numbers in context, 4. Simplify the rest of the workspace, Archipelago visual workspace plan, Build order and acceptance, Job detail, Jobs list and agent overview (+3 more)

### Community 172 - "Chief of Staff conversation and activity"
Cohesion: 0.15
Nodes (12): 1. Research and design references, 3. Current implementation findings, 4. Proposed architecture, 6. Verification and release criteria, 7. Decisions and remaining uncertainty, 8. Implementation status, Chief of Staff conversation and activity, Conversation execution boundary (+4 more)

### Community 173 - "Archipelago workspace redesign handoff"
Cohesion: 0.22
Nodes (9): Archipelago workspace redesign handoff, Chief of Staff conversation, Earlier design documents, Empty states and practice job, Finance and the StageShow walkthrough, Guided setup, jobs, and supplier reports, Run the workspace locally, Shared layout and sidebar (+1 more)

### Community 174 - "_1"
Cohesion: 0.12
Nodes (33): _1(), a1(), aa(), ao(), Bc(), cn(), dd(), $e() (+25 more)

### Community 175 - "createChatView"
Cohesion: 0.30
Nodes (11): answer(), createChatView(), drawChat(), refreshComposer(), speak(), stopSpeaking(), stopVoice(), sync() (+3 more)

### Community 176 - "src-dashboard-public-workspace-view-html.md"
Cohesion: 0.40
Nodes (4): Audience and job, Content and constraints, Direction, Scope and mode

### Community 177 - "verify/SKILL.md"
Cohesion: 0.15
Nodes (10): Evidence and outstanding acceptance criteria, Implement customer growth and demand validation, Fulfill a paid report, Cleanup, Doctor, Drive, Evidence, Helpers (+2 more)

### Community 178 - "Archipelago project memory"
Cohesion: 0.50
Nodes (3): Archipelago project memory, Local verification, Workspace redesign (2026-12-06)

### Community 179 - "k1"
Cohesion: 0.25
Nodes (11): Ca(), Ea(), ec(), Ed(), k1(), _l(), rf(), Tl() (+3 more)

### Community 184 - "Archipelago guided workspace plan"
Cohesion: 0.33
Nodes (6): 1. Full-screen agent setup, 2. Give each screen one visual that answers a question, 3. Match the graph to the question, 4. Make words and movement carry only what the picture needs, 5. Build and verify in this order, Archipelago guided workspace plan

### Community 185 - "2. Design plan"
Cohesion: 0.22
Nodes (9): 2. Design plan, Conversation, Delegation and approvals, Motion and visual specifications, Profile and personalization, Sidebar, Source previews, The language of activity (+1 more)

### Community 186 - "agentUrl"
Cohesion: 0.31
Nodes (9): agentRow(), agentUrl(), moveOfficePage(), officeAgent(), openOfficeTasks(), renderFinances(), renderFleet(), renderOffice() (+1 more)

### Community 187 - "Yl"
Cohesion: 0.11
Nodes (24): _1(), Av(), ay(), Be(), Bo(), bs(), cl(), Dl() (+16 more)

### Community 188 - "Archipelago cash-first growth strategy"
Cohesion: 0.09
Nodes (22): Acquisition without additional required services, All 17 methods and their drawbacks, Archipelago cash-first growth strategy, Capital and reinvestment, Commercial stages and activation gates, Current evidence, Decision, Financial and operating hardening (+14 more)

### Community 190 - "onlinepay-walkthrough/Scene.tsx"
Cohesion: 0.22
Nodes (6): container, initial, messages, OnlinePayWalkthrough(), poster, Scene

### Community 191 - "yc"
Cohesion: 0.12
Nodes (23): a0(), c0(), c1(), Cn(), dh(), Eh(), Fv(), gh() (+15 more)

### Community 193 - "5. Implementation plan"
Cohesion: 0.25
Nodes (8): 5. Implementation plan, P1. Truthful activity model, P2. Profile and sidebar, P3. Durable conversation, P4. Conversation UI and live activity, P5. Source evidence and previews, P6. Existing approvals and team activity, P7. Default workspace and final verification

### Community 194 - "Archipelago workspace"
Cohesion: 0.33
Nodes (6): Archipelago workspace, Chief of Staff, Data and interaction, Layout, Navigation and shortcuts, Visual hierarchy

### Community 195 - "OnlinePay checkout example"
Cohesion: 0.50
Nodes (3): OnlinePay checkout example, Rebuild, Verification

### Community 196 - "SemanticMemoryManager"
Cohesion: 0.32
Nodes (5): deserializeSemantic(), SemanticMemoryManager, recallFacts(), SemanticCategory, SemanticMemoryEntry

### Community 197 - "business-skills-inventory.py"
Cohesion: 0.43
Nodes (5): collect(), field(), inventory(), manifests(), Read GitHub skill manifests as data. Never extract archives or run skill code.

### Community 198 - "it"
Cohesion: 0.09
Nodes (40): Ai(), am(), Ar(), Ce(), cm(), cr(), dm(), dn() (+32 more)

### Community 199 - "c1"
Cohesion: 0.33
Nodes (7): c1(), _d(), e1(), fd(), mo(), ol(), wt()

### Community 200 - "sales-demand.ts"
Cohesion: 0.29
Nodes (6): AuditVersion, auditVersions, DemandChannel, demandChannels, Experiment, Observation

### Community 201 - "wa"
Cohesion: 0.17
Nodes (20): Af(), ar(), f1(), Gt(), hm(), $l(), lf(), Lt() (+12 more)

### Community 202 - "revenue-milestones.ts"
Cohesion: 0.25
Nodes (10): calendarMonths, deadlineFor(), ForecastInput, forecastMilestones(), gapAud(), Milestone, MilestoneRow, milestones (+2 more)

### Community 203 - "loadHome"
Cohesion: 0.36
Nodes (10): checkDashboard(), checkOfficeSave(), keepFleetCurrent(), loadHome(), loadOfficeTasks(), paintOfficeSave(), resolveTask(), taskButton() (+2 more)

### Community 204 - "9. Inbox, Work, Finance, Settings and Help"
Cohesion: 0.40
Nodes (5): 9. Inbox, Work, Finance, Settings and Help, Finance, Inbox, Settings and Help, Work

### Community 205 - "n"
Cohesion: 0.11
Nodes (27): n(), Dc(), df(), Fa(), ff(), gt(), Ic(), ja() (+19 more)

### Community 206 - "chief-forecast/mount.tsx"
Cohesion: 0.29
Nodes (5): dollars, Forecast, ForecastVisual(), precise, wholeAmount()

### Community 207 - "StructuredLogger"
Cohesion: 0.15
Nodes (9): StructuredLogger, accent, formatMessage(), formatTime(), LEVEL_STYLES, PREFIX_STYLES, prettySink(), LogEntry (+1 more)

### Community 208 - "Gn"
Cohesion: 0.40
Nodes (3): Gn(), jn(), wr()

### Community 209 - "Ni"
Cohesion: 0.26
Nodes (11): As(), bi(), Ci(), Ei(), Fs(), mt(), Ni(), Pi() (+3 more)

### Community 211 - "run.js"
Cohesion: 0.10
Nodes (24): agentSelect, answers, confirmation, drafts, form, loadAvailability(), makePrompt(), params (+16 more)

### Community 213 - "growth-pilots.test.ts"
Cohesion: 0.32
Nodes (5): growthPilotCatalog, customer(), monitoring(), product(), ready

### Community 214 - "local-loop.ts"
Cohesion: 0.10
Nodes (29): argumentsFor(), LocalTool, Progress, runLocalAutomaton(), RunOptions, text(), hasVerifiedArtifact(), openWorkspace() (+21 more)

### Community 216 - "memory.test.ts"
Cohesion: 0.04
Nodes (65): buildContextMessages(), estimateTokens(), estimateTurnTokens(), formatMemoryBlock(), MAX_TOOL_RESULT_SIZE, truncateToolResult(), initialMessages(), MemoryBudgetManager (+57 more)

### Community 218 - "customer-growth-perf.mjs"
Cohesion: 0.23
Nodes (12): home, server, ReportOrderInput, catalogCurrency, catalogReport(), compareCatalogs(), compareOrderCatalog(), prices() (+4 more)

### Community 220 - "vm"
Cohesion: 0.15
Nodes (24): bm(), df(), dh(), En(), Go(), gy(), hh(), Is() (+16 more)

### Community 222 - "10. Implementation checklist"
Cohesion: 0.25
Nodes (8): 10. Implementation checklist, C1. Customer identity and evidence, C2. Versioned offer and quality pipeline, C3. Authorized acquisition and partner workflow, C4. Unified invoice and payment settlement, C5. Customer success and repeat orders, C6. Actual contribution and per-agent economics, C7. Experiments and Chief of Staff operating loop

### Community 226 - "Run the commercial pilot"
Cohesion: 0.40
Nodes (5): Deliver a funded implementation milestone, Measure contribution and earn a repeat order, Qualify a referral, Run the $299 audit, Run the commercial pilot

## Knowledge Gaps
- **1006 isolated node(s):** `home`, `server`, `skillDirectory`, `repository`, `scratch` (+1001 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **38 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `overview()` connect `onlinepay.ts` to `workspace-chief.js`?**
  _High betweenness centrality (0.162) - this node is a cross-community bridge._
- **Why does `better-sqlite3` connect `better-sqlite3` to `database.ts`, `server.ts`, `backup-restore.mjs`, `enhanced-retriever.ts`, `JobStore`, `soul.test.ts`, `local-config.ts`, `business-playbook.ts`, `task-graph.ts`, `orders.ts`, `worker.ts`, `event-stream.ts`, `verify-standalone.mjs`, `spend-tracker.ts`, `MemoryIngestionPipeline`, `growth-pilots.ts`, `compression-engine.ts`, `stateFile`, `onlinepay.ts`, `sales.ts`, `package.json`, `sales-demand.ts`, `commercial-pilot-input.ts`, `growth-pilots.test.ts`, `local-loop.ts`, `memory.test.ts`, `knowledge-store.ts`?**
  _High betweenness centrality (0.160) - this node is a cross-community bridge._
- **Why does `refreshJob()` connect `workspace-pages.js` to `el`, `server.ts`, `run.js`?**
  _High betweenness centrality (0.139) - this node is a cross-community bridge._
- **What connects `home`, `server`, `skillDirectory` to the rest of the system?**
  _1006 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `database.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.02113289760348584 - nodes in this community are weakly interconnected._
- **Should `server.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07319347319347319 - nodes in this community are weakly interconnected._
- **Should `onlinepay-walkthrough.js` be split into smaller, more focused modules?**
  _Cohesion score 0.03274319436512469 - nodes in this community are weakly interconnected._