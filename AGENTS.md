# Archipelago project memory

## Chief-first operation

Archipelago exists to earn revenue on the owner's behalf. The Chief coordinates
permitted work, Workers and follow-up automatically while the local server runs.
The owner's primary experience is setup, observation, and genuine decisions.
Retain spending limits, permissions, settlement gates and duplicate-safe recovery.
For onboarding, Home, navigation, agent observation or fleet pause changes, read
`AUTOPILOT-OWNER-EXPERIENCE.md`, the approved owner experience contract.

## Cloud UI (2026-12-12)

Follow [ANIMATION.md](ANIMATION.md) for dashboard and library motion, interruption and recording checks.

`design-reference/cloud-library/` supersedes earlier visual guidance. Read its
README and inspect the running reference. Use `src/dashboard/public/cloud.css`
for shared roles and `cloud-{chat,setup,fleet,work}.css` for route adaptations.
Keep the original halftone artwork, shared `--chat-glass` on all conversation
surfaces and `.cloud-plan` only for real progress. Run the disposable matrix
with `node --import tsx scripts/verify-cloud.mjs` and `PLAYWRIGHT_ENGINE=webkit`.

Reuse `design-reference/library/` components first. Read its README and
`docs/design-system-implementation.md` before dashboard edits. Use the actual
DOM helpers or React islands, never gallery fixtures or lookalikes. Rebuild
with `pnpm build:workspace` and verify the affected route in both themes.
The December 10 kit at `design-reference/archipelago-design-system/` supplies
the underlying tokens and layout. It supersedes the older
color, typography, component and Agents layout guidance in `DESIGN-SPEC.md`
and `OPENCODE-REDESIGN-HANDOFF.md`. Keep the runtime and permissions guidance.

The current product is Archipelago, a private local agent workspace. Read
`OPENCODE-REDESIGN-HANDOFF.md`, `DESIGN.md`, and `DESIGN-SPEC.md` before frontend
work. The attached AI workspace specification is saved as `DESIGN-SPEC.md`
because this filesystem is case-insensitive. Apply the relevant chapters and
verify against section 13. Current source owns routes, permissions, and
real behavior.

- The dashboard is server-rendered HTML with vanilla browser ES modules and
  CSS, served by `src/dashboard/server.ts`. React mounts StageShow and the
  composer, staged recents removal and isolated owner demo islands.
- `src/dashboard/workspace-shell.ts` owns shared navigation and page wrapping.
  In `src/dashboard/public/`, `workspace-theme.css` owns tokens, `workspace.css`
  owns layout, `workspace-shell.js` owns responsive drawer behavior,
  `workspace-sidebar.js` owns search/pins/recents, and `workspace-ui.js` owns
  shared UI, status, empty-state and comparison rendering.
- Use the kit's generated `--ac-*` tokens and the shared role mapping in
  `workspace-theme.css`, Geist, the SF Mono fallback stack, and neutral
  primary controls. `workspace-theme.js` resolves the saved System, Light,
  or Dark preference before paint and defaults to Dark. Default to the 68 px
  rail, 54 px at 800 px and drawer at 650 px. Dock shortcuts from 1100 px.
  Preserve keyboard focus and the scrolling body position.
- `workspace-pages.js` renders Home, Jobs, Inbox, Settings and Help and
  mounts `workspace-agents.js` at `/agents`. The Agents route observes the
  fleet; retain existing scoped conversation and review links. The inspector
  docks at 1200 px; below that width it opens as a drawer.
  `workspace-agent.js` adapts agent detail; `run.js` handles real job launch;
  `work.js` handles supplier comparisons and orders; `workspace-finance.js`
  handles finance. Server-side workspace reads live in `src/jobs/workspace-reads.ts`.
- Empty fleet: “You don’t have any agents yet.” and “Set up an agent” linking
  to `/agents/new`. Distinguish load failures from confirmed empty results.
  Keep actual records visible and do not add sample promotions or placeholder
  records to ordinary workspace views.
- The explicit practice flow is `/jobs/walkthrough` → `/work?view=sample` →
  `/api/work/sample`, using two supplied files; no agent, provider key or
  payment is needed. Old `/jobs/new?mode=demo` redirects unless recovering
  a pending real run. StageShow source is `scripts/stageshow/job-walkthrough/`;
  regenerate bundled assets with scene changes, support Replay/reduced motion.
- `workspace-setup.js` implements guided full-screen agent/Chief of Staff
  setup and Worker proposal approval. `/agents/new` redirects a confirmed empty
  fleet to four-stage Autopilot setup: Connect, Invest, Enable, Launch. Both AI
  connections are required for guided launch. Banking and spending save
  explicitly through `/api/payments`; they remain saved if
  agent setup is exited. Banking is manual transfer, not a live bank connection.
  Only nonsecret agent drafts persist in session storage; exclude bank details
  and API keys. Keep real job review, request recovery and paid-action checks.
  The agent Money tab is available for editing saved banking and spending.
- Chief of Staff instructions are generated internally from the final saved
  funds and policy in `public/chief-forecast.js`. The forecast is an illustrative
  90-day AUD scenario, not historical demand or guaranteed earnings. It uses
  a hypothetical AUD 299 audit with an AUD 10 operating contingency, up to one
  paid audit per month, and zero receipts when no customers buy. Recommend
  one allowance plus the current reserve rounded up to AUD 5 (AUD 20 with
  the default AUD 10 reserve). Preserve already configured funds, including
  explicit zero. Editing the investment or starting funds updates the same
  draft. The actual StageShow Chart and Count are bundled from
  `scripts/stageshow/chief-forecast/` and react to the live values.
- New guided agents prefer OpenAI's official Sign in with ChatGPT plan-sharing
  flow for text replies. `Start Archipelago.command` initiates official browser
  consent once on first native launch when no connection exists. Reuse the saved
  connection on later launches and offer reconnection in Settings.
  `src/inference/chatgpt-session.ts` handles loopback OAuth with PKCE, signed
  identity validation, account-specific model discovery and serialized refresh.
  The private fleet session, API key and host ID files are excluded from
  backups. `src/inference/chatgpt.ts` uses the public streaming Responses API
  for both providers. `src/inference/approved-model-spending.ts` resolves
  saved approved monetary limits for execution and Delegation.
  `provider-capabilities.ts` resolves the shared model and authorized-work
  availability for Chief and Worker controls. Authorized
  conversation work, automatic Jobs and Subagents require the capped
  `gpt-6-luna` API. Reserve paid usage using the token-count endpoint and
  a conservative published Standard rate before dispatch. Default caps
  per agent are USD 10 per UTC calendar month and USD 0.02/request.
  Separately approved business-plan spending ceilings remain in effect
  until the owner approves a new plan.
  Default text replies may fall back to the approved API after a clear
  subscription rejection or confirmed pre-dispatch unavailability. Explicit
  model selections do not fall back. Never retry an ambiguous charged request
  or switch bounded work to unreserved subscription usage. Subscription requests record tokens
  and leave cash charges unconfirmed until reconciled; the owner controls
  additional credits in ChatGPT Settings. New dual-provider agents queue
  a bounded initial review that waits for the API connection. The running dashboard
  dispatches due work under agent-scoped worker locks and a fleet capacity
  limit in `dispatch-lock.ts`. Shared provider account changes and ChatGPT
  refreshes use separate locks. Standalone legacy
  ChatGPT agents have no paid authority. Existing OpenRouter agents, legacy
  CLI and fixture paths remain supported; real guided setup uses ChatGPT.
- Westpac OnlinePay hosted payment links live at `/finance?tab=checkout`.
  `src/dashboard/onlinepay.ts` uses the documented OnlinePay Checkout and
  eCommerce APIs, with separate test/live merchant records, exact card
  capture checks, and periodic reconciliation while the dashboard runs.
  Merchant invoice records are stored in `onlinepay.db`; private credentials
  are in `onlinepay-credentials.db` and excluded from fleet backups.
  Live invoice creation requires `ARCHIPELAGO_ONLINEPAY_LIVE=1` and explicit
  owner approval. Neither test nor live card capture credits the bank ledger
  or queues a report job; actual bank settlement is still a distinct gate.
  The walkthrough is explicitly an illustration; source lives in
  `scripts/stageshow/onlinepay-walkthrough/`.
- Job details show actual status and lead with completed results. Supplier
  graphics use observed before/after prices, with a detailed differences table.
  Finance charts show confirmed AUD receipts by UTC day, excluding reversals;
  purchases, requests and USD model costs remain separate. Preserve report
  order payment gating and owner approval for real money movement.
- The sales pipeline is `/work?view=sales`, backed by `src/sales.ts` and
  `src/dashboard/sales-service.ts`. Owner-enabled Brave Search makes at
  most one fixed public business search per UTC day. Results are
  unqualified until the owner records recipient permission. Only Chief
  of Staff can read sales leads and draft messages; the owner approves
  the exact draft before Gmail sends it. Gmail uses a locally authorized
  desktop OAuth client; commercial reply reconciliation reads recorded sales
  threads or an exact unconfirmed sent-message ID. Private connection files
  are excluded from backups; `sales.db` is included.
  New discoveries, qualified contacts and actual replies queue bounded
  Chief reviews. An owner-confirmed buyer acceptance plus two matching
  customer-approved CSV exports creates an AUD 299 catalog invoice via
  the existing bank order store. Payment and verified report email drafts
  require owner approval; report delivery rechecks the active bank receipt.
  No inferred consent, sales or receipts are recorded as fact.
- New sales setups use one fleet-wide **Business tools** MCP connection
  in Sales. `src/integrations/business-mcp.ts` creates a fixed Composio
  session for managed Tavily search and AgentMail, and
  `src/integrations/business-sales.ts` owns the approved USD allowance,
  one shared dedicated inbox, renewal, and bounded inbound polling.
  `business-mcp.json` and `business-sales.json` are private local files,
  excluded from backups. Published-rate reservations and reported Instant
  charges are separate; an absent charge is not proof of free usage.
  There is no automatic renewal or credit top-up. Keep the original
  mailbox for existing conversations. New inbound enquiries require
  owner qualification before sending; opt-outs suppress later contact.
  The existing Brave and Gmail adapters remain available for old fleets.
  Live Composio eligibility and billing require owner authorization;
  fixture responses exercise the real SDK and sales workflow.
- The classic dashboard remains accessible from Settings. Its creation and
  proposal links open the shared guided setup.
- Home is the default for configured fleets at `/` and `/workspace`.
  The first guided launch opens `/chief?launch=1` to display the existing
  bounded initial review with actual public activity and outcome.
  `src/conversations/conversation-admission.ts` owns the atomic acceptance of owner and
  delegated messages, including replay identity, Work session selection,
  queue admission and file work registration. `conversation-records.ts`
  owns the existing per-agent schema, message-to-job linkage, and read-only
  owner admission receipts. `public/workspace-conversation.js` owns Chief
  and Worker browser submission, session-local draft and pending recovery,
  selection, work mode, and transcript paging. Reconcile accepted messages
  automatically; retry an unresolved submission only with its original
  identity and owner action. Restore the editable draft after a definitive
  retry rejection and an absent receipt.
  `conversation-prompt.ts` builds the saved prompt; `history.ts` reads
  conversations, and `src/agent/conversation-dispatch.ts` dispatches
  `chief-chat-` and `worker-chat-` jobs.
  `work-sessions.ts` groups related
  work until 150 minutes of inactivity; running work stays open and explicit
  chat selection controls continuation. `conversation-memory.ts` retrieves
  bounded relevant historical evidence within the agent's Business.
  `delegation-service.ts` owns assignment and revision admission, activation,
  reconciliation and result notification. `delegation-records.ts` owns
  Delegation lineage and verified origin evidence for admission, file
  inspection and mail authority. Chief intent commits before Worker admission;
  reconciliation reuses the same recorded identities. Four permanent Workers
  may run concurrently, with one active top-level job per agent.
  `chief-activity.ts` records public operation labels and provisional answer
  text for the Responses providers. `job-execution-evidence.ts` owns shared
  Job execution summaries and detailed evidence, including freshness,
  Owner resolution, committed outcomes, and scoped partial availability.
  Job summary and detail share local execution observations; Connector events
  remain in the detailed timeline. Retain last-confirmed scoped records
  during partial read failures with explicit availability labels.
  Conversation and Job reads, the inspector, and Chief Worker-history
  inspection use this module. The profile is saved atomically in
  `agent.json`; approved Worker creation records its originating proposal ID.
  `src/worker-approval.ts` records the exact approved creation intent with
  its funding reservation before publishing the Worker. Resume that intent
  through its proposal page; ambiguous publication requires owner resolution.
  `src/state/database.ts` installs agent domains through versioned migrations.
  `src/state/agent-snapshot.ts` provides read-only observations and explicit
  startup upgrades. Provider attempt transitions belong to
  `src/state/provider-usage.ts`.
  `conversation-tools.ts` prepares authorized conversation work.
  `background-subagents.ts` owns the parent execution loop, helper collection,
  output separation, drainage and checkpoint eligibility. If the parent
  finishes before collecting accepted helpers, hand off the remaining results
  automatically and request synthesis within the same approved Job limits.
  Keep uncertain effects subject to the existing review and recovery rules.
  Files retain operation provenance; delegated output inspection verifies
  current contents against the recorded write. Temporary Subagents share
  the parent's job and financial limits with at most two active children.
  Their task-scoped tools and actual provider attempts appear in durable cards.
  The current provider configuration exposes one monetarily bounded model
  per agent; ChatGPT subscription text replies remain available separately.
- Shared Connectors allow bounded ordinary Brave research and Gmail work.
  Source evidence distinguishes search discovery, actual page reads and
  explicit citations. `ordinary-mail-authority.ts` verifies clear owner
  authorization of routine sends; `ordinary-mail.ts` coordinates thread
  responsibility and records exact effects. Commercial sales and paid
  report delivery keep their existing approval and settlement gates.
  Workers retain independent Business state and cannot read peer work.
  The chat UI and sidebar use scoped real evidence and preserve focus,
  history and reduced motion.

## Local verification

- Use Node 22 (on this Mac: `PATH=/opt/homebrew/opt/node@22/bin:$PATH`).
  Node 26 is currently the default and incompatible with the installed
  better-sqlite3 native binary (ABI 127).
- Start with `PORT=4174 pnpm demo:portfolio`; use a disposable
  `ARCHIPELAGO_HOME` for fresh fleet verification.
- Use `scripts/verify-dashboard-audit.mjs` for Chrome/WebKit workspace audits
  and check both fresh and populated fleets, including narrow drawers,
  setup, practice results, search/pins/recents and finance.
- For delegated conversation, shared connector, file-provenance and Subagent
  changes, use `docs/agents/delegated-business-acceptance.md` for the integrated
  fixture and related regression tests.
- On 2026-12-06, source inspection corroborated the handoff, `pnpm typecheck`
  passed, and 11 targeted tests passed under Node 22 across commercial work,
  dashboard fix guide, dashboard landmarks and manual finance. The handoff
  records earlier full-suite and responsive browser runs.
- At this review the dashboard and redesign documents were untracked against
  the upstream Automaton commit; Git did not provide a committed prior
  frontend baseline. Preserve existing working-tree changes.

## Agent skills

For commercial build units, start with [Execution rules and progress](plans/commercial-progress.md#execution-rules).

### Issue tracker

GitHub Issues at `judahrumende/Mako` is the source of truth for issues and
PRDs. Before creating, claiming, updating, or closing a ticket, read
`docs/agents/issue-tracker.md`. Historical `.scratch/` tickets are archival.

### Domain docs

Use a single-context glossary and ADR layout. See `docs/agents/domain.md`.
