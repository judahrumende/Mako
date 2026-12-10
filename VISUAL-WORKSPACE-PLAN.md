# Archipelago visual workspace plan

Make Archipelago easier to scan by giving each main screen one visual that answers its most important question. Keep the warm eggshell canvas, taupe sidebar, black actions, and quiet Inter typography. Reduce card borders, repeated status labels, and explanatory copy wherever a visual with clear labels can do the work.

## What the workspace should feel like

Opening a running job should immediately answer where it is, what changed, and whether you need to act. Opening a price comparison should immediately reveal which prices moved and which items were added or went missing. Opening Finance should make actual amounts, dates, and targets easy to distinguish.

Use plain lists for decisions, compact steps for setup, and the existing form controls where someone enters information or approves an action. Reserve charts for meaningful comparisons and timelines for evidence-backed events. Give each screen one dominant visual. Detailed evidence stays available below it or in a disclosure.

## 1. Jobs · A timeline that responds to actual work

### Job detail

Place the timeline between the job title and its result on desktop. On mobile, show the current state and next action together, put the result directly below when available, and keep the full event history within easy reach. Reduce repeated labels across the title, status area, and diagnostics.

Example layout for a job with a recorded provider attempt:

```text
Compare supplier prices                          Working
Chief of Staff

○ Scheduled ───── ● Working ───── ○ Result
                  Provider request recorded
                  10:42 am local time

Result
The result will appear here when one is recorded.

Event history ▾                  Model costs ▾
```

The strip answers “Where is it now?” An expandable event list answers “What exactly happened?” Keep those roles distinct. A scheduled due time gets a calendar marker and a label. A provider request gets a mark when its recorded timestamp is known. Unknown event times stay blank or read “Time unavailable.” Use equal spacing for ordinal stages. If a later view shows elapsed time, give it a real time axis with reliable timestamps.

| Actual state | Visual behavior | What the owner sees |
| --- | --- | --- |
| Scheduled | Hollow future marker with a date | Due time and local timezone |
| Queued | Waiting marker in the current position | Waiting to start, with the last confirmed time if available |
| Working | Active marker advances once when the state changes | Latest confirmed event and the existing status check action |
| Needs review | The marker stops at a distinct decision point | The decision and a direct link to review |
| Finished | The result takes visual priority and the history settles | Result, copy/download, and any outstanding recommendation |
| Failed or stopped | The path ends where the system can verify it | Failure details and the existing recovery action |
| Update failed | The timeline holds its last confirmed state | Stale warning, last checked time, and retry |
| Cancelled, if supported | End with an explicitly labeled stopped state | Cancellation details available from the source |

A retry can add another attempt to the event list. Keep the main stage stable when only diagnostic details change. Refreshing a job should render its current state immediately. A poll that returns the same state leaves the timeline still. When an update arrives while someone reads the result or opens a disclosure, update the status in place and preserve focus, scroll position, and open sections.

**Data boundary.** The current job list has due time, agent identity, and state. Job detail adds provider attempts, output, and errors. A due time is a schedule, and a provider attempt is evidence of a request. Request real lifecycle timestamps through a small API extension only if a timestamp is stored reliably, and handle older jobs where it is absent. Start with the existing read model. [Job read model](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/workspace-reads.ts:77>)

### Jobs list and agent overview

Keep Jobs as a filterable list with stable title, agent, relevant time, and one status treatment. Introduce a compact dated lane in the Scheduled view only if the list can distinguish scheduled jobs from immediately queued jobs. Preserve the existing filter URLs and pagination. The agent overview shows one next action and a small recent-work list. Provider costs and history sit in context, with full records available in their existing tabs.

## 2. Work · Make “What changed” the result

Show a concise summary immediately above the existing price table. Start with three quantities derived from the returned rows: price changes, additions, and items missing from the newer file. Make the quantities filters only when filtering makes the result easier to scan, and keep an **All differences** view.

```text
What changed                                  USD
1 price change       1 added       1 missing

ABC-1                $10.00 ─────→ $12.50     +$2.50
NEW                  Added at $9.00
RETIRED              Missing from the April file

View all rows   ·   See where this came from
```

- Use paired values or a slope/dumbbell comparison for items with both prices. Lead with signed amount changes and offer percent where the starting price is nonzero. Include exact prices beside the marks, with a shared scale and units wherever lengths are compared.
- Use distinct text treatments for **Added** and **Missing**. Missing from a file conveys only that observation. Added and missing items stay out of the before/after price axis because one of their two prices is absent.
- Keep the result readable with a large report. Summarize the whole returned set, show a labeled subset for any graph, and leave the full table and downloads available. Preserve exact items, sort semantics, filters, and provenance. A “no changes” result needs one clear message. Analyse invalid or mismatched files using the existing error and confirmation flows.
- Follow the same reading order in the sample, customer report, and matching practice steps wherever they share the same data. Payment and approval controls retain their current role and visibility.
- On a narrow phone, use a compact list of before/after values and deltas. Show plotted comparisons only when axis labels and item names still fit. Avoid horizontal panning for the summary.

The sample and StageShow scene should show the same three rows and amounts. Keep the StageShow demo as a short illustration: compare files, show a brief processing state, reveal **What changed**, then hold. Reuse the result layout so the jump from watching to trying the sample feels continuous. [Work comparison renderer](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/public/work.js:35>) · [StageShow rehearsal notes](</Users/judahrumende/Downloads/Projects/Automaton clone/scripts/stageshow/job-walkthrough/REHEARSAL.md>)

## 3. Finance · Show the numbers in context

| View | Proposed visual | Conditions |
| --- | --- | --- |
| Overview | One aligned summary strip for confirmed earnings, recorded purchases, and receipts less purchases. Add a simple paired horizontal comparison when both values are known. | All figures in AUD on a common zero-based scale. Keep separate provider charges out of the receipts-less-purchases figure under its existing definition. Label the period and source. |
| Calendar | Mark dates that have events, with a small count and an event list below. A date button filters that list. On mobile, lead with the selected date and its entries. | Differentiate confirmed deposits from purchase requests. Use text and a visual mark. Indicate partial or truncated history before presenting month totals. Keep local dates consistent across marks and entries. |
| Goals | Milestone rows with a filled amount and one target tick. Show target dates and the exact collected amount beside each row. | Separate AUD bank goals from locked USD goals. Show a shared “waiting to start” condition once. Use an explicit unavailable state for missing data. Put any reliable forecast beside the milestone with its label and basis. |
| Model costs | One sorted, labeled set of horizontal comparisons for known reported USD amounts. Put unresolved usage in a separate list with review links. | Preserve available precision in labels and details. Use exact zero only where the evidence supports it. Never combine estimated or unsettled costs into a confirmed sum. |
| Invoices and purchases | Plain date-ordered records with decision status and exact amount. | Preserve confirmations, permission checks, provenance, and the separation between practice and recorded money. |

A historical chart is a later addition. Its prerequisite is complete date-bucketed, confirmed financial data for the period. The existing dated records can be capped and include purchase requests, so a full ledger trend needs a suitable source or a small dedicated aggregate endpoint. Until that condition is met, the overview comparison, calendar, and milestone views provide enough information to act. [Calendar input and cap handling](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/public/workspace-finance.js:95>) · [Revenue data](</Users/judahrumende/Downloads/Projects/Automaton clone/src/dashboard/public/revenue-goals.js:74>)

## 4. Simplify the rest of the workspace

| Surface | Visual direction |
| --- | --- |
| Home | One primary next action. With an active job, show its compact timeline. With an empty workspace, use the existing setup steps and one sample entry. Put decisions immediately after the active item and keep recent work to a few rows. |
| Agents | Keep the list and search. Show a small status mark and one useful secondary detail per agent. Put the selected agent’s current work or connection action first. |
| Inbox | Use a short decision list grouped by actionable state. Show counts only for available records. Keep a visible partial-failure warning and retry, and leave ownership and approval details in the source record. |
| Setup | Turn the three setup stages into a light numbered step track with the current step named. Use a shorter current-step label on mobile and preserve the draft and key behavior. |
| Settings and Help | Keep these quiet and text-led. Use plain rows, headings, and meaningful disclosures. Retain the classic dashboard as the alternate office view. |

## Motion, interaction, and accessibility

- **Live workspace motion is state-led.** On a confirmed job transition, move the current marker to its new anchor or fade in the changed row. Keep motion to one point of attention. Start with a short, roughly 150–220 ms transition and tune by viewing it at normal speed.
- **The demo is illustrative.** The live workspace updates when a server observation changes. The walkthrough can pace the same steps for comprehension. Live repeat polls and revisits don’t replay the whole path.
- **Reduce Motion gets the finished composition.** Job state changes appear immediately. Chart values, current markers, and the result remain readable without animation. Pause or suppress work offscreen and avoid launching more than one concurrent transition for the same region.
- **Keep input direct.** Controls respond on press, commit when activated, and keep keyboard focus. Clicking or focusing a chart item reveals the same detail as hovering. Provide meaningful tooltip content in an accessible table, list, or focused detail so touch and keyboard remain useful.
- **Color supplements labels.** Use existing tones, signed values, direction marks, and visible statuses. Preserve forced-color state and text contrast. Keep a data table or ordered event list as the exact-value view.
- **Use lightweight web primitives.** Start with semantic HTML, CSS, and the existing workspace components. Add a small chart renderer only where an axis or plotted points earn their place. Keep StageShow confined to the sample illustration and its assets.

## Build order and acceptance

| Phase | Deliverable | Acceptance |
| --- | --- | --- |
| **1. Jobs vertical slice** | State-driven job detail timeline with a result-first finished view. Home borrows the compact current-stage representation. | Fixtures cover scheduled, queued, running, review, finished, failed, stale, retry, and absent timestamps. Repeat updates leave focus and scroll unchanged. Desktop and phone show the same true state. |
| **2. Work and walkthrough** | One shared presentation for price differences across available report surfaces, followed by a matching StageShow scene. | New, missing, unchanged, increased, decreased, zero starting price, and large-report cases show correct labels and exact values. The demo links to the same example and holds the same outcome. |
| **3. Finance** | Summary comparison, marked calendar dates, then milestone rows and reported cost comparison. | Check zero versus unknown, truncated data, late corrections, currency separation, locale dates, and long amounts. Confirm current finance save and approval behavior. Historical trend gets a separate data check before use. |
| **4. Workspace consistency** | Remove duplicated labels, unnecessary panels, and competing actions from Home, Agents, Inbox, and Setup. | First-run and established workspaces remain understandable with zero, one, and many records. Existing filters, links, recovery paths, and permissions behave as before. |

### Verification

- Use 1440 px desktop, 1024 px tablet, and 390 and 320 px phone widths. Also check 200% text, long labels, keyboard focus, forced colors, reduced motion, and empty/error states.
- Run the existing Chromium dashboard audit with fixture data. Extend it for timeline changes, stale data, exact report values, chart keyboard access, and narrow layouts. Test WebKit or actual Safari where available and state device coverage.
- Rehearse StageShow at desktop and both phone widths. Capture the opening, press, processing, result reveal, and final hold. Verify the reduced-motion poster and replay. Report sampling gaps separately from the layout result.
- Check related work actions for regressions: selecting a job, copying/downloading a result, checking a connection, recovering an uncertain submission, viewing exact provider costs, and reviewing a purchase.
- Review each screen against one question. Someone should be able to find the current job state, the meaningful price change, or the relevant amount without opening secondary details.

Start implementation with a single running and finished job pair. That pair sets the visual and motion rules for Home, the real result view, and the walkthrough before they spread through the workspace.

