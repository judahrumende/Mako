---
name: Archipelago
description: A private local workspace for observing autonomous businesses and reviewing owner decisions.
colors:
  canvas: "#0d0f13"
  surface: "#232528"
  sidebar: "#16191e"
  panel: "#191c21"
  hover: "#30343b"
  selected: "#394352"
  userMessage: "#292d34"
  text: "#f0f0f0"
  textMuted: "#acacac"
  border: "#33373d"
  controlBorder: "#6c7583"
  accent: "#f0f0f0"
  focus: "#6298ff"
  working: "#f6cb73"
  success: "#88deb0"
  warning: "#ff9863"
  danger: "#ff838c"
  reads: "#54cbe1"
  writes: "#6298ff"
  tools: "#ac91fa"
  search: "#f1a3cd"
  files: "#f6cb73"
typography:
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "14px"
    lineHeight: 1.642857
  metric:
    fontSize: "1.85rem"
    fontWeight: 500
  metadata:
    fontSize: "12px"
  label:
    fontSize: "12px"
  form:
    fontSize: "14px"
  pageHeading:
    fontSize: "24px"
    fontWeight: 650
  sectionHeading:
    fontSize: "14px"
    fontWeight: 500
  welcome:
    fontSize: "32px"
    lineHeight: "40px"
    fontWeight: 650
  welcomeMobile:
    fontSize: "26px"
    lineHeight: "34px"
    fontWeight: 650
  markdownHeading:
    fontSize: "18px"
    lineHeight: "26px"
    fontWeight: 650
  code:
    fontFamily: "SF Mono, SFMono-Regular, ui-monospace, Menlo, Consolas, monospace"
    fontSize: "13px"
    lineHeight: "20px"
    fontWeight: 400
  chiefMessage:
    fontSize: "14px"
    lineHeight: "23px"
  chiefMobileMessage:
    fontSize: "14px"
    lineHeight: "23px"
  chiefProfileName:
    fontSize: "20px"
    fontWeight: 650
  chiefDate:
    fontSize: "12px"
rounded:
  input: "8px"
  navigation: "8px"
  panel: "#191c21"
  featurePanel: "14px"
  pill: "9999px"
  chiefProfile: "8px"
  chiefBubble: "14px"
  chiefComposer: "14px"
---

# Archipelago workspace

The [component library](design-reference/library/README.md) is authoritative for components. The [design kit](design-reference/archipelago-design-system/README.md) supplies the shell and tokens. Its canonical tokens are in `archipelago.tokens.json`; the host serves the generated tokens and supplied components from `src/dashboard/public/design-system/`. `workspace-theme.css` maps existing semantic roles to those values and supplies the Light variant. Dark is the default; Settings retains explicit System, Light, and Dark choices.

Use bundled Geist for interface text and the kit's SF Mono fallback stack for code and technical times. Pair status colors with readable labels and glyphs. Use tinted identity blocks and saved avatars for agent and Chief cards.

## Activity cards and colour · 12 December 2026

[See the rendered card](design-reference/library/activity-card.png) or [open the interactive library](design-reference/library/index.html). The activity card sets the dark palette for the entire workspace. Older shell screenshots guide layout only.

### Surfaces

Use the blue-black canvas `#0D0F13` behind the reading area. Navigation sits one step above it at `#16191E` and the inspector at `#191C21`. Put related figures, labels and actions on one uninterrupted charcoal surface, `#232528`. Use `card()` for new panels and `--ar-face` for component surfaces. Both resolve to `--ac-surface`. Avoid a second tint or translucent layer that shifts the colour.

Use 14 px corners, 16 px insets and 16 px between sections. Group a figure and its unit with an 8 px gap. Use the shared `--ar-shadow` with a 6 px drop, 18 px blur, 22% black and a faint top highlight. Separate rows through spacing. Reserve dividers for table structure. Use filled hover and selection states. Keep pointer focus free of white or black outlines and show keyboard focus in blue.

### Data hierarchy

Lead with the total in medium Geist, tabular figures and near-white ink. Keep its unit in muted 12 px text on the same line when space allows. Put the chart below, followed by the date range, labelled swatches and a **View values** disclosure with the exact numbers. Keep the plot 8 rem high, with 1.3% between columns, 2 px segment corners and a 1 px inset in the card colour. Every stack shares a zero baseline and a common maximum. Preserve zero days.

| Series | Dark | Light | Activity |
| --- | --- | --- | --- |
| `--ar-series-0` | #54CBE1 | #008398 | Reads |
| `--ar-series-1` | #6298FF | #386AD5 | Writes |
| `--ar-series-2` | #AC91FA | #8156CC | Tools |
| `--ar-series-3` | #F1A3CD | #C45585 | Search |
| `--ar-series-4` | #F6CB73 | #AF7211 | Files |

Keep the mapping stable across date filters. Let legends wrap on mobile. Pair each colour with text and keep primary actions neutral. Status marks use their own named roles, including mint for success and coral for failure.

Home uses the same chart for completed jobs in cyan and failed jobs in pink over seven UTC days. Hide the chart for incomplete, stale or empty history and retain the recorded results and availability message. Finance uses cyan for confirmed receipts. Keep the 246-operation example in the library only.

## Layout

The shell has a 272 px expanded sidebar at 1100 px and above, a 64 px rail at 768–1099 px, and a drawer below 768 px. The Agents workspace follows the kit's bounded column widths, 36 px tabs, and 24 px status bar; the inspector docks at 1200 px. Dismissal restores focus and page position. Home and job details use a main column and right rail on wide screens, with secondary content moving into the flow at smaller widths. Settings links to the classic dashboard.

Use semantic surface fills and hairlines to separate checklist and activity rows. Provide 44 px touch targets and visible keyboard focus. Keep tables and code scrolling locally. Reduce padding on phones; respect reduced-motion preferences.

## Navigation and shortcuts

Keep six destinations in the rail: Home, Live, Chief of Staff, Agents, Finance, and Settings. The sidebar supports finding and inspecting real records. Remove routine creation, assignment and scheduling prompts from the owner's primary experience. Home shows genuine owner decisions, linked to their existing review actions. Show unavailable data explicitly. Pins, visit history, and the desktop expansion preference are local to the browser; resolve record titles and statuses from the workspace.

## Visual hierarchy

Use one primary visual to answer the question at hand. Home combines a receipt trend, confirmed revenue and categorized expenses, actual operating status, live work, Businesses, recent results and owner decisions. Show profit only when accounting evidence supports it. Keep AUD and USD distinct. Existing job details lead with recorded state, result and timestamp; event history and provider costs belong in disclosures. Use a spacious full-screen guide for the four setup stages, Connect, Invest, Enable and Launch.

Supplier reports lead with counts and exact before, after, and delta values. Connected price markers share a zero-based scale across the displayed rows. The full comparison table carries the exact values at every width. Finance charts confirmed AUD deposits by day in UTC, compares totals within a currency, and shows confirmed milestone progress against a target tick. Purchase requests and paid totals retain their own labels.

## Data and interaction

Show confirmed job state and provider evidence. Unknown and unresolved data get their own wording. Preserve draft inputs through setup steps and check uncertain saves before retrying. Keep paid access, key checks, job starts and payment approvals explicit. Sample and practice views identify example data.

## Chief of Staff

Home at `/` or `/workspace` is the ongoing workspace. First launch enters `/chief?launch=1` to observe the Chief's bounded initial review. The Chief handles routine execution; Agents focuses on observing the fleet and its Businesses. Existing deep-linked work and review routes remain available. At narrow widths, the conversation actions menu contains history navigation, new chat, and team activity.

Use a centered reading column capped at 744 px with 14/23 px answer text at default scale. Keep assistant output on the canvas and owner messages on the user-message surface. Retain a stable answer node through provisional and committed output. Place compact or expanded recorded activity above the answer, with visibly labeled partial text when a response is interrupted. Show public reasoning summaries only when explicitly supplied. The 14 px radius composer grows with multiline text. Follow new output when the reader is near the end, preserve their reading position otherwise, and offer Jump to latest.

The dedicated Chief profile docks in a 392 px pane at viewport widths of at least 1280 px when the remaining reading region has at least 600 px. Use a 36 px avatar, concise recorded presence, real discovery, recent activity, and output links. Preserve saved avatars, including the optional Coral illustration. On narrower screens the profile opens in an overlay. Activity filters owner decisions, current and scheduled work, and recent results. Only dated, complete history supports the weekly outcome chart. Keep discovery, verified reads, inputs used, and generated results distinct. Preserve existing review routes and profile permissions.

The optional setup illustration, sample walkthrough, investment forecast, and OnlinePay illustration use shared palette roles. Their sources live in `scripts/stageshow/`; regenerate bundled assets with scene changes. Practice data stays in explicit practice flows. The `/classic` route retains the earlier dashboard. See [the approved owner experience](AUTOPILOT-OWNER-EXPERIENCE.md) for the first-run and operations contract.

## Component library

[Browse the offline gallery](design-reference/library/index.html) and check the [route tracker](docs/design-system-implementation.md). Reuse the original component whenever one exists. The gallery embeds examples and is never a dashboard asset.

`src/dashboard/public/workspace-dom.js` constructs nodes using text and trusted children. `workspace-library.js` uses it for fields, feedback, cards, disclosures, charts, timelines, tables and actions. `workspace-ui.js` maps application records to these helpers. Preserve hidden states, form names, focus, selection and scroll when updating a record. Use `workspace-controls.css` for host integration, `workspace-library.css` for the shared `ar-` components, and `workspace-theme.css` for semantic roles. Use the blue focus underline for fields and system focus colors in forced-colors mode.

`scripts/build-workspace-islands.mjs` bundles independent entry points from `scripts/workspace-*.tsx` into same-name JS and CSS under `src/dashboard/public`. Edit the entries or shared `design-reference/library/react/` sources, not the generated assets. Composer utilities are scoped to the picker and its portals. Checkout utilities load only in the separate demo document.

- `workspace-composer.tsx` mounts the original Composer, Base UI picker and TactileButton around the existing editor and authorized-work controls. Only account choices affect dispatch. Benchmark settings are comparison preferences. Leave draft, receipt recovery, spending authorization and streaming to the conversation controllers.
- `workspace-delete.tsx` mounts on opening Saved work. Hold for 1,600 ms to stage clearing recent visits. Undo cancels the five-second timer. On expiry, remove only matching visit timestamps and retain pins.
- `/settings/owner-checkout` uses the supplied demonstration wallet and printer with fictional cards. Motion receives a per-response style nonce. Customer invoices and settlement stay in Finance. A demo receipt has no billing authority.

Use Node 22. Install the isolated checkout dependencies with `npm ci --prefix design-reference/library/react/checkout --legacy-peer-deps`. Run `pnpm build:workspace`, `pnpm typecheck` and `node design-reference/library/build.mjs` after component changes. Run the gallery checks and inspect the actual routes in a disposable fleet. With `LIBRARY_ORIGIN` set to that server, run `node scripts/verify-design-system.mjs` and `node scripts/verify-owner-preview.mjs`. Keep baseline captures separate from new evidence.
