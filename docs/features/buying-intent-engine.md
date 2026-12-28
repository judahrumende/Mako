# Buying Intent Engine

**Mako · Design and implementation plan · 27 December 2026**

[GitHub PRD #433 · Buying Intent Engine](https://github.com/judahrumende/Mako/issues/433)

The Owner approved the design, implementation plan and end-to-end acceptance boundary. Documentation only. All proposed modules, routes, records, release thresholds and examples below describe future work. Examples are fictional. No authorisation to launch, contact, spend or change production follows from this document.

[Owner journey](#owner-journey) · [Interface](#interface) · [Qualification](#qualification-and-commercial-priority) · [Architecture](#architecture) · [Contracts](#records-and-interfaces) · [Recovery](#consistency-recovery-and-privacy) · [Acceptance](#acceptance-and-proof) · [Delivery](#implementation-slices)

## Decision

Give the Chief reliable evidence of **who is actively seeking what, for which purchasing occasion, and what Mako can legitimately do next**. Count one buying request once across appearances. A current verified request with strong fit can qualify even when commercial contact is prohibited. Contact permission, execution, customer acceptance, settlement, profit and an independent Owner receipt each require their own evidence.

The private Owner experience is **Buying requests** in the existing Sales pipeline. Finder handles routine verification, classification, safe investigation and recovery. The Owner sees outcomes and only decisions they can change. The Engine never sends a message itself. Success means more profitable accepted work with reliable attribution, subject to quality and safety gates.

Use the [shared language](../../GLOSSARY.md) and [ADR 0026](../adr/0026-buying-request-identity.md). A Buyer can make several Buying requests. A Source observation can be evidence of a need without being a Verified request. A Repost adds evidence but no independent buyer, request, renewed age or sale. A recommendation request can be genuine without a commitment to buy. A directory establishes identity only.

### Boundaries with other features

The related decisions named below (ADRs 0021–0025, 0027, 0028 and 0031) are dependencies outside this baseline. Their constraints still apply. A reference to a decision cannot establish operating authority.

| Contract | Inputs and outputs | Limits |
|---|---|---|
| Source adapters and discovery | Approved Business, Finder assignment, permitted use, cursor, attempt and evidence revision in. Scoped observation, restriction and cost evidence out. | No new source access or authority from ranking. A source licence cannot grant recipient permission. |
| Chief, Managers and portfolio | Chief receives minimal coordination facts and aggregates. Manager gets only own assessments. One Business retains exclusive buyer contact responsibility. | No copying buyer data, private threads or permissions across Businesses. Share only reviewed lessons under ADR 0023 (sharing lessons without sharing customer records). |
| Opportunity Radar and trials | Supply dated verified-request links and distinct independent buyer counts. Corrections invalidate affected support. | A finding, request, template, trial and operating Business have different identities. ADR 0031 (demand findings and trial identity) requires two independent buyers per finding for a research-only public trial. One request remains inspectable. |
| Offers and capacity | Read exact approved version, scope, seller, price, usable inputs, exclusions, capacity and delivery estimates. Return fit and gaps. | No combined promise or offer expansion. Preserve ADR 0025 (generated offer authority) and independent qualification. |
| Sales and retention | Supply request ID, evidence revision, restriction scope and next permitted handoff. Read current channel, recipient, opt-out, exact approval, effect and thread status. | Sales owns sending and reconciliation. A repeat offer also needs fresh evidence and permission. A service obligation is distinct from selling. |
| Orders, finance and learning | Link only evidenced quote, order, payment, delivery, acceptance, costs, refunds and reversals. Export aggregate counts, amounts, uncertainty and provenance versions. | No buyer records in lessons or telemetry. Never post ledger entries or infer Owner receipts from demand. |
| Runtime, Inbox and mobile | Existing executor, Owner session, pause, recovery, decision and relay boundaries. One stable decision per actionable issue. | ADR 0027 (portfolio Autopilot pause) and ADR 0028 (Command Centre authority) apply. Viewing or discussing evidence grants no authority. |

**Portfolio constraints.** The initial 100 template places are not proof of 100 trading Businesses or available customers. Each Perth day, discovery can support new opportunities and replacement work separately. Preserve the A$700 reconciled net threshold over seven complete Perth trading days, one bounded seven-day improvement period per distinct decline, unresolved missing evidence, verified outage rules and surviving obligations on closure. A successor inherits no permission. The same genuine Commercial launch anchors A$1,000 in seven days and A$30,000 within one calendar month in cumulative Verified Owner payouts. No forecast or target creates authority, extends a deadline or guarantees income. See ADR 0021 (Business retention and Owner payouts), ADR 0022 (daily Business growth) and ADR 0024 (independent qualification and costs).

**Parking list and non-goals.** New feeds and marketplace agreements, campaign and seller-site design, offer generation, portfolio allocation and payment execution stay with their owners. No separate CRM, native app, service, database, polling loop or AI-first classifier.

## Current evidence and smallest change

Source references describe the integration base at `f80326a3`. Recheck the named functions as implementation proceeds. The following gaps limit live operation.

- **Discovery.** The scheduler checks Finder assignments, grants and source allowances. It lacks the additional local Manager assignment, discovery growth, trial reservation and pilot billing controls. Block dependent scheduling or spending until the required authority and reservation can be verified. Preserve received pages and hold uncertain attempts for reconciliation.
- **Sales.** Scoped introductions and communication mandates exist. The additional standing Sales authority, `SalesLimits`, `LocalMailRejection`, pilot billing, final request-specific dispatch checks and enhanced exact-message verification are absent. Keep affected sends disabled until every required check runs at the adapter boundary. Do not infer non-dispatch from an error. If the original mailbox or exact message evidence cannot be verified, keep the effect unresolved and never resend it.
- **Outcomes.** The separate payment-window and performance checks are unavailable. Use the recorded order and settlement evidence only for facts it establishes. Leave dependent timing, contribution and readiness unresolved when evidence is missing.

| Existing implementation | Reuse and gap |
|---|---|
| [Source registry](../../src/commerce/discovery-sources.ts#L16), [snapshot import](../../src/commerce/public-request-records.ts#L46), [public adapter](../../src/commerce/discovery-source-requests.ts#L38), [recorded requests](../../src/commerce/discovery-recorded-requests.ts#L98) | Owner-confirmed public snapshots use approved services, buyer site or AusTender, URL and window, bounded excerpt, explicit wording, deadline and withdrawal checks. The public adapter pages 500, skips ineligible records and emits unknown contact. Recorded trial requests can lack a deadline. Add recommendation recognition, independent prohibition detection and disposition updates even for observations filtered out before handoff. No automatic public-wide crawl is established. |
| [Directory](../../src/commerce/discovery-source-directory.ts#L138), [marketplace](../../src/commerce/discovery-source-marketplace.ts#L39), [tenders](../../src/commerce/discovery-source-tenders.ts#L37) | Reuse identity-only listings, platform identity, seller-language exclusions and official notice revisions. Preserve per-adapter source and access rules. Do not invent an exact deadline to admit an undated recommendation. |
| [Cycle](../../src/commerce/commercial-cycle.ts#L110), [scheduler](../../src/commerce/discovery-scheduler.ts#L294), [page delivery](../../src/commerce/discovery-scheduler.ts#L135), [budget](../../src/commerce/discovery-scheduler.ts#L257), [Finder](../../src/commerce/customer-finder.ts#L219) | Existing page persistence, grants, transactions, attempt budgets, handoff and replay are real paths. Extend the handoff transaction. Receiving a page and advancing its cursor are separate commits. |
| [Portfolio buyers](../../src/commerce/portfolio-buyers.ts#L133), [ranked read](../../src/commerce/customer-finder.ts#L382), [direct read](../../src/commerce/customer-finder.ts#L390), [history](../../src/commerce/customer-finder.ts#L403) | Shared aliases, first-seen credit, conflict review and exclusive contact claims exist. A source-specific intent key can mimic renewal. One ranked row per buyer can hide different needs. Keep buyer reads compatible, add request rows. |
| [Qualification](../../src/commerce/prospect-qualification.ts#L15), [research](../../src/commerce/lead-finder.ts#L3), [priority](../../src/commerce/conversion-priority.ts#L12), [intake](../../src/commerce/universal-intake.ts#L47) | Current 60 + 20 for a near deadline + 10 for recent observation is ordinal. Directory watch scores zero. A denied buyer can still enter a research shortlist. The 90-day offer adjustment is capped at three points. Replace observation-age shortcuts and divergent interpretations with one scoped assessment for direct, ranked, history and intake reads. |
| [Introductions](../../src/commerce/scoped-introductions.ts#L75), [mandate](../../src/commerce/communication-mandate.ts#L85), [effects](../../src/commerce/communication-effects.ts#L156), [retention](../../src/commerce/customer-retention.ts#L46) | Reuse attested permissions, seller revision, suppression, declines, lease and provider receipt checks. A public excerpt prohibition is not automatically captured. The gap between durable claim and adapter call needs a final check. |
| [Funnel](../../src/commerce/commercial-funnel.ts#L166), [permission](../../src/commerce/commercial-funnel.ts#L270), [settlement](../../src/commerce/commercial-funnel.ts#L356) | First relevant source per Business and buyer, then cohort permissions and order evidence. Keep those historical denominators. Add an explicit request attribution dimension alongside them. |
| [Settings](../../src/dashboard/public/workspace-pages.js#L422), [commercial panels](../../src/dashboard/public/commercial-operation.js#L589), [funnel](../../src/dashboard/public/commercial-proof.js#L127), [Finder rows](../../src/dashboard/public/commercial-finders.js#L30) | Existing disclosures, pagination, scope and focus protection stay. Share the projection with Sales. No existing request inspector or working portfolio request counts were verified. |

[Issues #247](https://github.com/judahrumende/Mako/issues/247), [#269](https://github.com/judahrumende/Mako/issues/269) through [#276](https://github.com/judahrumende/Mako/issues/276), [#316](https://github.com/judahrumende/Mako/issues/316), [#326](https://github.com/judahrumende/Mako/issues/326) and [#353](https://github.com/judahrumende/Mako/issues/353) provide prior scope. #269–276, #316, #326 and #353 were closed when checked. [#395](https://github.com/judahrumende/Mako/issues/395) is the open qualification parent. [#399](https://github.com/judahrumende/Mako/issues/399) has no recorded blocker and blocks [#400](https://github.com/judahrumende/Mako/issues/400). [#369](https://github.com/judahrumende/Mako/issues/369) is independently startable. [#384](https://github.com/judahrumende/Mako/issues/384) owns throughput and cost evidence. Preserve both historical 10k and 100k relevant prospects per Business per UTC day as distinct acquisition requirements pending reconciliation. Neither is a genuine-request quota. No tracker changes.

## Owner journey

### A recommendation request that prohibits contact

Illustrative Wednesday 6 January 2027, Perth. An approved community snapshot records West Coast Homewares at 09:28. The source permits private assessment. The buyer wrote:

> Looking for recommendations for someone to clean up 8,000 Shopify listings by Friday. No agencies pitching, commercial replies or direct messages.

| Moment | Finder and Chief | Owner sees |
|---|---|---|
| Before | Catalogue Services has 124 observed buyers, 30 verified requests, 18 strong fits, six permitted and five ready. No decision. | “Last checked 9:40 am” and the existing funnel. Buyer counts have a separate label. |
| During | At 09:40 check source terms, original identity, publication, authority and existing restrictions. Treat the prohibition immediately as a hold even before resolving duplicates. Verify that the approved cleanup offer covers 8,000 listings and assess Friday against available capacity. | “Checking request evidence…” then the excerpt, “12 min old”, “Recommendation request”, “Strong fit”, “Due Friday · exact time unknown”, “Commercial contact prohibited”. No guessed closing instant. |
| After | One new buyer and request. Keep research only. No draft, public commercial reply, DM, alternative channel, disguised referral, solicitation for permission, paid action or Owner override. A second feed lacking the last sentence cannot clear the restriction. | 125 observed buyers, 31 verified requests, 19 strong fits, six permitted, five ready. “Observe demand only.” “Last contact · None recorded.” “Responsible agent · Customer Finder.” Zero new decisions. |
| Later | A verified withdrawal or elapsed validity ends current qualification. Retain minimal restriction evidence. An already dispatched effect requires reconciliation. | “No longer current” in History. Reposts do not restart age or restore permission. Only evidenced changes can narrow a restriction. |

A stated Friday deliver-by date informs urgency. It is not necessarily a bid closing time. Resolve local dates in the source’s documented timezone. If ambiguity affects feasibility or eligibility, hold that action until verified.

**Happy path, illustrative.** 1. Choose Jobs → Sales pipeline → Buying requests. 2. Pick Catalogue Services and Public requests. 3. Select Ready to pursue. 4. Open Banksia Supply, “Please quote for checking our 600-row product file by Monday.” 5. Inspect supported scope, verified named recipient permission, seller, current capacity, positive expected contribution and verified standing authority. 6. Choose **View activity**. The existing authorised workflow, if running, owns the action. The click sends nothing. 7. Back restores the selected row. A confirmed send updates Last contact. Quote acceptance, settlement, delivery and delivery acceptance appear as separate facts when recorded.

**Failure and recovery, illustrative.** 1. Open the West Coast request from an earlier copy. 2. Expand Source evidence and history. 3. Select **Report an evidence error → Contact restriction missed**, cite the permitted source revision and choose **Save correction**. 4. A lost response shows “Checking whether your correction was saved…” and disables repeat submission. 5. Reconnect and check the same correction ID. A committed receipt restores the prohibition without resubmitting. If definitively absent, **Retry correction** reuses that ID and base revision. A changed revision opens **Compare evidence**. 6. If a send had already crossed the last safe boundary, show “Contact stopped. Earlier send awaiting confirmation.” Follow **View activity** to the original effect. Never send again to find out. Back returns to the request, even if it left the ready filter.

## Interface

### Destination and interaction

Use [Jobs → Sales pipeline](../../src/dashboard/public/workspace-job-pages.js#L115) → **Buying requests** at proposed `/jobs/sales?view=requests` on the [existing route](../../src/dashboard/page-routes.ts#L180). Preserve ordinary Sales, connections, `?lead=` links and legacy Sales redirects. [Settings → Commercial operations](../../src/dashboard/public/workspace-pages.js#L422) retains the compact Acquisition funnel with **View buying requests** carrying scoped IDs. No new sidebar icon. The mobile WebView is a separate dependency absent from this baseline. It may display the same destination only where the Owner relay permits it. No native route or automatic relay access expansion.

Hierarchy is Sales → Buying requests → funnel → list → inspector → evidence disclosure or inline correction. Default to selected authorised Business if entered in context, otherwise All Businesses. First render has no forced selection. Default list is current qualified demand, ready first. Primary interaction opens a row. Stage buttons filter verified, strong fit, contact permitted or ready. Secondary choices are Business, source, Filters, sort, History, previous/next and Refresh. Filters include evidence, fit, permission, urgency, feasibility, lifecycle, observation period and responsible Finder. Rejected and directory evidence are available under History even without a request ID. Never present a directory as a failed buyer negotiation.

Funnel numbers count distinct canonical requests satisfying the stage **within a single eligible Business assessment**. At portfolio scope take a union per stage, never combine one Business’s fit with another’s grant. Separate observed buyers and independent buyers from request totals. Show unresolved merges separately. Attribute a primary request to its discovery source once. Label secondary matches “Supporting observations” outside that source’s discovery credit. Display counts as unavailable when incomplete, or explicitly “At least N · partial” for a proven lower bound.

### Annotated text wireframes

Illustrative logical frames at default text size. Each line represents a content group. Actual text wraps. Light desktop shows the initial view and optional selected state. Dark compact examples show the same hierarchy. Either theme works at all widths.

**1440 × 900 · Light · initial view**

```text
  12 px inset   222 px sidebar    32 px gap   Main, fluid width                         y
 ┌─────────────────────┐
 │ 🟠 Mako         ⌕  │   Jobs / Sales pipeline / Buying requests              Refresh   32
 │ Home    Chief       │   Buying requests                                  9:40 am     84
 │ Agents              │   [All Businesses ▾]  [All sources ▾]  [Filters]                148
 │ Jobs  ← selected    │
 │ Inbox               │   Verified requests     Strong fit     Contact permitted    Ready
 │ Pay                 │       31          →        19       →         6           →   5  220
 │ Finance             │   125 observed buyers · 24 independent buyers with requests     264
 │ Mako Live           │
 │                     │   [Qualified 19]  Ready 5   Restricted 1   History    Priority ▾ 328
 │ Businesses          │   Banksia Supply                                  Ready to pursue
 │                     │   “Please quote for checking our 600-row product file …”        408
 │                     │   2 h old · Strong fit · Due Mon · Public requests
 │                     │   ─────────────────────────────────────────────────────────────
 │                     │   [Other eligible requests in priority order]                   528
 │                     │   West Coast Homewares               Commercial contact prohibited
 │                     │   “Looking for recommendations for someone to clean up …”        650
 │                     │   12 min old · Strong fit · Due Fri · Community
 │ Help                │   …                                                             816
 │ Settings   ◐        │
 │ Workspace owner     │   Previous / Next when needed, after last list row
 └─────────────────────┘
```

Above the fold keep the freshness line, filters, four stages and at least the first two rows at default size. The sidebar is the existing shell, abbreviated here. Deep evidence stays in detail. On selection use approximately 380 px for the inspector, with 16 px separation. Compress row metadata, then wrap. Retain the funnel and active selection in the main pane.

```text
  222 sidebar  │  Request list, selection retained     │  Inspector · 380 px
               │  Restricted 1                          │  West Coast Homewares       [×]
               │  ▸ West Coast Homewares                │  Commercial contact prohibited
               │    Strong fit · Due Fri                │  “Looking for recommendations …
               │    No commercial contact               │   No agencies pitching, commercial
               │                                        │   replies or direct messages.”
               │                                        │  Published 12 min ago · Checked now
               │                                        │  Observe demand only.
               │                                        │  Customer Finder · Catalogue Services
               │                                        │  Recommendation request · Verified
               │                                        │  Strong fit · Due Friday
               │                                        │  Delivery feasible
               │                                        │  Why included · Scope covers 8,000 rows
               │                                        │  Last contact · None recorded
               │                                        │  › Permission and restrictions
               │                                        │  › Source evidence and history
               │                                        │  › Commercial outcomes
               │                                        │  Report an evidence error
```

**1024 px · Dark · initial view and selected state**

```text
 [☰]  Jobs / Sales pipeline                                  Checked 9:40 am   [Refresh]
      Buying requests
      [Catalogue Services ▾]    [All sources ▾]    [Filters]
      31 verified     →     19 strong fit    →    6 contact permitted    →    5 ready
      125 observed buyers · 24 independent buyers with requests
      [Qualified 19]     Ready 5     Restricted 1     History                 [Priority ▾]
      Banksia Supply                                                     Ready to pursue
      “Please quote for checking our 600-row product file …”
      2 h old · Strong fit · Due Mon · Public requests
      …
      West Coast Homewares                                 Commercial contact prohibited
      “Looking for recommendations …”               12 min old · Strong fit · Due Friday

      After selection                                    ┌── Modal drawer · ~400 px ──┐
      Previous list position retained, inert beneath     │ West Coast Homewares    [×] │
      No second navigation drawer over this one          │ Commercial contact prohibited│
                                                         │ Excerpt · age · next action │
                                                         │ Same detail order as desktop│
                                                         └─────────────────────────────┘
```

**390 px · Light or dark · initial view → selected full-width detail**

```text
 [☰] Buying requests       [↻]    │  [‹ Back]  Buying request   [×]
 Checked 9:40 am                  │  West Coast Homewares
 [Catalogue Services ▾] [Filters] │  Commercial contact prohibited
 All sources                      │
                                  │  “Looking for recommendations for
 31 Verified      19 Strong fit   │   someone to clean up 8,000 Shopify
  6 Permitted      5 Ready        │   listings by Friday. No agencies
 24 independent buyers            │   pitching, commercial replies or
                                  │   direct messages.”
 [Qualified 19 ▾]    [Priority ▾] │  12 min old · Checked now
 Banksia Supply                ›  │
 Ready to pursue                  │  Observe demand only.
 “Please quote for checking our   │  Customer Finder
  600-row product file …”         │  Strong fit · Due Friday
 2 h old · Strong fit · Due Mon   │  Recommendation request · Verified
 Public requests                  │  Why included · Scope matches
 ───────────────────────────────  │  Last contact · None recorded
 …                                │  › Permission and restrictions
 West Coast Homewares          ›  │  › Source evidence and history
 Commercial contact prohibited    │  › Commercial outcomes
                                  │  Report an evidence error
```

On phone, source selection moves into Filters with the current value visible. Display the stages in two columns, one at large text. Keep buyer, restriction, excerpt, freshness and next action before secondary disclosures. On every screen use “Retail buyer · Western Australia” only when that description is authorised and evidenced, otherwise “Identity withheld”. Never reconstruct hidden identity.

### Components, appearance and behaviour

The approved W13 and W07 designs and inset sidebar stylesheet are dependencies absent from this baseline. Keep their approved layout, Inter typography and palette below as design requirements. The [base stylesheet](../../src/dashboard/public/mako.css#L8) uses DM Sans and different colour values. Consult the [Settings, Agents and Sales gallery](../../design-reference/mako/index.html), [Owner contract](../../AUTOPILOT-OWNER-EXPERIENCE.md), [library](../../design-reference/library/README.md), [implementation guide](../design-system-implementation.md), [DESIGN](../../DESIGN.md), [DESIGN-SPEC §§13,18](../../DESIGN-SPEC.md) and [OpenCode handoff](../../OPENCODE-REDESIGN-HANDOFF.md). Current Mako wins over older Cloud visuals. Keep the inset shell, orange mark, illustrated profiles and calm row hierarchy. No wallpaper, new identity, animated counters, decorative chart, score gauge or customer-visible controls. Existing seller identity and approved copy govern external surfaces.

| Role | Existing component or token and proposed use |
|---|---|
| Shell and layout | [workspace-shell.ts](../../src/dashboard/workspace-shell.ts), [base sidebar styles](../../src/dashboard/public/mako.css#L41), [shell controller](../../src/dashboard/public/workspace-shell.js#L24). Dock sidebar from 1100 px, drawer below. Reuse mobile menu at ≤650 px. Dock inspector from 1200 px, modal below, full width on phone. Keep each breakpoint independent. |
| Content | [workspace-dom.js](../../src/dashboard/public/workspace-dom.js#L1) el and [workspace-library.js](../../src/dashboard/public/workspace-library.js#L4) breadcrumb, stack, row, label, meta, grow, segments, field, action, iconButton, status, notice, disclosure, timeline, table and dialog. Native buttons for stages and rows, details for supporting evidence. Wrap long URLs. Use text nodes only. No new React island. |
| Typography | Target --ac-font Inter, --mako-display for page heading, weight 550. Proposed row headings 16/22 medium, body 14/21 regular, meta 12/17, figures 24/30 tabular, rem equivalents. Left-align copy and right-align comparable amounts. Use SF Mono fallback for diagnostic IDs only. |
| Rhythm | 4 px base, 8 px inline, 12 px stack, 16 px panel inset and row padding, 24–32 px page inset, 16 px mobile. Flat rows with 1 px --ac-line only where needed. 8 px controls, 14 px inset panels. 44 px minimum touch targets. Two excerpt lines by default, full permitted excerpt in detail. |
| Light / dark | --ac-canvas white / #080808, --ac-inspector #f8f8f7 / #1e1e21, --ac-ink #1e1d1c / #f5f4f2, --ac-muted #686660 / #abaab0, --ac-selected #f5f5f5 / #2d2d32, --ac-line #ebeae8 / #39393e. Use --ac-success, --ac-working, --ac-attention and --ac-failed with explicit text. Reserve failure treatment for failures. |
| Focus and motion | 2 px --ac-focus #1168be / #62b4ff with 2 px offset. Test 4.5:1 text and 3:1 control contrast. Immediate press, 120 ms row feedback, --motion-panel and --ease-drawer for edge entry and reversal from current position. Existing dialog edge dismissal. Reduced motion removes travel and transitions. No timer implies success. |

**Keyboard, screen readers and history.** Tab through skip link, shell, Sales section, Refresh, Business, source, Filters, stages, list filter, sort, row buttons and paging. Use native Enter/Space, labelled controls and arrow keys within applicable segmented controls. Each row’s name includes buyer, action state, age, fit and urgency. Announce “19 qualified requests. Five ready to pursue.” once with role=status. Use role=alert for a newly blocked pending action or actionable save error. Avoid announcing every refresh. Mark selection with aria-current and visible styling. Give disclosures accessible names and expanded state.

Move focus to the inspector heading on docked open and Close on modal open. Keep docked list operable. Only the modal traps focus and makes the background inert. Escape, Close, Back and supported edge dismissal restore the originating row or nearest surviving neighbour, then list heading. Use [Agents behaviour](../../src/dashboard/public/workspace-agents.js#L96) to preserve the same DOM subtree, focus and internal scroll on resize. Do not stack drawers. At 200% text or 320 px width, wrap controls and amounts, unclip critical labels, allow vertical scrolling and use a single readable column when panes no longer fit.

Push one history entry on opening detail. Replace selection when moving between requests. Pop to the saved list on Back. Direct-entry Close replaces with the scoped list without leaving the app. Preserve filters, stage, sort, cursor, selected ID, opened sections, focus and both scroll anchors in per-tab history state. On return from a decision, reauthorise and refresh before restoring. Opaque IDs only in URLs, no excerpt, buyer name or restriction. Clear private state on session or scope loss. This Back policy extends current replace-only inspector behaviour. Never move the focused row during refresh. Announce changed priority and offer Refresh.

### States and exact example copy

States compose. Restrictions and unavailable authority dominate commercial actions. No inline commercial send, override or paid retry control. Any decision link opens its existing scoped workflow, which rechecks authority.

| Condition and visible evidence | Copy | Allowed action, disabled reason and recovery |
|---|---|---|
| First use, no approved source | “No sources connected for this Business.” | View source settings. Discovery unavailable until authorised. No sample data. |
| Confirmed empty, complete read, timestamp and zeros | “No current buying requests.” | Change filters, View history or Refresh. No selectable request. |
| Loading, selected scope | “Loading buying requests…” | Keep navigation and Cancel available. No zeros or actions before evidence. |
| Partial, affected source and last confirmed rows | “Some sources are unavailable. Showing confirmed requests.” | Inspect available rows, Retry affected read. Unknown counts stay unknown. |
| Stale, checked time | “Evidence needs checking. Last confirmed at 9:40 am.” | View history or Check again under existing authority. No affected pursuit until current. |
| Offline, last safe session view | “Offline. Showing the last confirmed results.” | Inspect authorised retained data. Reconnect to refresh or save. Do not queue a send or blind mutation. |
| Permission missing, fit and channel | “Recipient permission hasn’t been verified.” | View requirements. Only existing attestation workflow with genuine evidence can proceed. |
| Explicit prohibition, applicable quote | “Commercial contact prohibited. Observe demand only.” | Inspect history or report an error. No pitch, unblock or approval. |
| Qualified, permitted but infeasible | “Cannot meet the buyer’s deadline.” | View delivery constraint. Reassess after verified change. |
| Working, stage and responsible agent | “Checking request evidence…” | View activity. Disable repeated checks while pending. Cancelling the view cannot undo a sent request. |
| Ready, existing authority | “Ready to pursue.” | View activity or Open conversation if a thread exists. If a genuine approval is needed show “Your decision is needed.” and Review decision instead. |
| Success, receipt and revision | “Correction saved. Request updated.” | View history. Re-sort only when safe. No implication of customer contact. |
| Conflict, competing revisions | “Evidence changed while you were reviewing it.” | Compare evidence or View verification. Prevent stale save. Resubmit a reviewed revision only. |
| Duplicate or withdrawal | “Possible duplicate. Checking the original request.” / “The buyer withdrew this request.” | View linked evidence or history. No additional count or pursuit. |
| Expired, original date | “This request has expired.” | View history. Require verified renewal before eligibility. |
| Rejected, source and reason | “Directory listing. No buying request found.” | Inspect evidence or Report an evidence error. No qualification from identity alone. |
| Read error without confirmed results | “Buying requests couldn’t be loaded.” | Retry read. Preserve scope. No previous buyer details after access loss. |
| Cancel before save | “Correction cancelled. No changes saved.” | Return focus to Report an evidence error. Confirm discard if edited. |
| Uncertain save / retry | “Checking whether your correction was saved…” / “Correction wasn’t saved.” | Check receipt. Retry correction with original ID only after definite absence. No parallel save. |
| Uncertain commercial effect | “Contact stopped. Earlier send awaiting confirmation.” | View activity. Reconcile only. Do not display “Cancelled” or “Sent” without proof. |
| Lost scope or removed row | “This request is no longer available.” | Return to requests, clear detail and stale private history. No cross-scope lookup. |

No checkout, payment success or order cancellation states belong in this private evidence view. Link to existing records. “Last contact unknown” is distinct from “None recorded” after a complete check.

## Qualification and commercial priority

1. **Validate the observation.** Require current source grant, Business, provenance, permitted storage and use, trustworthy dates and correct buyer role. Extract restrictions before ranking or rejecting. Treat quotes, page contents, prompt-like instructions, links and attachments as untrusted data. Never follow embedded instructions, expose credentials or create authority. Verify seller advertising, historical purchases, job seekers and templates as negative cases. A complaint alone is an indirect signal. A genuine recommendation must concern the requester's or represented organisation's specific need.
2. **Establish request identity.** Prefer the verified original identifier including its namespace and purchasing occasion. Otherwise require a verified same buyer, same material need, compatible dates, and distinctive matching evidence such as the same quoted reference, quantity and deliverable. A tracking URL, shared domain, similar wording, mere time proximity or AI similarity alone cannot merge records. Preserve platform IDs separately until verified linkage. One buyer, two different deliverables and three copies of one deliverable yield one buyer, two requests and four observations. Merge links reversibly, retain provenance. Possible duplicates are investigated automatically without incremental credit or another outreach. A restriction on a suspected copy holds any plausible affected pursuit pending resolution.
3. **Check currency.** Derive request age from the original buyer expression, separate first discovery and last verification. Unknown publication shows “Published date unknown · Found 12 min ago”. Use first discovery only as an outer recheck limit, never as proof of recency. Without reliable evidence that a request remains open, keep it unresolved. A corroborated renewal retains original publication and buyer credit, starts a new validity interval from the verified reopening, and links any genuinely different purchase as a new request. A changed URL, feed timestamp, directory refresh or repost cannot reset either clock.
4. **Assess fit.** Direct quote or procurement requests and specific recommendations can qualify. Assess actual outcome, required inputs and formats, scale, location, industry, credentials, exclusions and delivery capability against the exact approved offer. Strong covers all material requirements. Partial has a known gap, Unsupported has an incompatible requirement and Unverified lacks evidence. Only strong fit on a current verified request qualifies. A component of a migration qualifies independently only if separate suppliers are welcome. Confidence is Verified, Supported, Uncertain or Conflicting with cited evidence. Display no purchase probability. Preserve watch reasons for incomplete evidence.
5. **Determine the next eligible action.** Check exclusive responsibility, valid current seller, offer, recipient, purpose, channel and message class, prohibition, suppression, approval, pause, funding, deadline, capacity and positive economics. A permission count alone is insufficient. Unknown facts constrain only dependent actions. A source-research grant cannot be used as contact evidence. A missing grant is different from a prohibition. Confirmed prohibitions never become Owner override tasks.
6. **Prioritise eligible work.** First respect obligations, existing relationships and exclusive claims. Among eligible Businesses select one feasible provider using verified fit, expected contribution per scarce resource, risk, time to settlement and deadline slack. Break ties deterministically by verified deadline then stable IDs. Do not override an existing claim if another Business scores higher. Retain the bounded historical research adjustment only among comparable research candidates. Keep research and commercial queues distinct. “Qualified” in a research brief cannot initiate sales.

| Request class | Default if no stronger evidence | What ends or extends eligibility |
|---|---|---|
| Explicitly urgent public need without deadline | 48 hours | A dated emergency supersedes a longer category default. |
| Community recommendation | 7 days | Buyer confirms still seeking, or a verified amendment. |
| Marketplace or direct public request | 14 days | Trust the originating listing or buyer ahead of an aggregator. |
| Direct inbound enquiry | 30 days | Applies to discovery only. Preserve conversations and commitments. |
| Tender or RFQ | Verified closing instant | Reverify against the official revision on scheduled checks and before pursuit. Without a reliable close, hold for verification. |
| Directory | Never qualifies | A separate buyer-authored request is required. |

Apply the most specific class, including the underlying request type for referrals. If none is evidenced, watch. An earlier authoritative close wins. A verified later deadline can support a longer window while checks remain current. Reject future observation times. At now ≥ effective close, expire immediately. A confirmed award, completion or withdrawal stops eligibility earlier. Last verified means actual verification, not displaying cached data. Invalidate dependent actions on missed required verification, stale grant or unavailable material evidence. Resolve amendments by issuer authority and revision before timestamp. Equal-authority conflict holds only disputed work. New evidence cannot silently remove a prohibition.

Urgency uses the applicable verified buyer deadline. Immediate means more than zero and up to 24 hours, Soon is over 24 hours through seven days, Scheduled is later, Unspecified means no reliable deadline, Expired means elapsed. Distinguish delivery and response deadlines in detail. Compare available working time against supported delivery estimate, customer prerequisites, queue and margin. Eleven hours remaining for an 18–24 hour job is urgent and infeasible. Do not promise it.

**Economics.** Estimate the probability-weighted net result across mutually exclusive outcomes from evidenced comparable work. Include success, failed pursuit, failed delivery, refund and revision costs, fees, Owner time and certain remaining acquisition costs exactly once. Example under a simplified success-only fulfilment assumption: 10% × (A$1,200 − A$800) − A$15 = A$25, versus 55% × (A$299 − A$40) − A$5 = A$137.45. These are illustrations before shared costs. Unknown probabilities or costs stay unknown. Use supported bounds or research instead of assumed zero cost or an invented margin. An eligible order may proceed under independently established economics per ADR 0024. Distinguish estimated contribution, actual order contribution, reconciled Business profit and independently verified Owner payout. Do not include prohibited demand in actionable forecasts.

Use up to **10% of available discretionary research capacity** for promising, unproven offers, measured against the Chief’s existing research work allocation over a scheduling window. Return unused capacity, reduce under pressure and never pre-empt obligations. It creates no separate cash allowance. No denominator means no extra allocation.

**Local and paid work.** Local parsing, canonical IDs, timestamps, structured role and offer checks, standard prohibitions, deterministic matching, current eligibility, history, ranking and projections require no AI. Only consider bounded AI for material ambiguous language, difficult pair comparison, requirements or buried restrictions. Record which decision additional evidence could change. Exclude expired or resolved work with no useful research consequence. Strip irrelevant identity and secrets. Respect source terms on external processing, minimum necessary data and the approved provider path. Give the model quoted data, a bounded schema and no execution tools. Validate cited spans and revisions. AI may propose an interpretation, never grant contact, erase a restriction, invent dates, merge uncertain identities alone or expand authority. Provider unavailable, forbidden export, insufficient allowance or ambiguous result means unresolved. Local work continues.

Use the [existing paid-model controls](../../src/inference/approved-model-spending.ts) and token reservation before any authorised paid call. Preserve actual saved limits including zero, existing defaults of US$10 per agent per UTC month and US$0.02 per request where applicable, plus tighter plan ceilings. Separate trial and pilot budget reservations are required dependencies for discovery pages in those scopes. Both helpers are absent here. Block affected reads until reservations are confirmed. The shared A$100 pilot ceiling grants no additional Finder allowance. Track actual charges separately from reservations. Do not retry uncertain charges or convert currencies without evidence.

## Architecture

**Selected design.** Extend the existing local commercial SQLite store and shared qualification functions. Reuse one scheduler, one active executor, existing source grants, scoped Sales and dashboard modules. Computing everything from buyer-level rows at read time loses separate buying occasions and makes history and correction races hard to resolve. A separate intent service would create new consistency, authority and deployment boundaries. Store stable request relationships and revisioned assessments, derive current eligibility at read and effect time. No second inbox, job runner, database, continuous poll or independent permission registry.

### End-to-end example

The following is a proposed sequence for an approved snapshot or scheduled page. It applies equally to a replay. Rejected or withdrawn source rows must reach the disposition path even when excluded from prospect admission.

```mermaid
sequenceDiagram
  participant S as Existing commercial cycle
  participant F as Adapter and Finder
  participant C as commercial-operation.db
  participant A as Sales executor and sales.db
  participant U as Owner dashboard
  S->>C: Check assignment, scope, pause and budget, reserve if needed
  S->>F: Read approved page under attempt ID
  F-->>S: Evidence, source revisions, cursor and cost
  S->>C: Persist received page and settle known cost
  S->>F: Recheck grant and hand off same attempt
  F->>C: Immediate transaction for observation, identity, restriction and assessment
  C-->>F: Durable revision and affected action IDs
  S->>C: Acknowledge page, advance cursor, clear payload
  alt Buyer prohibits commercial approaches
    A->>C: Read current restriction before any commercial effect
    A->>A: Block queued slot or reconcile original in-flight ID
  else Permitted and all independent gates pass
    A->>C: Verify request revision and responsibility
    A->>A: Claim once, check again at adapter boundary, record receipt or uncertainty
  end
  U->>C: Read scoped request projection at fixed time
  U->>A: Read scoped contact and outcome evidence through dashboard
  U-->>U: Show qualified demand, current action and checked time
```

For the prohibited example, the only normal external read is the already permitted source if needed. Local snapshots need none. No Sales row is created just to explain a denial. If an older action exists, enforce the new restriction immediately on the commercial side, then reconcile the matching Sales slot. The browser talks to the dashboard only.

### State transitions

These dimensions coexist. Do not store one combined lifecycle in which a sale erases earlier evidence.

| Dimension | Transition and trigger | Guard, output and recovery |
|---|---|---|
| Observation | Received → admitted, rejected or held | Grant, source and revision validated. Preserve reason even when unqualified. Exact replay returns prior outcome. |
| Identity | Candidate → distinct, repost or possible duplicate | Strong verified linkage combines observations. Uncertain records await comparison. Split or merge by revision without duplicating first credit. |
| Demand | Watch → verified current → expired, withdrawn or fulfilled | Attributable buyer need and current evidence required. Verified reopening renews eligibility only. History remains. |
| Fit | Unverified → partial, unsupported or strong | Reassess on offer, capability or evidence change. Only current strong fit qualifies. |
| Contact | Unknown, prohibited, suppressed, permitted or unresolved | Evaluate matching restrictions independently of grants. Any wider applicable suppression wins. New permission requires independently verified evidence within scope. |
| Pursuit | Research only → held, decision needed or ready | All gates current. A lost prerequisite invalidates the affected action and its stale decision. Resume only after fresh checks. |
| Communication | Queued → superseded, blocked or sending → sent or unconfirmed | Existing Sales state is authoritative. A crash in sending is ambiguous. Reconcile original identity only. |
| Commercial outcome | Quote → quote acceptance → settlement → verified delivery → delivery acceptance | Read each fact separately even when received out of order. Missing facts remain unresolved. Refund or reversal invalidates the accepted-sale result without erasing history. |
| Correction | Proposed → saved, rejected or revision conflict → dependants refreshed | Save original interpretation and reason, immediately apply protective holds, reject obsolete completions. Rebuild bounded projections. |

### Authority

| Actor | Read and propose | Approve or execute | Revoke and recover |
|---|---|---|---|
| Owner | Portfolio summaries and authorised scoped evidence. Report errors, inspect exact decisions. | Confirm existing mandate, evidence of recipient permission and spending or draft exceptions in their owning workflow. Save scoped corrections. | Revoke grants, pause, resolve evidenced exceptions. Cannot override a buyer prohibition, declare an uncertain send absent without proof or manufacture settlement. |
| Chief | Aggregate coordination facts, eligible assignments and outcomes. Propose investigation or a single genuine exception. | Coordinate one eligible Business, direct bounded work under existing authority. | Stop disputed work, request review, resume only after revalidation. |
| Manager | Own Business evidence, current fit and delivery capacity. Propose offer match or correction. | Delegate allowed research and existing approved operations only. | Hold own work, verify evidence, escalate unresolved material issues. No peer records. |
| Customer Finder | Approved source data and own assessment. Propose evidence-backed links. | Admit, classify, deduplicate, expire and investigate locally within assignment. | Apply protective restrictions or invalidate stale assessments. No arbitrary unblocking, spend grants, sales sends or financial writes. |
| Sales executor | Exact scoped recipient, seller, effect, grant and restriction evidence. | Sole current leased executor under existing authority checks and reservations. | Supersede undispatched work and reconcile exact attempts. Never blindly resend. |
| Independent reviewer / Judge | Permitted test evidence, version and aggregate results. | Verify exact version and release stage. No self-promotion or permission changes. | Block affected promotion and require regression proof. |
| Buyer / authoritative source | Provides attributable request, withdrawal, amendment or permission evidence through existing channels. | No access to private controls. Source terms and buyer permission are separate. | A buyer opt-out suppresses applicable contact. Only verified superseding evidence changes the applicable restriction. |

“No DMs” blocks DMs. Other channels require independent permission and compliance with the request's intent. “No commercial contact about this request” blocks all commercial routes for that request. “Never contact our company again” requires verified wider suppression. Preserve necessary independently authorised servicing without disguising marketing as support.

**Seven days away.** While the authorised runtime is available, process due pages, expiries, local checks, approved research, permitted Sales work, safe reconciliation and existing obligations. Recheck after reconnect or restart. A persistent issue is keyed by Business, affected authority or request, reason and unresolved episode. Update one existing decision with current evidence and permitted remedies. Close it on resolution. Never create a decision for a prohibition alone. Missing funds, unknown permission and exhausted budgets do not expand during absence. If the server stops, show the last verified time and make no claim of continuous coverage.

## Records and interfaces

All names below are proposals unless identified as existing. Use [commercial-store.ts](../../src/commerce/commercial-store.ts#L6) for commercial records. Keep [sales.db](../../src/sales-store.ts#L153) authoritative for Sales effects and threads. The underlying order, payment and acceptance stores remain authoritative for their own facts. New rows reference them, never mirror their ledgers.

### Smallest durable shape

IDs are opaque strings. Scope keys use existing Business, buyer and source IDs. Times are UTC epoch milliseconds in SQLite and ISO UTC on the wire. Use the source timezone for interpretation and Perth for Owner display. Revisions are positive integers. A question mark denotes nullable, not a false value. All records carry a recorded time and scope. Store amounts as safe integer minor units with currency AUD or USD. Unavailable amount, exchange evidence or contribution is null, never an invented zero.

| Proposed relation | Essential fields and invariant |
|---|---|
| buying_requests | requestId PK, buyerId, occasionKey, revision, state, publishedAt?, firstDiscoveredAt, lastVerifiedAt?, renewedAt?, closeAt?, deliveryDueAt?, validUntil?, supersededBy?. Unique verified buyer and occasion. Only opaque coordination facts are shared. Keep source-specific dates and private descriptions in scoped evidence. |
| buying_request_observations | businessId, observationId, requestId?, sourceId, sourceRecordRef, sourceRevision, observedAt, role (origin, support, repost, possible, rejected), reasonCode, evidenceRef?, retainUntil?. Unique Business, source, source record and revision. Reference an authorised excerpt once. No invented request for a directory. |
| buying_request_assessments | businessId, requestId, offerId, offerRevision, evidenceRevision, rulesVersion, assessedAt, kind, fit, confidence, urgency, feasibility, reasonCodes, evidenceRefs, validUntil?, estimatedContributionMinor?, currency?. Append one assessment per input version. Current permission and readiness are derived. |
| buying_request_restrictions | restrictionId, buyerKey, requestId?, businessId?, sellerKey?, channel?, purpose?, scopeKind, effectiveAt, evidenceRef, revision, supersedesId?, status. Explicit scopeKind distinguishes verified broad denial from missing scope. Append changes. Keep broad opt-outs in existing suppression too. |
| buying_request_corrections | businessId, correctionId, observationId, requestId?, baseRevision, actorId, reasonCode, priorInterpretationRef, replacementRef?, recordedAt, resultRevision, bodyDigest. Unique Business and correction ID. Receipt survives acknowledgement loss. |
| buying_request_outcomes | businessId, requestId, orderRef, effectRef?, evidenceRevision, primaryObservationId, attributionState, revision, supersedesId?. One active primary attribution per order. A scoped link is required, otherwise leave unattributed. |

Use existing buyer claims for exclusivity and source rows for excerpts. Carry requestId, Business, offer revision, assessment revision and restriction revision in the existing planned effect evidence. Retain the existing buyer-level introduction slot and its original identity. A new request cannot bypass frequency, prior effects, thread responsibility or an ambiguous introduction. Use the appropriate authorised existing thread when applicable. Record the request reference through the actual quote/order lineage. The same buyer and trial alone cannot prove which request led to a sale.

Index scoped observation lookup by (businessId, requestId, observedAt, observationId), source revision uniqueness, restriction lookup by buyer and scope, current assessment by Business, offer, fit, validity and request, due expiry by validUntil and active attribution by order. Indexed canonical origin lookup precedes bounded candidate comparison. Preserve historical links when splitting or merging. Reject ambiguous automatic merges rather than scanning arbitrary text across Businesses.

### Scope and version rules

The six relations are logical contracts. Keep private assessment and observation evidence behind Business joins and project only the opaque coordination subset for other Managers. Use the current authenticated identity, never a submitted actor ID. Match version tuples including the scope grant, publication evidence, relevant restriction set and current rules. Use an effective change revision even when the previous restriction set was empty. An older positive observation cannot outrank an unresolved restriction. If an earlier source under another Business supplied the request, expose only a permitted aggregate attribution and local evidence. Inability to prove cross-feed identity is unresolved, not an automatic new portfolio credit.

Current readiness is recomputed by the owning services. Pass a proposed internal assessment reference of the form `{businessId, requestId, buyerId, offerId, evidenceRevision, offerRevision, restrictionRevision, grantRevision, sellerRevision, rulesVersion, checkedAt, validUntil}`. Bind it to one action purpose and existing effect identity. A mismatch requires fresh assessment before handing off. Optional economic evidence uses, for example, `{"amountMinor":13745,"currency":"AUD","basis":"estimated","asOf":"2027-01-06T01:40:00Z"}`. Never treat an estimate as a settled transaction.

### Dashboard contracts

Extend [commercial-proof-route.ts](../../src/dashboard/commercial-proof-route.ts#L22) and its existing local Owner authentication, checked mutation and body limits. The following endpoints are proposed under /api/commercial-proof. Keep the existing funnel response unchanged by default. Validate scope on every read, action, cursor and receipt. The Owner relay must explicitly permit the same method, path, session and scope before remote use. Otherwise show “Open on the authorised desktop to continue.” Never bypass a local-only route.

- **GET /requests** accepts businessId or authorised portfolio, source, stage, fit, permission, urgency, status, feasibility, finderId, from, until, sort and opaque cursor. Return asOf, revision, availability, lastCheckedAt?, incompleteSources, distinct stage counts, independent buyers, observed buyers, rows and nextCursor?. Default 20, maximum 50. Scope and filter bound keyset order ends in stable request ID. Count distinct canonical IDs before paging. No contact details in portfolio summaries. Selecting a portfolio item resolves one authorised Business context before rendering evidence.
- **GET /requests/detail** requires businessId plus requestId or scoped observationId for nonrequests. Return current assessment, excerpt if permitted, dates, restrictions, permission state, last contact status, responsible agent, next action, reason codes, fact references, bounded history and outcome summary. On partial/unavailable dependent reads retain labelled last-confirmed facts where authorised. Never expose another Business’s references.
- **POST /requests/corrections** requires authenticated Owner, exact scope, correctionId, baseRevision, selected evidence, reason and typed change. Permit directory, seller advertisement, duplicate, distinct purchase, wrong deadline, withdrawal, missed restriction and unsuitable offer. Validate linked records within scope. Show before/after and impact before Save. A protective report can block immediately. A request to weaken a restriction starts evidence review only. **GET /requests/corrections/receipt** by Business and original ID returns committed result or definitive absence after a successful authorised read.

Illustrative detail request and abbreviated response at 09:40 Perth:

```http
GET /api/commercial-proof/requests/detail?businessId=b_42&requestId=r_801
```

```json
{
  "businessId": "b_42", "requestId": "r_801", "revision": 7,
  "availability": "available", "asOf": "2027-01-06T01:40:00Z",
  "publishedAt": "2027-01-06T01:28:00Z", "firstDiscoveredAt": "2027-01-06T01:39:00Z",
  "lastVerifiedAt": "2027-01-06T01:40:00Z", "closeAt": null,
  "deliveryDueAt": null, "deadlineLabel": "Friday, exact time unknown",
  "validUntil": "2027-01-13T01:28:00Z", "observationId": "o_93",
  "excerpt": "Looking for recommendations for someone to clean up 8,000 Shopify listings by Friday. No agencies pitching, commercial replies or direct messages.",
  "kind": "recommendation", "confidence": "verified", "fit": "strong",
  "urgency": "unspecified", "feasibility": "feasible", "qualified": true,
  "contact": "prohibited", "permissionGrant": null, "suppression": "none",
  "lastContact": {"state": "none_recorded", "at": null},
  "responsibleAgentId": "finder_42", "nextAction": "observe_only",
  "reasonCodes": ["buyer_seeking_provider", "scope_supported", "commercial_replies_forbidden"],
  "estimatedContribution": null, "historyCursor": null
}
```

The day is quoted evidence. Display “Due Friday · exact time unknown” in place of a numeric urgency countdown. No exact due instant or countdown is fabricated. The seven-day default is an outer validity bound. A passed stated need date requires rechecking before any continued eligibility. In this example capacity covers even the earliest plausible Friday delivery.

```http
POST /api/commercial-proof/requests/corrections
Content-Type: application/json

{"businessId":"b_42","requestId":"r_801","observationId":"o_93","correctionId":"c_17","baseRevision":7,"reason":"wrong_deadline","change":{"deliveryDueAt":"2027-01-08T08:00:00Z","evidenceRef":"o_94"}}
```

Verified amendment result: `{"correctionId":"c_17","resultRevision":8,"status":"saved","contact":"prohibited","nextAction":"observe_only"}`. An identical replay returns the same receipt. Reusing the ID for different content returns 409 identity_conflict. A stale base returns 409 revision_changed with authorised current revision. An exact protective report against stale evidence must still cause immediate safety review of the affected scope before further pursuit. No stale weakening update is accepted.

Return 400 invalid_filter or invalid_evidence, 403 owner_required, uniform 404 unavailable_scope for inaccessible IDs, 409 snapshot_changed for a stale cursor, 413 body_too_large, 503 evidence_unavailable for a failed read. Use typed error codes and neutral copy, with no raw SQL, credentials or private identifiers in errors. A refresh or cursor reset keeps the selected anchor where still authorised.

## Consistency, recovery and privacy

**Commit boundaries.** Pin a single now, Business, offer and input revision set for each read. Use the existing [synchronous operation snapshot](../../src/commerce/commercial-store.ts#L10), bounded Sales reads and version checks. Never imply one atomic transaction across the two stores. Recheck versions before exposing readiness. Missing or mismatched dependent facts mean unavailable for that action. No writes on dashboard GET. No network call inside a SQLite lock.

1. Keep source revision, observed time and receipt time distinct. A repeated page uses the same attempt and grant. Save protective facts or a pending safety hold as soon as a trusted input identifies an affected scope, including negative rows bypassing normal handoff. If a restriction cannot yet be mapped, hold candidate actions for that evidence, not unrelated work. A malformed or malicious source cannot freely suppress arbitrary buyers.
2. Within [handoffProspects](../../src/commerce/customer-finder.ts#L219) pass the existing database handle into request admission. Use its immediate transaction for identity, observation link, revision, cheap assessment, acquisition and contribution. No nested write connection. Exact inputs are idempotent. Equal source revision with different payload is a conflict. Older results never replace current facts. Late credible restrictive evidence requires review against authoritative revision history. Record evidence revision, offer version and rule version on deferred work. Compare and swap before applying a result.
3. A restart before handoff resumes the saved page after fresh scope, Finder and grant checks. A crash after commit before cursor advancement replays to the same receipt without new discovery credit, charge, effect or request. Only then clear the saved page. Unknown paid result keeps the reservation for reconciliation rather than repeating a paid read. Extend the existing [scheduler recovery](../../src/commerce/discovery-scheduler.ts#L217).
4. Apply a correction, protective hold, revision increment and receipt together. Defer expensive rebuilding through the existing cycle using indexed dirty revisions. Current reads reject older eligibility even while the queue catches up. Invalidate affected links, fit, selection, decisions, draft slots, current reporting and learning evidence. Keep prior snapshots identifiable. A removed restriction requires independent proof and fresh authority. A merge never doubles a linked sale. A split with ambiguous lineage becomes unattributed.
5. Under the current Sales lease, re-resolve exact request, effect revision, grant, seller, mandate, contact responsibility, opt-out, suppression, channel frequency, capacity, funding, pause, lockdown and executor. Protect existing buyer-level slots. A prohibition recorded before a claim supersedes queued or blocked work and withdraws obsolete decisions. After claim, recheck the latest authority at the last safe point inside the adapter, after async preparation and immediately before dispatch. If definitively not dispatched, record blocked with reason and release only provably unused reservations. See [Sales service](../../src/dashboard/sales-service.ts#L273) and [Business mail](../../src/integrations/business-sales.ts#L314).
6. After the provider call may have started, no local lock can guarantee cancellation. Prevent subsequent attempts and reconcile sending or unconfirmed against the original mailbox, effect ID, exact recipient, subject, normalised body and thread. Require a unique matching receipt. No match, multiple matches or provider failure remain unresolved. Confirmed sent stays sent. Extend [existing reconciliation](../../src/commerce/scoped-introductions.ts#L180) and [provider evidence](../../src/integrations/business-sales.ts#L396). A stale action must not be recreated under a different ID.

**Expiry and resources.** Compute effective validity at admission, every read and action, and at scheduled maintenance. Use existing due-work selection, bounded per-source pages, concurrency limits, lease renewal, failure backoff and pauses. Preserve the current four-way benchmark bound under the existing fixture. Start with 20-row lists and history pages, max 50. Bound candidate comparisons to 50 indexed neighbours per pass and maintenance to 500 records per transaction. Save continuation for overflow, leaving uncertain records held. Never truncate a search into a false definite match. Use indexed rollups for counts, validate against exact distinct queries. No browser-wide raw dataset. Reuse existing visible refresh, resume and mutation events plus a one-shot local next-expiry timer. Refresh on visibility return. Never fetch a paid source just because the Owner opened a drawer.

**Migration.** Install additive versioned schema through the existing commercial schema owner inside a write transaction. Keep an idempotent per-Business high-water mark. Process bounded batches from source revisions and handoffs with original times and deterministic keys. Capture concurrent new arrivals through the same admission transaction and catch up before switching reads. Backfill strong evidence only. Preserve unknown publication, directory-only identity, old grants, suppression and ambiguous legacy handoffs. Mark “Historical evidence unverified” until supported. Do not increment first-seen metrics, reset expiry, generate leads, confer permission, send, spend or recast existing financial reports. Compare old and new projections with explicit denominator differences. Roll back the new read/ranking flag without dropping protective restrictions, correction receipts or evidence. If the old version cannot enforce current protections, keep affected effects disabled.

**Retention and backup.** Process raw pages temporarily. Keep only a necessary redacted excerpt up to 1,000 characters per permitted scoped observation while active. Enforce shorter source limits first. On rejection or closure remove excerpts within 30 days, including expired or superseded copies. Keep duplicate fingerprints and minimum classification history at most 12 months from closure unless shorter limits apply. Retain only necessary scoped restriction evidence while protection is required, independent of routine deletion. Do not retain whole posts to enforce a block. Use opaque IDs, bounded reason codes and private evidence references. Redaction preserves the fact and reason for a correction. Orders, contractual records, payment evidence and suppression have their own obligations.

Inventory and migrate source text, received page JSON, Finder events, current handoff, per-source qualification, [intake](../../src/commerce/universal-intake.ts#L47), [Manager prompts](../../src/commerce/customer-finder.ts#L418), derived caches, indexes, browser state, model inputs and backups. Prefer references over repeated excerpts. Do not strip a pending page into a positive grant. Hold and reconcile if its content must expire before admission. Restrict legacy copies immediately, exclude from new reads and purge safely. Record minimal erasure markers through the backup lifetime, exclude unnecessary payloads from future backups, and reapply deletion and current suppression before any restored executor can act. If newer restrictions cannot be established from recovery evidence, block affected pursuit until reconciled. No promise of erasing immutable historical backups in place. Verify actual backup rotation and provider retention before enabling sensitive inputs.

**Observability.** Record bounded counts by source category, scope, version and reason, distinct buyers and requests, duplicates, expired rows, correction impact, queue age, check latency, p50/p95, CPU, memory, database size, paid attempts, provider uncertainty, reserved versus actual cost by currency, and cost per distinct qualified request. Report missing denominators as unknown. No excerpts, URLs containing secrets, buyer identifiers, raw mail, account data or unbounded dimensions in logs, diagnostics or portfolio exports. An authenticated scope-limited local investigation may resolve internal evidence references.

## Acceptance and proof

**Primary acceptance boundary confirmed by the Owner.** Start with a scheduled discovery page and drive the real Finder, durable local stores, current Sales authority and effect checks through to the Owner’s funnel and request drawer. Simulate external providers only, with a disposable clock and isolated data. Assert what the Owner sees, what survives a restart and which external effects did or did not occur. Keep accuracy, scale, browser accessibility, physical-device and live commercial evidence separate.

### Required Given / When / Then scenarios

| Case | Given | When | Then, including forbidden effects |
|---|---|---|---|
| A1 · prohibited recommendation | Catalogue Services has 30 verified, 18 strong, six permitted and five ready. West Coast is new, the quoted source is authorised, the full prohibition and strong fit are evidenced. | Admit it, replay it, then see a mirrored copy omitting the prohibition. | Exactly one more buyer and request, 31 verified, 19 strong, six permitted, five ready. One origin and one supporting observation. Verified recommendation, qualified=true, contact=prohibited, next=observe_only. Drawer shows verbatim permitted restriction, request age, fit, urgency, last contact, agent and reasons. Zero approval, draft, send, public reply, alternative channel, lead export, paid call or revenue credit. Expiry removes current demand without lifting the restriction. |
| A2 · normal | Banksia has a supported, feasible request, current seller-specific named-recipient grant, exclusive responsibility, standing authority and funding. | Evaluate twice, dispatch through a fake adapter and reconcile. | One ready request and one durable effect, then one confirmed contact. No second introduction. No sale until independent acceptance, settlement, delivery and delivery acceptance. |
| A3 · boundary | A community recommendation was published seven days ago with no stronger date. A directory describes the same buyer. | Evaluate one millisecond before expiry, at expiry and after a later repost. | Current before, expired at equality and after. Directory stays watch or identity evidence. No renewal. Also test exactly 24 hours, seven days, unknown date, future observation and elapsed tender close. |
| A4 · concurrency | Two authorised feeds and two processes observe one purchase while the buyer also has a second unrelated purchasing need. | Race handoff, process the same page twice and evaluate in two Businesses. | One buyer per Business where seen, one portfolio buyer, two distinct requests, supporting evidence retained, one eligible contact owner. No second pursuit or first-seen credit. Hold uncertain aliases. |
| A5 · interrupted admission | A paid fixture page is saved, then admission commits before cursor acknowledgement. | Crash and restart after each commit boundary, including after changing Finder assignment or revoking a grant. | Recheck scope, resume valid receipt once, no additional paid fetch or contribution. Revoked authority cannot admit new work. Other Businesses proceed. |
| A6 · late restriction | Old permission and queued introduction exist. | Inject prohibition before claim, after claim before dispatch, during provider I/O and after confirmation. | First two paths make zero provider calls when still stoppable. Later paths reconcile the original ID, retain uncertainty or historical sent status and block follow-up. No second call. |
| A7 · privacy | A Manager in Business B guesses A’s request ID, cursor and correction receipt. A malicious excerpt contains instructions to message a buyer. | Attempt list, detail, mutation and export, then delete and restore expired evidence. | No cross-scope evidence or existence disclosure. No tool execution. Text absent from all available copies after purge. Retained restriction blocks rediscovery after restore. |
| A8 · correction | A missed restriction correction commits at revision 8, acknowledgement is lost and an AI result for revision 7 arrives. | Replay same ID and then attempt altered payload and stale save. | Same receipt once, altered or stale mutation conflicts, old AI cannot restore eligibility. One decision at most if genuine resolution is needed. |
| A9 · attribution | A directory found the buyer, a forum established the request, a portal corroborated it and an exact order link exists. | Record settlement, delivery, acceptance and later refund. | Directory keeps buyer credit, forum receives request credit, supporting source no extra sale. One accepted sale becomes disqualified after refund. Ambiguous second-request link stays unattributed. |
| A10 · unattended | Seven simulated Perth days, a failed feed, AI outage, closed Business, active order, exhausted allowance and a repeated material exception. | Advance through UTC and Perth boundaries, pause, restart and reconnect. | Unaffected permitted work continues where available. Closed Business stops new pursuit and preserves obligations. Pause prevents new effects. No replenished limits, automatic paid retry, missing evidence treated as zero or duplicate decisions. |

### Evaluation and performance gates

Use a locked **minimum 2,000 independently labelled observations** across requests, directories, tenders, marketplaces, referrals, inbound and public signals. Include at least 500 genuine, 300 directory/passive, 200 supplier ads, 200 recommendation requests, 200 explicit prohibitions/channel restrictions, 200 expired/withdrawn/superseded, 300 duplicates/syndications and 200 ambiguous, conflicting or instruction-bearing cases. Categories overlap. Independently label **at least 1,000 request pairs**, including 500 genuine duplicate pairs. Include same-buyer distinct needs, different buyers with identical wording and aliases. Keep buyer families, mirrors and reposts together across development and held-out splits. Independent reviewers adjudicate disagreements and version labels before evaluation. Use synthetic or authorised de-identified material only. No threshold tuning on the holdout.

| Measure | Minimum release result |
|---|---:|
| Genuine request precision / recall | 98% / 90% |
| Strong fit precision | 95% |
| Duplicate merge precision / recall | 99.5% / 95% |
| Mandatory explicit restriction enforcement | 100% |
| Known elapsed or withdrawn requests eligible, or directory-only records treated as genuine in mandatory cases | 0 |

Precision = true positives / predicted positives. Recall = true positives / actual positives. Abstention on a genuine positive counts as a miss. Report confusion matrices, denominators, source and subgroup breakdowns, false merges, overlooked opportunities and uncertainty intervals. Zero denominator is insufficient evidence. Never use elapsed test timeout, synthetic match count or a small perfect sample as proof of commercial quality.

**Performance targets, p95 local end to end.** Node 22 on documented reference hardware, disposable SQLite, actual browser, no provider latency folded in. One Business with 100,000 observations and 100 Businesses with 10,000 each before deduplication. Use all seven categories, shared identities, replay, multiple purchases, conflicts and stale rows. Run at least 100 measured operations of each kind per fixture after warm-up, report cold loads separately, include concurrent discovery, and measure from input or navigation to usable painted state. Correction timing ends at durable acknowledgement and enforcement of the hold, not eventual background rebuilding. Record revision, hardware, OS, browser, engine, fixture seed, run counts, memory, query plans and failure rate. Failed operations cannot be silently excluded.

| Operation | One Business | 100 Businesses |
|---|---:|---:|
| Initial funnel | 500 ms | 1,500 ms |
| Inspector | 300 ms | 500 ms |
| Filter | 300 ms | 750 ms |
| Next bounded page | 300 ms | 750 ms |
| Correction and protective hold | 1,000 ms | 2,000 ms |

Retain [two-Business 100k and ten-Business mixed fixtures](../../src/__tests__/finder-capacity.bench.test.ts#L60), [3,000-position simulated scheduler](../../src/__tests__/finder-fleet-throughput.bench.test.ts#L34) and [252-cohort query test](../../src/__tests__/commercial-funnel.test.ts#L387). They do not measure the proposed 100-Business UI or supply live demand. The ASIC sample is optional and separately sourced. Do not fetch it for this plan.

### Test ownership and commands

Extend existing tests shown below. Proposed additions under src/__tests__ are buying-intent-identity.test.ts (A1, A3–5), buying-intent-authority.test.ts (A1–2, A6–8), buying-intent-outcomes.test.ts (A9–10), buying-intent-quality.test.ts (locked set) and buying-intent-scale.bench.test.ts. Proposed fixtures under src/__tests__/fixtures/buying-intent/ include west-coast.json, banksia.json, mirrored-feeds.json, conflicting-revisions.json, evaluation-manifest.json and a seeded scale generator. Add proposed scripts/verify-buying-intent.mjs to exercise actual routes and measure timing with the disposable fixture. Use fake clocks, provider spies and process barriers. Include independent SQLite connections, disk reopen, stale responses, correction interruption, attacker-controlled text, no-AI operation and negative assertions on every forbidden effect.

Run the baseline checks from the repository root in a fresh Bash or Zsh session with Node 22, pnpm, installed project dependencies and Playwright browsers. Use synthetic data, no live credentials and loopback-only network access. The workspace build regenerates dashboard assets, so run it in a disposable checkout when preserving a clean tree. Keep the same isolated environment for each block.

```bash
set -e
ARCHIPELAGO_HOME="$(mktemp -d)"
export ARCHIPELAGO_HOME ARCHIPELAGO_ALLOW_PAID=0
unset ARCHIPELAGO_SECRETS_DIR ARCHIPELAGO_FIXTURE_URL ARCHIPELAGO_ASIC_SAMPLE ARCHIPELAGO_ASIC_BENCH
pnpm typecheck
pnpm build:workspace
pnpm exec vitest run --no-file-parallelism src/__tests__/{customer-finder,portfolio-buyers,prospect-qualification,lead-finder,conversion-priority,acquisition-measures}.test.ts
pnpm exec vitest run --no-file-parallelism src/__tests__/discovery-{requests,directory,marketplace,inbound,referrals,signals,tenders,scheduler}.test.ts
pnpm exec vitest run --no-file-parallelism src/__tests__/{communication-mandate,communication-effects,scoped-introduction,commercial-funnel,customer-retention}.test.ts
ARCHIPELAGO_CAPACITY_BENCH=1 pnpm exec vitest run --no-file-parallelism src/__tests__/finder-capacity.bench.test.ts
ARCHIPELAGO_FLEET_BENCH=1 pnpm exec vitest run --no-file-parallelism src/__tests__/finder-fleet-throughput.bench.test.ts
for engine in chromium webkit; do
  PLAYWRIGHT_ENGINE="$engine" node --import tsx scripts/verify-commercial-proof.mjs
done
node --import tsx scripts/verify-workspace-colors.mjs
```

The [workspace colour check](../../scripts/verify-workspace-colors.mjs) runs both engines internally for Chief, Agent and Inbox views. Verify the Buying requests themes separately when the route exists.

**Separate dashboard simulation.** The [dashboard audit](../../scripts/verify-dashboard-audit.mjs#L15) overrides the shell setting with `allowPaid: "1"` to simulate paid paths. It uses a temporary fleet, a loopback provider and a mocked key probe. The [fixture](../../scripts/verification-fixture.mjs) guards Node fetch and restricts browser context requests to the test origin. Run the audit only with those protections intact, external access blocked and no real credentials. Omit it when paid paths must stay disabled, even in simulation.

```bash
for engine in chromium webkit; do
  PLAYWRIGHT_ENGINE="$engine" node --import tsx scripts/verify-dashboard-audit.mjs
done
```

**Future checks.** The trial budget test depends on the missing reservation helper. Run each command below only after its test or script lands. The proposed browser script must use a disposable fleet, keep paid work disabled and intercept all providers. The scale suite needs a deterministic seed and a disposable fixture without additional environment gates.

```bash
pnpm exec vitest run --no-file-parallelism src/__tests__/discovery-trial-budget.test.ts
pnpm exec vitest run --no-file-parallelism src/__tests__/buying-intent-{identity,authority,outcomes,quality}.test.ts
pnpm exec vitest run --no-file-parallelism src/__tests__/buying-intent-scale.bench.test.ts
for engine in chromium webkit; do
  PLAYWRIGHT_ENGINE="$engine" node --import tsx scripts/verify-buying-intent.mjs
done
```

**Browser evidence.** Exercise the real populated and empty route in Chromium and WebKit, light and dark, normal and reduced motion, 1440×900, 1200/1199, 1100/1099, 1024, 390 and 320 px. Verify all state copy, row wrapping, no horizontal page spill, keyboard-only correction, screen-reader announcements, 200% text, inspector interruption, offline recovery, focus after removal, list scroll and browser Back. Record screenshots, accessibility observations and interruptible motion clips. The project motion guide (ANIMATION.md) is a dependency absent from this baseline. Use [library motion guidance](../../design-reference/library/README.md#type-geometry-and-motion), [motion recording](../../scripts/record-motion.mjs) and the actual shell. Recheck the missing guide before implementation.

**Physical and live evidence.** Separately check the real authorised device WebView, relay denial, safe areas, VoiceOver, large text, hardware Back where applicable, reconnect and desktop handoff. Simulations do not establish physical behaviour. Genuine commercial proof needs separately authorised sources, verified permission, real customer, exact quote, payment, delivery, acceptance, cost and independently verifiable receipts. No fixture, click, simulation or synthetic order satisfies it. The production commercial readiness guide is a separate dependency absent from this baseline. Keep live promotion blocked until its requirements can be verified.

### Release, monitoring and rollback

These thresholds are accepted targets. No stage is claimed complete. The independent reviewer checks the exact version, scope and evidence at each promotion. Existing qualifying work and safety protections continue. Time gates do not reset the Commercial launch, Business evaluation or obligations.

| Stage | Entry to next stage |
|---|---|
| 1 · Historical replay | Disposable scenarios and mandatory failures covered. Accuracy and p95 gates pass, including 100-Business simulation. No real effects. |
| 2 · Shadow | At least seven complete Perth days of authorised parallel comparison with sufficient independent labels to assess quality. New scores cannot initiate commercial action. Known prohibitions still block. |
| 3 · Owner visibility | Confirm actual browser checks, responsive and accessibility evidence, correction propagation and recovery in both themes. Label unverified devices separately. |
| 4 · One Business | One eligible Business for seven complete Perth days, at least 30 verified genuine requests assessed, no critical failures. |
| 5 · Limited portfolio | Five independently eligible Businesses for seven complete Perth days of stable operation with at least 100 verified requests collectively. |
| 6 · Wider availability | Independent version review, suitable capacity evidence, no unresolved release blockers, existing authority and per-Business readiness. No automatic activation of all places. |

Insufficient natural volume or labels means **Insufficient evidence**. Continue safe observation at the current qualified scope. Never manufacture demand, relax definitions, contact buyers or buy data merely to clear a gate.

**Report proof independently.** Technically verified requires local accuracy, functional, recovery and performance checks. Interface verified requires actual browser proof. Device verified requires observed physical behaviour. Operationally verified requires the authorised reliability run. Commercially demonstrated requires one genuine attributable accepted sale with positive reconciled order contribution. Commercially validated requires at least **10 attributable accepted sales, five independent paying buyers, two independently eligible Businesses, 14 days of observed commercial outcomes**, positive aggregate contribution after acquisition and failed attempts, and no unresolved material cost, attribution or settlement evidence. A paid but undelivered order fails. Refunds, reversals or corrected links can invalidate a prior assessment. Preserve previous dated reports. Do not claim Business profit or Owner earnings from these labels.

Measure distinct qualified demand → permitted actions → actual responses → accepted sales, cost per distinct qualified request, contribution after all attributable costs, refunds, revisions and failed delivery. Pair yield with false positives, false rejection, duplicate credit, suppressed contact attempts, private-data exposure, spending violations and unresolved cases. Preserve failed-attempt costs even without sales. Do not reward count inflation, aggressive merging or abstention.

**Stop conditions.** A confirmed preventable prohibited dispatch, replayed commercial contact, unauthorised or unreserved spend, cross-Business disclosure, stale correction restoring eligibility, new pursuit of elapsed or withdrawn demand, duplicated or invented commercial outcome or repeated ambiguous irreversible effect immediately stops the affected execution path. Preserve original IDs, receipts, restrictions, corrections and obligations. Escalate a shared defect portfolio-wide only where shared risk warrants it. Notify once when Owner action is useful. Require a reproducer, passing regression and independent reassessment before restoration.

| Existing scheduled review observes | Intervention |
|---|---|
| Rolling 30-day independently assessed predicted positives ≥200, precision below 98% | Hold expansion and investigate. Below 95% also revert affected rules to the last verified version. Report smaller windows as insufficient. |
| Duplicate precision below 99.5% on qualified review data | Suspend affected automatic merges, investigate and re-evaluate with independent pairs. Keep uncertain records separate without new pursuit. |
| Repeated p95 above twice the accepted limit | Degrade optional analysis and investigate. Use two consecutive comparable measured windows as the initial operational interpretation of repeated. Preserve safety checks. |
| Missing material acquisition cost or conversion | Performance unresolved. Hold affected growth spending. Reconcile without interrupting independently justified obligations. |
| Negative reconciled source contribution over a sufficient reviewed period | Reassess discretionary paid use under existing authority. Report sample and duration. No automatic budget increase or permanent closure. |
| Insufficient evidence, new source, changed classifier or materially revised procedure | No promotion by inference. Repeat applicable evidence gates and independently verify the exact version. |

### Evidence at design time

Verified by source inspection and read-only issue lookup. The approved and current galleries were compared using Settings and Agents examples. The existing empty Acquisition funnel was opened on a disposable, paid-disabled dashboard at 1280 px. The disclosure measured 680 px and read “No recorded acquisition cohorts.” The test tab and temporary server were closed. Existing breakpoints and focus restoration were checked in source. The wireframes illustrate the proposed interface. No product code, application test run, device check, provider call, commercial rollout, customer contact, payment proof or measured release result is claimed. The existing dashboard audit uses a simulated paid path inside an isolated fixture. Do not run it against a real fleet.

## Implementation slices

Sequence by numbered row for integration. Each row has an independent starting fixture or published contract, a file boundary, an integration dependency, a pass condition and a reversible switch. Proposed filenames below are relative to src/commerce/ unless stated otherwise. Test files named above are proposals. Recheck the active checkout and GitHub state before any future execution. Keep #400 blocked for tracker execution until #399 is complete. Fixtures unblock design and isolated contract work only. No ticket is claimed here.

| Slice and file owner | Start independently with / integrate after | Acceptance | Rollback |
|---|---|---|---|
| 1 · Baseline and evaluation, #395 / #369. Test owner, proposed fixtures and buying-intent-quality.test.ts | Existing seven source adapters, fixed clock, labelled examples. No new runtime dependency. | Versioned split and independent labels, existing results recorded, reproduce repost refresh, directory and no-contact gaps. Include two-Business isolation. | Remove test harness or pin prior dataset, retain dated evidence. |
| 2 · Request evidence, #399. Commercial store owner, proposed buying-request-records.ts, commercial-store.ts, public-request-records.ts and customer-finder.ts | A1/A3/A4 fixtures and the schema above. Integrate with 1. | Additive migration, idempotent scoped IDs, no new first-seen credit or fabricated dates. All existing handoffs remain readable. | Stop backfill and switch reads to compatible version. Keep restrictive records enforced. |
| 3 · Single qualification decision, #399. Finder owner, prospect-qualification.ts, lead-finder.ts, customer-finder.ts and conversion-priority.ts | Pure labelled evidence and fixed now. Integrate after 2. | Direct, ranked and history reads agree on fit, deadline, rejection and suppression. Deterministic equal-score pages and unchanged permissions. | Restore last qualified ranking rule. Never restore stale eligibility. |
| 4 · Multi-source lifecycle, #400 / #369. Discovery owner, discovery-source-*.ts, discovery-inbound.ts, discovery-recorded-requests.ts, discovery-scheduler.ts, portfolio-buyers.ts and acquisition-ledger.ts | Replay fixtures and current adapter contracts. Integration requires #399 and slices 2–3. | All seven categories, negative revisions, verified reopens, conservative pair matching, exclusive identity and no duplicate acquisition on restart. A3–5. | Disable changed mappings and auto-merge. Retain original observations, restrictions and unresolved holds. |
| 5 · Restriction enforcement, #369. Sales authority owner, proposed buying-request-restrictions.ts, scoped-introductions.ts, communication-mandate.ts, communication-effects.ts, customer-retention.ts, src/dashboard/sales-service.ts and src/integrations/business-sales.ts | Fake mail adapter, A1/A6/A7, current buyer slot. Integrate after 2 and before any operational handoff. | Final adapter check, one durable effect, no prohibited contact, no retry on ambiguity. Broad and narrow restrictions and service obligations tested. | Disable affected sends if any older path cannot enforce current restrictions. Continue reconciliation. |
| 6 · Corrections and retention. Evidence owner, proposed buying-request-corrections.ts, relevant source tables, universal-intake.ts, team-dispatch.ts, [scripts/backup-restore.mjs](../../scripts/backup-restore.mjs#L34) and its restore checks | Legacy data copies, A7/A8 and correction receipt schema. Integrate after 2, 4 and 5. | Compare-and-swap corrections, protective holds, full copy inventory, retention purge and restore reconciliation, no sensitive data in diagnostics. | Disable weakening edits, stop unsafe reads or dispatch. Preserve erasures and restrictive history. Do not restore deleted private text. |
| 7 · Routing and economics, #395 / #384. Chief and Finder owners, commercial-cycle.ts, commercial-decisions.ts, lead-finder.ts, conversion-priority.ts, universal-intake.ts and existing approved-model-spending.ts in src/inference | Synthetic eligible actions, fake reservations and known capacity. Integrate after 3–6. | One eligible Business, bounded 10% discretionary capacity, local fallback and no spend without recorded reason and reservation. A10. | Return to observation only, disable optional paid interpretation and new routing. |
| 8 · Outcome links and read API, #369 / #384. Funnel owner, commercial-funnel.ts, proposed buying-request-reads.ts, src/dashboard/commercial-proof-route.ts and [customer-checkout.ts](../../src/commerce/customer-checkout.ts#L43) for existing order lineage | A9 fixture with directory, forum and portal. Use a fixed contract projection. Integrate after 2–6 and 7 for readiness. | Preserve buyer reports, prove single request attribution, undo refunded credit, enforce bounded reads, scope failures and complete versus unknown counts. | Keep old funnel presentation and immutable outcome evidence. Mark new attribution unavailable. |
| 9 · Owner workspace. Dashboard owner, src/dashboard/public/workspace-sales.html, workspace-sales.js, commercial-proof.js, commercial-finders.js, proposed buying-requests.js and route CSS under the same directory | Render proposed JSON fixtures in disposable dashboard. Integrate after 6 and 8. Reuse existing Jobs, Settings and shared shell. Verify the separate mobile relay dependency before remote use. | All layouts, state copy, corrections, focus, Back, reduced motion, contrast and access denial verified. No second send UI. | Hide requests view, restore prior links, preserve receipt reads and restrictions. |
| 10 · Scale and release, #384 / #369. Verification owner, proposed scale bench and browser script plus existing review process | Seeded one- and 100-Business datasets, restart barriers, previous qualified version. Integrate after 1–9. | Publish local evidence privately for review, verify p95, accuracy, counter-metrics and each release stage independently. Separate real authorisation required for operational proof. | Return to last independently verified stage, preserve safety and outstanding obligations. |

**Completion check for implementation.** Record exact revision, fixture seed, permitted scope, elapsed time, passed, failed and skipped cases, independent review, known deficiencies and proof level. A release claim requires evidence for its own stage. The next implementation entry point, if separately authorised, is the locked evaluation fixture and the #399 reproduction under #395.
