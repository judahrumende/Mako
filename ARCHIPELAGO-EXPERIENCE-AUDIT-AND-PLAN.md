# Archipelago: whole-workspace experience audit and implementation plan

**8 December 2026 · Design and implementation specification**

## Executive decision

Make Archipelago feel like a quiet, accountable team at work. The owner should immediately know what has happened, what is happening, what is waiting, and what requires a decision. Chat remains the default workspace; evidence and operational detail appear beside it when requested.

The existing near-white palette, Inter typography, restrained navigation and black primary actions are worth retaining. The biggest opportunity is information hierarchy and evidence of execution, followed by visual refinement. Adding another dashboard full of cards would make the problem worse.

**Priority:** ship trustworthy activity first, compact Chief source previews second, and simplify the rest of the workspace around those patterns.

## 1. Audit evidence and scope

The audit used the running isolated demo fleet at `http://127.0.0.1:4175`, with Avery, Milo, Rowan and Sage. Its jobs used a local inference fixture, and its source entries were explicitly illustrative. No production provider, customer or bank activity was tested.

The capture script inspected 36 route or disclosure states at both 1440 × 900 and 390 × 844 in Chrome: 72 combinations. Every navigation returned HTTP 200; no uncaught page errors or document-level horizontal overflow were recorded in this pass. This is a layout and initial-state check, not a complete interaction or accessibility test. A second independent visual review inspected the same product areas.

Evidence directory:

`/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/archipelago-design-audit.9W59d0/`

It contains `capture.mjs`, `inventory.json`, desktop and phone screenshots, and five groups of contact sheets in each viewport. Start with `desktop-chief-sources.png`, `desktop-chief-activity.png`, `desktop-sales-full.png`, and `contact-finance-phone.jpg`. The files are local temporary audit evidence, not product assets.

The audit includes Chief chat, sources, Activity and profile; Home; fleet and all five agent tabs; Jobs, job details, launch and walkthrough; Inbox; Work, sample audit, new audit, implementation, Sales and practice checkout; all eight Finance tabs; Settings, Help, initial Chief and worker setup screens, and Classic. Populated payments, approvals, live-provider transitions, later setup steps and a large fleet need further fixture-driven verification. No claim is made that those unexercised states passed.

An independent technical review completed a further 52 Chromium page loads (13 routes at 1440, 768, 390 and 320 px). Each had a main landmark, an H1 and no document overflow. Escape correctly closed the mobile drawer and restored focus. The Chief's idle UI made no child-list mutations across six observed containers during 12.5 seconds. Failed overview refresh correctly showed an unavailable header; a separate browser-local simulated running-search test exposed stale live indicators in the disclosures. Text enlargement and full WCAG conformance were not verified.

The Impeccable detector reported 343 findings (18 warnings, 325 advisories) across 12 files in degraded regex mode because HTML parser modules were unavailable. Most were token differences (230 colors, 49 font sizes, 44 radii); 226 were in the two illustrative walkthrough bundles. The counts are investigation leads, not confirmed defects. Inter, dynamically assigned image sources and intentional illustration styling are not inherently problems. Computed browser findings below carry more weight than the detector.

Reference standards:

- `DESIGN.md` and `OPENCODE-REDESIGN-HANDOFF.md` govern the current product.
- **StageShow:** make the subject real, keep the surrounding chrome quiet, align repeated rows, reveal one meaningful change at a time, and preserve the footprint of completed actions. Its illustrative placeholder techniques belong only in explicitly labelled demos.
- **Apple Design / Emil Kowalski:** direct feedback, physically plausible motion, interruptible transitions, consistent spatial relationships, well-defined hierarchy, and reduced-motion equivalents. Use material and color sparingly.
- **Impeccable:** inspect hierarchy, accessibility, responsive behavior and state integrity in the rendered product. Prefer clearing unnecessary elements before adding new ones.

## 2. Findings

| Priority | Observed issue | Product consequence |
|---|---|---|
| P0 | All three demo worker jobs completed. Chief displays only “Ready”; its historical answer still says they were queued. | The owner must open another surface to discover the answer is outdated. |
| P0 | Activity says “No active jobs” and lists completed tasks with “Due” dates. It provides no actual completion date or explicit next eligible action. | A healthy idle fleet looks indistinguishable from a stopped or unscheduled fleet. |
| P0 | Chief's overview reads a bounded active-job page, excludes future scheduled jobs, and conflates fleet pause, Chief pause and Chief review in a single `paused` flag. | The status can omit future work, obscure why something cannot dispatch, or summarize the wrong scope. |
| P0 | Current “Thinking” and “Working” labels can be inferred from pending provider accounting or an old job record. A job lease is a deadline, not a process heartbeat. | Apparent activity can outlive the evidence of execution. |
| P0 | A simulated active business search followed by a failed overview refresh left both Chief source disclosures in `data-active="true"` even though the header said “Status unavailable.” | The screen sends contradictory signals about whether work is happening. |
| P1 | Expanded sources repeat domains, “Search result”, external links and long snippets; they occupy the conversation's reading area. All three demo domain avatars have the same initial. | Sources are hard to scan and appear alongside answers without a direct citation relationship. |
| P1 | Desktop Activity is a blocking dialog, with large separate job sections. The three recent results push decisions lower in the phone view. | Monitoring interrupts conversation and prioritizes history over the next action. |
| P1 | Sales initially displays demand-test configuration. In the capture, its main content had 36 visible controls and a reported scroll height of 2,286 px desktop / 2,486 px phone. | The owner must understand setup before seeing the pipeline or current offer. |
| P1 | Agent overview starts with general connection guidance, then job progress, then token and call counts. | Useful output and present availability are secondary to configuration and diagnostics. |
| P1 | Finance Overview shows four prominent zero-dollar figures and eight navigation tabs; Goals repeats projected/unavailable fields for every target. | Repeated numbers and controls weaken emphasis on actual money and actionable obligations. |
| P2 | “Ready”, “Idle” and “Sleeping” describe similar states across Chief, Agent, and Classic. Identity colors also vary by surface. | The team feels inconsistent. |
| P2 | Home retains getting-started guidance for an already populated demo fleet; its recent results are entirely Chief conversations while actual specialist results live elsewhere. | Home repeats onboarding rather than explaining what the business accomplished. |
| P2 | Agent job details, billing, growth and other disclosures have some 21 px-high summary controls; small native check/radio controls require verification of their enclosing label hit area. | Some targets may be uncomfortable to operate by touch. |
| P1 | Browser-computed agent search/filter borders against canvas were 1.19:1, field fill 1.06:1; the Chief composer border was 1.62:1. | Where a boundary identifies the control, it needs the 3:1 non-text contrast threshold. |
| P2 | In an active-work browser simulation, unchanged sidebar search results were detached and rebuilt during polling. Focus was restored, but the underlying focused element was replaced. Agents and Jobs lists also load only once. | Screen-reader context may be disrupted, and operational pages can silently become stale. |

Keep the strongest current patterns: result-first job details, direct Work landing, clear Inbox empty state, accessible explicit review routes, dedicated practice mode, confirmed-receipt trend and model-cost comparisons.

## 3. Target information architecture

### Shared workspace

Keep the existing 60 px rail, 256 px collapsible shortcut panel and current responsive drawer behavior. Do not add a permanent third navigation rail.

Use a single reusable activity inspector, logically owned by the fleet. It opens inline beside Chief on sufficiently wide screens and as a dismissible full-screen view on narrow screens. On intermediate widths where both panes cannot retain readable content, use the full-screen view rather than compressing the chat. The inspector follows the owner while navigating within Chief. Other pages link to the same underlying records; they do not maintain independent interpretations of job state.

Navigation actions should be contextual: New chat in Chief, Set up an agent in Agents, Run a job in Jobs. Keep existing conversation shortcuts accessible without duplicating a visible Chats button when the conversation panel already serves that purpose.

### Chief layout

```text
┌─────────────┬─────────────────────────────────┬────────────────────────┐
│ Shortcuts   │ Avery                           │ Activity            ×  │
│             │ Idle · 3 jobs finished           │ Dispatcher: manual     │
│ New chat    │                                 │                        │
│             │ [Owner message]                 │ Needs your attention   │
│ Chats       │                                 │ Nothing to review      │
│ Team review │ [Chief's actual answer]         │                        │
│             │                                 │ Now                    │
│             │ Activity · 4 recorded events ▸  │ No job executing       │
│             │ Business discovery · 3 results ▸│                        │
│             │                                 │ Next                    │
│             │                                 │ No scheduled jobs      │
│             │                                 │                        │
│             │                                 │ Recent results         │
│             │                                 │ ✓ Milo   Research   →  │
│             │                                 │ ✓ Rowan  Analysis   →  │
│             │ [Message Avery…             ↑]   │ ✓ Sage   Checklist  →  │
└─────────────┴─────────────────────────────────┴────────────────────────┘
```

Illustrative layout only. Numbers, labels, and dates in the implemented view must come from recorded data. Default to the single-column reading surface with a brief live team summary; the inspector is optional. Do not automatically append unrelated fleet jobs to each response. An explicit, separately titled live snapshot may follow conversation content; link work directly to a response only when a stored relationship exists.

On mobile, show identity, the compact state summary and Activity button above the chat, then preserve conversation scrolling and the composer. Opening Activity hides the chat view temporarily, retains the draft and reading position, and returns focus to its opener on close.

### Priority of information

1. Owner decisions (if any), with action and consequence.
2. Confirmed work now, with agent, job, latest event, and elapsed time if known.
3. Next eligible job or the reason none can start.
4. Recently completed outputs and failures, with their actual recorded times.
5. Deeper provenance, diagnostics, provider accounting and history on demand.

Show at most three recent items in the initial inspector viewport. Use a small expandable list for additional results. Never hide an outstanding decision behind a decorative graph.

## 4. Trustworthy worker activity

### What the present implementation proves

`src/agent/worker.ts` claims a job under the fleet-wide worker lock, records provider usage, persists selected public operation labels in `chief_activity` and commits the result through `JobStore`. It streams provisional Chief text for supported providers. It also has an early deterministic sales-review completion path before activity initialization.

`src/state/jobs.ts` stores job state, due time, claim and deadline; `claim_started_at` is cleared when finishing an attempt. `src/dashboard/workspace-reads.ts` exposes due dates and provider attempts; recent job pages are ordered by due date. Neither that list nor the current Chief activity summary provides durable canonical job completion times.

`src/supervisor.ts` distinguishes CLI supervised work from the dashboard's opted-in OpenAI dispatch. Legacy manual agents and local fixtures do not automatically dispatch through the latter. A valid agent configuration or a running dashboard does not imply every agent has an active scheduler.

`src/dashboard/chief-service.ts` currently obtains `activeLabel` from the pending usage row, provisional-draft existence and latest activity entry, with recovery detection when the deadline expires. `workspaceJobs("active")` excludes future scheduled jobs and returns at most 30 records. `chiefOverview()` asks neither the recurring schedule store nor the dispatcher's eligibility for a precise next action. `workspace-chief.js` polls (1 second active / 10 seconds idle / 5 seconds on error, stopped in hidden tabs), and hides its active-count badge at zero.

Therefore an unchanged idle UI can be accurate. It can also be insufficient evidence. The product must distinguish those cases.

### Proposed state vocabulary

Use separate dimensions for job lifecycle, dispatch availability and evidence freshness. Do not combine them into a single database state or use one status to override unrelated information.

| Owner-facing state | Required evidence | Display |
|---|---|---|
| Running | Confirmed current claim plus fresh execution observation | Job name, public step, time of last recorded event; optional subtle motion |
| Waiting for response | Issued provider request while the execution observation is current | Waiting label and request start; no fake percentage or thought transcript |
| Queued | Due job or durably accepted chat awaiting dispatch | Distinguish worker-slot contention, disabled dispatch, and unknown reason |
| Scheduled | Confirmed future due job or eligible recurring schedule | Absolute next date plus relative time |
| Needs review | Recorded review, proposal, permission or approval | Direct link to the original review |
| Idle | Complete recent observation, no running job | Last confirmed result, next scheduled job if present; state why no job is currently executing |
| Manual | Current configuration requires an explicit job launch | Persistent qualifier; idle remains idle |
| Paused | Specifically scoped fleet or agent pause | Scope, reason when recorded, link to current control |
| Recovering / Unconfirmed | Expired claim, stale observation, or pending recovery | Last known job, no live animation |
| Unavailable / Partial | Unable to read one or more relevant records | Show what is known, affected scope, last checked time; never present missing rows as zero |
| Completed / Failed | Committed terminal job state | Result or error link, recorded completion time or “Completion time unavailable” |

Scheduled and review counts may coexist with running work. The single execution slot means a worker lane can run while other workers wait. Business search is a distinct operation, not another concurrently running inference worker.

### Data requirements

- Record actual job claim, finish, retry, interruption and review transition timestamps in the same transaction as their durable state changes. Use attempt identity for repeated claims; keep the existing job ID as the owner-facing identity. Historical jobs without reliable times retain null values and clearly labelled partial history.
- Reuse the existing activity event vocabulary and provider-attempt records. Add only missing public events at authoritative execution boundaries: claim acquired, provider request issued/returned, verified result committed, review required, retry scheduled/recovery and failure. Where a workflow has specific meaningful evidence, link to its existing saved artifact or decision rather than generating a synthetic status message.
- Introduce bounded, local observation of dispatcher and active claimant freshness if existing records cannot establish it. Proposed cadence: heartbeat about every 5 seconds while a real dispatcher or job claim is active, stale after 20 seconds. Treat it as a process observation (not progress or a replacement for the lock), associate it with the current claim/session and distinguish last observed activity from last successful UI refresh. A failed telemetry write must not reverse a committed job or create a false active record. Evaluate SQLite contention before enabling this cadence.
- Calculate exact counts independently of paginated lists. Include future schedule queries separately and preserve per-agent read failures. Order recent completed jobs by confirmed terminal time, with an explicit fallback for undated legacy records.
- Derive dispatch availability from current configuration, eligible scheduler observation and existing pause/review/budget rules. Where the reason is not established, say “Waiting for dispatch” or “Dispatcher status unknown.” A standalone manual agent is valid and must not be described as broken.
- Return a small owner-only snapshot: checked time, completeness, dispatcher observation, counts, current active record, upcoming due record, review references and recent result references. Reuse `JobStore`, existing queue logic and workspace reads. Do not expose credentials, raw model messages, hidden reasoning, tool arguments, customer private data or cross-agent workspace contents through the activity view.
- Refresh affected regions by stable record identities. Keep current polling as the starting transport; no need for a second scheduler, background execution architecture or a new streaming framework. Measure request size and UI render cost with many agents before changing cadence.
- Apply freshness to all consumers, including discovery disclosures during failed overview requests. Refresh Jobs and Agents when visible, using the same state source, and show last-checked/unavailable status. Skip equivalent sidebar search renders rather than reconstructing an unchanged focused result.

### Visual activity

The collapsed header uses a stable text summary: `Idle · 3 completed recently`, `Milo running · 2 queued`, `Paused · 1 review`, or `Activity unavailable`. Counts and time windows must be explicit, based on the snapshot. Keep a short “Last checked…” detail in the inspector.

The active job has one outlined/neutral card with agent avatar, title, current public step and most recent event time. Clicking the title opens job details. A quiet, chronological event timeline appears on demand; a currently pending event can be emphasized while its observation is fresh. Completed events are static.

For an idle team, use a small summary with a timestamped last result and the nearest eligible future run, or “No jobs scheduled.” For manual-only work, offer the existing Run a job action. Do not provoke extra inference to make the screen seem busy.

Use a time-based chart only when reliable event timestamps exist: a seven-day bar series of completed jobs, with failed jobs separately labelled or overlaid as a count and a text/table equivalent. No simulated utilization, productivity score, invented progress or arbitrary milestone percentage. Include zero days and incomplete-coverage markers. Default to the compact recent-results list until there is enough trustworthy data.

## 5. Chief source disclosure

The current sales search records represent returned business discovery results from the latest recorded search run. They do not establish website visits, a page read, direct citations to a specific chat turn or endorsement. Preserve that distinction and display the run date/status.

```text
Business discovery                         3 results  ▾
Search results · 7 Dec · Websites not verified as read
┌──────────────────────────────────────────────────────┐
│ ◇  Sample supplier directory                    ↗    │
│    example.com                                        │
│    An illustrative supplier search result…            │
│ ──────────────────────────────────────────────────── │
│ ◇  Sample operations playbook                    ↗    │
│    example.net                                        │
│    Preparation, review and handoff steps…             │
│ ──────────────────────────────────────────────────── │
│ ◇  Sample pricing and comparison guide          ↗    │
│    example.org                                        │
│    Reviewing changed prices and product records…      │
└──────────────────────────────────────────────────────┘
```

- Collapse to a 40–44 px summary with a clear item count and a single chevron. Use a stable, locally generated domain mark or a generic document icon with the full domain visible; do not fetch third-party favicons.
- On expansion, use a shared neutral container with separators, 12–16 px inner padding, and at most three initial rows. Use title first, domain second, bounded two-line excerpt last. The accessible source link names the source; the visible arrow indicates external navigation. Long URLs wrap safely and the full excerpt is available in the evidence inspector.
- Show provenance once per group rather than repeating “Search result” for each row. Provide a “View all N results” action when the list is truncated, and use the same data and row renderer for the full view.
- Key items by canonical source URL and run identity, not index. Keep expansion and focused link stable through polling and preserve the reading anchor. A failed search or stale refresh does not erase the last confirmed results.
- Separate fleet discovery from evidence linked to a particular response. A future supported citation feature would need explicit stored turn/source associations and its own semantics; no inferred citation or new browsing capability is required for this redesign.
- Maintain the existing external link validation, opener and referrer privacy protections.

## 6. Page-by-page design specification

| Surface | Planned layout and visual changes |
|---|---|
| Chief conversations | Stable header, quiet identity, current activity summary, message-associated public timeline, compact evidence group and optional inspector. Hide duplicate controls when sidebar is visible. Keep profile customization in its existing focused dialog. |
| Home | Preserve the route, but make it a concise portfolio overview. Lead with next owner action and real team results. Hide completed onboarding checklist once set up; show setup guidance only where relevant. Use shared activity counts and job links rather than independently inferred status. |
| Agents | Use a clean, sortable roster with avatar, name, role, true present state, latest result/next job and one navigation affordance. Keep compact list density; no need for a card per agent. Filter controls become a single compact toolbar; stable identity color and vocabulary match Chief. |
| Agent Overview | Lead with purpose and current job or latest output. Below, show last result, upcoming work and relevant review links. Connection warning only if actionable. Token usage, call counts and cost in a secondary diagnostics section with exact values. |
| Agent Jobs | Merge recent job summaries and inline history into a chronological list with stable status, times and expandable details. Place schedules in a clearly separate section. Distinguish no schedule from no job. |
| Agent Files | Keep list/tree semantics. Show empty or unavailable distinctly, preserve file actions and existing isolation. Avoid making one card per file. |
| Agent Settings and Money | Provider configuration and approvals remain explicit. Group role/workflow settings and connection fields by purpose; group available limits and usage separately from purchases/invoices. Hide provider-specific fields until applicable; never hide an approval condition. |
| Jobs list | Use Running/Queued/Scheduled/Finished/Review as clear filters with exact counts where available. Active rows lead with job title, agent, recorded stage and next action. Finished rows lead with outcome/time. Keep search, paging and deep links. |
| Job details | Preserve the existing result-first layout, copy/download actions and instructions disclosure. Replace repeated generic finished progress rail with concise recorded completion summary. For active jobs show confirmed timeline steps and waiting state, not a percentage. Link attempts, model costs and error/retry context in the diagnostics disclosure. |
| Run job | Keep the focused step sequence; align next action and step label with the form instead of distant chrome. Preserve idempotent request recovery and review of the exact instructions. |
| Walkthrough and sample comparison | Keep StageShow's guided, deliberately paced demonstration. Highlight changed, added and missing items from actual supplied examples, with accessible table detail. Preserve prominent Practice label, Replay and reduced-motion final-state path. |
| Inbox and worker proposal | Existing empty state is good. Group by decision urgency/type, compact rows with why approval is needed and direct source link. A proposal review shows role, boundaries and cost on one scan-friendly summary followed by explicit approval. No batch approval that bypasses review. |
| Work landing | Keep simple catalog/order entry. Remove duplicate Sales navigation. Lead with outstanding order action and recent verified results when records exist. |
| New price audit and implementation | Group the long audit form into buyer, scope/pricing, payment, and file validation. Use a small sticky summary of verified inputs and quote on wide screens; show the same fields in a compact step overview on phone. Preserve save/reopen behavior, file re-selection, exact quote review and existing payment conditions. |
| Sales | Lead with next verified action and compact pipeline counts (prospects, qualified, awaiting review, invoiced; exact bank receipts separately). Show the actual offer and prospect list. Put demand-test configuration and Business tools authorization behind focused setup actions, visible only when needed. Keep legacy connections inside their existing disclosure. For an active test, show evidence against the declared hypothesis and selected time window. |
| Finance Overview | Lead with confirmed AUD receipt trend and exact balance/reconciliation context. Pair received and recorded purchases in a single compact summary rather than multiple identical zero cards. Keep USD provider costs distinctly separate. A zero-data state uses text or a flat true series, without invented forecasts. |
| Finance Invoices / Billing / Purchases | One clear owner task per screen; use a concise list of invoice state or requested purchases. Bill creation/merchant connection and live/test mode remain prominent and explicit. Keep payment settings and hosted checkout preview disclosed. Bank settlement and card capture must stay visibly separate. |
| Finance Model costs | Keep the meaningful exact-value comparison chart. Label actual, reserved/estimated and subscription-unconfirmed amounts appropriately, and use accessible agent breakdown. Never combine incompatible currencies or call unconfirmed amounts zero. |
| Finance Growth | Lead with operating funds, protected reserve, available committed/uncommitted funds and the next real gate. Move long economics, all revenue methods and reconciliation inputs behind clearly named sections. Show a single small stage graphic with actual completed gates, not forward momentum when funding is unavailable. |
| Finance Goals | Consolidate four periods into one compact table or aligned bar group per currency. Preserve distinct USD locked goals, AUD bank targets, timing and uncertainty. Keep exact dates, values and forecast eligibility in details. Hide unavailable repeated projections behind a single clear data-availability explanation when appropriate. |
| Finance Calendar | Keep the month grid, label actual dated records and the distinction between scheduled/due/received. Empty dates stay quiet; select a date to view matching records in one detail region. |
| Settings | Group workspace availability, connections and optional Classic link. Surface fixture/manual/paused status consistently in operational views, linking back to Settings for action. |
| Help | Keep concise task-oriented content. Use linked index or simple disclosures to shorten long reading. Ensure the current UI terminology and routes match the instructions. |
| Chief and worker setup | Retain the one-decision-at-a-time approach, forecast examples and explicit banking/spending save boundaries. Group labels with inputs and keep the primary action close to the content. The forecast is illustrative and visibly distinct from actual sales. |
| Practice checkout | Preserve the focused sample-file flow and test identity. Make the card example an easy-to-scan, explicitly illustrative preview without implying settlement. |
| Classic | Keep as optional legacy view behind Settings. Do not import pixel-office animation or big goal cards into the workspace. Fix shared factual labels if this surface displays the same data. |

### Where graphics help

Use graphics when they answer a comparison or time question: completed jobs by day (after timestamps exist), actual confirmed receipts over time, provider costs by agent, goal actual versus target, supplier price before/after, and a discrete sales pipeline with exact counts. Use an ordinary list for source evidence, files, approvals and event history. Use a card for an actionable work item or a tightly related financial summary. Avoid cards inside cards, multiple colored badge sets and decorative gauges.

## 7. Design system and motion

Maintain the palette and typography from `DESIGN.md`. Use a 4 px spacing base with common 8/12/16/24/32 px intervals; 14–16 px body text, 12–13 px metadata and 18–20 px section headings. Retain the current large workspace titles; do not let a large title crowd a task's answer. Reserve strong black and semantic colors for hierarchy and meaning. Use neutral separators for repeated rows and a single 12–16 px radius for related content cards.

Prefer consistent iconography and stable agent identity (including the saved Chief avatar); avoid external assets and unnecessary new icon systems. Status is always textual as well as visual. At most one primary action per region. Maintain WCAG AA text and nontext contrast, 44 px preferred interactive hit areas, keyboard focus indicators, logical focus order, 320 px width and 200% zoom support.

Use the existing `--ws-control` token for identifiable field boundaries where measured contrast is insufficient, and verify computed contrast against adjacent surfaces. Consolidate equivalent Chief-specific metadata and semantic color tokens without flattening the deliberately distinct chat geometry. Increase the verified 21 px disclosure hit areas through padding rather than visually oversized text.

| Interaction | Proposed behavior |
|---|---|
| Press | Instant feedback, small scale/opacity change for buttons where appropriate; no layout shift. |
| Source/activity disclosure | Chevron rotates with the content; reveal over roughly 160–220 ms using a decelerating curve. Keep row widths and reading position stable. Closing should finish quickly or reverse from the current state. |
| Desktop inspector | Slide/fade from its anchored edge over roughly 200–240 ms; retain chat focus unless the user moves into the pane. No full-window dimming. |
| Phone inspector | Brief directional transition into a full-screen view, preserving back/close affordance and focus restoration. Stable scroll and safe-area behavior; do not require a drag gesture. |
| Job event | Fade in a newly recorded event once (about 150 ms); completed events stay visible without moving surrounding records. |
| Counts and charts | Animate only a changed actual value; avoid rolling through invented intermediate counts. A chart transition may interpolate geometry, never invent records or reset a series every refresh. |
| Pending response | A small restrained live indicator only while current evidence establishes execution. Replace the current repeating text shimmer with static readable text and an optional subtle dot. Stop immediately on completion, unknown or stale state. |
| Reduced motion | All status, expansion and navigation information remains visible; use immediate layout changes and static status markers. No animation necessary to understand the result. |

Before implementing the inspector, build two disposable static prototypes from the same fixture text: inline column versus anchored overlay. Compare both at desktop and 1024 px and the full-screen phone treatment. Choose the version that preserves at least a readable chat column and does not displace the composer. Prototype expanded source rows versus deeply boxed cards; prefer compact rows unless the cards prove easier to scan. These prototypes need no production backend changes.

## 8. Implementation sequence

Each phase is an independently verifiable change. The phase numbers are proposed landing units, not existing PR numbers. PR 1 → PR 2 → PR 3 → PR 4 is the trust and Chief critical path. PR 5 can begin after PR 2; PRs 6–8 can begin after PR 3 establishes the shared patterns. Coordinate overlapping shared UI and CSS changes. PR 9 follows all UI phases.

### PR 1 — Establish authoritative execution records (P0)

- [ ] Depends on the existing job store, worker lock and review/payment rules.
- [ ] Files: `src/state/jobs.ts`, `src/state/chief-activity.ts`, `src/agent/worker.ts`, `src/supervisor.ts`, relevant provider observation sites and targeted tests.
- [ ] Add additive durable timestamps and bounded claim/dispatcher observations as required by section 4. Record deterministic completions, interrupted attempts, existing recovery and review transitions.
- [ ] Verify claim/finish/retry/crash/restart with the real local worker and delayed fixture. Check timestamps against persisted rows, one execution slot, legacy databases and failed observation writes. Existing paid-action behavior and accounting must pass unchanged.
- [ ] Visible result: a developer can inspect actual job lifecycle observations locally, including a completed job with its actual finish time.

### PR 2 — One consistent owner status read model (P0)

- [ ] Depends on PR 1. Files: `src/dashboard/workspace-reads.ts`, `src/dashboard/chief-service.ts`, `src/dashboard/server.ts`, relevant fleet/schedule and sales reads, API tests.
- [ ] Expose bounded snapshot, exact counts, fresh/partial status, scope of pause, dispatch availability, future eligible work and dated results. Keep established job route behavior and paging.
- [ ] Verify idle, manual, paused, due queued, scheduled, running with pending provider, review, completed, failed, recovered, partially unreadable agent and >30 active records. Verify business search is separately identified and stale evidence never appears live.
- [ ] Visible result: the owner API can explain every displayed state without model guesses or simulated progress.

### PR 3 — Chief activity inspector and activity language (P0)

- [ ] Depends on PR 2. Files: `workspace-chief.html`, `workspace-chief.js`, `workspace-chief.css`, `workspace-sidebar.js`, shared workspace UI/theme assets.
- [ ] Prototype and compare the inspector layouts. Implement header snapshot, responsive inspector, prioritized decision/current/next/results hierarchy, stable record keys and concise event timeline.
- [ ] Correct composer boundary contrast and prevent unchanged sidebar search results from being replaced on refresh.
- [ ] Verify chat remains readable; send a fixture message while a worker holds the slot; observe the queued → running → completed transitions, with second worker queued. Trigger an error and stale observation and check the visible state. Confirm the inspector remains open through updates and focus and draft survive resizing/closing.
- [ ] Visible result: users can monitor real team work while composing or reading, and understand exactly why the team is idle.

### PR 4 — Source evidence and conversation polish (P1)

- [ ] Depends on PR 3. Files: `workspace-chief.js`, `workspace-chief.css`, `workspace-chief.html`, source read mapping only if provenance fields are missing.
- [ ] Implement the compact source preview, shared source rows, run provenance, source inspector, stable disclosure and motion rules.
- [ ] Explicitly stop the live source indicator on an unavailable overview, even when the cached search record says running.
- [ ] Verify zero/one/many sources, long domains/excerpts, duplicate URLs, old search, active/failed search, partial fetch, keyboard links, external navigation protections and no external favicon fetch. Compare before/after desktop and phone screenshots.
- [ ] Visible result: three source results scan in one compact disclosure, with clear provenance and quick access to all records.

### PR 5 — Home, Agents, Jobs, Inbox (P1)

- [ ] Depends on PR 2. Files: `workspace-pages.js`, `workspace-agent.js`, `workspace-ui.js`, relevant agent/job HTML and CSS.
- [ ] Apply the same status vocabulary and actual event timestamps. Simplify onboarding, roster, agent overview, results, schedules and decision lists.
- [ ] Add visibility-aware Jobs/Agents refresh, stable rows and last-checked/error feedback. Correct measured filter contrast.
- [ ] Verify fresh and populated fleets, multiple agents, filters and pagination; run an actual fixture job from normal Job launch and observe consistent state across Chief, Agents, Jobs and details.
- [ ] Visible result: real output is the focus, with configuration and diagnostics one action away.

### PR 6 — Work and Sales hierarchy (P1)

- [ ] Depends on shared visual patterns from PR 3 and PR 2 status read model. Files: `work.js`, `work.html`, `workspace-sales.js`, related work/sales styling and current setup/review modules.
- [ ] Lead with pipeline and next action; place demand configuration and tool connection in focused sections; group audit forms and preserve progress.
- [ ] Verify the unconfigured, connected, populated, review-needed, opt-out, invoice, approved files and paid/settled report fixture states using existent workflows.
- [ ] Visible result: Sales answers “What should I do next?” without scrolling past setup controls.

### PR 7 — Finance hierarchy and charts (P1)

- [ ] Depends on shared visual patterns from PR 3. Files: `workspace-finance.js`, `workspace-onlinepay.js`, `workspace-growth.js`, `revenue-goals.js`, existing finance HTML/CSS and chart helpers.
- [ ] Consolidate Overview totals, group navigation on narrow screens, compact goals and growth, preserve exact ledger records, billing mode, calendar and accessible equivalents.
- [ ] Verify zero, populated and reversed bank receipts, separate USD provider costs, unknown subscription cost, pending purchase, test/live card state, reconciliation and forecast-unavailable conditions. Compare chart labels and underlying records.
- [ ] Visible result: financial position and next approval are legible without duplicate metric cards.

### PR 8 — Setup, help, surrounding shell and practice (P2)

- [ ] Depends on PR 3's shared navigation and motion decisions. Files: `workspace-setup.js`, `run.js`, `workspace-shell.ts`, sidebar/shell assets, walkthrough bundles and their source under `scripts/stageshow/` where changed.
- [ ] Remove navigation duplication; refine form interaction, contextual shortcuts, stable avatar identity, setup step alignment and practice transitions. Keep Classic available.
- [ ] Verify all setup steps, exiting/reopening drafts, explicit saved banking and spending, forecasts, chat navigation, sidebar keyboard/focus and practice replay with reduced motion.
- [ ] Visible result: consistent interaction quality across the less frequently visited surfaces.

### PR 9 — Integrated whole-app verification and corrections

- [ ] Depends on PRs 1–8. Use the normal application entry points; extend `scripts/verify-dashboard-audit.mjs` as necessary for the uncovered states. Update design/handoff docs to match shipped behavior.
- [ ] Compare route/viewport screenshots with this audit, inspect full-page content and exercise keyboard, touch, reduced motion and error paths. Check longest labels, large lists, slow/read-failed requests and resize during an active operation.
- [ ] Visible result: the new experience is consistent across the whole workspace, with no hidden obligations or inconsistent work states.

## 9. Acceptance criteria and test matrix

Use Node 22 and the existing `verify` skill with disposable `ARCHIPELAGO_HOME`. Run `pnpm typecheck`, `pnpm test`, and the Chrome/WebKit dashboard audit; supplement with real browser interactions on the fixture fleet. Do not use live financial actions or live provider charges for design verification.

| Scenario | Required visible behavior |
|---|---|
| Empty fleet | Setup offered, verified empty distinct from unavailable. |
| Populated fleet with no pending work | Idle, last result or no result, next known schedule or clear absence; no animation. |
| One running + two queued jobs | Exactly one executing worker; actual waiting and next steps distinguishable. |
| Manual-only vs opted-in dispatcher | Manual requirement vs observed dispatcher availability; no implied background work. |
| Provider waiting and response received | Honest timestamps and stage transition; partial output designated provisional. |
| Process interruption, old claim, failed refresh | Last-known record with uncertainty, recovery or partial label; stop live animation. |
| Future job and recurring schedule | Next actual eligible time, not mistakenly zero scheduled work. |
| Pause and owner review | Scope and consequence clear even when obligations and existing work coexist. |
| Completed/failed/retried legacy and current jobs | Accurate outcome and timestamp availability; no inferred historical dates. |
| Discovery sources | Returned-result provenance, correct count, no claimed read/citation, no lost disclosure/focus on update. |
| Decision, report and payment flows | Exact existing review requirements still applied; verified settlement gate preserved. |
| Finance and graphs | Values agree with recorded data, unknown distinct from zero, labels/accessible alternatives present. |
| Screen widths 320, 390, 768, 1024, 1280, 1440, 1920 | No document overflow; readable content, usable forms, stable composer and correct inspector/drawer behavior. |
| 200% zoom, keyboard, reduced motion, forced colors | All content and states remain understandable; visible focus, no keyboard trap except appropriate modal focus management, meaningful static feedback. |

For motion, capture a short before/after recording of opening the sources, starting a fixture job, waiting and seeing the result committed. Also test rapid open/close and incoming updates while the disclosure is focused. A screenshot of a completed state alone is not enough to prove the motion or state transitions work.

The release is successful when a user can answer the four central questions from the Chief screen or one click away: **What is working? What finished? What is waiting, and why? What do I need to do?** The answer must agree with the stored job and decision records.
