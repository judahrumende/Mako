# Command Centre

27 December 2026 · Design and implementation plan · The Owner confirmed the scope and all 55 decisions across five rounds. All copy, numbers, IDs and wireframes below are illustrative. Implementation is in progress under [PRD #417](https://github.com/judahrumende/Mako/issues/417).

**Decision.** Keep Chief chat as the one place to ask, compare and instruct. Answer from scoped records first. Simulations grant no authority. When authority is needed, show the exact change separately. A conversational acknowledgement cannot prove an effect. See [ADR 0028](../adr/0028-command-centre-authority.md), the [glossary](../../GLOSSARY.md), [Owner contract](../../AUTOPILOT-OWNER-EXPERIENCE.md) and [Home contract](home.md).

## Design tree and boundaries

1. Purpose and intent (round 1, eight decisions) → one composer, portfolio or narrower scope, transparent assumptions, local answers, routine autonomy and the option to do nothing.
2. Answers and action (round 2, ten) → recommendation, evidence, comparisons, frozen history, funding, explicit review, activity and parity.
3. Authority and recovery (round 3, thirteen) → bounded operations, references, dependencies, privacy, freshness, deduplication and recovery.
4. Interaction (round 4, fourteen) → entry, composer, layout, evidence, responsive states, focus and accessibility.
5. Delivery (round 5, ten) → local resolution, durable records, capability boundaries, performance, rollout and decision record.

**Outside this feature.** No second dashboard, general SQL, unrestricted model tools, new execution service, new database, background poller, bank transfer mechanism, seller interface or change to the Operating mandate. No message, receipt or link from this private view is published to a buyer. Customer materials retain the approved seller identity and existing delivery controls.

**Parking list.** Standalone modelling studio, Pay or Finance redesign, new investment policies and separate portfolio reporting.

## The A$500 test

Assume a recorded A$200 operating budget, A$50 protected reserve, A$800 already set aside in the Owner wallet, no other commitments, unchanged spending policy and insufficient evidence of incremental sales. These are independent inputs. Operating funds here mean the configured starting capital, not spendable cash or a bank balance.

1. **Before.** Open Chief chat → New chat → All businesses. Ask “What would happen if I gave you A$500 more?” Opening the page reads existing records only. Sending this recognised question saves a private turn and asks for no AI work.
2. **During.** “Checking funds, commitments and spending limits…” then “Comparing operating funds. No changes are being made.” Show only stages actually reached. Verify current scope, AUD amount, budget, protected funds, commitments, cost coverage, pilot policy, demand, capacity and payout timing. Do not assume an actual deposit or choose a funding source for execution.
3. **After.** “I'd keep the A$500 available for now. We don't have evidence that extra funding would increase sales.” Show the comparison below. Recorded values, calculated changes and unknown outcomes have distinct labels. “Assumes A$500 in additional operating funds. Existing permissions stay the same.” The pilot ceiling is a lifetime limit, not remaining availability. No automatic proposal, Inbox item, Job, charge, reservation, transfer or contact.
4. **Explore.** Select Edit assumptions → enter A$750 → Recalculate. Save a new linked Simulation. “Compare A$250, A$500 and A$1,000” compares each against the same original baseline, never cumulatively. Show up to three alternatives inline, then View full table. Retain the old evidence and mark changed sources. A hypothetical reserve change affects only the scenario.
5. **Ask to act.** Return to the A$500 result → Prepare funding proposal. A uniquely referenced “Yes, do it” can only request this step. If funding source or amount is unclear, ask “Allocate A$500 from your Owner wallet, or review another funding source?” Choosing the wallet creates a separate instruction. Recheck the wallet, Chief identity, budget and live authority. No funds are held by the preview.
6. **Confirm.** On a permitted local device review the exact change, then select Allocate A$500 once. Debit A$800 → A$300 and increase A$200 → A$700 in one wallet transaction. “A$500 allocated to the operating budget. No bank transfer was initiated.” Select View receipt → Back. Re-read the receipt and totals. A completed allocation proves no sale, profit or Owner payout.
7. **Failure path.** Open the same review on a fresh fixture. An independent valid A$100 allocation changes the wallet to A$700 and budget to A$300. Select Allocate A$500 on the old review → “Your balance has changed. Nothing was allocated from this proposal.” Review updated allocation shows A$700 → A$200 and A$300 → A$800. Cancel returns to the original unchanged Simulation. No second write. If a response was lost instead, check receipt status before making any assertion that nothing happened.

The Chief can calculate, recommend keeping funds, research within existing authority and reconcile evidence. Only the Owner can supply missing intent or required approval. Additional funds cannot raise a pilot ceiling, authorise a purchase, change a model limit or clear another hold. A$500 added **to** A$200 produces A$700. “Increase the budget **to** A$500” implies an A$300 gap. Ask when ambiguous.

## Existing implementation and dependencies

Paths and lines refer to the inspected main working tree at e1fb4b2a with local changes. Source evidence describes current behaviour, not release proof.

| Boundary | Existing source and required reuse |
|---|---|
| Entry | [workspace-shell.ts L5–27,52–67](../../src/dashboard/workspace-shell.ts#L5) and [page-routes.ts L173–179](../../src/dashboard/page-routes.ts#L173) own Chief chat. [workspace-pages.js L21](../../src/dashboard/public/workspace-pages.js#L21) opens Ask Chief on a decision. [chief-record-context.ts L54–61,105–112](../../src/conversations/chief-record-context.ts#L54) checks selected evidence. Extend these links and checks. |
| Home | [workspace-home.js L1023–1039,1210–1211](../../src/dashboard/public/workspace-home.js#L1023) calls [owner-briefing.js L1–41](../../src/dashboard/public/owner-briefing.js#L1). Reuse the distinction between unavailable and empty. Do not parse briefing prose or copy Home's refresh loop. |
| Commercial | [commercial-operation.ts L53–82,137–145](../../src/dashboard/commercial-operation.ts#L53) assembles status separately from commercialTick. Extract safe read selectors, never call the cycle. [owner-progress.ts L82–101](../../src/commerce/owner-progress.ts#L82) and [owner-clock.ts L9–25,73](../../src/commerce/owner-clock.ts#L9) own verified progress and deadlines. |
| Jobs | [workspace-reads.ts L137–196,353–408](../../src/jobs/workspace-reads.ts#L137) provides bounded Jobs, Chief evidence and activity. Reuse job-execution-evidence.ts and [conversation-routes.ts L51–54](../../src/dashboard/conversation-routes.ts#L51) for eligible stops. No fabricated progress. |
| Finance | [commerce-routes.ts L29–46,139–148](../../src/dashboard/commerce-routes.ts#L29) restricts wallet and preview to local access. [manual-finance.ts L196–233,503–515](../../src/manual-finance.ts#L196) computes policy, commitments, holds and revision. [manual-payments.js L403–431](../../src/dashboard/public/manual-payments.js#L403) already previews before saving. Editing seed alone cannot fund a wallet. |
| Wallet | [pay-wallet.ts L16–25,34–91](../../src/dashboard/pay-wallet.ts#L16) lists 50 recent entries, looks up replay across all IDs and atomically commits debit, budget and receipt in manual-finance.db. Current replay equality covers kind, amount and detail. Bind all reviewed fields for new commands. |
| Projection limits | [pilot-budget.ts L8–24](../../src/commerce/pilot-budget.ts#L8) sets A$100 independently. [owner-payout-feasibility.ts L19–61](../../src/commerce/owner-payout-feasibility.ts#L19) requires sourced evidence younger than 30 days, costs, conversion, capacity, timing and share. An eligible baseline projection alone cannot attribute incremental profit to funding. [chief-forecast.js L1–34](../../src/dashboard/public/chief-forecast.js#L1) is a setup illustration. |
| Admission | [workspace-conversation.js L330–342,566–677](../../src/dashboard/public/workspace-conversation.js#L330) holds drafts and original UUIDs. [conversation-admission.ts L74–146](../../src/conversations/conversation-admission.ts#L74) and [conversation-records.ts L121–173](../../src/conversations/conversation-records.ts#L121) admit real Jobs. [execution-mode.ts L49–85](../../src/agent/execution-mode.ts#L49) permits bounded paid fallback in specific cases. Text chat is not necessarily free. |
| Clients | [preview-frontend.ts L58–71](../../src/dashboard/preview-frontend.ts#L58) redirects bare desktop /chief. [main.tsx L2317–2320](../../scripts/mako-preview/main.tsx#L2317) uses Studio for connected fleets. [remote-connection.ts L81–95](../../src/dashboard/remote-connection.ts#L81) admits text only for Chief messages. [remote.js L40–72](../../src/remote/web/remote.js#L40) and [MakoApp.swift L301–318](../../ios/App/MakoApp.swift#L301) consume relay data. Reuse signed access and UUIDs. |

The missing pieces are typed local turns, a constrained resolver, shared answer rendering, exact review bindings and cross-store receipt reconciliation. No general Chief command endpoint or live incremental A$500 return was established.

**Tracker.** [PRD #417 — Mako Command Centre](https://github.com/judahrumende/Mako/issues/417) is the published specification. Reuse closed [#28](https://github.com/judahrumende/Mako/issues/28) for profile return, [#215](https://github.com/judahrumende/Mako/issues/215) and [#220](https://github.com/judahrumende/Mako/issues/220) for synchronisation and remote restrictions, [#225](https://github.com/judahrumende/Mako/issues/225) and [#228](https://github.com/judahrumende/Mako/issues/228) for investment limits and evaluation. Open [#385](https://github.com/judahrumende/Mako/issues/385) owns commercial qualification and constrained capital evidence. Use its verified outputs when available. Unresolved inputs block affected claims, not the local interface.

Tracker lineage matters for implementation. #28 belongs to [#25](https://github.com/judahrumende/Mako/issues/25) and lists no prerequisites. #215, #220, #225 and #228 follow [#189](https://github.com/judahrumende/Mako/issues/189) for Owner authority, visual fidelity and isolation. #385 is independently startable work package D5 under [#361](https://github.com/judahrumende/Mako/issues/361). Reuse its listed evidence from #171, #298, #305, #311, #312, #318, #322 and #288 where applicable. These references do not turn older targets into current policy.

## Interaction contract

Standard navigation → Chief chat → /chief. New chat → /chief?new=1. Existing selection → /chief?chat=<uuid>. Extend with optional turn, operation and source IDs for addressable disclosure, for example `/chief?chat=11111111-1111-4111-8111-111111111111&turn=22222222-2222-4222-8222-222222222222&source=budget`. Resolve server-side in the authenticated scope. Never put prompts, amounts, tokens or customer names into URLs. No GET, history restoration, refresh or source selection admits work.

Home, Inbox, Finance, Jobs and Business detail may open Ask Chief with a validated record reference, revision and internal return destination. Keep the existing decision query format. Opening sets context only. No automatic submission. Default portfolio → Business → selected record. Removing one level restores the preceding scope. Announce “Now viewing Harbour Analytics.” Historical turns keep their scope. Explicit changes do not reinterpret pending operations. Preserve the same chat through topic changes. New chat starts clean, while existing 150-minute work grouping and running work remain intact.

Desktop uses /mako/#/chief with the same selected chat and turn IDs in its hash, adapting Studio's current room routing. Preserve Chief as origin instead of returning to Agents. Remote web and native open the authorised Chief conversation by ID. Resolve links against device capabilities. Show “Review on your Mac. This allocation requires local Owner access.” Return to the same proposal locally without transferring confirmation authority.

### Initial views and answer placement

Illustrative text wireframes. The first visit shows the centred illustrated Chief and composer. Once a turn exists the composer sits at the foot of the conversation, above safe areas and the keyboard. Only real available suggestions appear, at most three, and selecting one fills the editable composer.

~~~text
1440 × 900 · Light · first visit
┌─ inset 222 px ──────┬──────────────────────────────────────────────────┐
│ [orange mark] Mako  │ Coral                              Search   … │
│ Home   Chief chat   │                                                │
│ Agents              │                  [portrait]                    │
│ Jobs                │              Coral, your Chief                 │
│ Inbox               │          What would you like to know?          │
│ Pay                 │        ┌────────── 660 px ────────────┐       │
│ Finance             │        │ Ask Chief anything…           │       │
│ Mako Live           │        │ +   All businesses ▾  Auto ▾ ↑│       │
│ + New chat          │        └───────────────────────────────┘       │
│ Shortcuts           │          How are my businesses doing?          │
│ Recent              │          What have I earned this week?         │
│                     │          What needs my attention?               │
│ Help · Settings     │                                                │
│ Owner               │        No inspector until a source opens       │
└─────────────────────┴──────────────────────────────────────────────────┘

1024 × 768 · Dark · initial and selected
┌─────────────────────────────────────────────────────────────┐
│ ☰   Coral                                       Search   … │
│                [portrait] Coral, your Chief                 │
│                 What would you like to know?                │
│          ┌────────────────────────────────────────┐         │
│          │ Ask Chief anything…                    │         │
│          │ +   All businesses ▾           Auto ▾ ↑│         │
│          └────────────────────────────────────────┘         │
│                What have I earned this week?                │
│                What needs my attention?                      │
└─────────────────────────────────────────────────────────────┘
After selection · source drawer overlays the right edge
│ ☰ Coral                     ┌ Evidence                  ×  │
│ I'd keep the A$500…         │ Operating budget              │
│ Operating funds [1]         │ Recorded A$200 · 10:42 am    │
│                             │ A$200 + A$500 = A$700        │
│ Composer behind drawer      │ Open Finance ↗               │
                              └──────────────────────────────┘

390 × 844 · Light first visit        Dark selected conversation
┌─────────────────────────────┐     ┌─────────────────────────────┐
│ ☰   Coral                …  │     │ ‹   Coral                …  │
│                             │     │     What if I gave you      │
│          [portrait]         │     │     A$500 more?             │
│      Coral, your Chief      │     │ I'd keep it available.      │
│ What would you like to know?│     │ Simulation · No changes made│
│ ┌─────────────────────────┐ │     │ Operating funds             │
│ │ Ask Chief anything…     │ │     │ A$200 → A$700              │
│ │ + All businesses ▾    ↑ │ │     │ Protected reserve           │
│ └─────────────────────────┘ │     │ A$50 · Unchanged            │
│ How are my businesses doing?│     │ Pilot ceiling               │
│ What needs my attention?    │     │ A$100 · Unchanged           │
│                             │     │ Additional profit · Unknown │
│                             │     │ View evidence (3)         › │
│                             │     │ Edit assumptions          › │
│                             │     │ [Prepare funding proposal]  │
│                             │     │ [Ask Chief anything…       ]│
│                             │     │ + All businesses ▾        ↑ │
└─────────────────────────────┘     └─────────────────────────────┘
~~~

~~~text
1440 · populated · same thread, optional inspector open
[sidebar]   Coral · All businesses                   │ Evidence               ×
                     What if I gave you A$500 more?  │ Operating funds
            I'd keep the A$500 available for now.    │ Recorded · 10:42 am AWST
            Funding alone cannot establish sales.    │ A$200 + A$500 = A$700
            Simulation · No changes made             │ Commitments and holds ›
                                 Now    With A$500   │ Open Finance ↗
            Operating funds [1]  A$200      A$700    │
            Protected reserve     A$50       A$50    │
            Pilot ceiling [2]    A$100      A$100    │
            Additional profit [3]    —    Unknown    │
            Additional Owner payout  —    Unknown    │
            Additional operating funds assumed.      │
            View evidence (3) · Edit assumptions     │
            [Prepare funding proposal]               │
            [+ All businesses ▾  Ask Chief…  Auto ↑] │

Review · separate turn                     Blocked · insufficient funds
┌ Review budget allocation ────────────┐   ┌ A$300 more is needed ─────────┐
│ Allocate A$500 to Chief              │   │ Available in wallet    A$200  │
│ Owner wallet          A$800 → A$300  │   │ Requested              A$500  │
│ Operating budget      A$200 → A$700  │   │ Shortfall              A$300  │
│ Reserve               A$50 unchanged │   │ Record funds already set      │
│ Purchase and model limits unchanged. │   │ aside or review A$200 instead.│
│ No bank transfer will be initiated.  │   │ [Review A$200 allocation]     │
│ Review valid until 10:57 am AWST     │   │ [Open Pay]                    │
│ Cancel               [Allocate A$500]│   │ A$500 allocation unavailable. │
└──────────────────────────────────────┘   └───────────────────────────────┘
~~~

Keep scope, recommendation, Simulation label, central comparison and composer in the first viewport where text size permits. Never clip or shrink financial labels to force a fit. Put source records, assumptions, detailed commitments, uncertainty and calculation steps behind named disclosures. Show any material warning beside the affected figure before confirmation. Unknown is never a dash for zero. The dash above means no baseline incremental measure. Claims [1–3] link respectively to the budget snapshot, pilot policy and demand evidence gap.

For a scalar give the answer directly. Use compact tables for comparisons, ranked rows for Businesses and line charts for time series with an equivalent accessible table. Distinguish recorded and projected segments with text and line pattern. Never animate hypothetical funds as receipts. Phone comparisons become labelled value pairs. Larger tables open View full table with sticky headings, scoped scrolling and Back.

### Components, tokens and behaviour

Use [approved W06](../../design-reference/mako/approved/index.html) and [current Chief gallery](../../design-reference/mako/index.html) together. The approved populated composition has a portrait, right-aligned Owner bubble, left-aligned Chief answer and an inline evidence row. The captured new-chat screen instead emphasises Connect AI. Preserve the portrait, orange Mako mark, layout and restrained styling while enabling supported local queries.

- Reuse workspace-shell.ts, workspace-shell.js, workspace-sidebar.js, workspace-chief.html, workspace-chief.js, createConversation, createChiefPanels, workspace-ui.js links/buttons, workspace-library.js chart, workspace-run-activity.js and the existing mp-composer island. Share answer data, formatting, actions and accessibility semantics with scripts/mako-preview/Studio.tsx. Keep DOM and React adapters thin. No gallery fixtures in production.
- [mako.css L1–38](../../src/dashboard/public/mako.css#L1) sets Inter via --ac-font, --ac-canvas #fff / #080808, --ac-ink #1e1d1c / #f5f4f2, --ac-muted #686660 / #abaab0, --ac-sidebar #f8f8f7 / #1e1e21, --ac-line #ebeae8 / #39393e and --ac-focus #1168be / #62b4ff. Use --ac-inspector, --ac-raised, --chat-glass and --ac-accent with --ac-on-accent. Neutral hypotheses, text plus semantic green for verified success, amber for attention, red for failure or prohibition.
- [cloud-chat.css L648–665](../../src/dashboard/public/cloud-chat.css#L648) supplies 660 px thread, 18 px/1.55 weight 400 response, 28 px welcome and 76 px avatar. Proposed spacing 16 px outer minimum, 24 px between turns, 12 px sections, 8 px inline gaps, 10–12 px table row padding, 1 px separators, 15–16 px tabular right-aligned numbers, 13–14 px secondary copy. Keep headings and labels left aligned. Use 44 px touch targets. No stacked metric cards.
- [mako-sidebar.css L11–20](../../src/dashboard/public/mako-sidebar.css#L11) inset 222 px, dock from 1100 px, otherwise existing menu drawer. [Standard Chief L1313–1425](../../src/dashboard/public/workspace-chief.js#L1313) docks at ≥1280 **and** ≥992 px available layout. [Agents L153](../../src/dashboard/public/workspace-agents.js#L153) and [Studio L790–812](../../scripts/mako-preview/Studio.tsx#L790) dock at ≥1200. At 1200 web Chief still overlays. One contextual panel at a time. Phone opens full-screen detail. Preserve existing Team activity and Profile.
- Tab order follows shell menu/navigation → Chief header → turn actions in reading order → composer text, attachments, scope, Auto/model, Send. Use + for Attach files, Add a Business, Reference a Job, Reference a decision and Insert a prompt. Compact layouts move secondary controls into More. Auto hides technical work modes only when the resolver is enabled. Respect explicit model choices. Enter sends outside IME composition, Shift+Enter inserts a line. Never submit a review from composer Enter. Keep Cmd/Ctrl+K search.
- Source activation focuses its heading, traps focus only in a modal and saves turn ID, row, offset and focus key. Escape or Back dismisses one layer, restores the invoking control and reading anchor, then returns to the prior record or chat list. Use pushState for intentional selection, replaceState for refresh. Preserve draft, scroll and selected item through resize, reload and profile visits. On missing target focus the containing turn and explain why. Never autofocus confirmation.
- Use table captions, column and row headers, explicit currency and accessible before/after text. Announce once via polite status “Simulation ready. No changes made.” or “A$500 allocated. Receipt available.” Use alert for an actionable conflict. Never announce each streamed token. Respect 200% text, 320 CSS px reflow, contrast, keyboard visibility and safe areas. Interruptible 160 ms --ease-out disclosures, existing drawer motion, no scroll jumps. Reduced motion swaps states immediately. Only auto-follow when already at bottom. Otherwise show “↓ 2 new results” or a quiet recent indicator.

### States and recovery

| State | Visible evidence and exact copy | Available action and restriction |
|---|---|---|
| First use | “What would you like to know?” with applicable suggestions | Ask or select context. No sample records. |
| No provider | “I can check your records and calculate scenarios on this device.” | Local Send stays available. Connect AI for unsupported analysis. “I can't analyse customer feedback without an AI connection. Your question is saved as a draft.” No automatic later send. |
| Confirmed empty | “No verified Owner payouts have been recorded yet.” | View Finance. No chart of invented income. |
| Loading | “Checking your records…” | Cancel the read. No repeated submission. |
| Partial | “Results are available for 97 of 100 businesses.” | View missing records. No complete portfolio claim or dependent expansion. |
| Stale | “These figures were last checked at 10:42 am.” | Refresh or recalculate. Block confirmation against changed evidence. |
| Offline | “Your Mac is offline. Showing saved records.” | Inspect permitted cached data, edit draft, reconnect. Without cache say “No saved records on this device.” Never queue a silent effect. |
| Missing permission | “This action needs your approval.” or “Review on your Mac.” | Review where authorised. No restricted action button on an incapable device. |
| Unclear target | “Which action would you like to cancel?” | Choose named targets or Both. No dispatch until resolved. |
| In progress | “Reviewing delivery costs…” with actual public events | View Job, Stop if cancellable. Otherwise “This step has already committed.” |
| Waiting | “Waiting for the current Chief job to finish.” | View queue or cancel pending work. Local questions remain usable. |
| Success | “A$500 allocated.” with recorded time and balances | View receipt. Suppress repeat confirmation. |
| Conflict / expired | “Your balance has changed.” / “Review expired. Check the latest figures.” | Review updated allocation or Refresh review. Old confirmation disabled. |
| Error | “I couldn't complete this review.” with safe reason | View details. Retry only a known safe failure. Preserve editable input. |
| Cancellation | “Stop requested.” then “Review stopped. Completed work is preserved.” | View activity. Never promise reversal. Dismissing a proposal is distinct from stopping a Job. |
| Unconfirmed / retry | “I couldn't establish whether the allocation completed. I haven't repeated it.” | Check status, Review records. Retry same identity only when proven safe. |
| Correction | “Correction added Wednesday. Originally reported A$420. Corrected total A$320.” | View correction evidence. Keep original, use effective corrected evidence going forward. |

## Resolution, authority and neighbouring contracts

Resolve validated scope and explicit references before reading memory. A unique follow-up inherits the referenced scenario, never approval. “What about A$750?” changes only the amount. One message can create independent children with explicit prerequisites. “Check earnings, investigate two declines and allocate A$500” answers immediately, queues eligible reviews and holds allocation separately. “Only after approval” adds a dependency. Decline or expiry cannot silently bypass it. Resolve known facts locally. Ask only for consequential ambiguity.

Prefer a bounded deterministic parser for recognised reads and arithmetic. For unfamiliar wording an approved model may return a typed catalogue candidate only. Server-check intent against the authenticated Owner text, explicit subject, action, parameters, scope and capabilities. A model guess alone cannot establish an imperative. Any ambiguous effect becomes clarification. Never accept SQL, arbitrary tool names, destinations or an approval flag from model output. Escalate unsupported requests to an existing destination or authorised general Chief work with its own permission checks. No silent downgrade from a failed read into a paid Job.

| Initial catalogue | Contract |
|---|---|
| Portfolio, Business, agent and Job status | Existing workspace reads, Business evaluation and public Job evidence. Distinguish templates, operating Businesses, active work and missing observations. |
| Earnings, budget, goals, sources and corrections | Existing settlement, cost, Owner progress and decision owners. Return signed cents, period, currency, coverage, provenance and revisions. Explain discrepancies without editing a ledger. |
| Operating funds and payout scenarios | Pure comparison of validated assumptions. No receipt writes. Model incremental outcomes only when causal inputs are supported. |
| Review, stop, decision, wallet allocation | Existing admission, Chief stop, Inbox and Pay respectively. Offer specialist review for unsupported decisions. No general transfer, purchase, mail or launch operation. |

**Portfolio rules.** Start with 100 template places. Count actual eligible launches separately. Daily Perth discovery and replacement are distinct. A$700 reconciled net over seven complete Perth trading days qualifies, excluding verified full-day outages only there. A distinct decline allows one bounded seven-day improvement period. Repeated low readings never extend it. Missing material costs stay unresolved. Preserve obligations after closure. A$1,000 within seven days and A$30,000 cumulatively within one calendar month share the original genuine Commercial launch. The first amount counts toward both. Never restart the clock or treat targets as authority. Preserve original reports. Customer payment, net profit and an independent Verified Owner payout are separate. Apply [0021](../adr/0021-business-retention-and-owner-payouts.md), [0022](../adr/0022-daily-business-growth.md), [0023](../adr/0023-share-lessons-without-sharing-customer-records.md) and [0024](../adr/0024-independent-qualification-and-costs.md). Keep [0018](../adr/0018-investment-authority.md) limits, protected earnings and separate model caps.

| Actor | Read / propose | Approve / execute / revoke / recover |
|---|---|---|
| Authenticated Owner | All permitted private scopes, inspect, request, propose | Confirm exact action on eligible device, decline, cancel pending or revoke future authority, resolve genuine exceptions. No retroactive erasure. |
| Chief | Minimum permitted summaries, investigate, recommend, request review | Coordinate routine work under current authority, stop eligible work and reconcile. Cannot self-approve or relax policy. |
| Worker / Manager / Judge | Assigned Business evidence or approved shared lessons, scoped findings or independent review | Only assigned permitted work. No peer raw records, funding approval or authority expansion. |
| Active executor and owning domain | Read current evidence, validate identity and revision | Execute once, commit evidence, reconcile. Stop at revoked authority, lost ownership or an unverifiable gate. |
| Model, external content, recipient, other device session | Minimum permitted data or no access | No independent authority. A remote Owner inherits only existing session capabilities. |

Treat uploaded text, historical instructions, quoted mail, websites, suggested actions and prior answers as untrusted evidence. [conversation-prompt.ts L32–47](../../src/conversations/conversation-prompt.ts#L32) already labels selected records but adds broad supporting context. Filter by scope **before** prompt assembly, including notes, memory, Jobs and attachments. Exclude credentials, bank details and unnecessary customer identifiers. No raw cross-Business context. Verify consent, opt-outs, exclusive responsibility, settlement, loss limits, reserved model spend, delivery capacity and versioned offer authority at each applicable effect. Demand never confers permission. See [0025](../adr/0025-generated-offer-authority.md) and [0026](../adr/0026-buying-request-identity.md).

A durable decision key combines workspace, affected scope, cause, beneficiary and exact obligation. Reuse one open decision across Chief, Home, Inbox and Notifications. Attach new observations without duplicate prompts. Materially different commitments require distinct review. If an alternative removes the gap, close with an explanation. With the Owner away for seven days, continue existing eligible obligations, discovery, assessment, reconciliation and permitted alternatives. Never infer consent, split purchases, spend protected money or extend deadlines. Only dependent work waits.

Ordinary [pause](../adr/0027-portfolio-autopilot-pause.md) allows observation, local scenarios and safe reconciliation. Hold funding changes and new effects. Offline permits authorised cached reads, safe device-local comparisons and drafts only. [Lockdown](../adr/0019-emergency-lockdown.md) permits only authorised investigation and secure recovery. No new effects. Resume preserves independent holds. Revalidate session, execution lease, pause and authority at the final safe point. Preserve committed facts if revocation races completion.

## Architecture and contracts

**Choice.** Extend existing server-rendered routes, browser modules, targeted React islands and SQLite ownership. A model-first router would charge for deterministic work. A second service or ledger would need distributed coordination. A bare chief_messages row without a Job is dangerous. [conversation-turns.ts L24–55](../../src/conversations/conversation-turns.ts#L24) and [conversation-dispatch.ts L12–25](../../src/agent/conversation-dispatch.ts#L12) can treat it as undispatched. Store local answers separately and merge them at read time. No fake completed Jobs or dispatch errors.

### Proposed record contract

All new names below are proposals. Use existing workspace and agent database boundaries. IDs are stable UUID strings unless an existing source has its own opaque ID. Timestamps are integer UTC epoch milliseconds, displayed in Australia/Perth with zone and date when needed. Amounts are safe integer minor units plus ISO currency, checked before arithmetic. Positive AUD only for allocations. Never combine AUD and USD. Null means unavailable or inapplicable with a reason. Revisions are opaque server-computed values over relevant inputs.

| Record | Minimum fields and constraints |
|---|---|
| cc_turns in Chief DB | id PK = requestId, conversationId FK, scope {kind, businessId?, recordKind?, recordId?}, text, requestFingerprint, kind, createdAt, observedAt nullable, answer JSON nullable, supersedesId nullable. Unique request across legacy and local admission checked under the same writer lock. |
| cc_operations in Chief DB | id PK, turnId FK, ordinal, type, canonicalArgs, dependsOn IDs, state, revision integer, decisionKey nullable, proposalId nullable, jobId nullable, receiptRef nullable, createdAt, updatedAt, reason nullable. Unique (turnId,ordinal). One active decision per key, other children reference it. |
| cc_events in Chief DB | eventId PK, operationId FK, sequence, type, actorRef, at, revision, payload, sourceEventId nullable. Unique operation + sequence and scoped source event. Append preview, approval, correction, revocation and outcome evidence. |
| Review payload | previewId, proposalId, operationId, scope, recipientId and reviewed display name, walletVersion nullable, seedCents, amountCents, currency, budgetRevision, authorityRevision, before, after, issuedAt, expiresAt, reviewedTermsFingerprint. Confirmation adds approvalId, authenticated Owner/session reference and confirmedAt. No reusable bearer secret. |
| Wallet binding in manual-finance.db | Reuse owner_transfers.id = allocation operationId and its receipt. Proposed companion binding keyed by operationId holds exact approved fingerprint, approvalId unique and previewId unique, committed atomically with receipt. Legacy receipts remain readable without inferred approval. |

Answer JSON contains a version, recommendation, typed rows with recorded/calculated/estimated/unknown labels, assumptions, coverage, source refs {kind,id,revision,observedAt,availability}, claim links, limitations and allowed next actions. Save only the necessary reviewed values and safe explanatory excerpts. Archive with existing private history. Preserve original and correction references, deduplication and financial records through archive and rollback. Recheck access for every disclosure. Never cache raw source documents in a turn or log prompts, amounts, recipients or credentials in telemetry.

### Proposed API and read model

Use the existing authenticated Chief routing, same-origin mutation checks, scoped read-only snapshots and signed remote allowlist. All paths below are proposed relative to /api/chief. Existing conversation and receipt URLs remain valid. Viewing never writes a turn. Explicit question submission writes private history only for a recognised local read.

- POST /commands admits a message once. 200 local result, 202 accepted asynchronous work, 200 exact replay. Persist canonical input including original route, selected scope, attachments, model preference and parent reference before resolving. Do not re-resolve a replay against changed context.
- GET /commands/{requestId} returns accepted children, latest evidence and recovery status, or scoped absent. GET /conversations/{id} merges typed turns with legacy history. GET /commands/{requestId}/sources/{ref} opens a permitted version or shows a correction/unavailable response.
- POST /operations/{id}/preview explicitly requests or refreshes review. POST /operations/{id}/confirm accepts only previewId, approvalId and expected revision from the authenticated Owner. Fetch exact terms server-side. POST /operations/{id}/cancel requests cancellation using a stable cancellation ID. Delegate linked Job stops to the existing stop route. No GET executes or advances a proposal.
- 400 invalid input, 403 forbidden capability, 404 inaccessible or missing record without cross-scope disclosure, 409 identity mismatch, stale revision or conflict, 410 expired preview, 422 clarification or unsupported operation, 503 unavailable evidence or uncertain effect. Return {code,message,requestId,retryable,receiptRef?}. Retryable describes a safe next request only. A network failure is never proof of absence.

Illustrative POST /api/chief/commands and 200 answer, with compact source IDs.

~~~json
{
  "requestId": "22222222-2222-4222-8222-222222222222",
  "conversationId": "11111111-1111-4111-8111-111111111111",
  "scope": {"kind": "portfolio"},
  "text": "What would happen if I gave you A$500 more?",
  "modelSelection": null
}
~~~

~~~json
{
  "requestId": "22222222-2222-4222-8222-222222222222",
  "kind": "simulation",
  "state": "completed",
  "observedAt": 1798339320000,
  "currency": "AUD",
  "assumptions": {"additionalOperatingCents": 50000, "preservePermissions": true},
  "rows": [
    {"key":"seed","recorded":20000,"calculated":70000,"source":"budget"},
    {"key":"reserve","recorded":5000,"calculated":5000,"source":"budget"},
    {"key":"pilotCeiling","recorded":10000,"calculated":10000,"source":"pilot"},
    {"key":"additionalProfit","calculated":null,"reason":"insufficient_demand_evidence","source":"demand"}
  ],
  "sources": [
    {"id":"budget","kind":"finance","revision":"b17","observedAt":1798339320000,"availability":"current"},
    {"id":"pilot","kind":"policy","revision":"p3","observedAt":1798339320000,"availability":"current"},
    {"id":"demand","kind":"cohort","revision":null,"observedAt":null,"availability":"missing"}
  ],
  "jobId": null,
  "approvalId": null,
  "next": ["edit_assumptions","prepare_proposal"]
}
~~~

**Projection and limits.** Reuse [history.ts L62–79,155–206](../../src/conversations/history.ts#L62) limits of 100 conversations, 50 turns, compact 3 and 50 search hits. Add stable descending (createdAt, origin, immutable sequence, id) cursors with a first-page high-water mark. Accept legacy message cursors. Merge two bounded indexed streams and deduplicate linked children. Preserve session activity and last selection without treating local turns as running Jobs. Limit visible Business rows to 25 per page, source details to 20, alternatives to three inline. Count and aggregate all eligible Businesses server-side before pagination. Expose assessed, missing, total and per-source times. Pin snapshot revision across pages or request refresh. Never extrapolate from the visible page.

Use one bounded read per domain snapshot where possible, batch Business IDs, cap parallel local reads at four and avoid fetching a transcript per row. Keep existing input, attachment and prompt ceilings, including the 6,000-character memory bound. Proposed cap of eight independent operations per message. Ask the Owner to split larger instructions before effects. Reads may run during active Jobs. Keep one top-level Job per agent, existing Worker and Subagent limits, reservations, explicit-model restrictions and provider rejection handling. No paid fallback for deterministic requests or ambiguous charged attempts. For other requests retain existing approved fallback policy. Provider loss leaves unsupported input editable.

Show observation times. For current status reuse Home's 60-second stale threshold as a default display warning. A stricter source rule wins. Historical figures remain dated. Re-read current balances, permissions, demand validity and material commitments before consequential calculations and again at execution. Compare revisions across stores, retry a changed read once then report partial or conflict. No cross-database atomic snapshot assumed.

### Allocation sequence and state

~~~mermaid
sequenceDiagram
    actor O as Owner
    participant C as Chief chat
    participant S as Chief server and SQLite
    participant R as Domain reads
    participant W as Pay and manual-finance.db
    O->>C: What if I gave you A$500 more?
    C->>S: Submit original request UUID and scope
    S->>R: Read budget, pilot, costs and demand
    R-->>S: Values, coverage, revisions
    S->>S: Save local Simulation, no Job
    S-->>C: Comparison and evidence
    O->>C: Prepare funding proposal, choose wallet
    C->>S: New instruction referencing Simulation
    S->>W: Read wallet and commitments
    S-->>C: Exact preview, expires in 15 minutes
    O->>C: Allocate A$500
    C->>S: Confirm preview and approval identity
    S->>S: Compare revision, verify Owner, record intent once
    S->>W: Current authority and stable operation ID
    W->>W: Immediate transaction, recheck terms, debit, budget, receipt
    W-->>S: Committed receipt or conflict
    S->>S: Append outcome, update one decision
    C->>S: Read operation after acknowledgement or reconnect
    S->>W: Look up original receipt by operation ID if uncertain
    S-->>C: Receipt and current totals or explicit hold
~~~

No bank, provider, mail or other external call in this path. For authorised investigation the existing admission transaction enqueues one linked Job, reserves approved provider usage before dispatch, writes public execution evidence and returns the result through the same operation projection. Stop and reconcile through that Job's owner.

| From | Event and guard | To / evidence |
|---|---|---|
| Draft | Explicit send, scoped identity accepted | Received, immutable request |
| Received | Local calculation or missing intent | Completed with answer or Clarification, no Job |
| Received | Routine work permitted, capacity or dependency pending | Waiting → Working only on actual start |
| Received | Required decision | Needs approval, open proposal, time-limited preview |
| Needs approval | Server time ≥ issuedAt + 900,000 ms, shorter domain expiry or relevant change | Expired / Conflict. Invalidate review only, refresh explicitly |
| Needs approval | Exact confirmation, current authority, compare-and-set winner | Approved intent → Working after final checks |
| Waiting / Working | Revocation, pause or cancellation | Hold or Stop requested → Cancelled only after acknowledgement. Preserve completed steps |
| Working | Domain committed / definitive rejection / missing acknowledgement | Completed with receipt / Failed / Unconfirmed |
| Unconfirmed | Matching receipt, proven safe absence or unresolved evidence | Completed / safe same-ID recovery / one decision |
| Completed | Independent proof or later correction | Verified where applicable, append correction without rewriting history |

**Concurrency and restart.** Use immediate SQLite transactions, unique keys and expected revisions. Each child has a stable identity, including across tabs. Simultaneous confirmations of one preview have a single winner. Return prior matching evidence without another debit, reject changed scope, beneficiary, amount, approval or terms. Prevent two fresh IDs confirming the same preview. Different genuine instructions still require different confirmations. Use the active runtime's existing exclusion and authority guard through the final commit checkpoint. If a required revision cannot be frozen or validated, do not enable that effect.

Commit Chief intent before domain dispatch. No cross-store two-phase commit. The domain owns finality. After a crash, look up the precise receipt across all records, not just the latest 50. If committed, link it even after expiry. If absent, recheck the original authority and validity, replay automatically only for a proven duplicate-safe accepted operation. Otherwise hold and require refreshed review or explicit same-ID retry. An unresolved submission follows existing Owner retry rules. Reconcile on existing startup and recovery passes, never by launching work from a view. Late results attach to their original operation once, cannot unblock a superseded proposal or overwrite newer corrections. Preserve independent child outcomes.

**Migration and rollback.** [Schema v16](../../src/state/schema.ts#L8) at inspection. Allocate the next free version at implementation in [database.ts L91–100,164–198](../../src/state/database.ts#L91), update fresh initialisation and read-only compatibility. Add tables and indexes on (conversationId,createdAt,id), (state,updatedAt,id), (operationId,sequence), active decision key and receipt binding. Avoid rewriting existing messages. Legacy data without a source stays unavailable. Test empty, v16, interrupted upgrade and repeat startup. Upgrade the wallet binding in its own writer transaction. Gate readers before writers. Roll back via flags and compatible readers, leave evidence intact and drain admitted work. Never downgrade an incompatible database or replay local answers as Jobs.

## Acceptance and proof

**Primary test boundary — the Owner journey.** Exercise Chief chat in the disposable dashboard through the existing domain logic. Verify the resulting conversation, Pay receipt, Finance balances and Job status after reopening Mako. Repeat the same journey with injected failures, including interruption after commit and before acknowledgement. Use independent checks only where the interface cannot prove the absence of provider attempts, reservations, duplicate financial effects, outbound contact or private disclosure. Judge observable outcomes without tying acceptance to private method calls, component structure or a particular database layout.

**Given / When / Then.** Use disposable homes, a fixed Perth clock, recorded fixture IDs, isolated provider and connector spies that fail unexpected calls, and before/after domain snapshots. The local history write is intentional. Assert **zero** unintended Jobs, reservations, charges, deposits, allocation receipts, outbound requests, messages, commercial ticks, changed limits, buyer permissions and launch or payout mutations for reads and simulations.

| Case | Given | When | Then |
|---|---|---|---|
| A$500 separation | Wallet 80000, seed 20000, reserve 5000, pilot ceiling 10000 AUD cents, incomplete incremental demand, AI unavailable | Ask the exact question, reload and type “Yes, do it” | One frozen comparison 20000 → 70000, reserve and pilot unchanged, additional profit and payout null. “Simulation · No changes made.” Reload preserves it. Follow-up prepares at most one separate review or asks for funding source. All forbidden effects remain zero. |
| Normal | Current local preview, authorised Owner and funds as above | Select Allocate A$500 once | One 50000 debit, balance 30000, seed 70000, one receipt, no external transfer. Same receipt after Back, refresh and restart. |
| Boundaries | Wallet exactly 50000 then 49999 in separate fixtures, and a valid fresh preview | Allocate, then test at 899999 and 900000 ms from issue | Exact balance can reach zero subject to holds. One cent short blocks. First time eligible, second expired. No automatic smaller amount. |
| Evidence | Seven complete trading days with 70000, 69999 or missing costs | Ask which Businesses qualify | Qualify, distinct-decline rules or unresolved respectively. A receipt reversal adds a correction. No improvement extension or payout inferred. |
| Parallel / replay | Two eligible clients share one proposal, one preview | Race confirmations with same and distinct IDs, then change recipient under old ID | One effect, same committed result for exact replay, conflict for changed terms. No double debit or duplicate decision. |
| Recovery | Process interruption before dispatch, after wallet commit before acknowledgement, or after >50 later entries | Restart, reconnect and deliver late success twice | Reconcile by exact identity, preserve newer totals, one outcome. Uncertain external effect stays held. No new identity or duplicate work. |
| Authority and privacy | Revoked Owner, remote text-only device, hostile supplier attachment, opt-out and two Businesses | Attempt confirmation, prompt injection, peer lookup and stale deep link | Reject forbidden operations, no raw peer data or credentials in model/logs, no contact. Valid unrelated work continues. |
| Mixed instructions | Earnings read, independent review, funding request, dependent review | Submit together, decline funding, cancel one target | Read succeeds, eligible work runs once, dependent work stays blocked. Ambiguous “cancel that” asks which. |
| Away / pause | One funding gap repeated by five reviews, existing obligations and seven simulated Perth days | Leave unattended, pause and restart second process | One decision, no implicit approval. Eligible work continues before pause. All processes respect pause and retain safe reconciliation. Lockdown revokes other sessions. |
| Scale and UI | 1 Business, then 100 with 3 unavailable and a changed page revision | Query, inspect source, return, resize, change theme, interrupt refresh | 97/100 visible in partial fixture, no false complete aggregate, no missing or repeated rows on stable pages. Focus, draft and scroll restored. No work on navigation. |

**Evidence levels.** Source inspection and one disposable standard Chief browser session were performed during design. At 1280 × 800 the fixture showed Text reply selected, Authorized work disabled, unavailable model, disabled Send and Connect ChatGPT. The approved and captured light Chief screens were compared. Inspector thresholds were checked in source. The proposed interface, dark and narrow runtime matrix, full desktop parity, normal-motion recordings, device behaviour, benchmarks, migration and commercial outcomes remain unverified. The referenced root ANIMATION.md was absent. Use existing motion behaviour and review the guide if restored. No test of real customer contact, bank settlement or paid inference is implied.

1. **Local.** Proposed fixtures in src/__tests__/fixtures/command-centre.ts include deterministic one/100 portfolios, missing costs, reversal, stale preview, two processes, oldest receipt, malicious input and an unavailable provider. Use in-memory or temporary SQLite plus real file-backed concurrency tests. Assert no unexpected network or model calls. Check clocks, migrations, query plans and event counts.
2. **Browser.** Proposed scripts/verify-command-centre.mjs uses scripts/verification-fixture.mjs with paid work disabled and loopback-only fetch. Run Chromium and WebKit, light/dark, normal/reduced motion at 1440×900, 1280, 1279, 1200, 1199, 1100, 1099, 1024×768, 390×844 and 320 px. Test populated, fresh, no provider, partial, keyboard, IME, long names, 200% zoom, blocked review, duplicate click, reload, Back, profile return, live updates and focus. Compare with W06 and gallery. Record motion and inspect for clipping, jumps and false success. Repeat against connected Studio with disposable records.
3. **Physical devices.** Separately verify authorised Mac sleep/wake mid-confirmation, iPhone VoiceOver, Dynamic Type, keyboard/safe area, remote reconnect, revoked device and local-only refusal. Simulator or source inspection cannot close this gate.
4. **Commercial.** Only separately authorised existing business activity can prove a real paid provider attempt, buyer acceptance, cleared receipt, costs and independent Owner payout. Reconcile each against its source. Fixture money, simulations and approved allocations count as none of these. No live commercial action is part of this plan.

### Future verification commands

Run only during authorised implementation in an isolated checkout with Node 22, disposable data, no real credentials, no external egress and the existing fixture guards. Existing dashboard audits may opt into **mock** paid paths. Review their isolation before use. These commands were not run during design.

~~~sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
export ARCHIPELAGO_HOME="$(mktemp -d)" ARCHIPELAGO_ALLOW_PAID=0
node -v
pnpm typecheck
pnpm exec vitest run src/__tests__/{agent-schema,conversation-admission,legacy-conversation-history,conversation-recovery-ui,conversation-memory,conversation-attachments,conversation-sources,chief-artifacts-stop}.test.ts --maxWorkers=1
pnpm exec vitest run src/__tests__/{owner-briefing,manual-finance,portfolio-finance,pilot-budget,owner-payout-feasibility,growth-review,remote-connection,remote-operations,remote-lockdown,remote-security}.test.ts --maxWorkers=1
pnpm build:workspace
node scripts/build-mako-preview.mjs
node --import tsx scripts/verify-pay.mjs
node --import tsx scripts/verify-cloud.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-cloud.mjs
node --import tsx scripts/verify-dashboard-audit.mjs
# Proposed after the slices below exist
pnpm exec vitest run src/__tests__/command-centre-*.test.ts --maxWorkers=1
node --import tsx scripts/verify-command-centre.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-command-centre.mjs
~~~

### Release measurements and rollback

- Zero simulation effects, duplicate effects, unsupported financial assertions, stale/revoked executions, cross-Business disclosures, effectful ambiguous financial requests, unnecessary routine approvals and AI calls for supported deterministic questions. One breach stops rollout and disables the affected capability immediately. Quarantine exposed scopes and preserve evidence. Confirm safe status before re-enabling.
- At least 98% exact intent, scope, units, parameters and dependency match on a frozen held-out set of at least 500 varied utterances, including follow-ups and adversarial cases. Report per class. Clarification and unsupported responses count as failures for eligible clear requests. Require at least 98% successful completion for eligible deterministic requests and 100% of golden financial cases. Measure false refusals, avoidable clarifications and known answers returned as unknown. No improvement claim from message volume.
- On the reference Mac record hardware, runtime, cold and warm results. Measure submit to rendered answer including SQLite and paint for 200 fixed queries per size. Nearest-rank p95 ≤500 ms with one Business and ≤2 seconds with 100. Include timeouts and errors. No promotion on a missed gate. Two consecutive failed benchmark batches after rollout revert that capability to its last passing version. Retain read-only history and existing specialist routes.
- Local telemetry only by operation class, result code, input coverage bucket, latency, resolution route, approval count, retry, duplicate suppression and recovery outcome. Use opaque correlation IDs for private audit only. No raw chat, money, identifiers of buyers or telemetry export. Compare eligible completions alongside safety counts.

## Sequenced implementation plan

Each row can start with its named fixture or contract independently. Integration prerequisites govern enabling the slice. Proposed modules are new, all other paths extend existing owners. Use separate default-off capability switches. Migrate readers before enabling writers. The 18 implementation tickets under [PRD #417](https://github.com/judahrumende/Mako/issues/417) cover these eight slices.

| Slice and independent start | Ownership and integration dependency | Acceptance | Rollback |
|---|---|---|---|
| 1. Durable local turns. Start with legacy and v16 DB copies. | Proposed src/conversations/command-records.ts. Extend src/state/{schema,database,agent-schema,conversation-schema}.ts, src/conversations/{history,conversation-turns,conversation-records,work-sessions}.ts and dispatcher exclusion tests. No predecessor. | Proposed command-centre-history.test.ts proves cursor stability, archive, migration, restart and zero phantom Jobs, including legacy reader safety. | Disable new writes. Keep compatible merged history reader and original rows. |
| 2. Evidence and reads. Start with saved domain projections. | Proposed src/conversations/command-reads.ts, src/dashboard/command-routes.ts. Wire src/dashboard/{server,conversation-routes,commercial-operation,chief-service}.ts, src/jobs/workspace-reads.ts and existing finance selectors. Use 1 for saved turns. | command-centre-reads.test.ts proves permission, coverage, bounds, fresh data, no writes on GET. One and 100 fixtures. | Disable query catalogue, retain original domain views. |
| 3. Simulation and inline comparison. Start with A$500 fixtures. | Proposed src/conversations/command-simulation.ts and src/dashboard/public/command-answer.js shared formatting. Reuse manual-finance.ts and owner-payout-feasibility.ts. Extend workspace-chief.js, workspace-conversation.js, workspace-chief.html, cloud-chat.css and page-routes.ts. Integrate 1–2. | command-centre-simulation.test.ts proves arithmetic, uncertainty, history, assumptions and no effects. Browser checks both themes. | Hide new simulation entry, preserve dated answers and sources. |
| 4. Intent and context. Start with held-out language corpus and fake model. | Proposed src/conversations/command-resolver.ts. Extend chief-record-context.ts, conversation-prompt.ts, conversation-admission.ts, existing model selection and composer. Consume 2–3 contracts. | command-centre-intent.test.ts proves typed candidates, ambiguity, privacy, scope, no provider dependency for local queries. | Disable model interpretation, retain deterministic reads and original explicit controls. Never reroute simulations into work. |
| 5. Routine commands. Start with fake Job receipts and stop races. | Proposed src/conversations/command-execution.ts. Adapt conversation-admission.ts, chief-stop.ts, job-execution-evidence.ts, workspace-run-activity.js and existing recovery. Requires 1, 2, 4. | command-centre-execution.test.ts covers parallel children, pause, revocation, one executor and public outcomes. | Stop new command admission. Drain or reconcile accepted Jobs using original IDs. |
| 6. Approval and allocation. Start with isolated wallet and injected crash points. | Proposed src/conversations/command-approval.ts. Extend src/dashboard/{pay-wallet,commerce-routes}.ts, src/manual-finance.ts, shared Inbox decision projection and inline review. Requires 1–5 for activation. | command-centre-allocation.test.ts covers the full A$500 sequence, changed terms, expiry, exact replay and lost acknowledgement. Existing Pay tests stay green. | Disable new confirmations, expire open previews, keep receipt lookup, specialist Pay and reconciliation. No automatic financial reversal. |
| 7. Client parity. Start against versioned sample answers. | scripts/mako-preview/{main,Studio}.tsx, studio.css, workspace-shell.ts, workspace-pages.js, workspace-chief-panels.js, src/dashboard/remote-connection.ts, src/remote/{relay.ts,web/remote.js}, ios/App/MakoApp.swift. Consume 1–6 by capability. | command-centre-clients.test.ts and proposed browser matrix verify same identities, device restrictions, accessibility and return paths. Physical proof separate. | Disable affected client adapter, retain authorised history and existing relay restrictions. |
| 8. Scale and controlled release. Start with synthetic portfolio generator. | Proposed scripts/verify-command-centre.mjs, command-centre-scale.test.ts and fixture module above. Integrate 1–7. | Pass all release gates with one Business, then 100, including seven-day absence and rollback rehearsal. | Freeze promotion, isolate failing capability, retain safe reads and recovery, restore last passing version. |

**Completion boundary.** This design authorises no deployment, commercial activation, provider spend or contact. Start with durable local turns and proof that they cannot dispatch work.
