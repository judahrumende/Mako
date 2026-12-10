---
name: Archipelago
description: A private local workspace for setting up agents, following jobs, and reviewing decisions.
colors:
  canvas: "#151515"
  surface: "#1e1e1e"
  sidebar: "#2a2a2a"
  panel: "#171717"
  hover: "#333333"
  selected: "#403f3f"
  userMessage: "#252525"
  text: "#f0f0f0"
  textMuted: "#acacac"
  border: "#313131"
  controlBorder: "#6e6d6d"
  accent: "#f0f0f0"
  focus: "#f0f0f0"
  working: "#e2b53e"
  success: "#a0ecb1"
  warning: "#e87b35"
  danger: "#ff5f57"
typography:
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "14px"
    lineHeight: 1.642857
  metric:
    fontSize: "24px"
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
  panel: "8px"
  featurePanel: "8px"
  pill: "9999px"
  chiefProfile: "8px"
  chiefBubble: "14px"
  chiefComposer: "14px"
---

# Archipelago workspace

The [December 10 design kit](design-reference/archipelago-design-system/README.md) supersedes the visual directions in earlier plans. Its canonical tokens are in `archipelago.tokens.json`; the host serves the generated tokens and supplied components from `src/dashboard/public/design-system/`. `workspace-theme.css` maps existing semantic roles to those values and supplies the Light variant. Dark is the default; Settings retains explicit System, Light, and Dark choices.

Use bundled Geist for interface text and the kit's SF Mono fallback stack for code and technical times. Pair status colors with readable labels and glyphs. Use tinted identity blocks and saved avatars for agent and Chief cards.

## Layout

The shell has a 272 px expanded sidebar at 1100 px and above, a 64 px rail at 768–1099 px, and a drawer below 768 px. The Agents workspace follows the kit's bounded column widths, 36 px tabs, and 24 px status bar; the inspector docks at 1200 px. Dismissal restores focus and page position. Home and job details use a main column and right rail on wide screens, with secondary content moving into the flow at smaller widths. Settings links to the classic dashboard.

Use semantic surface fills and hairlines to separate checklist and activity rows. Provide 44 px touch targets and visible keyboard focus. Keep tables and code scrolling locally. Reduce padding on phones; respect reduced-motion preferences.

## Navigation and shortcuts

Keep stable destinations in the rail. The panel shows search, one quick action, verified attention items, agents, and jobs opened on this device. Show unavailable data explicitly and keep review actions on their source pages. Pins, visit history, and the desktop expansion preference are local to the browser. Store record identifiers and visit times in preferences. Resolve titles and statuses from the workspace. Search covers destinations, agent names and IDs, and up to 12 matching job titles per query.

## Visual hierarchy

Use one primary visual to answer the question at hand. On Jobs and Home, lead with recorded state, the actual result and its timestamp. Use shared chart roles in What changed, Finance and the seven-day job outcome chart. Keep due times and provider attempts in their appropriate contexts. Event history and provider costs are disclosures on job details. Use a full-screen guide with one decision per screen and a step progress indicator for setup and practice.

Supplier reports lead with counts and exact before, after, and delta values. Connected price markers share a zero-based scale across the displayed rows. The full comparison table carries the exact values at every width. Finance charts confirmed AUD deposits by day in UTC, compares totals within a currency, and shows confirmed milestone progress against a target tick. Purchase requests and paid totals retain their own labels.

## Data and interaction

Show confirmed job state and provider evidence. Unknown and unresolved data get their own wording. Preserve draft inputs through setup steps and check uncertain saves before retrying. Keep paid access, key checks, job starts and payment approvals explicit. Sample and practice views identify example data.

## Chief of Staff

For a fleet with a Chief of Staff, `/chief` is the default workspace. The existing Home overview is at `/workspace`. Agents reuses the Chief conversation and renders individual worker job records with their existing review and launch flow. At narrow widths, the conversation actions menu contains history navigation, new chat, and team activity.

Use a centered reading column capped at 744 px with 14/23 px answer text at default scale. Keep assistant output on the canvas and owner messages on the user-message surface. Retain a stable answer node through provisional and committed output. Place compact or expanded recorded activity above the answer, with visibly labeled partial text when a response is interrupted. Show public reasoning summaries only when explicitly supplied. The 14 px radius composer grows with multiline text. Follow new output when the reader is near the end, preserve their reading position otherwise, and offer Jump to latest.

The dedicated Chief profile docks in a 392 px pane at viewport widths of at least 1280 px when the remaining reading region has at least 600 px. Use a 36 px avatar, concise recorded presence, real discovery, recent activity, and output links. Preserve saved avatars, including the optional Coral illustration. On narrower screens the profile opens in an overlay. Activity filters owner decisions, current and scheduled work, and recent results. Only dated, complete history supports the weekly outcome chart. Keep discovery, verified reads, inputs used, and generated results distinct. Preserve existing review routes and profile permissions.

The sample walkthrough, investment forecast, and OnlinePay illustration use shared palette roles. Their sources live in `scripts/stageshow/`; regenerate bundled assets with scene changes. Practice data stays in the explicit practice flow. The `/classic` route retains the earlier dashboard.
