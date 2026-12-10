# Archipelago project memory

## Workspace redesign (2026-12-06)

The December 10 kit at `design-reference/archipelago-design-system/` is now
the visual authority for every dashboard route. It supersedes the older
color, typography, component and Agents layout guidance in `DESIGN-SPEC.md`
and `OPENCODE-REDESIGN-HANDOFF.md`. Keep the runtime and permissions guidance.

The current product is Archipelago, a private local agent workspace. Read
`OPENCODE-REDESIGN-HANDOFF.md`, `DESIGN.md`, and `DESIGN-SPEC.md` before frontend
work. The attached AI workspace specification is saved as `DESIGN-SPEC.md`
because this filesystem is case-insensitive. Apply the relevant chapters and
verify against section 13. Current source owns routes, permissions, and
real behavior.

- The dashboard is server-rendered HTML with vanilla browser ES modules and
  CSS, served by `src/dashboard/server.ts`. React is used for the StageShow
  walkthrough source, not as the main workspace framework.
- `src/dashboard/workspace-shell.ts` owns shared navigation and page wrapping.
  In `src/dashboard/public/`, `workspace-theme.css` owns tokens, `workspace.css`
  owns layout, `workspace-shell.js` owns responsive drawer behavior,
  `workspace-sidebar.js` owns search/pins/recents, and `workspace-ui.js` owns
  shared UI, status, empty-state and comparison rendering.
- Use the kit's generated `--ac-*` tokens and the shared role mapping in
  `workspace-theme.css`, Geist, the SF Mono fallback stack, and neutral
  primary controls. `workspace-theme.js` resolves the saved System, Light,
  or Dark preference before paint and defaults to Dark. Desktop: 272 px
  expanded sidebar at 1100 px and above, 64 px collapsed rail at 768 px and
  above, and a drawer below 768 px. Preserve keyboard focus and scroll.
- `workspace-pages.js` renders Home, Jobs, Inbox, Settings and Help and
  mounts `workspace-agents.js` at `/agents`. The Agents route uses the
  existing Chief conversation and exact job records in a three-pane frame.
  The inspector docks at 1200 px; below that width it opens as a drawer.
  Worker task drafts transfer to the existing job review flow.
  `workspace-agent.js` adapts agent detail; `run.js` handles real job launch;
  `work.js` handles supplier comparisons and orders; `workspace-finance.js`
  handles finance. Server-side workspace reads live in `workspace-reads.ts`.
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
  setup and worker proposal approval. `/agents/new` redirects a confirmed empty
  fleet to Chief of Staff setup: name, interactive investment forecast, Westpac receiving details,
  fleet spending limits, OpenAI API key and ChatGPT backup sign-in, review. Banking and spending save
  explicitly on their own steps through `/api/payments`; they remain saved if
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
- New guided agents use `gpt-6-luna` as primary and OpenAI's official
  Sign in with ChatGPT plan-sharing flow as backup.
  `src/inference/chatgpt-session.ts` handles loopback OAuth with PKCE, signed
  identity validation, account-specific model discovery and serialized refresh.
  The private fleet session, API key and host ID files are excluded from
  backups. `src/inference/chatgpt.ts` uses the public streaming Responses API
  for both providers. Reserve paid Luna usage using the token-count endpoint
  and a conservative published Standard rate before dispatch. Default caps
  per agent are USD 10 per UTC calendar month and USD 0.02/request.
  Separately approved business-plan spending ceilings remain in effect
  until the owner approves a new plan.
  Fall back only after a clear primary rejection or preflight limit; never
  retry an ambiguous charged request. Subscription requests record tokens
  and leave cash charges unconfirmed until reconciled; the owner controls
  additional credits in ChatGPT Settings. New dual-provider agents
  automatically queue a bounded initial review, and the running dashboard
  dispatches due work under agent-scoped worker locks and a fleet capacity
  limit in `dispatch-lock.ts`. Shared provider account changes and ChatGPT
  refreshes use separate locks. Standalone legacy
  ChatGPT agents remain manual; existing OpenRouter agents and fixture
  mode continue to work.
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
- The classic dashboard remains accessible from Settings.
- The Chief of Staff conversation is the default for configured fleets at
  `/chief`; `/workspace` is the previous Home overview. `chief-service.ts`
  stores durable messages in each agent's state database and dispatches
  `chief-chat-` and `worker-chat-` jobs. `work-sessions.ts` groups related
  work until 150 minutes of inactivity; running work stays open and explicit
  chat selection controls continuation. `conversation-memory.ts` retrieves
  bounded relevant historical evidence within the agent's Business.
  `delegation-service.ts` links Chief assignments, Worker results, bounded
  revisions and direct owner interventions. Four permanent Workers may run
  concurrently, with one active top-level job per agent.
  `chief-activity.ts` records public operation labels and provisional answer
  text for the Responses providers. The profile is saved atomically in
  `agent.json`; approved Worker creation records its originating proposal ID.
  Authorized conversation work uses
  `conversation-tools.ts`, bounded by the parent's approved request ceiling.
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

### Issue tracker

GitHub Issues at `judahrumende/Mako` is the source of truth for issues and
PRDs. Before creating, claiming, updating, or closing a ticket, read
`docs/agents/issue-tracker.md`. Historical `.scratch/` tickets are archival.

### Domain docs

Use a single-context glossary and ADR layout. See `docs/agents/domain.md`.
