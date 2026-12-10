# Implement the Archipelago workspace

Apply this system to the existing Archipelago app after the owner authorizes implementation. Use the working workspace example for visual comparison. This handoff describes how to introduce the system using existing routes, data, and permissions.

## Read in this order

1. Open [the preview](../preview.html) at 1268 by 789 px. Expand **Worked for 6m 12s**, open the source list, and compare the model picker with the recorded worker model.
2. Read [the component reference](components.md) and copy the relevant HTML and CSS patterns.
3. Read [the work and evidence contract](work-and-evidence.md) before mapping live state.
4. Use [the visual specification](visual-specification.md) for exact color, spacing, responsive behavior, and evidence behind the design.
5. Run the examples with the instructions in [the package README](../README.md).

## Map the existing app

These paths describe the current Archipelago host inspected for the handoff. Confirm the route in the host checkout before editing.

| Host entry point | Integration work |
|---|---|
| `src/dashboard/workspace-shell.ts` | Mount the approved toolbar, workspace layout, navigation landmarks, and feature-specific styles. Scope the dark treatment to the approved workspace. |
| `src/dashboard/server.ts` | Register static style and asset paths if the project uses an allowlist. Reuse the existing workspace routes. |
| `src/dashboard/public/workspace-chief.html` and `workspace-chief.js` | Integrate the conversation pane, composer, activity event rows, model and worker presentation, inspector, and source disclosures where data exists. |
| `src/dashboard/public/workspace-theme.css` and `workspace-theme.js` | Keep host theme preference and startup theme selection in charge. Attach the dark kit to the chosen route or theme scope. |
| `src/dashboard/public/workspace-sidebar.js` and `workspace-shell.js` | Preserve the host's search, keyboard handling, open history, disclosure and drawer behavior. Reuse one set of listeners per control. |
| `src/dashboard/public/workspace-ui.js` | Reuse the existing no-agent empty state and its real setup destination. |
| `/chief` and `/workspace` | Use the current conversation and workspace routes as the starting view and the overview respectively, according to host configuration. |
| `/agents/new` | Link the existing setup action when the server confirms zero agents. |
| `/jobs/walkthrough` and `/work?view=sample` | Preserve the explicit practice flow and its labeled data. |

Decide which production feature gets the new layout first. A good first replacement is the Chief conversation frame because the host already owns disclosure, source, and conversation state. Use the existing empty, poll failure, source and permissions behaviors when adding the new appearance.

## Implementation sequence

1. **Add tokens and assets.** Copy the kit files into a scoped project directory. Keep relative asset paths or rewrite them through the existing build. Load fonts and verify Geist is used. Apply the sample backgrounds before translating components.
2. **Mount panes and measure.** At a 1268 px viewport, verify approximate widths of 272 px, 610 px, and 386 px. At 1000 px, use the 64 px left rail and a right drawer. At 390 px, show the conversation with visible nav and context drawer toggles. Retain the existing viewport and scroll model.
3. **Wire navigation and tabs.** Keep existing authorized destination IDs. Establish the selected chat, open tabs, inspector tab, and panel openness as separate state. Verify arrow navigation, close, and focus.
4. **Adapt state and timeline events.** Map recorded presence, jobs, workers, status, model label, effort, and elapsed fields. Add work-state colors and glyphs. Leave the timeline, receipt and composer stable while events arrive.
5. **Wire evidence.** Use host source records in both inline chips and the inspector. Keep the preview, open-link, and access actions on the same authorized record. Preserve source captions for discovered, verified, used, and stale records.
6. **Keep real actions connected.** Adopt the composer and model styling around the existing lifecycle. Keep existing duplicate-send, recovery, approval, permissions, and paid-action behavior. Expose a control when its capability is available.
7. **Verify with real paths.** Exercise the default host entry, a normal run, a selected source, a recoverable failure, and a narrow viewport. Use the project’s existing tests and fixture environment. Record any case the environment cannot exercise.

## Acceptance matrix

| Case | Verify |
|---|---|
| 1268 px reference | Main colors match the supplied palette. The 36 px tab row, three independently readable panes, neutral composer, and both runner marks have the intended geometry. |
| 1440 px desktop | Extra width expands panes within their bounds. Reading text remains capped. The composer sits below the transcript. |
| 1000 px tablet | Left rail remains 64 px. Right context is available from its visible trigger. |
| 390 px phone | Navigation and context open as drawers. Escape closes the top layer. Closing returns focus to the initiating control. |
| 320 px and 200% zoom | The document avoids horizontal overflow. Scroll is local on tab lists, tables, and code. Essential actions remain reachable. |
| Concurrent workers | A finished Codex worker remains checked. The running Claude Code worker continues to show an amber ring. The bot's count reflects the actual visible work. |
| Work history | Opening a receipt shows the historical worker model, effort, state, and duration. Changing the composer model keeps the historical record. |
| Wait, stop, and failure | Waiting becomes static with its recorded reason. Failure and interruption keep partial output and authorized recovery. |
| Poll loss | Last confirmed records remain readable when authorized. Stale state shows a timestamp if known and stops active animations. |
| Decision | An owner review has the affected task, exact decision, and actual response or review route. |
| Sources | Clicking a reference opens that record. Discovered URLs, read pages, attachment use, and output files carry the correct provenance. |
| Input | Unsent draft stays with its conversation. Switching inspector tabs preserves its text and the transcript position. |
| Reduced motion | Active rings remain recognizable without spinning. No live region announces timer ticks. |
| Keyboard | Tab, Shift+Tab, arrows, Home, End, Enter, Space, and Escape move or activate the expected control. Focus is visible and stable. |
| Theme integration | Existing host theme and route boundaries apply. The adopted workspace uses the kit's dark roles and font. |
| Empty versus unavailable | Confirmed no-agent state links to setup. Pending, unavailable, or denied reads get their appropriate state. |

## Paste-ready agent brief

> Implement the Archipelago workspace design system in the authorized part of the existing app. First read this handoff, the component reference, and the work and evidence contract. Run the included examples and compare the desktop frame at 1268 by 789 px. Use the supplied Geist font, scoped `--ac-*` tokens, neutral composer, amber working ring, Claude Code and Codex marks, dense rows, white work-tab underline, and right-hand inspector. Reuse the real app's state, routes, actions, permissions, and drafts. Use the fixture only for visual reference. Map activities and sources from host records, keep selected panes and focus through updates, and separate recorded worker models and elapsed time from the future composer selection. Verify the acceptance matrix and report the files changed, commands run, paths tested, and remaining gaps.

Verify the source of each control before connecting it. The example simulates usage, host names, work runs, and model selections. Use the existing host adapter to supply live data.
