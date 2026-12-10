# Archipelago workspace redesign handoff

This file records the workspace redesign through 8 December 2026. The final section and [DESIGN-SPEC.md](DESIGN-SPEC.md) supersede the earlier visual directions recorded here. Use current source for real routes, permissions, and behavior.

## Run the workspace locally

From the repository root, use Node 22 with the installed dependencies. The preview for this work was served at [127.0.0.1:4174](http://127.0.0.1:4174/).

```sh
PORT=4174 pnpm demo:portfolio
```

The server listens on loopback and defaults to port `4173` when `PORT` is unset. Restart it after changes to the server or shell renderer. The fleet uses `ARCHIPELAGO_HOME` when set and `~/.archipelago` otherwise. Use a temporary `ARCHIPELAGO_HOME` to verify a fresh workspace without touching local agents. The price comparison practice job works without an agent, provider key, or payment. [Dashboard server](src/dashboard/server.ts) · [Fleet paths](src/fleet-paths.ts) · [Scripts](package.json)

## Shared layout and sidebar

- The Archipelago shell uses a `#F9F9F9` icon rail, a `#FFFFFF` shortcut panel, and a `#FCFCFC` dashboard canvas. The white panel has rounded corners, a light edge, and a 10 px inset at the top and bottom and between it and the icon rail. Controls use soft fills, generous hit areas, and visible focus. Workspace navigation and action links use no underlines. [Theme tokens](src/dashboard/public/workspace-theme.css) · [Workspace styles](src/dashboard/public/workspace.css)
- At `80em` and above, the 60 px rail sits beside a collapsible 256 px panel. Below `80em`, the panel opens as a rounded drawer. Below 960 CSS px, the toolbar’s **Menu** button takes over from the rail. The native dialog handles focus and dismissal. The shell restores scroll and focus when the drawer closes and handles transitions between docked and drawer layouts. [Shell renderer](src/dashboard/workspace-shell.ts) · [Shell behavior](src/dashboard/public/workspace-shell.js)
- Search, pins, and recents use real workspace records. Pins, recents, and the panel preference are stored locally in the browser. Recent job rows use current record text and status. The empty sidebar shows a setup action when the fleet confirms zero agents. [Sidebar behavior](src/dashboard/public/workspace-sidebar.js)

## Empty states and practice job

- The latest request removed sample promotions and placeholder data from the everyday workspace. Use **You don’t have any agents yet.** followed by **Set up an agent**, which opens `/agents/new`, when a section is empty because the fleet has zero agents. Home, Agents, Jobs, Run a job, and the sidebar use this pattern. Inbox, Work, Finance, and Settings apply it to the relevant empty sections. Keep real orders, requests, drafts, receipts, and other records visible when present. Show a load error separately from a confirmed empty result. [Shared empty state](src/dashboard/public/workspace-ui.js) · [Workspace pages](src/dashboard/public/workspace-pages.js)
- The practice job is the exception. **Try a practice job** opens `/jobs/walkthrough`, which links to the guided comparison at `/work?view=sample`. The user chooses the two provided files, compares them, and sees the result from `/api/work/sample`. The fixture has a price change from `$10.00` to `$12.50`, one item added, and one item missing. Older `/jobs/new?mode=demo` links forward to the practice comparison unless the page is recovering a pending real run. [Walkthrough page](src/dashboard/public/workspace-walkthrough.html) · [Practice flow](src/dashboard/public/work.js) · [Run a job](src/dashboard/public/run.js)

## Guided setup, jobs, and supplier reports

- `/agents/new` and `/agents/new/chief-of-staff` open a full-screen setup with one task per screen and a progress bar at the bottom. The common path covers the task, agent name, provider key, and review. The custom and Chief of Staff paths adjust the step count. Back and Edit support revising inputs. The practice job can return users to their saved setup step. Save only nonsecret draft fields in the session. The OpenRouter key stays out of draft storage and clears when the page is left. Worker proposals open in the same guided layout with explicit approval. [Setup markup](src/dashboard/public/workspace-setup.html) · [Setup behavior](src/dashboard/public/workspace-setup.js)
- The real job launcher selects an agent, takes a task, and asks the user to review before starting. It retains request IDs for recovery and preserves the existing availability and paid-action checks. Jobs render a three-stop progress timeline from actual status. A finished job leads with its result, with history and costs available below. [Job launcher](src/dashboard/public/run.js) · [Jobs view](src/dashboard/public/workspace-pages.js) · [Job data](src/dashboard/workspace-reads.ts)
- Work is spaced around **Start with my files**, the orders list, and secondary tools. **What changed** uses filterable counts and a compact, market-style before-and-after price graphic. The graphic connects the two observed prices and shows the exact delta. **View all differences** opens the detailed table. Keep the markers tied to actual before-and-after values. [Work markup](src/dashboard/public/work.html) · [Work styles](src/dashboard/public/work.css) · [Comparison rendering](src/dashboard/public/workspace-ui.js)

## Finance and the StageShow walkthrough

- Finance uses a 7- or 30-day chart of confirmed AUD receipts. The backend groups receipts by UTC day and excludes reversed receipts. The chart supports touch and keyboard inspection of exact daily amounts. Paid purchases, purchase requests, and USD model costs retain separate totals. Paid purchases have no historical series because the stored records lack a payment timestamp. [Finance UI](src/dashboard/public/workspace-finance.js) · [Finance endpoint](src/dashboard/server.ts) · [Receipt aggregation](src/manual-finance.ts)
- The StageShow animation lives at `/jobs/walkthrough` and walks through the same practice comparison. It plays once, supports Replay, and shows the finished frame with reduced motion. The app serves the bundled scene locally. Update the scene source and regenerate its assets together if changing the animation. Routine workspace edits require no StageShow build. [Scene source](scripts/stageshow/job-walkthrough/Scene.tsx) · [Build and rehearsal notes](scripts/stageshow/job-walkthrough/REHEARSAL.md)

## Verification

- The final empty-state pass checked ten workspace views in Chrome at 1440 and 390 CSS px. It confirmed the setup links resolve to `/agents/new` and the practice job still runs through to **What changed**. The dashboard audit and seven targeted Vitest tests passed.
- Earlier redesign passes exercised the responsive sidebar, guided setup, and visual flows in desktop Chrome and Safari, with phone-sized browser checks. StageShow geometry passed at 1440, 390, and 320 CSS px. The rehearsal notes record brief gaps in automated motion sampling. Mobile testing used emulation. The 630-test suite and typecheck were run before the final empty-state pass.

```sh
PLAYWRIGHT_CHANNEL=chrome node --import tsx scripts/verify-dashboard-audit.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-dashboard-audit.mjs
pnpm exec vitest run src/__tests__/commercial-work.test.ts src/__tests__/dashboard-fix-guide.test.ts
pnpm typecheck
```

When rechecking this work, use a fresh fleet and a populated fleet. Check search, pins, and recents in the populated fleet. In the fresh fleet, follow **Set up an agent** and run the practice comparison. Use a narrow viewport to check drawer close and focus return and to verify the result and Finance chart fit without page overflow. [Browser audit](scripts/verify-dashboard-audit.mjs)

## Earlier design documents

[Design system](DESIGN.md) · [Workspace](WORKSPACE-REDESIGN-PLAN.md) · [Sidebar](SIDEBAR-REDESIGN-PLAN.md) · [Visual workspace](VISUAL-WORKSPACE-PLAN.md) · [Guided workspace](GUIDED-WORKSPACE-PLAN.md)

## Chief of Staff conversation

The [Chief of Staff experience plan](CHIEF-OF-STAFF-EXPERIENCE-PLAN.md) now has a working implementation. The default route for a configured Chief opens `/chief`; `/workspace` retains Home. The new page includes persistent local conversations, profile customization, recorded job activity and provisional Responses API answer text, existing approval links, and observed business discovery previews. `src/dashboard/chief-service.ts` uses the existing supervised draft worker and durable `chief-chat-` job IDs. `src/state/chief-activity.ts` records bounded public operation labels. The profile saves atomically in `agent.json`; conversations live in the Chief's state database. Search results live in the sales store. The visual choreography follows the StageShow AI-chat reference and uses native workspace components rather than a scripted demonstration.

Verification uses disposable fleets: Node 22 typecheck, the full Vitest suite (657 tests), and Chrome and WebKit workspace audits passed. The audits exercise thinking, reload recovery, profile upload, reduced motion, and desktop and phone layouts. The provider fixture also proves provisional output becomes the accounted final response, and the business connector fixture proves source previews use an actual returned source without another search. General on-demand browsing remains outside the supervised draft path. Existing approval and paid action gates remain authoritative.

## Whole-workspace activity and visual refinement (8 December 2026)

The [experience audit and implementation plan](ARCHIPELAGO-EXPERIENCE-AUDIT-AND-PLAN.md) drove a second pass. `JobStore` persists job transitions and claim-scoped observations; the worker and supervisor publish bounded freshness metadata without extending the claim or changing dispatch authority. Old jobs keep unknown completion timestamps. `workspace-reads.ts` provides exact counts, dated outcomes, next work, scoped dispatcher observations and bounded result lists. The same data feeds Chief, Home, Agents, Jobs and job detail.

Chief now displays a compact team summary and a responsive Activity inspector with real result timestamps, pending decisions, next work and a seven-day UTC outcome chart when history is complete. The inspector opens beside the chat on wide screens and becomes a modal on narrow screens. The composer and disclosure state survive polling. Discovery previews use compact source rows, retain the run provenance and stop live indicators if data cannot refresh. The shared sidebar skips equivalent search renders.

Home emphasizes recent results and the next action. Agents and Jobs lists refresh while visible. Work and Sales prioritize the pipeline, scope and existing decisions. Finance groups navigation and consolidates ledger totals, retains receipt and cost graphics and keeps card capture separate from confirmed settlement. Setup retains the existing guided save and review behavior. The toolbar identifies fixture mode.

The updated tests cover current running claims, expired observations, legacy undated history, exact counts beyond one page and a real delayed fixture request. Node 22 typecheck and all 658 Vitest tests passed. Chrome and WebKit passed the updated dashboard audit, including desktop and phone inspector behavior. These runs use disposable state and do not verify live bank or provider integrations.

## Dots-style Chief conversation

The [Dots redesign plan](CHIEF-DOTS-REDESIGN-PLAN.md) defines the newer Chief-only visual direction. The page uses a white canvas, gray received bubbles, coral owner bubbles, a compact toolbar and a growing capsule composer. The profile card defaults open on wide screens and opens as a modal on narrow screens. The card exposes actual Chief presence, outputs, business discovery and detailed team activity. Its own identity and completion timestamps come from `workspaceChiefEvidence()` in `workspace-reads.ts`, independent of capped fleet history. Existing job and conversation records and approval routes retain their meaning. Saved profile avatars persist; ordinary unsent drafts are local to the browser session.

The message and received-bubble elements remain mounted through real provider waiting, provisional text and committed results. `job-export.js` renders structured text and validated HTTP(S) links without injecting model HTML. Typing dots are tied to fresh provider waiting, and reduced motion has a static equivalent. The browser audit covers panel resizing, draft recovery, focus restoration and the existing supervised chat flow.

Verification: Node 22 typecheck, 662 tests across 46 files, and the full Chrome and WebKit dashboard audits passed. The populated fixture preview was checked at 2000, 1440, 1024, 390 and 320 CSS pixels.

## Chief visual fidelity refinement

The [Chief Dots parity plan](CHIEF-DOTS-PARITY-AUDIT-AND-PLAN.md) drives the newer Chief-only refinements. The desktop toolbar spans the viewport, above the 68 px rail. The 61 rem reading region uses larger message type and quieter completed-response controls. On wide reading columns, the controls sit beside the response and appear on pointer hover or keyboard focus. Touch and narrow layouts keep them visible. Active work and review states remain explicit. Older content receives a conditional top-edge fade, and textarea sizing follows the viewport and text scale.

The profile card has larger typography and a locally bundled optional Coral avatar. The chooser saves the illustration through the existing PNG profile path; it does not replace existing avatars. The profile shows concise recorded activity, and output titles can wrap. Mobile moves secondary chat navigation into the conversation actions menu. The Chief identity remains readable at 320 px.

Resizing into the phone layout while editing a profile keeps the editor and unsaved fields available. Closing Activity returns focus to Conversation actions when the toolbar is compact; closing a profile editor whose original card is hidden returns focus to the profile button.

At 2000 × 1255, the rendered composer measures 976 × 61 px at x342, with a 20 px bottom gap. The profile card starts at x1592, y69, and measures 400 px wide. The full-width toolbar is 56 px high. The reading font measures 18 px. A disposable six-turn conversation supplied the before/after comparison. Shell geometry remained identical on Agents, Jobs, Home, and Finance.

Refinement verification: Node 22 typecheck and all 662 tests in 46 files passed with the official Playwright Chromium headless shell. The full dashboard audit passed in Chrome and WebKit, including 320 px width, 200% text, avatar persistence and draft recovery. The six-viewport comparison found no document horizontal overflow.

## December 8 attached workspace specification

The supplied specification is preserved in [`DESIGN-SPEC.md`](DESIGN-SPEC.md); [`DESIGN.md`](DESIGN.md) describes the current Archipelago adaptation. Production pages remain server-rendered HTML with native browser modules and CSS. `workspace-theme.css` owns both palettes, type, spacing, motion and surface roles. `workspace-theme.js` restores the local System, Light or Dark choice before paint. The shared shell uses a 256 px sidebar, 64 px rail, drawer and 52 px header at the specified breakpoints. Instrument Sans and IBM Plex Mono are bundled locally with their licenses.

The Chief conversation uses a 744 px reading column, 392 px docked profile or responsive overlay, 60 px saved avatar and expanding 18 px radius composer. Team Activity filters All, Needs you, Active and History. Agent and result cards use existing workspace data and review routes. `workspace-run-activity.js` and its stylesheet supply a shared activity disclosure for Chief and job detail, with a session-local open state per run, actual timestamps, public operation labels and delayed waiting dots. `job-export.js` renders structured text, links, tables and locally scrollable fenced code; closed fences support Copy code. Job exports still use the committed original result. Existing approval, bank settlement, and paid inference gates remain authoritative.

Responses-provider supervised drafts persist bounded provisional answer text, including interruption before a committed response. This is public response text; public reasoning summaries are supported by the presentation component but the current adapter does not request or return them. OpenRouter and autonomous multi-tool jobs expose committed output rather than token streaming. The workspace retains recorded activity during unavailable refreshes and labels execution unconfirmed. No fabricated citations, tool results or run states are added.

### Section 13 verification and availability

| Area | Evidence |
| --- | --- |
| Conversation and Assistant | Disposable fixture requests exercised fresh waiting, duplicate-safe submission, streaming, settled output, interruption, reload recovery, archive/restore, profile editing, Activity filters and focus restoration. The Responses-provider fixture verifies retained answer identity, focused source link and scroll position during output changes. |
| Work and jobs | The browser audit exercises guided setup, run IDs and recovery, job detail, committed result export, practice supplier comparison, Finance, sidebar navigation and exact status reads. The run-detail fixture exercises interruption, stale observations and partial-result retention without exporting uncommitted text. |
| Responsive and appearance | 150 populated-fixture page configurations (15 views × 2 themes × 5 widths) passed at 1440, 1024, 768, 390 and 320 CSS px, including 600 px height, without document overflow or script/asset errors. Chrome and WebKit audits covered keyboard focus, theme persistence, reduced motion and 200% text scaling. Touch targets were additionally checked at 320 px using emulated touch. |
| Walkthroughs | Existing practice, forecast and OnlinePay StageShow sources use shared palette roles. Bundles were rebuilt; desktop and phone rehearsal geometry passed, with gaps in automated motion sampling. |

The portable spec also describes features outside the current application adapters: arbitrary chat attachments, Stop, general browser research or native calls, a Code worktree/diff/terminal environment, takeover and multi-device assistant controls. Those journeys are unavailable; the existing Work file comparison, scheduled jobs, owner reviews and actual business discovery remain the supported equivalents. Provider-facing tests and previews use disposable local fixtures, not live inference, OAuth, email, or bank transactions. Real device soft-keyboard behavior has not been verified.

Final build and verification: Node 22 typecheck and build passed; 664 tests across 47 files passed. Full Chrome and WebKit audits passed:

- Chrome: `/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/archipelago-dashboard-proof-o5lKd9`
- WebKit: `/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/archipelago-dashboard-proof-l5ZzRx`
- Populated fixture captures and `geometry.json`: `/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/design-preview.MzSYwa/final`

Independent review identified and corrected disclosure persistence, streaming focus and scroll anchoring, code fence parsing, lifecycle event identity, duplicated glyph helpers and stale layout styles. The mechanical Impeccable scan fell back to regex because its HTML parser dependencies were absent; it flagged the specified Instrument Sans font and several literal radius/type values. Browser checks provide the layout evidence above, rather than a clean detector or complete accessibility certification.
