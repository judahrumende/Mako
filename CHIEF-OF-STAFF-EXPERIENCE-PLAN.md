# Chief of Staff conversation and activity

## Product direction

Make the Chief of Staff the owner's everyday interface to Archipelago. After setup, the workspace opens a conversation with one named, personal assistant. The owner asks questions, gives work, reviews decisions, and sees results there. Other agents are the team behind that conversation.

The owner should be able to answer four questions without visiting a dashboard:

- What is my Chief of Staff doing right now?
- What has the team accomplished since I last opened Archipelago?
- What decisions need my approval?
- Where did the answer or evidence come from?

The existing Agents, Jobs, Work, Finance, and Settings pages remain available as detailed records and administrative controls. Their ordinary actions and approvals become reachable from the conversation. Do not duplicate their underlying business rules in chat.

This is a design and implementation proposal. All example names, messages, timings, and tasks below are illustrative.

## 1. Research and design references

| Reference | Observed pattern | Archipelago application |
| --- | --- | --- |
| [ChatGPT search](https://help.openai.com/en/articles/9237897-chatgpt-search-general-faq) | Inline citations, citation previews on desktop, and a Sources action for further detail. | An understated source count with overlapping website icons; click for previews and links. |
| [ChatGPT Deep Research](https://help.openai.com/en/articles/10500283-deep-research) | Reviewable research plan, live progress, source controls, and an activity history after completion. | A collapsible record of work that remains with the answer and a clear approval step before consequential actions. |
| [Claude thinking settings](https://support.claude.com/en/articles/10574485-using-extended-thinking) and [thinking developer documentation](https://platform.claude.com/docs/en/build-with-claude/extended-thinking) | Expandable thinking and supported reasoning summaries. | A short, expandable "Thinking" row with a task summary, available reasoning summary, and decisions. |
| [Perplexity Research](https://www.perplexity.ai/help-center/en/articles/10738684-what-is-research-mode) and [source transparency](https://www.perplexity.ai/help-center/en/articles/10352895-how-does-perplexity-work) | Iterative search and source-grounded answers. | Compact source previews which make the evidence legible before opening an external site. |
| [Grok DeepSearch](https://x.ai/news/grok-3) and [citation documentation](https://docs.x.ai/developers/tools/citations) | Synthesis across potentially conflicting sources and separate records for encountered versus cited sources. | Distinguish search results, consulted sources, and citations in the final response. |
| [OpenAI streaming responses](https://developers.openai.com/api/docs/guides/streaming-responses) | Incremental response events. | Real progress and response updates where supported by the configured provider. |

The supplied screenshot is the primary visual reference for the activity text: light neutral type on a white canvas, with minimal surrounding decoration. Use that character rather than copying another company's brand, icons, or application chrome.

Research scope: the official ChatGPT, Claude developer, and xAI developer pages were read. Perplexity's help page returned HTTP 403 on direct retrieval, so its descriptions are based on public indexed help excerpts. No authenticated competitor applications were inspected. Motion values below are proposed design specifications, not measured competitor values.

## 2. Design plan

### Sidebar

Place the Chief of Staff at the top of the existing workspace shortcuts, with a matching destination in the icon rail. On a populated fleet, make the main action **New chat**.

```text
 Archipelago                   [collapse]

 [avatar]  Alex                 [···]
           Chief of Staff
           ● Reviewing sales…

 [+ New chat]                    [search]

 Conversations
   Today's priorities
   Supplier audit
   Business review

 Needs your attention                  1
   Approve research assistant

 Workspace                         [›]
   Agents · Jobs · Work · Finance

 Settings
```

- The name and avatar open the Chief of Staff conversation. The adjacent menu opens profile customization.
- The small status line follows real work, even on other workspace pages. When workers are active, the Chief can show "1 agent working" without implying that the Chief itself is making a model request.
- Conversations support search, rename, and archive. Active conversations stay visible. Archive is a presentation action and does not cancel a job.
- Keep existing job and agent shortcuts accessible inside Workspace. Keep existing direct URLs, navigation search, and keyboard behavior.
- For an owner without a Chief of Staff, show the actual setup action. For an existing fleet without a Chief, offer explicitly to set one up. A load failure has its own retry state.
- Make the Chief conversation the default destination after setup and on subsequent visits to `/`. Move the previous Home overview to a separate workspace destination.

### Conversation

Use the existing near-white workspace with one centered reading column. Do not put the entire conversation inside a card. The conversation is the page.

```text
 [avatar] Alex  ▾                           Activity (1)

           [ What should we focus on this week? ]

           Thinking…                        ▾
           [a][b][c] 3 search results        ▾
           Reviewed business finances        ▾

           I recommend focusing on the supplier audit.
           We have one task that needs your approval…

           ┌─────────────────────────────────────┐
           │ Research assistant                  │
           │ Proposed role · Awaiting approval   │
           │ [Review proposal]                    │
           └─────────────────────────────────────┘

           ┌─────────────────────────────────────┐
           │ Message Alex…                       │
           │                                 [↑] │
           └─────────────────────────────────────┘
```

- Empty conversation: avatar, "What can I help with?", composer, and up to three context-aware prompts. Examples are questions such as "What's happening with my business?" and "What needs my approval?" Do not invent business tasks or results to fill this state.
- Owner messages use a neutral, lightly tinted bubble. Chief messages sit on the canvas with readable typography and restrained spacing.
- Display one active activity row immediately below the owner's prompt. Completed actions remain available in a collapsed timeline. Long work continues while the owner navigates elsewhere.
- On completion, reduce the timeline to "View activity", or "Worked for 48 s" when actual duration is available. Keep sources and relevant review actions visible.
- Provide an Activity control in the header for ongoing background work and new results. Background updates have a task title and timestamp, without being presented as answers to unrelated owner messages.
- Keep the composer at the bottom of the viewport with a multiline input and a circular black Send button. Enter sends, Shift+Enter adds a line, and composition events for input methods are respected.
- Follow-up messages carry bounded context from that conversation. An active conversation indicates whether a new message will wait or start a separate turn.
- On phones, use the existing drawer pattern. Open activity or source detail in a full-height sheet. The composer remains above the keyboard. Closing the sheet restores the original scroll position and focus.

### The language of activity

Use the same calm, text-first treatment for every job. In-progress text ends with an ellipsis. Completed text uses the past tense. Every expandable row has a chevron and is a real keyboard-accessible control.

| Activity label | Evidence required | Expanded detail |
| --- | --- | --- |
| Queued… | A durable queued job | Requested task and waiting reason when known |
| Thinking… | A confirmed in-flight inference request | Task, relevant context, stated plan or supported reasoning summary |
| Checking business finances… | Actual read of available financial records | Which records were checked and time of check |
| Searching the web… | An approved search call in progress | Search query where appropriate, search service, scope |
| Found 3 sources | Three distinct returned source URLs | Title, domain, snippet, whether consulted or cited |
| Reading 3 sources… | Actual source reads in progress | Source previews with per-source status |
| Preparing a worker proposal… | A supported proposal workflow in progress | Intended role and proposed task; no claim that an agent exists |
| Awaiting your approval | An actual outstanding approval | Exact decision and review action |
| Creating agent… | Owner-approved creation in progress | Approved role, name, and creation status |
| Agent created | Successful persisted agent creation | Agent identity and link to its records |
| Assigning work… | An authorized assignment being saved | Who will do what and approved scope |
| 1 agent working | A confirmed running worker job | Worker, task, latest activity and job detail |
| Reviewing results… | A Chief review is actually in progress | Results available for review |
| Writing response… | Provider-visible answer generation | Partial response when safe to display |
| Ready / Next run at… | No active job / a confirmed schedule | Relevant recent result or actual next due time |
| Waiting for attention | A blocked state or unresolved attempt | Plain reason and the correct recovery action |
| Reconnecting… / Status unavailable | A lost or failed activity connection | Last confirmed state and timestamp; retry |

Do not rotate through these labels on a timer. Use the actual operation. "Thinking…" means a model request is running, and its expanded content is a user-facing process summary. It can contain a task plan or provider-supported reasoning summary. Never display private reasoning tokens, hidden instructions, raw tool arguments, or fabricated explanations of internal reasoning.

### Thinking disclosure

```text
 Thinking…                                    [▴]
 │  Reviewing the current business priorities
 │
 │  • Check approved budget and open orders.
 │  • Identify work already in progress.
 │  • Recommend the next affordable step.
 │
 │  Started 10:42
```

The summary can be as short as "Preparing a response to your question." When a provider supplies no summary or the model is only drafting text, do not invent additional steps. Display factual milestones as they become available.

### Source previews

Use overlapping circular favicons, approximately 18–20 px, on the collapsed row. Show a maximum of three icons and a count for the full collection. Website names remain available as text to assistive technology.

```text
 [a][b][c]   3 sources                     [▴]
 ┌───────────────────────────────────────────┐
 │ [a] business.gov.au                      │
 │     Managing suppliers                   │
 │     Guidance on comparing suppliers…     │
 │     Search result                   [↗]  │
 ├───────────────────────────────────────────┤
 │ [b] example.com                          │
 │     Supplier price comparison            │
 │     A short provider-supplied excerpt…   │
 │     Consulted                       [↗]  │
 └───────────────────────────────────────────┘
   View all sources
```

- Expanded activity shows up to three compact previews, with a complete paginated list in the source sheet.
- Each preview has a favicon or a domain fallback, title, hostname, and at most two or three lines of text. Include a thumbnail only when an already authorized service actually supplies one.
- Use locally bundled or cached safe icons and neutral fallbacks. Do not add an external favicon tracking service or automatically visit every result to manufacture previews.
- Distinguish results returned by a search provider, verified page reads, and explicit response citations. Counts refer to the corresponding set. A result snippet is not proof the full website was opened.
- Inline citations in the answer open a matching preview, with an explicit external link. Preserve source identity and attribution. Unknown dates, titles, and snippets remain unknown.
- Treat external content as data. Render plain text or sanitized limited Markdown, allow only HTTP(S) links, and never embed executable website content.

### Delegation and approvals

Show the Chief's relationship to a worker in a compact list rather than an elaborate network diagram.

```text
 Assigning work…                             [▴]
   ✓ Alex                 Reviewed approved work
   ● Research assistant   Checking supplier data
     ↳ Waiting for input
```

Each worker row has an avatar, job title, current state, and a link to the real job. The running state is based on the job store. Existing work is never attributed to a conversation just because it happened at the same time.

The Chief should communicate about workers in ordinary language: "I have prepared a proposal for a research assistant. Review the role and spending limit before I create it." After approval, the conversation shows actual creation and funded assignment records.

Approval cards link to the existing worker proposal, purchase, mail, payment, report, and job review flows. Show the required approval and current state in one place. Keep an exact review of cost, scope, and recipient where applicable. Return to the originating conversation after the owner finishes. The goal is one place to communicate, even when an administrative form is necessary for an action.

### Profile and personalization

The Chief has a stable internal identity, `chief-of-staff`, irrespective of its displayed name.

Profile controls:

- Display name, for example Alex, Ada, or your own choice.
- A curated set of simple circular avatars with colors from the existing palette. Choose an avatar or upload a local PNG, JPEG, or WebP and crop to a circle. Support removing it.
- Optional short role description and communication preference, such as concise or detailed updates.
- Existing settings for permissions, funding, model, and integrations via links to their authoritative controls.

The saved profile belongs to the local fleet and is reflected in the sidebar, conversation header, and agent detail. Changing a name must not change the agent's ID, assignments, history, or permissions. Validate and resize uploaded images to bounded safe raster files. Do not fetch arbitrary remote avatar URLs. A failed save keeps the previous profile.

### Motion and visual specifications

Keep `DESIGN.md` as the visual system: `#FCFCFC` canvas, `#F9F9F9` rail, white shortcuts panel, Inter Variable, and black primary controls.

| Element | Proposed specification |
| --- | --- |
| Reading column | 720–760 px maximum width; 24–32 px horizontal gutter on desktop |
| Answer text | 15–16 px, approximately 1.65 line height |
| Live activity | 14–15 px neutral text, medium contrast base color, no card border |
| Sidebar identity | 32–36 px avatar, 14 px name, 12–13 px status |
| Active dot | Small filled neutral dot or three quiet dots; only when work is confirmed |
| Thinking animation | Soft light pass across the text over about 1.6 seconds. Keep a readable base color. |
| Stage change | 120–180 ms opacity transition and at most 3 px vertical movement |
| Expansion | 200–240 ms smooth height/reveal; preserve the reader's position |
| Source arrival | Brief opacity transition and slight settle for newly returned icons |
| Completion | Animation stops, with a subtle check or past-tense label |
| Composer | Neutral outline, 20–24 px radius, 36–44 px send control |

Use existing CSS tokens, restrained monochrome icons, and browser-native controls where feasible. No persistent animated backgrounds, orbit diagrams, decorative gradients, or invented progress percentages.

Provide visible focus and 44 px interactive targets. Use polite, deduplicated live-region announcements for semantic state changes, not for each dot or response token. Reduced motion shows a static status, immediate expansion, and no shimmer. All text, including metadata, must meet readable contrast requirements. Animation and color never carry the only evidence of a state change.

## 3. Current implementation findings

| Actual code | Current behavior | Implication |
| --- | --- | --- |
| `src/dashboard/workspace-shell.ts:1–60` | Defines destinations, shared rail, shortcut panel, drawer, and search. | Reuse the shell for the new Chief destination and identity section. |
| `src/dashboard/public/workspace-sidebar.js:123–213` | Prioritizes the Chief in the agent list, renders attention and recent jobs, and uses a 30-second refresh guard. | The Chief needs a dedicated identity row and a lightweight near-real-time status read. |
| `src/dashboard/server.ts:72–95, 465–484` | Routes pages; the supervised `/run` request waits for `work()` to return. | A durable chat submission and independent activity read are needed to survive closing the page. |
| `src/agent/worker.ts:41–187` | Claims jobs under the fleet worker lock, handles provider fallback, saves checkpoints, and records terminal state. | Instrument existing job transitions and preserve the worker lock and recovery semantics. |
| `src/agent/local-loop.ts:57–73` | Dashboard-initiated work uses the text-draft-only path without tools. | The first chat implementation can answer and draft. It cannot truthfully search or delegate via that path. |
| `src/agent/local-loop.ts:251–291` | The normal local loop runs a fixed tool set and persists turns, calls, and results after execution. | Capture safe user-facing start and result events at the operation boundary. Do not expose raw turn records. |
| `src/inference/chatgpt.ts:42–60, 146–207` | Consumes the Responses API stream internally, but returns the assembled terminal response. Paid primary inference requests reasoning effort `none`. | Add permitted stream observations without changing budgets or falsely promising model reasoning summaries. |
| `src/state/jobs.ts:8–103` | Durable jobs and checkpoints with queued, running, succeeded, failed, and needs review states. | Job state remains authoritative; add a distinct activity history and conversation references. |
| `src/dashboard/workspace-reads.ts:143–164` | Reads job details and actual worker proposals. | Reuse proposal and job data for cards and deep links. |
| `src/dashboard/public/workspace-setup.js:505–545` and `src/dashboard/agent-service.ts` | Worker approval includes the proposal fingerprint, plan, and reviewed fields, then creates the agent. | Creation remains gated by the reviewed proposal. Observe the saved result and relate it to the originating job. |
| `src/sales.ts:939–1001` and `src/integrations/business-sales.ts:200–208` | Approved daily business discovery returns public result URLs, titles, and descriptions. | These are real search previews. Existing discovery is not a general on-demand browsing tool. |
| `src/dispatch-lock.ts:29–54` | A single worker lock spans the fleet. | Show waiting jobs accurately. Do not imply parallel execution or change scheduling simply to make animations look busy. |

The main work is connecting existing business actions to a truthful conversation and activity model. An attractive new chat layout alone does not solve the original visibility problem.

## 4. Proposed architecture

Continue using server-rendered HTML, vanilla browser ES modules, CSS, and local SQLite. No migration to React is required.

### Durable records

Use existing job, approval, provider usage, and payment records as the source of truth. Add a small local conversation store with an explicit owner-visible message model:

- Conversation: durable ID, title, created and updated times, archive state.
- Message: conversation ID, stable message ID, author, visible content, status, and optional originating job reference.
- Job reference: agent ID plus job ID. A cross-agent relationship also records the existing proposal, assignment, or order reference that proves the relationship.
- Activity: sequence within its job or verified business operation, timestamp, operation kind, phase, and a bounded typed public payload. Operation payloads are discriminated by kind: a search result has source metadata; a proposal has a proposal reference; a completed worker action has an agent or job reference.
- Source: stable observed URL, provider-supplied title and snippet, retrieval time, and observed result, consulted, or cited state.

Store job activity alongside existing job data where possible, in the same transaction for authoritative state changes. Use durable business operation IDs to reconcile activity originating in separate stores. Do not pretend that cross-database writes are atomic. Reconstruct confirmed state on restart, and represent uncertain outcomes explicitly.

Persist conversations, avatar preferences, and summaries locally under the same fleet backup and restore rules as other owner records. Keep private credentials, raw prompt context, provider internals, and temporary streaming buffers out of public activity. Set bounded history and pagination.

### Read and update interfaces

Proposed endpoints, subject to naming conventions during implementation:

| Interface | Responsibility |
| --- | --- |
| `GET /api/chief/overview` | Profile, confirmed activity status, unread results, and attention counts. |
| `GET /api/chief/conversations` | Paginated history and conversation search. |
| `POST /api/chief/conversations` | Create or update a conversation. |
| `GET /api/chief/conversations/:id` | Messages, job references, approval links, and latest activity. |
| `POST /api/chief/conversations/:id/messages` | Submit a validated owner message with a stable request ID; return a durable acknowledgement. |
| `GET /api/chief/conversations/:id/activity?after=…` | Read incremental public activity and current status. |
| `GET/POST /api/chief/profile` | Read or explicitly save display preferences. |

Use a short incremental poll for active conversations and a slower overview poll when idle, with immediate refresh on focus and after approved actions. Polling is sufficient for this local deployment and independent CLI worker processes. Use SSE later if the measured responsiveness or traffic warrants it. A transport connection must never own a job's lifetime.

Suggested initial intervals are one second during visible work and five to fifteen seconds when idle. Suspend routine hidden-tab refreshes, resume from the last cursor, and back off after failures. Preserve focus, expanded rows, and scroll by updating only changed records.

### Conversation execution boundary

Deliver text conversation first using the existing supervised draft behavior and provider spending checks. The proposed chat submit route needs a durable acknowledgement before work starts and explicit recovery by request ID. It must distinguish chat work from unattended jobs so that queueing an owner message does not accidentally grant unattended capabilities.

Conversation messages carry only bounded visible history needed for the current question. Background task summaries are read from actual job and business records. Context from another conversation is not silently collected just because it exists.

Provide existing supported business actions through explicit review cards. The assistant can propose actions, and the owner can approve them using the existing workflows. Activity from those workflows appears in the originating conversation when a durable reference exists.

For web research, surface the existing approved business discovery results first. If general on-demand research is a later product requirement, it needs a separate integration design and approved allowance. Do not silently enable external network access, modify daily discovery limits, or claim a search was performed when the assistant only read stored evidence.

### Failure and lifecycle behavior

- A repeated submission with the same ID cannot cause a second inference request or create a second agent.
- An ambiguous charged provider attempt remains unresolved until reviewed. Preserve the current fallback restrictions.
- Show a waiting state for an unavailable worker lock. A running state requires a confirmed current claim.
- If the dashboard or worker stops, preserve the existing job lease and recovery rules. A stale activity stream shows its last confirmed timestamp.
- Do not call a cancelled UI request a cancelled job. Offer a stop action only when implemented and verified against the actual worker and provider accounting lifecycle.
- Keep all existing owner approvals, sales qualification, payment checks, and spending limits. Chat does not replace or grant permission through a natural-language assertion.
- Fully verify the existing job launch, walkthrough, setup, sales, finance, and proposal flows after making the new page the default.

## 5. Implementation plan

Each pull request should be independently reviewable and verifiable. The sequence is P1, P2, P3, P4, P5, P6, P7. P2 and P3 can branch independently after P1; P5 depends on P3 and P4. P6 depends on P4 and P5. P7 follows all prior work.

```text
P1  Truthful activity model
 ├─ P2  Profile and sidebar
 └─ P3  Durable conversation
         └─ P4  Conversation UI and live activity  (also needs P2)
             └─ P5  Source evidence and previews
                 └─ P6  Existing approvals and team activity
                     └─ P7  Default workspace and final verification
```

All interaction changes in P2, P4, P5, P6, and P7 require owner review before landing.

### P1. Truthful activity model

- [ ] Define public activity variants, normalizers, job references, and stale-state behavior.
- [ ] Record observable lifecycle changes at existing worker, inference, and tool boundaries. Preserve the existing job state, checkpoints, billing, and recovery behavior.
- [ ] Provide a bounded read interface for current activity and historical milestones.
- [ ] Verify with a fixture job: queued, running, completed, rejected, unresolved, and restart cases. Read the actual job record together with its activity.
- [ ] Verify with two local processes that the existing worker lock serializes work and that an activity read does not dispatch anything.
- [ ] Compare job and activity endpoint latency against the existing job-read baseline. Reject more than 20% median read latency regression under an identical fixture fleet and any activity-induced external request.

Files: `src/state/jobs.ts`, new `src/state/chief-activity.ts`, `src/agent/worker.ts`, `src/agent/local-loop.ts`, `src/inference/chatgpt.ts`, and `src/dashboard/workspace-reads.ts`. Review equivalent provider adapters and existing test fixtures as needed.

### P2. Profile and sidebar

- [ ] Build a saved profile with the existing stable Chief ID, name, avatar, and optional communication preference.
- [ ] Add the Chief row in the sidebar, rail, profile editor, and current-activity summary.
- [ ] Preserve accessibility, pins, recents, setup navigation, drawer behavior, and explicit unavailable states.
- [ ] Verify a rename and avatar change across refresh, sidebar collapse, another browser tab, and server restart. Check that the agent ID and job references remain the same.
- [ ] Verify desktop and phone drawers on both populated and empty fleets. Compare sidebar rendering to the existing baseline and reject an added full-page redraw, lost focus, or more than one overview refresh loop.

Files: `src/dashboard/workspace-shell.ts`, `src/dashboard/server.ts`, `src/dashboard/public/workspace-sidebar.js`, `workspace-shell.js`, `workspace.css`, `workspace-icons.svg`, `src/local-config.ts` or a fleet-scoped profile store, and backup/restore handling where required.

### P3. Durable conversation

- [ ] Define conversation and message records, bounded context, durable request acknowledgements, and job links.
- [ ] Add local read and submission routes. Wire them to the approved text-draft path, existing spending checks, and job recovery.
- [ ] Persist user and assistant messages on refresh and restart, including a failure or unresolved state.
- [ ] Verify with fixture inference that sending a message, refreshing before it finishes, and resubmitting the identical request ID results in exactly one job and one provider attempt.
- [ ] Verify independent conversations do not mix history. Verify duplicate submission, provider-disabled, pause and budget rejection, and existing busy-job behavior.
- [ ] Measure acknowledgement time independently of model latency. Target under 250 ms locally for a fixture submission with the database healthy; compare against a documented durable-job insert baseline.

Files: new `src/state/chief-conversations.ts`, new `src/dashboard/chief-service.ts`, `src/dashboard/server.ts`, `src/state/jobs.ts`, `src/agent/worker.ts`, and `src/agent/local-loop.ts`. Reuse existing request validation and accounting.

### P4. Conversation UI and live activity

- [ ] Add `/chief` and conversation routes, initially without changing the root route.
- [ ] Build the centered conversation, composer, conversation list, loading state, error states, and expandable activity.
- [ ] Implement event-driven dot or shimmer animations, reduced-motion behavior, and incremental rendering.
- [ ] Display streaming answer text only when its visibility and role are known. Keep pending text provisional until the job completes. Preserve provider accounting and require final output reconciliation.
- [ ] Verify a real fixture-backed message through the new UI at 1440, 1024, 768, 390, and 320 CSS pixels. Check live state changes, navigation away, return, reconnect, and scrolling while expanded.
- [ ] Compare against existing job status UI and target receipt-to-render under 1.5 seconds on a healthy visible local tab with the one-second poll. No continuous polling after the page is closed or animation during idle/reduced-motion states.

Files: new `src/dashboard/public/workspace-chief.html`, `workspace-chief.js`, `workspace-chief.css`, `src/dashboard/workspace-shell.ts`, `src/dashboard/server.ts`, shared UI helpers, and provider event adapters where applicable.

### P5. Source evidence and previews

- [ ] Record provider-supplied search result metadata at existing approved discovery boundaries, with the actual source origin and activity reference.
- [ ] Add overlapping source icons, preview rows, inline citations where explicit mappings exist, and complete source detail.
- [ ] Use cached or bundled safe visual assets and domain fallback icons. Never fetch extra websites merely because a chat or disclosure is rendered.
- [ ] Verify a fixture search with three distinct URLs, a duplicate, a missing favicon, a missing snippet, and an unsafe URL. Display the correct unique count and state; never claim that a returned result was read.
- [ ] Confirm that opening and scrolling the source sheet issues zero unapproved external requests. Measure payload size and cap each activity page; the default three-preview disclosure must not fetch all full source documents.

Files: `src/sales.ts`, `src/integrations/business-sales.ts`, existing approved search adapter as applicable, `src/state/chief-activity.ts`, `src/dashboard/chief-service.ts`, and the Chief browser files.

### P6. Existing approvals and team activity

- [ ] Relate actual proposal approvals, worker creation, funded assignments, associated job states, and completed results through durable references.
- [ ] Render proposal, approval, budget hold, worker, result, and background activity cards.
- [ ] Return the owner to the conversation after completing an existing review and provide a link to the underlying record.
- [ ] Verify a real worker proposal in the fixture environment. Before approval, the card shows a proposal and no worker exists. After the existing approval flow, show only the confirmed creation and assignment state.
- [ ] Verify denial, uncertain creation, duplicate approval, paused work, and payment reversal with existing tests and disposable records. Verify that unrelated jobs never appear as delegated work for the wrong conversation.
- [ ] Compare overview polling cost in a populated fleet with the baseline job-read service. Require bounded queries and no more than 20% median read latency regression under the same dataset.

Files: `src/dashboard/agent-service.ts`, `business-review.ts`, `growth-service.ts`, `workspace-reads.ts`, `chief-service.ts`, `src/dashboard/public/workspace-setup.js`, Chief browser files, and existing order or sales review links as applicable.

### P7. Default workspace and final verification

- [ ] Route existing Chief owners from `/` to their conversation. Retain normal fresh-fleet setup and direct administrative URLs. Move Home overview to `/workspace` or another explicit overview route.
- [ ] Update post-setup and review return navigation, search, help, and sidebar hierarchy.
- [ ] Verify the owner can start with an empty fleet, set up the Chief, open chat, send a fixture-backed message, return to history, inspect sources, and see and review a worker proposal through the real paths.
- [ ] Verify populated legacy fleets, including those without the Chief, all existing provider choices, and ordinary manual job launch. Exercise practice mode and paid-order gating with fixtures.
- [ ] Run Chrome and WebKit workspace audits. Check keyboard interaction, 200% zoom, touch, reduced motion, text overflow, and visible focus.
- [ ] Verify response times and network activity against P1–P6 baselines, with no external charges during UI fixture verification.
- [ ] Update `DESIGN.md`, project handoff, and the verification feature map to describe the shipped interaction. Update the repository graph after code changes.

## 6. Verification and release criteria

Use Node 22, an isolated `ARCHIPELAGO_HOME`, and existing fixture inference and business integrations. Use `.claude/skills/verify/SKILL.md` as the driver. Capture a screenshot of each primary state and the matching durable record. The visual fixtures should exercise the supplied screenshot treatment and realistic short and long activity labels.

Run at least:

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
pnpm typecheck
pnpm exec vitest run
PLAYWRIGHT_CHANNEL=chrome node --import tsx scripts/verify-dashboard-audit.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-dashboard-audit.mjs
```

Before implementation, capture current workspace timing and screenshots using disposable state. During implementation, compare each change with that baseline. All proposed performance numbers are targets and are not measured results.

The feature is ready when:

- The Chief conversation is the owner's default destination and the only normal conversational interface.
- The personalized identity appears consistently across the workspace.
- Every live status and worker count is supported by real execution evidence.
- A source disclosure shows observed sources with useful previews, correct counts, and clear attribution.
- Refresh and navigation never duplicate work or erase confirmed progress.
- Every approval retains its existing authorization and accounting behavior.
- Idle, blocked, disconnected, and failed states are as clear as active states.
- The owner can understand ongoing and completed work without reading technical logs or opening the Agents page.

## 7. Decisions and remaining uncertainty

The chosen layout is a dedicated conversation page with a persistent identity row in the existing sidebar. A chat-only drawer would be too narrow for reports and approvals. A permanent activity dashboard beside every conversation would compete with the text. Use inline disclosures for everyday work and a detail sheet on demand.

The user supplied the visual direction, so this plan does not select an unrelated design theme. Exact motion and the spacing of the source previews need a clickable fixture prototype and owner review during P2/P4/P5. No production visuals or runtime behavior were changed in this planning pass.

The principal design decision is to prioritize the conversation over the administrative dashboard (experience first). Public activity uses well-defined variants to keep unconfirmed work distinct from actual results (type system discipline). The implementation order proves real activity and durable messages before making the conversation the default (sequence into verifiable units).

Unproven until implementation: live streaming behavior across all configured providers, queue recovery through the new conversation routes, actual source coverage, safe avatar upload behavior, and the proposed responsiveness targets. General on-demand web research does not exist on the current draft-only dashboard path and remains a separate product capability. The first implementation must represent that limitation accurately.

## 8. Implementation status

The Chief conversation is now the default for configured Chief owners. The implemented scope includes persistent chats, safe profile uploads, local activity and provisional Responses API output, source previews from approved business discovery, actual worker and proposal references, and accessible activity disclosures. Administrative pages retain their original actions and direct URLs.

Node 22 typecheck and all 657 Vitest tests passed. The Chrome and WebKit dashboard audits passed, including the real chat fixture, one provider request per submitted ID, reload recovery, avatar upload and reduced motion. The ChatGPT plan fixture exercises a provisional response and its accounted completion. The business MCP fixture checks the source preview and verifies that rendering it makes no additional search.

The plan's latency and throughput targets have not been benchmarked against a pre-change baseline. General on-demand browsing remains a separate capability. Website icons use domain fallbacks where the approved search connector supplies no favicon; result snippets are labelled as search results, without claiming full website reads. Approval actions continue through the existing review flows.
