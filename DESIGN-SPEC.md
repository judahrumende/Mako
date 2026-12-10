# Design system for an AI workspace

**Reference date** 8 December 2026. **Edition** Tailwind v4 and screenshot-based examples. **Targets** Responsive web and desktop. **Implementation** Use the host project's framework, navigation, and data adapters.

ChatGPT web and desktop inform the conversation, Work, project, and output patterns. Codex desktop informs how a coding task exposes an environment, progress, changes, and review. Dots informs the experience of assigning work that can continue in the background. The measurements, palette, text, icon set, and layouts below define an original interface. They are implementation values for this spec. OpenAI's public documentation is the source for product behavior, and the public ChatGPT landing page is the signed-out web reference. Apply account, rollout, and platform capabilities from the host app at runtime. [ChatGPT web][s-web] · [Desktop and mode overview][s-desktop] · [ChatGPT Work and Codex][s-work] · [Dots][s-dots]

## 1. Use this file in OpenCode

Copy this file to the project's root. Open the project in OpenCode and paste the following.

```text
Start with section 1 of ./design.md. Use its contents to read the foundations,
the relevant screen chapters, and the implementation and acceptance sections.
If a file read is truncated, continue from the next line or locate the chapter
headings. Treat its tokens, layout rules, interaction states, and acceptance
checks as the UI contract. Follow the repository's AGENTS.md for technical
conventions. Inspect the existing app and map its routes,
components, and data adapters to the design before editing. Use the current stack
and authorized integrations. Implement the app shell and shared components first,
then the applicable Conversation, Work, Code, and Assistant screens. Use section
14 to connect the CSS variables to Tailwind v4 if the project uses it. Use
sections 15–18 for the toolbars, compact and expanded activity, assistant cards,
and motion. Use the fixture and implementation order in section 19.

Preserve real data and working flows. Connect controls to actual capabilities or
implement their specified unavailable states. Use the labeled fixtures only in
a preview or test environment. Use the project's own name and assets.

Run the applicable checks in section 13. Exercise the primary journeys in a
running app. In your handoff, list the routes you tested, the screen sizes and
themes, and any capabilities you verified using fixtures instead of live services.
```

For a standing project rule, add this line to the project's existing `AGENTS.md`. [OpenCode instructions][s-opencode]

```text
Read ./design.md for UI changes. Apply the sections relevant to the requested screen and verify them against section 13.
```

| Need | Section |
|---|---|
| Colors, type, spacings, and animation | [2. Foundations](#2-foundations) |
| Sidebar, top bar, composer placement, and panel layouts | [3. App shell](#3-app-shell) |
| Buttons, icons, menus, cards, and settings controls | [4. Shared components](#4-shared-components) |
| Conversations, projects, search, and message composition | [5. Conversations](#5-conversations) |
| Thinking, animated dots, streaming, errors, and retry | [6. Response lifecycle](#6-response-lifecycle) |
| Rich text, code, files, images, citations, and voice | [7. Output and media](#7-output-and-media) |
| Work, research, and scheduled tasks | [8. Work](#8-work) |
| Codex-style projects, terminal, and review | [9. Code](#9-code) |
| Dot setup, conversation, Activity, and controls | [10. Assistant](#10-assistant) |
| Event contracts, state, and integration boundaries | [11. Data and events](#11-data-and-events) |
| Focus, announcements, and internationalization | [12. Accessibility](#12-accessibility) |
| Walkthroughs, fixture cases, and visual checks | [13. Acceptance](#13-acceptance) |
| Copy-ready CSS entry, extra semantic roles, and theme bootstrap | [14. Tailwind CSS v4 implementation](#14-tailwind-css-v4-implementation) |
| Every toolbar type, icon color, focus, and responsive action order | [15. Toolbars, icons, and microstates](#15-toolbars-icons-and-microstates) |
| Compact Thinking, expanded summaries, and event history | [16. Thinking summaries and expanded activity](#16-thinking-summaries-and-expanded-activity) |
| Screenshot-informed profile, device, output, and runner cards | [17. Assistant profile and agent cards](#17-assistant-profile-and-agent-cards) |
| Animation timings, CSS, and an interruptible disclosure | [18. Motion recipes](#18-motion-recipes) |
| Copyable composer, fixtures, and agent build order | [19. Component examples and OpenCode build order](#19-component-examples-and-opencode-build-order) |
| Reference map | [20. Sources](#20-sources) |

### Use the right chapters for a scoped change

| Task you give OpenCode | Required chapters |
|---|---|
| “Build the complete AI workspace” | Start with 1–4 and 14. Implement one conversation using 5–7 and 16. Add Work, Code, and Assistant from 8–10 and 17. Use 11–13 and 18–19 throughout. |
| “Add the collapsed and expanded Thinking view” | Use 6 and 16 for visible states and markup, 11 for event ownership, 15 for icon roles, and 18 for motion. Exercise the Thinking fixtures from 19. |
| “Build the assistant profile and Activity panel” | Use 10 and 17 for data and cards, 3 and 15 for shell and tools, then 18 for motion. Verify with the 390 px and desktop checks in 13. |
| “Put the design system in our Tailwind v4 app” | Copy the roles from 2 and 14 and wire the existing CSS entry. Use the components in 15–19 to prove the new utilities resolve. Preserve the existing app and theme preferences. |

To jump to a chapter in a large file, search for its heading. For example, `rg -n '^## ' design.md` returns the chapter start lines. Read in bounded ranges if the file reader limits its output. Reuse the values from sections 2 and 14 as the only sources of color and size defaults. A local recipe can narrow a component's behavior within those roles.

### Implementation order

1. Add the theme roles, type, focus treatment, shared controls, and app shell.
2. Wire an existing conversation end to end. Build the composer, transcript, response states, and output blocks against real events where available.
3. Add project, search, Work, Code, and Assistant screens with the same components. Keep each mode's context, actions, and available integrations explicit.
4. Build the missing, loading, and recovery states. Verify the journeys before reporting that the screens work.

### Screen names and scope

| Spec name | Job | Main navigation label |
|---|---|---|
| Conversation | Ask a question, continue a conversation, or explore a project | Conversations |
| Work | Hand over an outcome and review the result | Work |
| Code | Run a task against a project, inspect files, and review changes | Code |
| Assistant | Talk to a persistent assistant and manage delegated work | Assistant |
| Library | Find generated or uploaded items | Library |
| Scheduled tasks | Review upcoming runs and results | Schedules |

On published screens, use the host app's own name, assets, and supported service names. The words Conversation, Work, Code, and Assistant describe sections in this spec. “Dot” identifies the OpenAI reference feature. Use the example assistant name “Fern” in fixtures. Its rounded hexagon avatar with one offset orbit mark is an original design.

## 2. Foundations

### Color roles

Set `data-theme` on the root to the resolved theme. Store the preference as `system`, `light`, or `dark`. Resolve system preference before first paint when the host can do so, and track OS changes only while the preference is `system`. Set `color-scheme` to match so built-in form controls, selection, and scrollbars agree.

```css
:root,
[data-theme="light"] {
	color-scheme: light;
	--canvas: #f4f6f8;
	--surface: #ffffff;
	--sidebar: #e9eef2;
	--panel: #f9fbfc;
	--overlay: #ffffff;
	--hover: #e6edf1;
	--pressed: #d8e4ea;
	--selected: #dbeee7;
	--user-message: #e3edf1;
	--text: #17242e;
	--text-muted: #405563;
	--text-subtle: #506574;
	--placeholder: #526775;
	--border: #d4dde4;
	--control-border: #6d818f;
	--disabled-text: #627786;
	--disabled-fill: #e5ebef;
	--accent: #126653;
	--accent-hover: #0d5444;
	--accent-pressed: #0a4639;
	--on-accent: #ffffff;
	--link: #115f51;
	--focus: #0a7058;
	--danger: #9e2627;
	--danger-hover: #7d2022;
	--danger-pressed: #65181a;
	--on-danger: #ffffff;
	--danger-fill: #fbe9e7;
	--warning: #744600;
	--warning-fill: #fff1d3;
	--success: #166049;
	--success-fill: #e3f4ea;
	--info: #234e75;
	--info-fill: #e5f0fc;
	--added-fill: #e7f5ed;
	--removed-fill: #fcebed;
	--changed-fill: #fff2d9;
	--code: #edf2f5;
	--code-keyword: #75417f;
	--code-string: #245e36;
	--code-number: #884716;
	--code-comment: #506574;
	--tooltip: #182831;
	--on-tooltip: #ffffff;
	--scrim: rgb(17 31 39 / 46%);
	--shadow-menu: 0 8px 28px rgb(24 44 57 / 14%);
	--shadow-dialog: 0 16px 52px rgb(24 44 57 / 21%);
}

[data-theme="dark"] {
	color-scheme: dark;
	--canvas: #171f26;
	--surface: #202b33;
	--sidebar: #121920;
	--panel: #1a242c;
	--overlay: #26333d;
	--hover: #2c3944;
	--pressed: #364652;
	--selected: #253d38;
	--user-message: #283b45;
	--text: #ebf2f6;
	--text-muted: #bbcbd4;
	--text-subtle: #a4b7c3;
	--placeholder: #a4b7c3;
	--border: #394951;
	--control-border: #839ba8;
	--disabled-text: #8297a4;
	--disabled-fill: #2c3944;
	--accent: #7adcb5;
	--accent-hover: #a0e9cc;
	--accent-pressed: #62c8a1;
	--on-accent: #102b23;
	--link: #85dfbe;
	--focus: #91f0c9;
	--danger: #ffaaaa;
	--danger-hover: #ffc4be;
	--danger-pressed: #f28e8a;
	--on-danger: #391b1c;
	--danger-fill: #412a30;
	--warning: #ffd490;
	--warning-fill: #3c3226;
	--success: #94dfb9;
	--success-fill: #233a32;
	--info: #a9d4ff;
	--info-fill: #25394a;
	--added-fill: #243c33;
	--removed-fill: #432c33;
	--changed-fill: #403629;
	--code: #121b23;
	--code-keyword: #e4bae9;
	--code-string: #a2dfaf;
	--code-number: #f6c495;
	--code-comment: #a4b7c3;
	--tooltip: #e9f1f5;
	--on-tooltip: #182831;
	--scrim: rgb(0 0 0 / 58%);
	--shadow-menu: 0 8px 28px rgb(0 0 0 / 32%);
	--shadow-dialog: 0 16px 52px rgb(0 0 0 / 45%);
}
```

Use `canvas` for the main area, `sidebar` for navigation, `surface` for cards and the composer, and `panel` for docked details. Use `overlay` for floating panels and dialogs. Use hairlines for boundaries and reserve shadows for floating layers. Fill the main action with `accent`, use `on-accent` for its contents, and apply `accent-hover` and `accent-pressed` on interaction. Use `selected` with a leading accent mark for active navigation. Use labeled icons alongside semantic colors. Apply `control-border` wherever the boundary identifies an editable control. Use `border` for decorative dividers.

### Type, sizes, and layers

Use Instrument Sans for interface and reading text. Use IBM Plex Mono for code, filename details where column alignment matters, terminal, hashes, and timestamps in logs. Use the host project's licensed font copies when available. Give system fallbacks the same explicit line heights.

```css
:root {
	--font-ui: "Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
	--font-code: "IBM Plex Mono", ui-monospace, SFMono-Regular, Consolas, monospace;
	--space-1: 4px;
	--space-2: 8px;
	--space-3: 12px;
	--space-4: 16px;
	--space-5: 20px;
	--space-6: 24px;
	--space-8: 32px;
	--space-10: 40px;
	--space-12: 48px;
	--radius-small: 6px;
	--radius-control: 8px;
	--radius-card: 12px;
	--radius-composer: 18px;
	--radius-pill: 999px;
	--sidebar-width: 256px;
	--sidebar-rail: 64px;
	--sidebar-min: 224px;
	--sidebar-max: 320px;
	--detail-width: 392px;
	--detail-min: 320px;
	--detail-max: 560px;
	--reading-width: 744px;
	--app-header: 52px;
	--desktop-titlebar: 40px;
	--terminal-height: 256px;
	--motion-fast: 120ms;
	--motion-ui: 180ms;
	--motion-panel: 240ms;
	--ease-out: cubic-bezier(.2, .75, .25, 1);
	--layer-sticky: 10;
	--layer-drawer: 20;
	--layer-popover: 30;
	--layer-dialog: 40;
	--layer-toast: 50;
	--layer-tooltip: 60;
}
```

| Role | Size / line height | Weight and use |
|---|---|---|
| Fine text | 12 / 16 px | 500. Timestamps, keyboard hints, secondary metadata |
| Navigation | 14 / 20 px | 500. Use 600 for the current destination |
| Control label | 14 / 20 px | 600. Menus use 500 except headings |
| App body | 14 / 22 px | 400. Cards, panels, and account settings |
| Transcript | 16 / 26 px | 400. Both conversation authors and document previews |
| Card title | 16 / 22 px | 600. Use 14 / 20 px in compact lists |
| View title | 24 / 32 px | 650. Project, search, schedule, and settings headings |
| New conversation | 32 / 40 px | 650. Use 26 / 34 px below 768 px |
| Markdown headings | H1 26 / 34, H2 22 / 30, H3 18 / 26, H4–H6 16 / 24 px | 650. Render with sequential semantic levels |
| Code | 13 / 20 px | 400 mono. Use 12 / 18 px for line numbers |

Use normal letter spacing on text below 18 px. Apply `-.02em` to headings from 24 px upward. Apply tabular numerals to timers, counters, and activity lists. Use sentence case for labels. Allow body and error messages to wrap. Clamp metadata rows to one line and surface the full value in item details and a tooltip for clipped text. Keep text selectable in transcripts, previews, diffs, and logs.

### Focus, motion, and icons

Use a 2 px `focus` outline and 2 px outline offset on keyboard focus. Leave room so the ring stays visible inside scroll containers. Use a visible inner ring when a control is flush against a panel edge. Use a native 44 × 44 px minimum hit area for custom controls on coarse pointers where practical. For dense pointer and keyboard controls, use 32 px hit areas, with 24 px reserved for inline links or controls with sufficient separation.

Use the full timing and interruption rules in [18. Motion recipes](#18-motion-recipes). Apply `motion-fast` to hover and pressed colors, `motion-ui` to popover entry, and `motion-panel` to an overlay drawer. A floating menu enters at 4 px offset and full opacity within 180 ms. Drawers translate 16 px on entry and fade their scrim. Docked panel toggles keep the same transcript scroll anchor. Use static layout changes, static progress dots, and instant scrolling for reduced motion. An elapsed timer updates at most once a second. Active progress is communicated by text as well as motion.

Use Lucide outline icons or the host's equivalent outline set. Normalize glyphs to a 24-unit viewBox with 1.75 stroke and rounded caps. Render 16 px in compact rows, 18 px in navigation, 20 px in standard controls, and 24 px in empty states. Icon buttons have an accessible name. Paired label icons are decorative. See the assignments in [4. Shared components](#4-shared-components).

## 3. App shell

### Desktop web

Use a one-row top bar in the center column. Align the header and footer gutter. The sidebar spans the viewport. The transcript and sidebar lists each scroll independently. The composer stays in layout beneath the transcript and above the bottom safe area. Open a detail pane when the user selects a source, artifact, or file. Keep one main center-column view at a time.

```text
1440 × 900, web, Conversation, detail closed

┌──────────── 256 ──────────────┬────────────────────── 1184 ──────────────────────────┐
│ Workspace ▾                ◧ │ Conversations / Venue shortlist      Share     ···  │ 52
│ + New conversation           ├─────────────────────────────────────────────────────┤
│ Search                  ⌘ K  │         ┌────────────────── up to 744 ─────────┐    │
│ Conversations                 │         │                           user text │    │
│ Work                          │         │                                     │    │
│ Assistant                     │         │ Assistant answer                    │    │
│ Library                       │         │ [source]        [file preview]      │    │
│                               │         │ Copy  Helpful  More                  │    │
│ Projects     +                │         └─────────────────────────────────────┘    │
│ ▾ Team offsite                │                         ↓ Jump to latest           │
│   Venue shortlist             │         ┌─────────────────────────────────────┐    │
│ Pinned and Recent             │         │ Ask a follow-up                    │    │
│                    ↕          │         │ + Attach   Mode ▾        Mic    ↑  │    │
│ Account ▾                     │         └─────────────────────────────────────┘    │
└───────────────────────────────┴─────────────────────────────────────────────────────┘
```

The web bar shows the current destination, optional breadcrumb, and stateful actions. At the home route, show a single title and hide conversation actions until a conversation exists. Keep browser Back and Forward functional for routes and fullscreen details. A docked preview can use a route parameter if the host supports shareable views.

### Desktop window

Use the platform's native window controls. For a custom title bar use a 40 px drag region, with platform controls and all interactive targets excluded from dragging. Reserve an 80 px leading inset on macOS when native controls overlap app content, and 144 px at the trailing edge on Windows when drawn over the title bar. Read the actual platform inset if the runtime provides it. Use OS menu commands for Settings and app actions where supported. Put the view switch and workspace name in the desktop title bar. Place per-screen actions in the 52 px content header.

```text
1440 × 900, desktop, Code, detail open

┌──── Native window controls ─── Harbor workspace ▾ ─── Conversations  Code  Assistant ───┐ 40
├────────── 256 ────────────────┬──────────────── 792 ────────────────┬────── 392 ─────────┤
│ New task                      │ atlas-web / Fix attachment retry ▾ │ Review  Files  ×  │ 52
│ Search and commands           │ Worktree · fix/upload-retry         │ 3 files  +42 −11   │
│ Projects                      ├─────────────────────────────────────┤                     │
│ ▾ atlas-web                   │ Plan ▾   3 of 3 steps              │ File tree           │
│   Fix attachment retry       │ Tool ran    Tests passed           │ Selected file diff  │
│   Improve empty state        │ Summary and validation             │ Inline comment      │
│ Other projects                │                                     │                     │
│ Schedules                     │ [Composer]                          │                     │
│ Settings and account          ├─────────────────────────────────────┤                     │
│                               │ Terminal   +   Close               │                     │
└───────────────────────────────┴─────────────────────────────────────┴─────────────────────┘
```

The right pane spans the center and terminal rows. Close it without resetting the active chat. Keep terminal process state with the host if the panel is hidden. On window focus, refresh the host's status as appropriate while preserving selection and scroll. Show a native pop-out action only where the host can open a separate window. Bind close to that window's lifecycle and keep the conversation identity when reopening. [Desktop app][s-desktop] · [Windows app][s-windows] · [Desktop settings][s-settings]

### Width and height rules

| Viewport | Sidebar | Detail and terminal | Content |
|---|---|---|---|
| 1280 px and above | Expanded 256 px by default. User can collapse to 64 px | Dock at 392 px by default if at least 600 px remains for center. Clamp resize to the remaining width. Dock terminal beneath the center | Center transcript uses `min(744px, available width minus 48px)` |
| 1100–1279 px | Expanded by default. User can collapse | Detail opens as trailing overlay, 392 px maximum. Terminal docks if its minimum height fits | 24 px horizontal gutters |
| 768–1099 px | 64 px rail by default. Sidebar button opens an expanded overlay | Detail opens as a trailing overlay, 392 px maximum. Terminal opens as a bottom sheet | 24 px horizontal gutters. Move tertiary top-bar actions into More |
| Below 768 px | Hidden by default. Drawer is `min(360px, 100vw - 32px)` | Detail is a full-width routed view or modal panel with Back. Terminal uses a full-height view if supported | 16 px horizontal gutters. Use safe-area insets and current viewport height |
| Below 320 px | Drawer can use the full width | Full-width detail | Use 12 px gutters. Allow actions to wrap into two rows |

For desktop terminals, start at 256 px and permit resizing from 160 px to the smaller of 480 px and half the available height. If the center cannot fit a 160 px terminal and 240 px of conversation area, open the terminal separately. Resize handles have a 1 px visual divider and an 8 px pointer region. Support arrow resizing in 16 px steps, or 32 px with Shift. Clamp widths before paint on a window resize. Persist the user's preferred size. Restore it when enough space returns.

Use `min-width: 0` and `min-height: 0` on scrollable grid children. Use a width-aware layout for side by side diff. Reserve scrollbar space on the transcript when supported. At compact widths, allow horizontal scrolling within code and table blocks only. Let the composer area shrink above an on-screen keyboard. Keep the sticky footer within the visual viewport. When the textarea grows, cap it and let it scroll. Preserve at least the initial user message or the end of the latest answer in view on short windows.

### Sidebar anatomy

- The header contains the workspace selector, optional collapse control, and primary new action. Give the selector and primary action 40 px tall targets. Pad the sidebar by 12 px horizontally, and use an 8 px gap between rows in the header.
- Primary destinations use 36 px rows with a 2 px accent marker, a 16 px icon, 8 px icon-to-label gap, and 10 px row padding. Use the accent marker and selected background together. Include an accessible current state. The rail leaves only the icons and displays their labels on focus or hover.
- Group headers use 12 px muted text with an optional right-side add or filter icon. Show the section title only when it has content or a real action. Projects and recents share a scroll area with the account row pinned beneath it.
- Render project and conversation items at 32 px desktop height and 44 px on coarse input. Indent project children 16 px. Reserve 28 px for row actions so long labels keep their layout when hovered. Use a button inside a separate row action area beside the route link.
- Show a muted unread dot with an accessible unread label. Show a running task with the status mark and name in its row. Keep running, user action required, failed, and unread visually distinguishable. Show the text status in the row details. In compact rails use the equivalent status label in the tooltip.
- Open the row menu on click, context menu, or Shift+F10 from the row. Keep it open across pointer movement. Escape returns focus to the trigger. The menu contains only actions supported for the row and current access. See the navigation actions in [5. Conversations](#5-conversations) and [9. Code](#9-code).
- The account row uses a 28 px avatar, one name line, optional workspace context, and a chevron. Use initials on image failure. The menu contains workspace switching, settings, help, and sign-out where applicable. On narrow widths, show the full name inside the menu.

### Header, detail, and overlay behavior

Keep the center header border visible above a scrolled transcript. Truncate breadcrumbs at the current item before truncating action names. Menu overflow order is tertiary actions, then text labels with recognisable icon equivalents, then secondary breadcrumbs. Keep New, Back, Stop, and required decisions within reach in their owning regions. A pane header holds a title and its own controls. On pane open, give focus to its first heading if it blocks the page. A docked pane leaves focus on the activating control unless that control would disappear. Close returns focus to the trigger if it still exists and otherwise to the current view heading. Close the topmost dismissal layer with Escape. Exit fullscreen or a selected temporary mode only through its own action.


### Optional desktop windows and controls

| Control | Design and behavior |
|---|---|
| Quick chat | Open a 480 px wide compact window with the same composer, Open in main window, and Close. Restore the draft on reopen. After Send, Open in main window targets the same conversation. On a narrow desktop window use the available width minus 32 px. |
| Pop-out | Open the current chat in a separate window with title, actual environment, and an Always on top toggle when supported. Both windows use the same chat and run. Closing the pop-out returns focus to the original app when available. |
| Companion overlay | Use the app's own pet artwork and an optional controls-only mode. The floating control has Open quick chat, Activity, and Hide. Select a notification to go to the full chat. Hiding the pet leaves conversation and run state intact. |
| Context capture | Show a thumbnail, application title, and Remove in the receiving composer before sending. Identify the selected window and any text included. If capture access or the window is unavailable, keep the draft and offer the supported picker or settings route. |
| Desktop menu and commands | Use native menu categories and a searchable command dialog. Display hotkeys beside commands, disable commands that require missing context, and link deep routes to the owning view. An invalid or inaccessible link returns to the appropriate start view with a recovery message. |

[Desktop settings][s-settings] · [Desktop commands][s-commands] · [Pets][s-pets] · [Desktop changelog][s-changelog]

## 4. Shared components

### Controls and small details

| Component | Anatomy and size | States and behavior |
|---|---|---|
| Primary button | 36 px tall, 12 px horizontal padding, 8 px radius, 16 px icon with 6 px gap | Accent fill. Pending replaces the leading icon with the pending indicator and keeps width stable. Disable repeat submission until the action settles. |
| Secondary button | Same size, surface fill, 1 px control border | Use hover and pressed fills. Use an explicit verb. The border stays visible during focus. |
| Quiet button | Same label and target size, transparent background | Use for contextual actions such as Copy and Change. Apply the hover and pressed fills. Retain the focus outline. |
| Destructive action | Danger text in menus, filled danger in a dedicated confirmation | Include the affected item in the confirmation title or body. Keep a clearly labeled Cancel action and focus it by default for irreversible actions. |
| Icon button | Square 32 px compact or 36 px normal, 8 px radius | Visible focus, hover background, pressed state, and tooltip on overflow or unlabeled actions. Use `aria-pressed` only for actual toggles. |
| Text input | 36 px high, 10 px inset, 1 px control border, 8 px radius | Persistent label. Error below the field, linked by `aria-describedby`. Keep the entered value for retry. Read-only input stays selectable. |
| Checkbox and radio | 18 px graphic inside a labeled target | Support checked, unchecked, disabled, and indeterminate for aggregate checkbox selection. Expose the corresponding native control. |
| Switch | 34 × 20 px visual track and 14 px thumb | Connect to label and description. Change immediately only for low-risk settings. If the save fails, restore the persisted value and show inline Retry. |
| Segmented control | 36 px high, 3 px inset, 6 px corners on segments | Use radio semantics for mode choice and tabs for content selection. Use selected fill, text weight, and optional underline. |
| Status label | 22 px high, 6 px radius, 8 px inset, 12 px label | Combine icon or text with semantic tint. Use short verbs or states such as “Running,” “Waiting for you,” and “Stopped.” |
| Removable chip | 28 px row, 6 px radius with label plus a trailing remove button | Use for filters, mention destinations, or attachments. Keyboard removal applies to a focused chip and returns focus to the next chip or input. |
| Separator | 1 px border with 8 px block margin when between groups | Use one divider per group boundary. Decorative dividers have no screen reader output. |
| Tooltip | At most 240 px wide, 12 / 16 px text, 6 px radius, 8 px padding | Show on keyboard focus or after 500 ms hover. Place 8 px from the trigger. Dismiss on Escape or blur. Use plain text for a description, never a tooltip as the only label. |
| Toast | 320 px wide at most, 12 px padding and radius, 8 px icon gap | Place at the lower trailing corner 16 px from the edge, above the composer when needed. Dismiss simple success after 4 s. Pause dismissal on hover and focus. Keep actionable errors in context. |
| Progress bar | 4 px track with rounded ends and a text label above it | Show a numeric value only when measured. Indeterminate progress uses the static label in reduced motion. Announce major milestones only. |
| Skeleton | 6 px blocks matching the incoming content height | Keep a steady layout and use at most three representative rows. Replace with a local error or empty state when the fetch settles. |
| Empty state | 24 px icon, 8 px gap to a 16 px title, 4 px gap to body, 16 px gap to action | Distinguish “No results,” “Nothing here yet,” and “Could not load.” Give a setup action when it can resolve the state. |

For pending controls, keep focus stable and expose the reason to screen readers. For unavailable actions that need explanation, put the reason beside a separate enabled setup link. Suppress duplicate toasts by operation ID. Keep irreversible action feedback in the original view as well as the toast.

### Icon assignments

Icon names are Lucide component names. Use the corresponding glyph in the project's icon system if Lucide is unavailable. Each word after an arrow is the visible semantics or accessible name, adjusted for the current object.

| Category | Assignments |
|---|---|
| Navigation | `PanelLeft` → Toggle sidebar. `PanelRight` → Toggle details. `SquarePen` → New conversation or task. `Search` → Search. `MessageSquare` → Conversations. `BriefcaseBusiness` → Work. `CodeXml` → Code. `LibraryBig` → Library. `CalendarClock` → Schedules. |
| Lists and selection | `Folder` → Project. `FolderOpen` → Expanded project. `FolderPlus` → Add project. `Pin` and `PinOff` → Pin and Unpin. `ListFilter` → Filter. `ArrowDownUp` → Sort. `Check` → Selected or Saved. `Ellipsis` → More options. |
| General actions | `ChevronDown` → Open list or expand. `ChevronRight` → Next level or collapsed group in LTR. `ArrowLeft` → Back in LTR. `X` → Close or Remove. `Plus` → Add or Attach. `Minus` → Collapse detail. `Maximize2` → Expand. `ExternalLink` → Open in browser. |
| Conversation input | `ArrowUp` → Send message. `Square` → Stop response. `Mic` → Dictate. `AudioLines` → Start voice. `Volume2` → Play aloud. `VolumeX` → Mute. `Paperclip` → Attach file. `SlidersHorizontal` → Mode or model options. `Globe` → Web search. `Timer` → Thinking. |
| Response actions | `Copy` → Copy. `Pencil` → Edit or Rename. `RotateCcw` → Retry. `GitFork` → Branch conversation. `ThumbsUp` and `ThumbsDown` → Helpful and Not helpful. `Share2` → Share. `Link2` → Copy link or Source. `ArrowDown` → Jump to latest. |
| Files and media | `FileText` → Document. `FileCode2` → Code file. `FileSpreadsheet` → Spreadsheet. `Presentation` → Slides. `Image` → Image. `Headphones` → Audio file. `Download` → Download. `Upload` → Upload. `Columns2` → Side by side. `PanelTop` → Preview window. |
| Code tools | `Monitor` → Local computer. `Cloud` → Cloud. `GitBranch` → Branch. `GitFork` → Worktree when paired with a label. `GitPullRequest` → Pull request. `GitCommitHorizontal` → Commit. `FileDiff` → Changes. `MessageSquarePlus` → Add review comment. `Terminal` → Terminal. `ListChecks` → Plan. `Play` → Run setup or command. |
| Activity and approvals | `Clock3` → Waiting or Activity. `CircleCheck` → Completed. `CircleAlert` → Needs attention. `TriangleAlert` → Warning. `CircleX` → Failed. `ShieldCheck` → Permission or review. `LockKeyhole` → Restricted. `Unplug` → Disconnected. `CirclePause` → Paused. |
| Assistant and settings | Original orbit mark → Assistant entry. `Phone` → Call. `Bell` → Notifications. `Plug` → Connected apps. `Hand` → Take control. `Settings` → Settings. `Sun` and `Moon` → Light and Dark. `CircleHelp` → Help. `Archive` → Archive. `Trash2` → Delete. `LogOut` → Sign out. |

Draw the original Assistant mark as a 12 px circle with a smaller 4 px satellite at its upper right inside a 20 px glyph. Its fill follows current foreground. Use the customized avatar inside Assistant conversations. The waiting animation in [6. Response lifecycle](#6-response-lifecycle) has three evenly spaced circles and represents a request in progress. Badge dots have one circle and convey a static status.

### Menus, search dialogs, sheets, and alerts

- Anchor a menu 4 px from its trigger, with an 8 px viewport margin. Flip alignment at an edge. Use 6 px panel padding, 10 px corner radius, and `shadow-menu`. Default width is 220 px. Permit up to 320 px for actions with descriptions. Use 32 px items with optional trailing shortcut or check.
- For action menus, focus the first available item when opened from the keyboard. Arrow keys, Home, End, and typeahead move through items. Enter or Space selects. For editable selection, use a combobox with a listbox. For search across content, use a dialog with a search field and a grouped results list.
- Center compact dialogs at 440 px wide with a 16 px viewport inset. Use up to 640 px for multi-field dialogs and 24 px internal padding. Scroll the body internally when needed. Place actions after the body. Use a full-height sheet on small windows for a long settings form. For normal alerts, there are two actions at most.
- Modal focus starts at the title for informational dialogs, at the first invalid or editable field for forms, and at Cancel when the action is irreversible. A pending save keeps the form and displays progress locally. Closing an unsaved form with changes prompts for discard only if recovery is unavailable.
- A menu reached from another overlay inherits that overlay's layer group so it appears above its trigger. Toasts never cover an active confirmation's buttons.

### Cards

A desktop card uses a 12 px radius, 1 px border, 16 px padding, and 8 px internal gaps. Use a heading after the icon or preview and put metadata under the title. Group related cards with 12 px gaps. Lift interactive cards with the hovered background and border role. Use focus outline rather than a shadow change to indicate focus. Use the same card with 12 px padding in a narrow panel. Use an explicit link for the heading and separate buttons for sibling actions. A card with one action can be one native button.

| Card | Example | Required states |
|---|---|---|
| Prompt suggestion | “Compare three offsite venues” plus `Search` | Hover and focus. Selecting fills the composer and gives it focus. When suggestions are absent, omit that region. |
| Artifact | “Venue comparison” and “Spreadsheet · 3 sheets” with preview, Open, and Download | Creating, ready, preview unavailable, permission lost, export failed. |
| Attachment or file | “venue-quotes.pdf” and “2 pages” with preview or remove action | Picking, uploading, ready, unsupported, retry, local unavailable. |
| Source | “City venues guide” with “example.org” and an excerpt | Loading metadata, ready, inaccessible link, cited with no optional metadata. |
| Tool and progress | “Read 3 files” with time and a collapsible output | Queued, running, completed, failed, canceled, output omitted. |
| Approval | “Allow upload of venue brief?” with target, effect, Approve, and Deny | Requested, decision pending, approved, denied, expired, superseded. |
| Review finding | “Retry reuses the expired upload URL” with severity, file/line, and Open in diff | Current, outdated, resolved, no line available, or reviewer failed. |
| Task and schedule | “Compare offsite venues” with state and last update | Scheduled, queued, running, waiting for you, paused, completed, missed, failed. |
| Integration | “Calendar” with Connect or Manage and a permission summary | Available, connecting, connected, expired, administrator disabled, disconnected. |

### Settings and account

Use a two-column settings view above 900 px. Use a list-to-detail stack below 900 px. Give the settings navigation a 200 px width and content a 680 px maximum. Group General, Appearance, Notifications, Personalization, Connected apps, Privacy, Keyboard shortcuts, and Help. Include Code environment and terminal settings in the Code view if those capabilities exist. Assistant permissions and profile editing appear in Assistant with a route back to shared personalization.

General covers send-key preference and follow-up behavior. Appearance covers theme and text sizing. Keyboard shortcuts list native keys, conflicts, reset, and unavailable commands. Privacy covers the host's available history, retention, export, and deletion controls. Show actual save status or access reasons per setting. Preserve scroll, edits, and focus when an adjacent value updates. On workspace changes, refresh settings permissions and return to a valid section. [Desktop settings][s-settings] · [Desktop commands][s-commands]

## 5. Conversations

### Screen and sidebar routes

| Screen | Required visible elements | Empty, blocked, and recovery states |
|---|---|---|
| Signed-out home, when the host supports it | Logo, welcome heading, sign-in action, a composer or a short route to one | Hide account-only controls or show sign-in where needed. For a sign-in error, keep an admissible local draft until the user retries. |
| New conversation | Welcome heading, composer, zero to four useful suggestion cards or recent items | Start with a usable empty composer. Show service unavailable beside it when the app cannot send. |
| Existing conversation | Title, transcript, composer, share or More when allowed | Recover a missing route, a deleted conversation, and an access failure. Keep the route's draft local if access is temporarily unavailable. |
| Temporary conversation | Visible mode label, one sentence describing host behavior, exit action, composer | Use the host's retention semantics. For the temporary fixture, omit the conversation from recents and search until the user chooses Save. |
| Project | Name and optional icon, tabs for chats and files, project instructions action, new conversation, inherited context indicator | Separate a project with no files from unloaded or unavailable files. Explain inherited file access when the host supports it. |
| Search | Editable query, recency and type filters, grouped results, context snippet, workspace scope | With an empty query show recent items or search guidance. With a query and no matches show “No matches” and Clear filters. Network failure shows Retry. |
| Library | Search, filter by type or project, image or document cards, detail preview | An empty library can link to a supported creation flow. A failed query keeps the current filter and gives Retry. |

In a new conversation, vertically place the welcome group at 38% of the usable center height, capped between 72 and 220 px from the top of the center viewport. Use a maximum width of 744 px. Place the composer 20 px below the heading and cards 16 px below the composer. Use up to two 1fr columns and a 12 px gap. At mobile widths put the composer at the bottom and show suggestions as one column in the scroll area. On first Send, move the same composer state into the bottom row, mount the transcript with the user message, and keep focus in the editor. Omit modal autofocus on touch.

Project navigation keeps expanded project IDs per workspace. Pinned conversations live above Recents and appear once in the root sidebar. Show archived conversations via Search or archive settings when the host supports them. Provide Rename, Pin or Unpin, Move to project or Remove from project, Archive, and Delete from the conversation row where applicable. Rename selects the current title in a dialog. A project move preserves conversation identity, changes destination context according to the host, and updates the sidebar after success. Archive and delete are separate host actions. Close confirmation with focus on the next sibling row after removal. [Chat and project search][s-search] · [ChatGPT Projects][s-projects] · [Temporary chats][s-temporary] · [Data controls][s-data]

### Search interaction

Open the search dialog via the sidebar and the shell shortcut. Use a 640 px wide search dialog, 44 px search field, 36 px result rows, and a visible top-level Close button on touch. Search the current authorized workspace. Start text queries after 180 ms; abort or discard obsolete responses. Format each result with an icon, title, secondary preview, and type or date. Keep query text on a failed search. Arrow navigation follows result order and skips group headings. Enter opens the selected result. After opening, select the owning sidebar section and place focus at the destination heading or requested item. An empty query can display up to five recent accessible entries. Search and command results can share a dialog with separate filter labels and scopes.

### Composer

Use a 744 px maximum width aligned with the transcript. Place a surface-colored shell with an 18 px radius and 1 px control border above a 16 px bottom gutter on desktop. Use 8 px bottom padding plus the safe-area inset on mobile. Apply 12 px top and horizontal padding inside. The focused state uses `focus` in the border and an accessible inner focus ring. Start the input at one line of 24 px, grow to 168 px of input space, and scroll the editable text after that. At short heights or with an open soft keyboard, cap it at 35% of the visible center height. Give it a persistent programmatic name, “Message” or “Task instructions.”

```text
Initial question
┌────────────────────────────────────────────────────────────────────────┐
│ What would you like to work on?                                         │
│ [+ Attach] [Standard ▾]                             [Dictate] [Send ↑]  │
└────────────────────────────────────────────────────────────────────────┘

Draft with file and a different response mode
┌────────────────────────────────────────────────────────────────────────┐
│ [File  venue-quotes.pdf  Ready  ×]                                      │
│ Compare the three venues by capacity, travel time, and total cost.     │
│ [+ Attach] [Thinking ▾]                             [Dictate] [Send ↑]  │
└────────────────────────────────────────────────────────────────────────┘

Response in progress
┌────────────────────────────────────────────────────────────────────────┐
│ Add instructions…                                                      │
│ [+ Attach] [Thinking ▾]               [Send follow-up ↵] [Stop ■]      │
└────────────────────────────────────────────────────────────────────────┘
```

- The toolbar starts with Attach, then mode and any active tool chips. Put Send, Stop, and voice controls on the trailing end. Keep the primary end action 36 px square, 44 px on coarse input. On mobile keep Attach and Send or Stop visible. Place additional modes in More or on another row. Each row retains its accessible names at every width.
- Attach opens a file picker and, when supported, source or image pickers. Support paste and drop for permitted file types. When a file drag is over the composer, replace the border with a 2 px focus-color dashed outline and show “Drop files to attach.” Escape or drag exit restores the original border.
- Use the mode menu for supported behaviors such as Standard, Thinking, Search, or Research. If the host distinguishes model and effort, show a separate labeled choice inside the menu, with the current setting marked. Show effects and availability next to gated choices. Persist a preference where the host supports it and freeze the chosen value on each submitted turn. Avoid hard-coded model names.
- Bind Enter to Send for a focused composer by default. Shift+Enter inserts a newline. A multiline send preference changes the shortcut to Cmd+Enter or Ctrl+Enter and updates hints. Let a suggestion list consume Enter first when it is open. Ignore composer send shortcuts while IME composition is active and on the composition-commit key event. Let system paste, Undo, selection, and accessibility editing work normally.
- Enable Send for a nonblank message or one ready attachment, subject to host capabilities. Preserve whitespace inside legitimate code and input. Disable Send while a required upload is unresolved. Put the reason below the toolbar or on the affected chip.
- Save drafts per conversation and per new route in the authorized host storage. Keep temporary drafts in the same privacy boundary as that mode. After acceptance, add the user message once and clear the submitted draft. A timeout with unknown submission status checks the same request ID before enabling retry. On definite rejection restore the draft and file references.
- A running turn can accept a follow-up when the backend exposes Queue or Steer. The submitted message row visibly says “Queued” or “Sent as an update.” If steering is unavailable, queue only when confirmed by the host. With neither capability, keep the draft editable and show “Send when this response ends.” A draft entered during a run is never automatically sent when the run ends.

### Transcript and message actions

Treat a turn as one user entry and its assistant response, tool events, and actions. User text aligns to the trailing side in `user-message`, with an 8 px near corner and 14 px elsewhere. Set the bubble to at most 78% of the reading column and 92% below 768 px. Use 12 px vertical and 14 px horizontal padding. Put attached files above the user text within the same message group. Keep long words wrapping and preserve intentional newlines.

Render assistant output as an article on the canvas. Use a compact 22 px square assistant mark beside a 14 px author heading. Put the answer below it, aligned with the reading column. Leave 16 px from the user bubble to response progress, 12 px between progress and content, and 28 px between turns. Use a minimum 32 px action row after the answer. A quiet 1 px separator between turns can appear once the transcript contains multiple completed turns. Use the separator only between turn groups.

| Row | Actions and behavior |
|---|---|
| User, submitted | Copy, Edit, More if supported. Edit opens an inline copy of the current text with Cancel and Resend. Retain the original branch until the edit succeeds. Show an accessible version selector only when an alternative exists. |
| Assistant, streaming | Stop stays in the composer. Mark the answer as in progress. Copy and feedback are available on the settled output. |
| Assistant, completed | Copy, Helpful and Not helpful, and More. More can contain read aloud, retry, branch, report, and per-message share where supported. Copy returns selected plain text where applicable and shows transient “Copied” after clipboard success. |
| Assistant, stopped or failed | Preserve useful text. Show “Stopped,” “Connection lost,” or the error type beside the partial answer. Offer a valid retry or continue operation. Keep copy available when text exists. |
| Shared conversation | Show scope, contents preview, and current sharing state. For link sharing, label who can open it. Clipboard failure gives a selectable link. Share dialog stays open on failure. Show current, revoked, expired, or permission-denied link state. [Shared links][s-share] |

Expose row actions on keyboard focus, and make them visible by default on touch. Keep their container height and enable selection without accidental menu activation. If feedback allows details, open a brief form with Submit and Cancel, guard repeat submission, and show success locally. Branching creates a new conversation at the chosen turn when the host supports it. Preserve the current conversation and put focus in the branched conversation's composer. Verify the URL, history entry, and project context after the branch. [ChatGPT release notes][s-release]

## 6. Response lifecycle

### State and layout

A turn has one response attempt in the foreground. The provider can report one or more work items while the attempt runs. A tool card can finish while the main response continues. Treat connectivity as a separate state so an interruption preserves the last visible attempt state and any received text.

| Attempt state | Transcript | Composer and controls |
|---|---|---|
| Submitting | Show the outgoing user entry as pending in its final location. Reserve a response slot | Hold the request ID and show pending Send. On acceptance, show Stop when cancellation exists |
| Queued | “Waiting to start” with waiting dots after the display delay | Show Stop if the backend can cancel queued work. Keep the user's next draft |
| Thinking | “Thinking” plus dots. Optional elapsed time and an expandable status row when the backend exposes a summary | Stop. Offer supported follow-ups and preserve their order |
| Using tools | Show named activity and source or tool cards below the response header. Display the current state for each tool | Keep Stop and show a blocking approval inline if required |
| Streaming | Append displayable text to the existing assistant article. Remove the empty wait indicator on the first visible output | Keep Stop. Preserve focus and the draft |
| Completed | Remove transient progress. Retain useful activity, provided summary, final text, citations, and artifacts | Restore the ordinary toolbar. Reveal settled actions |
| Stopping | Keep rendered output and show “Stopping…” | Hold the active stop target and deduplicate requests |
| Stopped | Show “Stopped” under any partial output. Give Continue when the backend supports it, otherwise Retry | Restore the ordinary toolbar |
| Failed | Use an inline error with a specific message. Preserve partial text and completed tool results | Give Retry or Restore draft where valid for the failure |
| Reconnecting | Keep the last state and text. Show a local “Reconnecting…” line when connection loss persists past 500 ms | Show the actual Stop availability. Offer Reconnect once automatic attempts are exhausted |
| Refused or restricted | Show the provider's allowed user-facing response, with an appropriate explanation and supported actions | Permit the user to continue the conversation and revise the request |

Use the detailed compact and expanded states in [16. Thinking summaries and expanded activity](#16-thinking-summaries-and-expanded-activity). Reserve 24 px for the first progress row when submission begins. Display the animated waiting dots after 180 ms and only while there is no visible answer text. For an immediate answer, replace the reserved region without a flash. When a summary persists, keep its row above the answer. Display “Thought for 6 s” only if meaningful reasoning timing is available. If a provider emits a public summary, expand it as readable text and keep the toggle accessible. Display only user-visible summaries, activity, and outcomes. When a summary is unavailable, the progress label is sufficient. [ChatGPT release notes][s-release]

### Animated thinking dots

Use the following original pattern for a queued or thinking response. Reserve a 28 × 18 px indicator and render three 6 px circles with a 4 px gap and 3 px centered rise. Use the text-muted color. The dots are decorative. The neighboring status label exposes the current state.

```html
<div class="response-progress" role="status" aria-live="polite">
	<span>Thinking</span>
	<span class="waiting-dots" aria-hidden="true"><i></i><i></i><i></i></span>
</div>
```

```css
.response-progress {
	display: flex;
	align-items: center;
	gap: 8px;
	min-block-size: 24px;
	color: var(--text-muted);
	font: 500 14px / 20px var(--font-ui);
}

.waiting-dots {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 4px;
	inline-size: 28px;
	block-size: 18px;
}

.waiting-dots i {
	inline-size: 6px;
	block-size: 6px;
	border-radius: 50%;
	background: currentColor;
	animation: dot-wait 900ms ease-in-out infinite;
}

.waiting-dots i:nth-child(2) { animation-delay: 120ms; }
.waiting-dots i:nth-child(3) { animation-delay: 240ms; }

@keyframes dot-wait {
	0%, 64%, 100% { transform: translateY(0); opacity: .5; }
	32% { transform: translateY(-3px); opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
	.waiting-dots i { animation: none; opacity: .85; }
}
```

Use the same visual component with different labels where it fits an inline pending response. For a completed stream, no animation or cursor remains. During streaming, an optional static 2 × 14 px accent caret follows the last text line, with `aria-hidden` and no blinking. A long-running task with progress elsewhere uses its own labeled status. Assistant avatar animation, unread dots, and voice activity each keep their own rules.

### Streaming, scroll, and recovery

- Append new text to the existing attempt. Coalesce updates to the next animation frame for smooth text without expensive rendering on every token. Keep the stable prefix of parsed Markdown and display the unfinished tail safely. Reparse the complete message after completion. Render unfinished code fences as preformatted text, preserve the raw text for Copy, and enable highlight and completed block actions when the fence closes.
- Keep following a running response when the user is within 80 px of the bottom and has not just scrolled away. Once they scroll up, preserve the visible anchor and show “Jump to latest” above the composer. Selecting it resumes follow mode. For a new message sent from the bottom, keep the user's submitted message visible as the response begins. Opening or resizing a pane keeps the same visible transcript anchor.
- Preserve partial text when Stop arrives. Match Stop to the attempt and wait for the authoritative outcome. If completion wins the race, display the completed response and clear “Stopping…”. Retry makes a new attempt under the current user turn. Keep the previous attempt selectable when variants are supported. Avoid redoing a completed write or upload as a side effect of a response retry.
- After a dropped connection, preserve last confirmed event position. If the host supports resumable delivery, retry with that position. Prefer adapter-provided timing. For fixtures, use 1, 2, and 4 second backoff, then offer Reconnect. A slow open connection can show “Still waiting” at 30 s without changing the attempt to failed. If the host cannot resume, show the last text, its incomplete status, and the appropriate retry action.
- Do not move focus to the latest response on each update. Announce “Response started,” a material status such as “Approval required,” and one terminal result through a persistent polite live region. Keep the article readable on demand from the transcript. Its streamed tokens stay out of the live region.
- Use real provider states in production. When an approval expires, keep the original card in the transcript with “Expired” and enable a supported recovery path. Keep expired actions inert. Distinct error examples include “Attachment was removed,” “You no longer have access to this project,” “Limit reached. Try again after 14:30,” and “Connection lost. Reconnect to resume.” Show dates or recovery estimates only when the host supplies them.

### Example run

```text
0.00 s  You send “Compare three offsite venues.”
0.18 s  Assistant row shows Waiting to start with animated dots.
0.52 s  Thinking row replaces Waiting to start.
1.10 s  Tool card appears as “Reading venue quotes.”
2.40 s  The tool finishes. Source links are available.
4.80 s  First text arrives. Waiting dots disappear.
5.20 s  One comparison table appears as its Markdown becomes valid.
7.00 s  Run completes. Copy, Helpful, and More appear.
        The choice of follow-up mode and unsent draft stay intact.
```


## 7. Output and media

### Reading content

Render Markdown as semantic elements. Use 12 px between paragraphs, 8 px after headings, and 20 px before subsequent headings. Indent lists 24 px in the inline direction and use 6 px between long list entries. Render task-list checkboxes read-only unless the host supports editing an artifact. Use a 2 px accent-tinted rule on a blockquote, 12 px internal left padding in LTR, and normal-size text. Put a decorative horizontal rule 20 px from the adjacent blocks. Keep links underlined in body text. Link text describes its destination, and bare imported URLs wrap. Sanitize HTML whenever it comes from a message, file, or tool. Apply safe navigation and URI rules before rendering clickable destinations.

| Block | Design | Behavior |
|---|---|---|
| Inline code | 13 / 20 px mono, code background, small radius, 2 × 4 px padding | Wrap where needed inside prose. Preserve literal punctuation. |
| Code block | 12 px radius, 1 px border, 36 px header, 12 px code padding. Language left, Copy right | Use stable highlighting after parse. Horizontal scroll belongs to code. Provide wrap as a toggle when useful. Copy raw code exactly. Preserve leading spaces and newline structure. |
| Table | 1 px perimeter border, 8 px corner radius, 10 × 12 px cells, 14 / 22 px type | Use semantic headers. Align numbers to the end. If wide, scroll only its container and expose a focusable region. Offer Copy table or CSV only when the format is supported. |
| Math | Inline math stays in line. Display math uses a block with 12 px vertical margin | Use accessible math markup and allow overflow within the block. On parse failure show the readable source and keep Copy working. |
| Chart | Title and labeled axes, white or dark surface, 12 px panel border radius | Provide a text summary and underlying table or values when supplied. Keep interaction keyboard-accessible. Explain missing data. |
| Diagram | Renderable diagram block in a card, with title and Open or Zoom | Sandbox rendering. On unsupported input show the source. Convey steps in an accessible caption or text version. |
| Citation marker | Compact 20 px pill with a number or short source label, padded by 5 px | Opens the source detail with a keyboard or pointer. Inline hover can show a preview but never requires it. Preserve the citation's mapping to the cited passage. |
| Source list | 16 px “Sources” heading, one card per permitted source, stable order of first citation | Show site, title, excerpt, and Open link when available. Consolidate repeated citations to the same source and preserve individual references to locations. |
| Artifact | Shared card with thumbnail, filename, type, and explicit actions | Inline preview or docked pane. Open and Download are distinct actions. Readiness, access, and export each have their own state. |
| Citation with incomplete source details | Keep the text and a compact “Source details unavailable” state | Show known metadata and a valid destination if present. Keep the control inert if it has no target. |

Example content blocks as they appear in one conversation.

```text
Assistant
The Harbour Room fits 40 people and is the lowest-cost option. [1]

Venue             Capacity        Estimated total
Harbour Room            40                 A$1,840
Station Loft            50                 A$2,120

[1] Venue information
    example.org • Capacity and weekday rates      [Open]

[Spreadsheet icon] Venue comparison.xlsx
                   Spreadsheet · 3 sheets         [Open] [Download]

[Copy] [Helpful] [Not helpful] [More]
```

### Attachments, previews, and editing

- An in-composer attachment is 36 px tall with a 24 px file graphic or thumbnail, a one-line filename, a size or progress label, and a separate Remove button. Images use a 48 px thumbnail variant with the same keyboard actions. Allow up to two rows before the attachments list scrolls. Keep file names selectable in the detail view.
- Show real upload progression, including unknown progress, completion, expired link, unsupported type, size limit, and server failure. Give Retry on the same attachment and Remove as separate controls. Each chip owns its state so one rejected file leaves the others intact. Surface actual provider file limits in the picker and error message. Do not keep an upload after its request was removed unless the host already accepted it.
- The preview header shows filename, type, Open in external viewer when available, Download, and Close. Show zoom and page navigation for PDFs, native-sized data cells and sheet tabs for spreadsheets, and a slide navigator for presentations. For images, offer full-size view, zoom, and alt text. If only a download is available, replace the preview with that action and a clear explanation. Give errors an inline Retry without losing the selected artifact.
- For Canvas-style editing, open a document or code artifact beside the conversation. Include title, edit mode, version state, export, and a focus boundary. Keep the edit draft across drawer resizes. Preserve the referenced selection as a range or section ID when offering “Ask about selection.” Show a preview and an Apply action for proposed edits where supported. If the document changed since a proposal, ask to refresh or compare with the current version before applying.
- The Library uses a responsive grid of previews with a fixed 4:3 preview slot and up to three columns in its center view. At 390 px use one column. Image generation uses a steady placeholder and a labeled “Creating image” state. A failed generation shows the prompt context and a supported retry. Use the user's existing image assets or outputs rather than generic stock thumbnails.
- In the built-in web or file preview, use the host's isolated viewer. On access loss, remove protected content from the panel and present a recovery action. Reading preview content must never turn links or HTML into shell commands.

[ChatGPT capabilities][s-capabilities] · [Files and audio][s-files] · [Images][s-images] · [Library][s-library] · [Original Canvas announcement][s-canvas] · [Desktop artifact and browser updates][s-changelog]

### Voice and dictation

Use separate actions for dictation, conversation voice, and read aloud. Dictation records speech and returns an editable draft. Start recording only after the user's action and required OS permission. Show a 44 px recording row with a labeled waveform, elapsed time, Cancel, and Stop recording. On transcription completion allow edit before sending. Keep the existing draft if transcribing fails or is canceled. Offer a Settings route when the OS denies microphone permission.

Voice conversation opens a compact panel with the current connection state, mute control, caption toggle, and End call. Give connecting, listening, speaking, muted, permission denied, and reconnecting distinct labels. When available, append the supported transcript to the conversation according to host behavior. Use amplitude only for actual audio input or output. In reduced motion keep a static waveform icon with readable labels. Read aloud uses play, pause, stop, and playback error controls on the owning message. A new playback stops the previous one. Respect a user's mute setting and the host's audio policy. [Voice mode][s-voice] · [ChatGPT Work voice and desktop][s-work]

## 8. Work

Work uses the same transcript, with an outcome-focused composer and a wider range of progress and deliverable cards. Show the job location or environment when the host offers a choice. In the desktop app variant, keep Work accessible from the mode control. On web use the Work destination when available. Maintain a direct link between a project and Work created using its context. Leave personal settings, profile, and per-project controls in their owning views. [ChatGPT Work and Codex][s-work]

### Start, inspect, and review work

| Screen or state | Layout and example |
|---|---|
| New work | Heading “What should we get done?” Use the composer for an outcome, relevant files, and any constraints. Show eligible connected tools next to Attach. |
| Plan available | Title “Plan” with “2 of 4 complete,” stacked checklist rows, and a disclosure. Render “Waiting for approval” when the host needs confirmation. Group completed work above the current step only if the provider reports sequence. |
| Progress | Render new milestones in order with timestamps. Each row can open its source, preview, or task details. Display task location separately from status. Use “Reading two quotes” or “Preparing a spreadsheet” when received from the provider. |
| Clarification or approval | Place the question or approval card next to the work that requires it. Show consequence, target, and action names. Offer “Reply,” “Approve,” “Deny,” “Reconnect,” or another valid recovery action. |
| Work complete | Show a short outcome summary followed by ready artifacts, sources, and any reported outstanding decisions. Put downloaded and opened states on the artifact where useful. |
| Backgrounded or reopened | Keep the route and activity accessible. A background job status stays available after closing a panel. On return, restore the last viewed event and announce new activity once. |
| Limit, blocked, or failed | Retain completed milestones and available files. Distinguish a stopped task, failed action, disconnected computer, and missing permission. Show the condition and a local action when it has one. |

An approval card begins with the operation in plain language. Show the app or resource, the intended result, and the information affected. Use neutral Cancel or Deny and name the approving action when possible, such as “Allow upload.” Approval authorizes the operation shown on the card. A revised or expired operation uses a new approval request from the host. Keep the old card visible with the final status. Where browser or computer use is unavailable, show the blocking state with a setup or alternate path from the host.

### Deep research

Start with source scope and any requested file selection. If the provider supplies a plan first, show the plan above the transcript in a collapsible card with Edit and Start or Continue where supported. Show the source scopes actually chosen. During research, use an explicit progress panel with milestones, elapsed time if provided, and the supported stop or steer action. A completed report has a title, ordered sections, cited passages, source list, and a Download action when export exists. Keep the final report readable in the conversation, with a larger preview route for long output.

```text
Research plan                                    [Edit] [Start]
• Review the supplied venue quotes
• Check travel from the city centre
• Summarize trade-offs and uncertainties

Sources    [2 uploaded quotes] [Public websites]
```

Use an approved research plan only if the host can run it. When a source is disconnected or denied, show which source is affected and whether the remaining run can continue. [Deep research][s-research]

### Scheduled tasks

Use Schedules as a list of upcoming and recent runs with filters for Active, Paused, and Needs attention. Each row has a title, next or last run, time zone, destination, and status. Open a details pane with instructions, recurrence or trigger, run history, environment, and available Edit, Pause, Resume, Run now, and Delete actions. Separate the schedule's state from the state of its latest run.

Show the next occurrence in the specified time zone and use the host's returned timestamp for daylight saving behavior. Preserve the last successful result when a new run fails. Show missed runs distinctly and explain an offline local environment if known. For an event trigger with read-only desktop access, show where it can be edited. For delete, say whether it cancels future runs and whether active work needs a separate Stop. [Scheduled tasks][s-schedules] · [Work and event triggers][s-work]

### Plugins, skills, and shared projects

For a supported tools directory, use a filterable list or card grid with a detail view. Show the tool name, publisher, description, permissions, and installation and connection state. Keep Install, Connect, Manage, and Remove actions separate. An administrator-disabled tool shows its access reason. A connected tool appears in the composer picker only where it can be used. For supported commands, use a short searchable list with action descriptions, keyboard selection, and Escape to dismiss. Apply the chosen action on submission or its stated trigger. [Plugins][s-plugins] · [Desktop slash commands][s-slash]

A shared project view shows members and the viewer's effective role when applicable. For invitations and shared content, show the scope and recipients before submission. For a copied resource, show the owner and location returned by the host. An unsupported shared project displays a read-only or unavailable state matching the capability. For legacy custom assistants, use a separate destination only while the host exposes it. A retired or migrated item links to its replacement when one exists. [ChatGPT Projects][s-projects] · [Custom GPT availability][s-gpts]

## 9. Code

### Projects and environment selection

The Code view owns its project list and task history. The Conversation view uses its separate projects and chats. A provider link between the two opens the appropriate view and keeps the destination project context. The Code sidebar header contains New task, Search and commands, and Add project. A project row shows name, source type, and 0–2 status marks. Its menu can change the label, open its folder, show relevant settings, and remove it from the navigation where supported. A task row can rename, pin, open separately, archive, or remove access based on the host. Removing the project from navigation and deleting an actual directory are distinct operations.

The New task screen includes one prompt field and an environment strip beneath it. Use a project chooser, running location, branch or base selector, and an optional worktree option. If no project is selected, show what a project enables and an actual selection action. Keep the prompt while switching options, including a temporarily unavailable cloud environment. When a submitted environment cannot start, retain the proposed configuration, draft, and error so the user can retry.

| Environment | User-facing detail | Edge cases |
|---|---|---|
| Local project | “This computer” plus folder and branch where Git exists | Missing folder, permission denied, moved folder, unavailable runtime, non-Git folder, dirty checkout. Provide a valid browse, reconnect, or retry action. |
| Local worktree | “Worktree” with repository, source branch, and new worktree status | Disabled for non-Git projects, or creation fails due to branch or path collision. Keep the prompt. Use the host's actual setup state and associated path. |
| Cloud | “Cloud” with selected repository and environment | No repository linked, missing auth or environment, access denied, unavailable runner. Explain what is required. |
| Active run | Environment strip becomes a link to the actual checkout or cloud details | Lock conflicting changes while running. If support exists for moving or handing off a task, the operation confirms destination and creates the corresponding state in the host. |

Display the selected branch or commit before sending whenever the host supplies one. Use a searchable branch selector with current, recent, and remote branches when supported. On a dirty checkout give a Git status summary and preserve the user's choice of local or worktree. For temporary and offline states, retain the last known label and show its age if stale. On failed setup, show the actionable error output and Re-run setup only when supported. [Codex environments][s-environments] · [Local environments][s-local] · [Worktrees][s-worktrees]

### Task header and composer

Show project breadcrumb and task title above the transcript. Give the branch or worktree name a 12 px mono option with copy and tooltip when clipped. Use trailing actions for Review, Terminal, and More. The review button can show counts backed by the current diff. Show test status where it applies to the selected run. The lower composer follows Conversation sizing. Use “Describe the coding task” in a new task and “Give feedback or add instructions” in a running task. Attach files and mention known project paths where the host supports it. Show a scannable result list for mentions with file and directory, and insert an unambiguous reference.

Put approval mode, model, and effort in the composer or tools menu when supported. Describe each permission profile using the host policy. Show the effective profile on approval and logs where relevant. Expose whether a follow-up steers the current task or queues the next one before Send. An empty editor can restore a prior draft with Up when enabled, with multiline caret movement retained when there is text. Never redirect terminal keystrokes to it. [Desktop commands][s-commands] · [Developer settings][s-developer]

### Progress and results

Use a chronological tool and plan timeline between user prompts and assistant summaries. Each summary row has an icon, descriptive action, status, timestamp or duration if supplied, and disclosure when there is detail. Put scrubbed command text, working directory, exit code, and a limited portion of logs inside command cards. Keep compact cards folded when they complete unless the user already expanded them. Display error output and Open log for failed commands. Avoid collapsing active keyboard focus when status changes.

```text
Code   atlas-web / Fix attachment retry                [Review 3] [Terminal]
Worktree · fix/upload-retry

You  Ensure canceled uploads can be retried without duplicating the attachment.
Plan                                                  3 of 3 complete ▾
  Done  Inspect attachment state
  Done  Apply retry changes
  Done  Run focused upload tests
Ran tests                                                     Passed ▸
Edited 3 files                                            +42  −11 ▸

Result
Retry starts a fresh request for the same attachment. A canceled attempt
stays visible and can be retried.
Validation   Upload tests, 7 passed                    [Open results]
Changes      3 files                                   [Review changes]
```

Track “Running,” “Waiting for approval,” “Waiting for input,” “Tests failed,” “Stopped,” and “Completed” on the task row and in the transcript. A run can complete while tests fail. Show those facts independently. A successful command means the command returned a reported success result. A successful run without test execution shows “Tests not run” when the host provides that information. Connect output artifacts to the corresponding event and the same file preview patterns as Work.

### Files, browser, and the review pane

Provide a panel with tabs for Changes, Files, and Preview when each is available. Add Pull request when the host exposes an actual PR. When a tab has a dirty file draft, keep its state on tab switches. Show path, open mode, and environment in each tab's accessible label if they disambiguate. Restore last selected file for the same project and task, within current permissions.

- **Files.** Use a tree with 28 px rows, 16 px nesting, expand arrows, file-type icons, and tabs for opened documents. Group repository roots and show the workspace-relative path. Keyboard navigation and a typed search reach any loaded permitted file. When disk or remote state changes, refresh a preview and preserve the user's scroll and selection where possible. Use a binary preview or a download instead of a text editor for unsupported types.
- **Browser.** When an in-app preview is supported, give it an address control, Back, Forward, Reload, Open externally, and a clear connection status. A local server that's stopped shows a retry or supported Run action. Keep annotations anchored to the underlying URL or preview revision and show “Outdated” if the target changes. Separate a read-only preview from user input mode. Show host-supported devices or viewport controls only when they work.
- **Changes.** The header contains comparison scope, file counts, selected repo, and controls for unified or side-by-side. Use actual available scopes such as Unstaged, Staged, Compared with base, or Last turn. Keep “all working changes” distinct from “changes from this turn.” Default to unified if the diff region is less than 768 px wide. On enough width honor the persisted side-by-side preference. A full-width review view is appropriate for long files and side-by-side comparison.
- **File summary.** Display repository group, filename pair for renames, status letter or word, and additions/deletions. Represent added, modified, deleted, renamed, binary, and conflicted files. Search the current comparison by path. Preserve selected file across refresh where it still exists. If a large diff is truncated, show the limit and Open file or Load more if the host can do it.
- **Diff body.** Use 13 / 20 px mono, line-number columns of at least 4 characters plus 8 px padding, addition and removal marks, and semantic change backgrounds. Text contrast works in both themes. Allow selecting code without selecting action buttons. Collapse long unchanged ranges into a labeled expansion row. Show change type through signs and text as well as color.
- **Inline comments.** Open a comment editor at the selected hunk or range, preserve the original range ID, and show Submit and Cancel. Keyboard users can access Add comment per hunk without hover. Post to the host only after an explicit action. On unresolvable file revisions, keep the draft and show the updated range or an outdated marker. For fetched comments show author, timestamp, thread state, and available replies or Resolve.
- **Review findings.** Render severity in words, title, short evidence, location, and Open in diff. Use text order by severity when the provider supplies it. Keep each review associated with the comparison revision. A finished review with zero findings uses an empty-state message. A reviewer failure keeps the underlying diff visible and exposes a retry. [Code review][s-review] · [Desktop troubleshooting][s-troubleshooting] · [Desktop file and browser updates][s-changelog]

```text
Changes     [Last turn ▾]    3 files +42 −11              [Full width]
▾ atlas-web
  M  src/uploads/retry.ts                                   +18 −7
  A  src/uploads/retry.test.ts                               +21  0
  M  src/uploads/queue.ts                                     +3 −4

src/uploads/retry.ts                      Unified     [Previous] [Next]
            @@ retryUpload
  42  42      Cancel the prior attempt
  43   ·  −   Reuse the expired upload URL
   ·  43  +   Request a new upload URL
            [Add comment at line 43]
```

### Git actions and pull requests

Stage, unstage, and revert actions use the selected file or hunk identity and revision. Keep UI pending until the host confirms the change. Stage and unstage use local feedback. Revert requires confirmation that shows the file or hunk scope and the relevant effect. A stale revision refreshes the diff before another action and preserves unapplied comments and drafts. Treat a user-authored change with the same care as other workspace changes.

The commit dialog shows the repository, branch, staged scope, message, and enabled Commit after valid submission. Separate Commit, Push, and Create pull request. Push presents target remote and branch. A pull request form shows title, description, base, head, draft choice if supported, and the publish action. Keep the form if an external service fails. Use a provider-returned link on success. Loading and stale data in a PR overview are distinct from no PR being present. Where available, show status checks, reviewers, and review threads with links to the actual source. [Local environment Git tools][s-local] · [Desktop PR updates][s-changelog]

### Integrated terminal

The terminal is a real host terminal session for the selected project or worktree. Use a tab strip with New terminal, selected terminal title, and a trailing Close. Put environment and working directory in a header or tab tooltip. Use 13 / 20 px IBM Plex Mono, `code` background, shell color mappings with readable contrast, ANSI handling, and a visible cursor while focused. Text remains selectable in the terminal. Keep scrollback readable after a process exits. The file link menu opens the project-scoped target where permitted.

- Search or copy terminal output without intercepting shell keys. Respect platform Copy and Paste. When terminal text is selected, use the host's Copy binding. Otherwise send Ctrl+C to the terminal on platforms where it interrupts the process. Show the appropriate shortcut in its owning context.
- Collapsing the panel keeps an active process tied to its session. Closing a terminal tab with a running process uses the host's close confirmation. End the selected session only. Recreating a terminal starts a new session with visible status.
- Show “No terminal,” “Starting terminal,” “Connected,” “Exited” with an exit code if available, and “Disconnected.” Restore scrollback after reconnect where possible. The fixture uses canned output and visibly says “Demo terminal.” It has no command execution.
- For project-defined Run or Test actions, show the requested action name and actual session output. A failed process has an exit state and Open log. Running a task action uses its host-specific location and environment. [Integrated terminal][s-terminal] · [Local environment actions][s-local]


### Supported remote hosts

Show hosts in Connections with device identity, workspace, online state, and available projects. Pairing displays the host-provided code with expiry, waiting, success, and retry. Provide an accessible pairing route or instructions alongside the QR image. Selecting an SSH project shows the remote path and connection state in the Code header. A remote handoff dialog shows destination host, project, branch, and the effect on current work. After acknowledgment, update the destination label and refresh terminal, file, and review scopes. A failed handoff preserves the original task and its confirmed state. [Remote connections][s-remote]

## 10. Assistant

The Assistant is a persistent identity and conversation. It can receive tasks that continue in the background when the host supports this. A message, a task, a delegated run, and a schedule each have their own status and actions. In the reference product, Dot setup and messaging are available on supported desktop clients and browsers, and local computer access is managed separately. Only present those controls when the host can provide them. [Meet Dots][s-dots] · [Get started with your dot][s-dot-start]

### Entry and onboarding

| Step | What appears | Interaction and edge cases |
|---|---|---|
| Entry | Assistant item in the sidebar with orbit mark. Landing title “Set up your assistant” and a short explanation of ongoing work | For an unsupported workspace, region, or client, show the reason and any valid route the host provides. For existing setup, open the existing conversation. |
| Identity | Name input with a visible label, preview avatar, and available nickname or handle preview | Use provider validation. Display pending, reserved, or invalid with a clear field description. On a failed save, keep the draft. The example identity is Fern. |
| Avatar | Preview at 120 px. Shape options, color swatches with text names, optional orbit mark, and accessory when supported | Start with a rounded hexagon. Offer circle and rounded square, with Slate, Fern, and Amber swatches. Render each at 28, 40, and 64 px in preview. Support a reduced-motion still. |
| Context and connections | Short explanation, suggested first responsibility, optional calendar and storage connection cards | Make setup possible with Skip when the host allows it. Show the requested permission and selected account before connecting. A connection failure keeps identity and allows Retry or Skip. |
| Ready | Show editable first task suggestions and Open conversation | Create the assistant once. Reload restores authoritative setup state and preserves unsent prompts within the applicable boundary. |

Use the avatar beside Fern's name in the header and at the start of a sequence of assistant messages. Use a 40 px header avatar and 28 px message avatar. In fixture CSS use a rounded hexagon with 12% corner rounding, a matte `selected` fill, a centered darker 12 px circle, and a 4 px upper-right satellite. The light theme uses `accent` for the center and satellite and the dark theme uses `accent` on `selected`. The swatch choices use `info-fill` with `info`, `selected` with `accent`, or `warning-fill` with `warning`. Add a small outer activity ring only when a task associated with the assistant is active. Keep the avatar still and use a static ring for reduced motion. Use the name, rather than avatar color, as the accessible identifier.

### Conversation, profile, and Activity

Use [17. Assistant profile and agent cards](#17-assistant-profile-and-agent-cards) for exact card geometry, icon roles, and examples. On desktop the center view shows the assistant header, a conversation, and the composer. The header has a profile button with avatar, name, and optional handle. A separate Activity button displays a count only for known outstanding items. The profile opens a detail pane with edit identity, available contact channels, connected apps and computers, preference summary, permissions, and a path to Activity. If the host has call access, add Call near Activity and use the voice states in [7. Output and media](#7-output-and-media). Keep messages and files on their originating channel by default, with clear source and delivery labels when the host supports multiple channels.

```text
┌────────────────────────── Assistant ──────────────────────────────────────────┐
│ [Avatar] Fern   @fern                 [Activity · 1 needs you] [Call] [More] │
├───────────────────────────────────────────────┬────────────────────────────────┤
│ Today · 9:41 AM                               │ Activity               [Close] │
│ You: Compare three venues for the offsite.    │ Needs you   Active   History  │
│                                               │                                │
│ Fern: I’ll compare cost and access.           │ Compare offsite venues         │
│                                               │ Waiting for you     9:46 AM   │
│ [Task] Compare offsite venues   [View task]    │  ✓ Read three venue quotes    │
│                                               │  ✓ Compared travel options    │
│ [Decision] Which date should I use?           │  ◉ Confirm date               │
│ [Friday 18 Dec] [Choose another date]         │  [Go to request]              │
│                                               │                                │
│ [Attach] Message Fern                    [↑]  │                                │
└───────────────────────────────────────────────┴────────────────────────────────┘
```

Activity fits the standard 392 px detail pane and opens as a full view below 768 px. Use a title, filter tabs for Needs you, Active, and History, and a refresh status when necessary. Task rows have a 24 px status mark, task title, secondary time or destination, and one clear next action. A task detail shows a vertical timeline with event labels, source/runner, time, related files, any delegated tasks, and next action. Use 40 px minimum heights for normal list rows and 8 px gaps for larger cards. Show newest task updates first in Activity and chronological events inside each task. Preserve the selected filter and item on reopen. Navigating to an input creates a link or focuses the owning card. Mark an update read after opening its task or by an explicit action, with a capability-aware unread count.

| Task state | Presentation and primary action |
|---|---|
| Scheduled | Title, next run, time zone, destination. Open schedule. |
| Queued | Show request origin, start status, and Cancel when supported. |
| Running | Show the latest meaningful milestone and where work runs. Open task and show Stop where supported. |
| Waiting for input | Show the question and response control. Validate in context. Require a fresh answer if the request changed. |
| Waiting for approval | Show the intended action, scope, target, and effect. Approve or deny from the authoritative card. |
| Waiting for connection or sign-in | Explain the affected account, site, or computer. Open the legitimate reconnect or private sign-in flow. |
| Paused | Show who paused it when known and whether Resume is available. |
| Completed | Show the result, files, and source evidence where available. Link to delegated result with explicit scope. |
| Stopped | Keep completed events and files. Show a valid restart action when offered. |
| Failed | Show the cause and retry if supported. Retain linked context and previous results. |

An assistant can assign a task to Work or Code where the host provides that link. A delegated item card names the owning view, environment, current status, and Open task. Closing the conversation, muting a call, pausing the assistant, stopping a delegated task, and canceling a schedule are independent actions. Each confirmation states the effect that the host will apply. Unavailable conditions such as a sleeping local computer appear in the task, with the cloud or alternate path only when offered by the host. [Tasks and memory][s-dot-tasks] · [Control your dot][s-dot-controls]

### Connections, takeover, and data controls

- **Contact methods.** Add a separate row for each supported messaging or notification destination and show its current state. Verify an actual connection before showing Connected. Keep contact preferences with delivery scope. A disconnected channel may still appear in history with a factual label.
- **Apps.** Show account label, permissions, permitted actions, connected time if supplied, and Manage or Disconnect. Reconnection after expiry uses the existing task where supported. Present each reachable data source with its true access state.
- **Computers.** Separate cloud and local computer rows. A connected local row shows the device, last seen time if known, and Online, Offline, or Revoked. Keep Revoke access separate from disconnecting a contact method or deleting the assistant. Show permission changes on the next authenticated refresh.
- **Browser.** Show a read-only remote preview with hostname, task title, current controller, and a Take control action. When the host grants control, display “You have control” with Return control always available. Give pending handoff, denied, disconnected, and expired states. If control becomes indeterminate, disable remote input until the host reports the current controller. Route credentials and verification through the private host surface and keep them out of chat, UI analytics, and fixture storage. Show a recovery route if the website blocks or expires the session.
- **Preferences and memory.** Group profile, instructions, contact preferences, and saved context. Use separate blocks for editable preferences and system-supplied context. Save or Cancel per block. Show the actual current scope of which projects and connections the assistant can use. If access is revoked, refresh the context and disable related interactions.
- **Pause and delete.** Put Pause in the main profile menu and Resume in the status area. Before Delete, show the scope supplied by the host, including scheduled work, task history, and saved settings where relevant. Confirm explicitly. On failure, keep the current profile available and show a retry. On a confirmed delete, dismiss affected layers and focus the setup or landing view. [Connect computers and apps][s-dot-computers] · [Assistant controls][s-dot-controls]

### Example task with a decision

```text
09:41  You send: “Compare three venues for our December team offsite.”
09:41  Fern replies and creates “Compare offsite venues” as a separate task.
09:43  The task shows two milestones and links to the uploaded quotes.
09:46  The sidebar and Activity show “Needs you.” Fern asks for the date.
09:47  You select Friday 18 December on the task card.
09:47  The decision becomes “Answered,” and the task returns to Running.
09:52  Activity shows Completed with a preview and venue comparison file.
```

For the demo, set the date to 8 December 2026 and local time zone to Australia/Perth. Present dates as ordinary local dates in production. The demo has no connected inbox, calendar, outbound calls, or actual background runner.

## 11. Data and events

### Frontend contract

Map the following objects to the existing app adapter. Use provider and application IDs when available. Treat the names here as the UI contract for a fresh implementation. Use authoritative access restrictions on each load and keep IDs scoped to their workspace.

| Object | Required UI data |
|---|---|
| Conversation | Opaque ID, workspace ID, mode, visible title, temporary or archived flags where applicable, optional project, ordered turn IDs |
| Turn | Opaque ID, conversation ID, user text and attachment refs, mode, ordered assistant attempt IDs, creation time and submission status |
| Attempt | Opaque ID, owning turn ID, status, running location where relevant, stable ordered content blocks, last received sequence or cursor, optional public timing and summary |
| Activity item | Opaque ID, owning task/attempt, type, display title, status, optional safe details, timestamp, refs to approvals or results |
| Attachment | Opaque ID, display name, media type, upload state, optional byte count and progress, host file handle on success |
| Approval | Opaque ID, owner, scope, title, visible effect, options, expiry if supplied, authoritative state |
| Artifact or source | Opaque ID, owner, title, type and metadata, optional preview link, optional export or external link, access and readiness |
| Code environment | Opaque ID, location, project or repo root identity, actual branch or revision if available, runner state and permissions |
| Diff revision | Repo identity and comparison revision, scope, file paths and statuses, hunks, counts, anchored comments |
| Assistant profile and task | Profile ID, identity, allowed channels and devices. Task ID, profile ID, parent or child refs, state, timeline, pending decisions, result refs |
| Schedule | ID, task instructions and destination, optional time zone and recurrence or trigger, host state, next run and last known result |
| Capability | Scope, one of Available, Setup required, Restricted, Unsupported, or Unknown. Attach a user-facing reason and valid setup action if supplied |

For an existing product, keep its event transport and persistence interfaces. If the host is currently a frontend-only project, write a deterministic fixture adapter and mark it Demo. Mount it only in preview or test context. A production view without a provider shows the relevant unavailable state. Never display a real delivery receipt, successful Git state, signed-in profile, or task completion based on a fixture. Redact secrets and private data in views, clipboard defaults for logs, and diagnostics.

### Example event mapping

Each event carries an opaque owner ID, event type, event ID, monotonic sequence per owner if available, and a time. Apply events from a received batch in sequence. Deduplicate by identity. When a sequence gap persists or the owner changes, request authoritative state and resume from its returned cursor. A terminal attempt can still receive supplemental artifact events. Those add content without returning the main attempt to Running.

| Event | Expected change |
|---|---|
| `turn.accepted` | Replace the pending user message with its canonical state and preserve its position |
| `attempt.queued`, `reasoning.started` | Update the same response slot and schedule the wait indicator if needed |
| `reasoning.summary.available` | Add disclosure for display-safe content and timing where supplied |
| `tool.started`, `tool.finished` | Create or settle the tool card without reordering earlier output |
| `message.delta` | Append text to the assigned content block and show streaming state |
| `artifact.ready`, `source.available` | Replace pending card or citation while retaining its identity |
| `approval.requested`, `approval.resolved` | Open the decision context and update it on the accepted outcome |
| `attempt.completed`, `attempt.stopped`, `attempt.failed` | Settle controls, keep received output, and announce the outcome once |
| `task.updated`, `schedule.updated` | Update the owning status and any known unread or action-required count |
| `env.status.changed`, `diff.changed` | Update scoped environment or review view and revalidate selection |

Example fixture lines. Each line is a separate JSON object. The timestamps use a Perth offset for this fixture.

```jsonl
{"id":"e1","ownerId":"attempt-1","seq":1,"at":"2026-12-08T09:41:00.520+08:00","type":"reasoning.started","payload":{}}
{"id":"e2","ownerId":"attempt-1","seq":2,"at":"2026-12-08T09:41:01.100+08:00","type":"tool.started","payload":{"toolId":"read-1","title":"Reading venue quotes"}}
{"id":"e3","ownerId":"attempt-1","seq":3,"at":"2026-12-08T09:41:02.400+08:00","type":"tool.finished","payload":{"toolId":"read-1","status":"completed"}}
{"id":"e4","ownerId":"attempt-1","seq":4,"at":"2026-12-08T09:41:04.800+08:00","type":"message.delta","payload":{"blockId":"answer-1","text":"The Harbour Room seats 40 people."}}
{"id":"e5","ownerId":"attempt-1","seq":5,"at":"2026-12-08T09:41:07.000+08:00","type":"attempt.completed","payload":{"visibleSummary":"Compared capacity, access, and cost."}}
{"id":"a1","ownerId":"task-fern-1","seq":1,"at":"2026-12-08T09:46:00+08:00","type":"task.updated","payload":{"status":"waiting_for_input","title":"Confirm the preferred date"}}
{"id":"a2","ownerId":"task-fern-1","seq":2,"at":"2026-12-08T09:47:00+08:00","type":"task.updated","payload":{"status":"running","title":"Comparing available venues"}}
{"id":"a3","ownerId":"task-fern-1","seq":3,"at":"2026-12-08T09:52:00+08:00","type":"task.updated","payload":{"status":"completed","resultIds":["venue-comparison"]}}
```

Assign a single operation ID to repeated submissions of the same pending Send, approval, command, or external action. Clear pending feedback only after the authoritative state settles or reconcile after uncertain delivery. A second explicit retry starts a new operation and retains any prior user-visible result. Output and action cards are projections of provider events. Rendering a card cannot execute its action.

### Persistence and access changes

| State | Where it belongs |
|---|---|
| Resolved theme, sidebar width and collapsed preference, detail width | Host profile preference or local app storage as appropriate |
| Open panel, selected file, selected filter, current scroll anchor | UI state scoped to current screen, workspace, window, and task |
| Draft | The host's allowed draft store, scoped to conversation and mode. Clear after accepted Send |
| Message, attempt, tool execution, approval, ranking, artifact availability | Authoritative host data. UI cache invalidates after updates or access changes |
| Credentials, access tokens, private browser inputs | Host credential path. Keep these out of transcript state, query strings, and local UI storage |

On startup restore only authorized route and panel selections. A stale project and removed item recover to the project, or to the mode home if the project is unavailable. On workspace switch clear account-scoped cached results, optimistic actions, and disclosed settings before populating the new scope. Sign-out closes accessible previews, terminals, and file picks according to host lifecycle semantics. If a background task keeps running, its previously authorized execution follows the host policy and is shown again after sign-in only when authorized. Keyboard focus falls back to the current main heading on route changes when no more specific destination exists.


## 12. Accessibility

### Keyboard model

Use platform labels throughout. The suggested desktop bindings below are defaults for this design. Allow the host and user preferences to override them. Use browser shortcuts only when they avoid browser and OS conflicts. Offer a visible route for every shortcut.

| Action | macOS desktop | Windows or Linux desktop | Focus rule |
|---|---|---|---|
| Open search or commands | Cmd+K | Ctrl+K | Search field receives focus. Escape returns to trigger or previous target |
| Toggle sidebar | Cmd+B | Ctrl+B | If the active focus is in a collapsed row, move to the matching rail control or sidebar toggle |
| Settings | Cmd+, | Ctrl+, | Focus settings heading, then the selected section link |
| New conversation or task | Use native New command when configured | Use native New command when configured | Skip forced focus on a soft keyboard. For keyboard desktop activation focus the composer |
| Send | Enter, or Cmd+Enter per preference | Enter, or Ctrl+Enter per preference | Applies only in the composer. Shift+Enter inserts newline |
| Toggle integrated terminal | Ctrl+backtick when available | Ctrl+backtick when available | Focus the selected terminal on open. Close returns to the terminal trigger |
| Conversation row menu | Shift+F10 or platform context menu | Shift+F10 or Menu key | Menu stays adjacent to the row. Escape returns to its trigger |
| Dismiss top overlay | Escape | Escape | Close only the top layer. A stop or approval action needs its own action |
| Resize pane or terminal | Arrow key from resize handle | Arrow key from resize handle | Use 16 px increments or 32 px with Shift. Announce final value on keyboard interaction |

Bind each command once and resolve based on the active context. Chat shortcuts cannot override terminal Ctrl+C, game or media playback controls, text selection, system navigation, or browser-reserved keys. If the host supports editable keyboard shortcuts, identify conflicts before saving and show the conflicting assignment. [Desktop commands][s-commands]

### Semantics and feedback

- Link a Skip to main content control to the active center view. Use navigation, main, complementary panels, and named form landmarks. Provide one principal page heading. Modal overlays own focus and make the background inert. Docked panes use normal keyboard traversal.
- Use native buttons, links, fields, and `details` where their behavior fits. Custom tabs have arrow-key traversal, clear selection, visible focus, and separate tab panels. A windowing list preserves the selected row on navigation and provides a way to reach the complete authorized set.
- Announce delivery status, upload failures, completion, and action-required changes in plain text. Progress announcements omit animation frames, raw log streams, tokens, and timer updates. For a blocking approval or error show a visible card with a reachable action and announce it once.
- Meet WCAG 2.2 AA contrast for readable text and required control boundaries. Check selected, hover, and focus states against their adjacent colors. Meaning is available as text or signs in charts, test outcomes, additions, removals, and alerts. Support forced colors with native styling where possible. [WCAG 2.2][s-wcag]
- Preserve reading order if columns collapse. Show 200% text zoom with usable scrolling. Maintain horizontal overflow within intrinsically wide data structures. For narrow bottom bars, wrap controls or move secondary actions into a labeled menu.
- Respect reduced-motion preferences across overlays, waiting dots, avatar animation, audio waveforms, scroll, and generated content previews. Keep static labels to explain the state.
- Use logical properties and allow text expansion. In RTL, mirror directional navigation and side placement. Keep code, line numbers, and hashes in their expected reading direction. Localize dates, relative time, counts, and tool descriptions. Add absolute dates when “today” or “yesterday” could be ambiguous.

## 13. Acceptance

### Required review sizes

Capture the running app or inspect it at each width. Use a representative window height, then repeat with a short window at 600 px and a small input viewport near 320 px. Check light and dark at each primary width and verify that the system theme updates without a flash. Test coarse input and real keyboard navigation where available.

| Width | Expected result |
|---|---|
| 1440 px | Expanded sidebar, readable transcript, optional 392 px docked detail, and room for a terminal under the center. A full-width diff may use side-by-side. |
| 1024 px | Icon rail, a temporary expanded sidebar on request, readable main column, detail overlay, and a bottom or full terminal sheet if supported. |
| 768 px | Compact rail, 24 px page gutters, view-specific action overflow, and no overlap between composer and details. |
| 390 px | Drawer navigation and compact header. Full-width detail when opened. Composer stays usable on soft keyboard. Tables and code scroll locally. |
| 320 px, plus a separate 200% zoom test | Title and primary actions stay available. No page-level horizontal scroll from controls. Long labels wrap or move into More. |

For visual verification, include composer default, focused, multiline, with attachment, and running. Include sidebar selected, hovered, menu open, compact rail, and drawer. Include a settled conversation with citation, code block, and artifact. In Code show a review state, a terminal state, and an approval. In Assistant show setup, profile, Activity, and a decision card. Record viewport, device mode, theme, and active state when capturing evidence. Compare the app with this file's stated visual values and diagrams.

### Main walkthroughs

1. **Conversation.** Open a new conversation, select a suggestion, attach a valid file, and Send. Verify one user entry, progress in the response slot, streamed output without a second bubble, and settled actions. Open a citation and artifact. Start a follow-up and Stop after partial text. Reopen the route, verify the preserved result and reachable composer, then Retry once. Repeat a short stream under 180 ms and a slow run past 30 s.
2. **Work.** Start work from a project, inspect the proposed plan, reply to a clarification, and check a real available result. Open and download supported files. Pause a scheduled check in a fixture or authorized environment. Verify the timezone and separation between active run and future schedule.
3. **Code.** Choose an authorized project. Start a local worktree or another supported environment. Read the plan, run or inspect an allowed test, and open the review for the same task. Find a modified line by keyboard, create a review comment in the appropriate fixture or authorized repo, and verify its anchor. Open the terminal and test that a shell key goes only to the terminal. Use a fixture for external Git operations unless already authorized for the tested repository.
4. **Assistant.** Set up Fern, skip an optional connection, and send the venue task. Switch away while it runs. Return through Activity, answer the date question, and verify the timeline and final file. Follow a request through authorized takeover or through the explicit Demo state. Pause an assistant and verify the separate schedule and delegated-task states without assuming they also paused.

### Failure and fixture coverage

Use predictable fixtures with time under the test runner's control. Label preview-only data on screen. The portable spec does not require a new backend to exercise these cases.

| Case | Pass condition |
|---|---|
| Double Send and duplicate stream events | A single user entry is accepted and output appears once in order. |
| Stream interrupted or sequence missing | Partial answer survives. Connection status and restore path match adapter capability. |
| Stop wins, completion wins, or no stop support | Final state matches authoritative outcome. Controls and partial output are correct in all cases. |
| IME and multiline draft | Composition commit inserts text without sending. Configured send key submits once. |
| Scroll up during stream | Anchor stays stable. Jump to latest re-enables following. |
| Upload failure and retry | One file fails without removing successful files or the draft. Retry affects the correct file. |
| Missing source and unauthorized artifact | Answer stays readable. Protected preview is cleared and access recovery is accurate. |
| Empty, loading, filtered, unauthorized, and broken search | Each state has its own copy and expected actions. An older request cannot overwrite a newer query. |
| Wrong repository, worktree cannot start, dirty checkout | Prompt stays intact. Selected runner, repo, and diff scope identify the actual target. |
| Stale diff and terminal disconnect | Comment and prompt drafts survive when safe. Stale mutations require a refresh. Terminal shows its real session status. |
| Approval expired, denied, repeated, or approval race | Old card stays readable. It applies at most one decision. No action fires from opening a card. |
| Assistant device offline and schedule paused | Device state is visible separately from revoke. Scheduled runs and active tasks report separate states. |
| Sign-out and workspace switch during activity | Old previews and action controls disappear. New scope contains only authorized data. |
| Keyboard, reduced motion, and 200% zoom | No trapped or lost focus except inside open modals. Assistant animation stops with reduced motion. Reading order and actions remain usable. |

### Completion evidence

Run the host repo's applicable build, type checks, and automated tests. In the handoff list which routes were verified, which themes and widths were exercised, and whether each provider-facing behavior was live, demonstrated by a labeled fixture, or unavailable. Verify the key journeys in the actual app. A successful build alone does not verify a journey.

## 14. Tailwind CSS v4 implementation

### What to copy

CSS custom properties are the source of truth. Use Tailwind for composition and the component styles in this document for geometry or behavior shared across screens. A new implementation can use the example file names below. In an existing app use the equivalent files in its current structure.

| File or entry | Copy and integrate |
|---|---|
| `tokens.css` | Copy the two CSS blocks in [2. Foundations](#2-foundations) in order. Append the component roles in this chapter. Keep every light and dark value in this sheet. |
| `app.css` | Copy the Tailwind CSS v4 entry below. Import it once from the application entry or root layout. |
| `components.css` | Copy the CSS for the component recipes you use in chapters 15–19. Include the CSS for waiting dots in [6. Response lifecycle](#6-response-lifecycle) when rendering them. |
| Theme preference | Set the resolved `data-theme` on `html` before paint. Resolve preferences using the host's store or the example below. |
| Component templates | Copy the HTML examples for structure and class names, then use the project's icon set, events, router, and data. Bind state to attributes such as `data-state`, `aria-pressed`, `aria-current`, and native `disabled`. |

Use the project's existing Tailwind v4 integration if it has one. For a new Vite project, install `tailwindcss@^4` and `@tailwindcss/vite@^4`, import `tailwindcss` from `@tailwindcss/vite`, and append `tailwindcss()` to the existing Vite plugins. For a PostCSS project, install `tailwindcss@^4`, `@tailwindcss/postcss@^4`, and `postcss`. Register `"@tailwindcss/postcss": {}` in its PostCSS plugins and preserve unrelated plugins. If neither integration exists and all you need is compiled CSS, install `tailwindcss@^4` and `@tailwindcss/cli@^4`, then run `npx @tailwindcss/cli -i ./app.css -o ./public/app.css`. Keep one tool responsible for processing the CSS entry. [Vite setup][s-tailwind-vite] · [PostCSS setup][s-tailwind-postcss] · [Tailwind CLI][s-tailwind-cli]

On an existing v3 app, keep its current compiler unless a v4 migration is part of the task. The raw CSS variables and component contracts work without the v4 compiler. For a v4 build, use a modern browser or desktop webview supported by the project's chosen v4 release. [Tailwind compatibility][s-tailwind-compat]

### Component roles for colors, depth, and motion

Append this CSS to `tokens.css` after the existing color, geometry, and motion tokens. The new names map intent to the existing choices. A control that changes theme inherits these roles from its theme scope.

```css
:root {
	--icon-action: var(--text-muted);
	--icon-quiet: var(--text-subtle);
	--icon-active: var(--accent);
	--icon-on-accent: var(--on-accent);
	--icon-disabled: var(--disabled-text);
	--icon-warning: var(--warning);
	--icon-error: var(--danger);
	--icon-success: var(--success);
	--toolbar-bg: var(--panel);
	--toolbar-button-hover: var(--hover);
	--toolbar-button-pressed: var(--pressed);
	--toolbar-button-selected: var(--selected);
	--timeline-line: var(--border);
	--timeline-node: var(--text-subtle);
	--profile-bg: var(--surface);
	--profile-border: var(--border);
	--profile-identity-bg: var(--selected);
	--profile-avatar-bg: var(--accent);
	--profile-avatar-mark: var(--on-accent);
	--profile-gap: 16px;
	--profile-pad: 16px;
	--profile-round: 16px;
	--profile-avatar: 60px;
	--profile-row: 40px;
	--toolbar-target: 36px;
	--toolbar-gap: 4px;
	--toolbar-icon: 20px;
	--activity-row: 36px;
	--activity-gutter: 26px;
	--motion-press: 80ms;
	--motion-result: 160ms;
	--motion-collapse: 160ms;
	--motion-expand: 200ms;
	--motion-drawer-exit: 180ms;
	--motion-tab: 140ms;
	--motion-avatar: 360ms;
	--ease-in: cubic-bezier(.4, 0, .85, .25);
	--ease-standard: cubic-bezier(.2, 0, 0, 1);
	--travel-popover: 4px;
	--travel-panel: 16px;
	--travel-card: 4px;
	--shadow-card: 0 1px 2px rgb(24 44 57 / 8%), 0 6px 20px rgb(24 44 57 / 7%);
	--shadow-card-raised: 0 2px 4px rgb(24 44 57 / 10%), 0 10px 24px rgb(24 44 57 / 10%);
	--shadow-avatar: 0 2px 5px rgb(10 54 43 / 20%);
}

[data-theme="dark"] {
	--shadow-card: 0 1px 2px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 18%);
	--shadow-card-raised: 0 2px 5px rgb(0 0 0 / 30%), 0 12px 28px rgb(0 0 0 / 25%);
	--shadow-avatar: 0 3px 8px rgb(0 0 0 / 30%);
}
```

### Tailwind entry and presets

Copy this block as `app.css`. The imports come first. Keep component rules in `@layer components` in an adopted Tailwind build if you want utilities to override them. The CSS examples here work as ordinary component styles too. If importing them unlayered, use only complementary utilities at their call sites. Browser-only examples can import the raw token and component sheets without this entry when Tailwind is unavailable.

```css
@import "tailwindcss";
@import "./tokens.css";
@import "./components.css";

@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));

@theme {
	--breakpoint-rail: 48rem;
	--breakpoint-wide: 68.75rem;
	--breakpoint-docked: 80rem;
}

@theme inline {
	--color-app-canvas: var(--canvas);
	--color-app-panel: var(--panel);
	--color-app-sidebar: var(--sidebar);
	--color-app-card: var(--surface);
	--color-app-overlay: var(--overlay);
	--color-app-input: var(--control-border);
	--color-app-line: var(--border);
	--color-app-ink: var(--text);
	--color-app-muted: var(--text-muted);
	--color-app-subtle: var(--text-subtle);
	--color-app-hover: var(--hover);
	--color-app-pressed: var(--pressed);
	--color-app-selected: var(--selected);
	--color-app-action: var(--accent);
	--color-app-action-hover: var(--accent-hover);
	--color-app-action-pressed: var(--accent-pressed);
	--color-app-on-action: var(--on-accent);
	--color-app-focus: var(--focus);
	--color-app-link: var(--link);
	--color-app-error: var(--danger);
	--color-app-error-fill: var(--danger-fill);
	--color-app-warn: var(--warning);
	--color-app-warn-fill: var(--warning-fill);
	--color-app-success: var(--success);
	--color-app-success-fill: var(--success-fill);
	--color-app-info: var(--info);
	--color-app-info-fill: var(--info-fill);
	--color-app-icon: var(--icon-action);
	--color-app-icon-quiet: var(--icon-quiet);
	--color-app-icon-active: var(--icon-active);
	--font-product: var(--font-ui);
	--font-product-mono: var(--font-code);
	--radius-ui: var(--radius-control);
	--radius-ui-card: var(--radius-card);
	--radius-ui-profile: var(--profile-round);
	--radius-ui-composer: var(--radius-composer);
	--shadow-ui-card: var(--shadow-card);
	--shadow-ui-card-raised: var(--shadow-card-raised);
	--shadow-ui-menu: var(--shadow-menu);
	--shadow-ui-dialog: var(--shadow-dialog);
	--ease-ui-out: var(--ease-out);
	--ease-ui-standard: var(--ease-standard);
}

@layer base {
	body {
		background: var(--canvas);
		color: var(--text);
		font-family: var(--font-ui);
	}

	:where(button, a, input, textarea, select, summary, [tabindex]):focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: 2px;
	}
}
```

Use the same utility in both themes when it refers to a role. For example, `bg-app-card` resolves to the surface defined by the current theme. Use `dark:` only for a condition that changes in a specific theme, such as choosing a different supplied illustration. The named size variants use the shell boundaries of 768, 1100, and 1280 px at 16 px per rem. Use the project's accessible root type sizing. Keep the window layout calculation for docking from [3. App shell](#3-app-shell) wherever panel width also affects the center width. [Theme variables and inline aliases][s-tailwind-theme] · [Dark mode selectors][s-tailwind-dark]

| Intent | Classes to use together |
|---|---|
| Quiet icon control | `grid size-9 place-items-center rounded-ui text-app-icon transition-colors duration-120 hover:bg-app-hover active:bg-app-pressed motion-reduce:transition-none` |
| Selected route | `rounded-ui bg-app-selected font-semibold text-app-ink`. Add the leading accent indicator. Set `aria-current="page"` on the active route only. |
| Primary Send | `grid size-9 place-items-center rounded-ui bg-app-action text-app-on-action hover:bg-app-action-hover active:bg-app-action-pressed`. Use the opaque disabled roles rather than dimming all descendants. |
| Profile card | `rounded-ui-profile border border-app-line bg-app-card shadow-ui-card`. For the fixed card recipe use its geometry and CSS in section 17. |
| User action required | `inline-flex items-center gap-2 rounded-ui bg-app-warn-fill px-2 py-1 text-xs font-medium text-app-warn`. Put the state in text. |
| Body and code | `font-product text-app-ink` on the app. Use `font-product-mono` for code, paths when aligned in columns, and log entries. |
| Column content | `mx-auto w-full max-w-[var(--reading-width)] min-w-0` inside the shell gutters. Use `rail:` and `docked:` only when the shell rules permit. |

Like the examples, keep full class names as literal strings in source. Map states to complete candidates such as `"text-app-error"` and `"text-app-success"`. A template expression like `text-app-${status}` cannot be discovered reliably. When adopting a shared library with templates outside the build's scan, register its real relative path with `@source`. In a repo with multiple packages, configure the scan from the stylesheet's location or project root as appropriate. The Markdown is reference material. Compiled UI classes come from app templates and code. [Class discovery and source registration][s-tailwind-scan]

### Theme preference

For a client app with no theme controller, run this script in the head before painting, or in a CSP-approved bootstrap file. Connect the settings controls to the same controller. For a server-rendered host, prefer the current server-visible preference where possible and keep the browser's resolver consistent with it. If storage is unavailable, a selected value still works for the current page.

```js
const themeKey = "ai-workspace-theme";
const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");
let themePreference = "system";

try {
	const savedTheme = localStorage.getItem(themeKey);
	if (savedTheme === "light" || savedTheme === "dark") {
		themePreference = savedTheme;
	}
} catch {
	// Resolve from the OS while persistent storage is unavailable.
}

function applyTheme() {
	const resolved = themePreference === "system"
		? (themeMedia.matches ? "dark" : "light")
		: themePreference;
	document.documentElement.dataset.theme = resolved;
}

function setThemePreference(next) {
	if (!["system", "light", "dark"].includes(next)) return;
	themePreference = next;
	applyTheme();
	try {
		localStorage.setItem(themeKey, next);
	} catch {
		// Keep the choice for the current page.
	}
}

applyTheme();
themeMedia.addEventListener("change", () => {
	if (themePreference === "system") applyTheme();
});
```

## 15. Toolbars, icons, and microstates

### Reference and anatomy

The supplied Assistant screenshot shows actions above a profile panel, with an understated state background for the current tool, a group separator, and a separate pane control. Apply that hierarchy through the rules below. The toolbar groups, colors, and card recipe belong to this design.

| Toolbar | Primary group | Secondary group and responsive rule |
|---|---|---|
| Conversation header | Breadcrumb and Share if supported | Find, details, and More. Once the breadcrumb cannot keep 12 characters of its current title, move Find then Share to More. |
| Composer idle | Attach, mode, optional context chips | Dictate, voice, Send, as supported. On narrow layouts allow a separate chip row. Keep Attach and the primary action visible. |
| Composer running | Attach, mode or queue label, follow-up controls | Stop stays reachable. Keep its width reserved while changing from Stop to Stopping. Apply the action to the current attempt only. |
| Message actions | Copy, Helpful, Not helpful | Read aloud if supported and More. Use a fixed 32 px target per action on fine input and 44 px on coarse input. |
| Assistant | Activity, Browser and Call where supported | Profile toggle, More, and layout control. Move Browser then Call into More in the 320–430 px range. Put a 16 px vertical separator a full 8 px before the layout control. |
| Code | Review, Terminal, Files, Preview | Branch, connected project tools, and More. Move Files and Preview into the pane tabs on a narrow layout. |
| Preview header | Filename and document view controls | Zoom or page stepping in a group, Download, Close. Move filename metadata to details before clipping the action labels. |

Use a 52 px shell header. Inside it, use 36 px square targets, a 4 px intra-group gap, a 12 px group gap, and 12 or 16 px horizontal padding. Increase hit areas to 44 px for coarse input. A divider is 1 × 16 px with no semantics. Use 20 px icons with a 1.75 stroke. Message actions use 16 px icons. Chevron and overflow use the same optical weight. Align outlined glyphs within their viewBox. For a text action, keep an 8 px space between glyph and label. Every icon-only control owns its accessible name. Tooltips mirror shortcut labels when available. If arrow navigation is unnecessary, use a named group of ordinary buttons. Use the toolbar ARIA pattern only when providing its full keyboard model.

### Icon states

The action glyph and focus outline are independent. The outline keeps the focus color as the icon follows its current semantic state.

| State | Foreground and examples | Background, outline, and reaction |
|---|---|---|
| Normal | `icon-action`. Call, Copy, toggles, Close | Transparent. Quiet metadata glyphs use `icon-quiet`. Use the muted text role for supporting labels. |
| Hovered | `text` for ordinary actions. Keep semantic color for error or success | `toolbar-button-hover` in 120 ms on a hover-capable pointer |
| Pressed | `text`, or `icon-on-accent` on Send | `toolbar-button-pressed`. Scale inner icon to .94 within 80 ms when motion is enabled. The control's target stays fixed. |
| Selected | `icon-active`, with `text` for a label | `toolbar-button-selected`. Set `aria-pressed` for view toggle or `aria-selected` for a real tab. A settings or panel toggle retains the selected fill while its panel is open. |
| Focus-visible | The foreground follows hover, selected, or normal state | 2 px `focus` outline and 2 px offset. Keep it visible even if selected or the trigger is near a clipping boundary. |
| Pending | Use the existing action forecolor and a pending mark or shift the label to a concrete pending verb | Keep the label width stable and accept one operation. Preserve focus if the control stays focusable. |
| Disabled | `icon-disabled` at full configured opacity. Use a separate label or reason if needed | No hover, no scale, and no click action. Prefer a native disabled button for an action that cannot run. |
| Warn, error, success | `icon-warning`, `icon-error`, or `icon-success` with companion text | Use the corresponding semantic fill for a chip, or transparent for an icon in a plain status row. |
| Connected brand | Use the product's approved channel asset if licensed for the integration | Keep accessible text such as “Team chat.” Use a neutral outline icon when the host lacks a licensed glyph. Leave semantic status separate from the mark. |

### Toolbar example

This static example uses a DOM shape the agent can keep in React, Vue, Svelte, or plain HTML. Replace the inlined glyphs with Lucide components if the host has them using `aria-hidden="true"`. In this sample, Profile is selected and the rest are available. Use `aria-controls` to connect the Profile and Activity toggles to the actual panel. A More command opens the application's existing menu and sets its expanded state.

```html
<div class="ds-toolbar" role="group" aria-label="Assistant controls">
	<button type="button" class="ds-icon-button" aria-label="Activity" aria-pressed="false">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>
	</button>
	<button type="button" class="ds-icon-button" aria-label="Call Fern">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h3l2 5-2 2a11 11 0 0 0 4 4l2-2 5 2v3a3 3 0 0 1-3 3A16 16 0 0 1 4 6a3 3 0 0 1 3-3Z"/></svg>
	</button>
	<button type="button" class="ds-icon-button" aria-label="Profile" aria-pressed="true" aria-controls="fern-profile">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16M9 5v4M15 15v4"/></svg>
	</button>
	<button type="button" class="ds-icon-button" aria-label="More assistant actions" aria-haspopup="menu" aria-expanded="false">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>
	</button>
	<span class="ds-toolbar-separator" aria-hidden="true"></span>
	<button type="button" class="ds-icon-button" aria-label="Close profile pane" aria-controls="fern-profile">
		<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/></svg>
	</button>
</div>
```

The SVG paths above make the example independent of an external asset. If the app already bundles Lucide, use the equivalent icon components and keep these dimensions.

```css
.ds-toolbar {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	flex-wrap: wrap;
	min-block-size: var(--app-header);
	gap: var(--toolbar-gap);
	padding-inline: var(--space-3);
	color: var(--text);
	background: var(--toolbar-bg);
	border-block-end: 1px solid var(--border);
}

.ds-toolbar-separator {
	inline-size: 1px;
	block-size: 16px;
	margin-inline: 4px;
	background: var(--border);
}

.ds-icon-button {
	display: inline-grid;
	place-items: center;
	flex: none;
	inline-size: var(--toolbar-target);
	block-size: var(--toolbar-target);
	border: 0;
	border-radius: var(--radius-control);
	padding: 0;
	color: var(--icon-action);
	background: transparent;
	cursor: pointer;
	transition: color var(--motion-fast), background-color var(--motion-fast);
}

.ds-icon-button svg {
	inline-size: var(--toolbar-icon);
	block-size: var(--toolbar-icon);
	fill: none;
	stroke: currentColor;
	stroke-width: 1.75;
	stroke-linecap: round;
	stroke-linejoin: round;
	transition: transform var(--motion-fast) var(--ease-out);
}

@media (hover: hover) and (pointer: fine) {
	.ds-icon-button:hover:not(:disabled):not([aria-disabled="true"]):not([aria-pressed="true"]):not([aria-expanded="true"]) {
		color: var(--text);
		background: var(--toolbar-button-hover);
	}
}

.ds-icon-button[aria-pressed="true"],
.ds-icon-button[aria-expanded="true"] {
	color: var(--icon-active);
	background: var(--toolbar-button-selected);
}

.ds-icon-button:active:not(:disabled):not([aria-disabled="true"]) {
	background: var(--toolbar-button-pressed);
}

.ds-icon-button:active:not(:disabled):not([aria-disabled="true"]) svg {
	transform: scale(.94);
	transition-duration: var(--motion-press);
}

.ds-icon-button:disabled,
.ds-icon-button[aria-disabled="true"] {
	color: var(--icon-disabled);
	background: transparent;
	cursor: default;
}

.ds-icon-button:focus-visible {
	outline: 2px solid var(--focus);
	outline-offset: 2px;
}

@media (pointer: coarse) {
	.ds-toolbar { --toolbar-target: 44px; }
}

@media (prefers-reduced-motion: reduce) {
	.ds-icon-button,
	.ds-icon-button svg { transition: none; }
	.ds-icon-button:active:not(:disabled) svg { transform: none; }
}
```

Use this icon-button style only for actions. A file type glyph, activity type icon, connection dot, or chevron inside a labeled row remains inside the larger target and is hidden from accessibility APIs.


## 16. Thinking summaries and expanded activity

### What the screenshots establish

| Supplied image | Visible interaction to carry into the implementation |
|---|---|
| Image 1, writing activity | A compact row can report a meaningful active action before an answer. An activity glyph, action label, and disclosure affordance make it readable in one line. |
| Image 2, delivered activity | The settled row can expand into a chronological list. Search and command glyphs distinguish event types. A vertical connector shows that the rows belong to one run. Long event descriptions truncate in the timeline. |
| Image 3, Assistant profile | A controls row can open the identity panel. Identity, communication actions, browser, device, and outputs have distinct hierarchy. See [17. Assistant profile and agent cards](#17-assistant-profile-and-agent-cards). |

The first two images show user-facing progress and tool activity. A Thinking disclosure can also show a provider-supplied public summary. Use an independent label for that summary. Render event history from attributable, authorized execution events. The disclosure includes user-visible summaries and observable work only. If no public summary arrives, show the observable timeline or a status label.

### Anatomy and hierarchy

The response begins with an assistant byline. Below it, place a 36 px compact activity control. Put an 18 px activity glyph at the leading edge, readable title in the middle, and a 16 px disclosure at the trailing edge. The row uses a subtle selected fill when expanded and has a 2 px accent mark at the start of the expanded activity body. The progress label aligns with the text on later timeline rows. Put optional time or count after the title and before the chevron. At fewer than 360 px of available row width, put metadata on a second line or move it into the expanded area.

| Variant | Compact label and affordance | Expanded content |
|---|---|---|
| Early wait | “Waiting to start” and decorative dots after 180 ms. Plain status when detail is absent | No disclosure until meaningful public details exist |
| Active Thinking | “Thinking” with a quiet glyph, dots, and an optional elapsed label from the provider | “Thinking summary” if supplied. Show the latest public summary at the top. Keep “Activity” below when events are also available |
| Active tool or writing | “Writing report.md” with a document or pen glyph. Add disclosure once events exist | Ordered progress. Current row uses labeled Running and an optional pending indicator. Settled events use stable icons and end times |
| Answer streaming | Freeze the latest meaningful activity title or use “Answering” when the host reports the transition. Remove wait dots on first visible answer | Preserve open state. The timeline stays separate from the text streaming into the answer below it |
| Completed Thinking | “Thought for 6 s” only when the host supplies an actual duration, or “Response activity” if timing is unavailable | Public summary, completed event history, and evidenced outputs. Keep the user's chosen expanded state |
| Completed delivery | “Delivered report.md” plus a check glyph and optional activity count | Settled events and Open artifact only when a ready link exists. The file label remains readable even without a link |
| Stopped or failed | “Stopped” or the short failure reason, with semantic icon. Keep useful partial answer beneath it | Completed and interrupted events, copyable safe details, and local recovery where supported |

If an active title is absent, fall back to the semantic run state. If one run completes while another is active, each controls its own disclosure. When an attempt has no summary, timeline, or scoped actions, use a plain status row without a chevron. Keep a chevron stable after it first appears. Give compact text one line, and wrap in the expanded view. Use a separate Copy details or Open log action for a long permitted command. Never use hover as the only path to the complete value. Distinguish command, search, file write, outcome, approval, and caution through glyph and label.

### Paired examples

```text
Compact, active. A detail already exists.
[Pen] Writing report.md                    [Thinking • • •] [Expand ›]

Expanded, active.
[Pen] Writing report.md                    [Thinking • • •] [Collapse ⌄]
  ▍ Thinking summary
  ▍ Compare capacity and signed quote totals. Use travel as a tie-breaker.
  ▍
  ▍ Activity
  ▍ 09:41:01  [Search] Checked the public venue directory      Done
  ▍ 09:41:02  [File]   Read venue-quotes.pdf                    Done
  ▍ 09:41:04  [Pen]    Drafting report.md                      Running
  ▍
  ▍ [Copy available details]

Compact, completed.
[Check] Delivered report.md                      4 events [Expand ›]

Expanded, completed.
[Check] Delivered report.md                      4 events [Collapse ⌄]
  ▍ Thinking summary
  ▍ Compared capacity and listed rates. The quotes omit AV fees.
  ▍
  ▍ Activity
  ▍ 09:41:01  [Search] Checked the public venue directory      Done
  ▍ 09:41:02  [File]   Read venue-quotes.pdf                    Done
  ▍ 09:41:04  [Pen]    Wrote the first draft                    Done
  ▍ 09:41:07  [Check]  Report ready                            Done
  ▍ [Open report.md] [Copy available details]

Completed with no summary.
[Check] Response activity                        2 events [Expand ›]
  ▍ Activity
  ▍ 09:41:01  [Search] Looked up venue accessibility
  ▍ 09:41:02  [File]   Read accessibility checklist
```

The example uses synthetic events and neutral file names. Sample summaries are user-facing explanations that a provider or fixture can supply. Do not infer summarized text from hidden model data. Renderer access to a command's arguments or program output is narrower than its access to the activity title. Render a safe display string by default, with secrets and private values filtered at the event adapter.

### Expand and collapse

Default to collapsed for a new run. Preserve an explicit user's choice during progress, completion, reconnect, and rerender. Keep disclosure state scoped to attempt ID across a view switch. Opening a public summary leaves focus on the toggle. Tabbing enters the links and actions in the expanded body. If an externally driven update removes a control, focus its nearest stable heading or toggle. Keep dynamically loaded content from shifting a reader who has scrolled earlier in the conversation.

Use a native `details` control when possible. Native disclosure provides keyboard behavior, with opening motion enhanced in CSS. Open and close remain usable without animation. If the host requires an animated close, use the controlled disclosure approach in [18. Motion recipes](#18-motion-recipes). A transient status goes to the live region once per meaningful transition. The entire activity list, time counter, and summary updates stay outside a live region.

### Expanded activity example

This native HTML example shows a settled run. Remove the `open` attribute for the default collapsed state. Use unique IDs per attempt when associating labels and controls. Add actual tool glyphs with `aria-hidden="true"` as needed. The literal check and chevron are decorative in this self-contained example.

```html
<details class="ds-run" open>
	<summary class="ds-run__toggle">
		<span class="ds-run__leading" aria-hidden="true">✓</span>
		<span class="ds-run__label">Delivered report.md</span>
		<span class="ds-run__meta">4 events</span>
		<span class="ds-run__chevron" aria-hidden="true">›</span>
	</summary>
	<div class="ds-run__body">
		<div class="ds-run__section">
			<p class="ds-run__heading">Thinking summary</p>
			<p>The quotes show hire and travel costs. They omit AV fees.</p>
		</div>
		<div class="ds-run__section">
			<p class="ds-run__heading" id="example-run-activity">Activity</p>
			<ol class="ds-run__timeline" aria-labelledby="example-run-activity">
				<li><time datetime="09:41:01">09:41:01</time><span>Checked the venue directory</span><span>Done</span></li>
				<li><time datetime="09:41:02">09:41:02</time><span>Read venue-quotes.pdf</span><span>Done</span></li>
				<li><time datetime="09:41:04">09:41:04</time><span>Wrote the first draft</span><span>Done</span></li>
				<li><time datetime="09:41:07">09:41:07</time><span>Report ready</span><span>Done</span></li>
			</ol>
		</div>
	</div>
</details>
```

```css
.ds-run {
	min-inline-size: 0;
	color: var(--text-muted);
	font: 500 14px / 20px var(--font-ui);
}

.ds-run__toggle {
	display: grid;
	grid-template-columns: 18px minmax(0, 1fr) auto 16px;
	align-items: center;
	gap: 8px;
	min-block-size: var(--activity-row);
	padding: 6px 8px;
	border-radius: var(--radius-control);
	cursor: pointer;
	list-style: none;
	text-align: start;
	transition: background-color var(--motion-fast);
}

.ds-run__toggle::-webkit-details-marker { display: none; }
.ds-run__toggle::marker { content: ""; }
.ds-run__toggle:hover { background: var(--hover); }
.ds-run[open] > .ds-run__toggle,
.ds-run__toggle[aria-expanded="true"] { background: var(--selected); }
.ds-run__toggle:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

.ds-run__label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--text);
}

.ds-run__leading { color: var(--icon-success); }
.ds-run[data-state="thinking"] .ds-run__leading,
.ds-run[data-state="running"] .ds-run__leading { color: var(--icon-quiet); }
.ds-run[data-state="failed"] .ds-run__leading { color: var(--icon-error); }
.ds-run[data-state="stopped"] .ds-run__leading { color: var(--icon-warning); }
.ds-run__meta { color: var(--text-subtle); font-size: 12px; }
.ds-run__chevron {
	display: grid;
	place-items: center;
	color: var(--icon-action);
	font-size: 22px;
	transform: rotate(0);
	transition: transform var(--motion-tab) var(--ease-out);
}

.ds-run[open] .ds-run__chevron,
.ds-run__toggle[aria-expanded="true"] .ds-run__chevron { transform: rotate(90deg); }

.ds-run__body {
	margin: 6px 4px 12px 8px;
	padding: 4px 12px 4px 14px;
	border-inline-start: 2px solid var(--accent);
}

.ds-run[open] > .ds-run__body {
	animation: ds-activity-enter var(--motion-expand) var(--ease-out) both;
}

.ds-run__heading {
	color: var(--text);
	font-weight: 650;
	margin-block: 0 4px;
}

.ds-run__section + .ds-run__section { margin-block-start: 12px; }

.ds-run__timeline {
	display: grid;
	gap: 2px;
	list-style: none;
	margin: 0;
	padding: 0;
}

.ds-run__timeline li {
	display: grid;
	grid-template-columns: 8ch minmax(0, 1fr) auto;
	align-items: baseline;
	gap: 8px;
	min-block-size: 28px;
	padding-block: 4px;
	overflow-wrap: anywhere;
}

.ds-run__timeline time {
	color: var(--text-subtle);
	font: 12px / 18px var(--font-code);
	font-variant-numeric: tabular-nums;
}

@keyframes ds-activity-enter {
	from { opacity: 0; transform: translateY(-3px); }
	to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 430px) {
	.ds-run__toggle { min-block-size: 44px; }
	.ds-run__timeline li { grid-template-columns: minmax(0, 1fr) auto; }
	.ds-run__timeline time { grid-column: 1 / -1; }
}

@media (prefers-reduced-motion: reduce) {
	.ds-run__toggle, .ds-run__chevron { transition: none; }
	.ds-run[open] > .ds-run__body { animation: none; }
}
```

For an in-progress row, change the leading glyph and status role with the attempt state, and append the dots component from section 6 to the metadata group where it fits. Remove them for the first visible answer or terminal result. For an RTL layout, use a directional chevron icon and mirror the closed direction before rotating toward down.

## 17. Assistant profile and agent cards

### Profile reference and original layout

In the attached profile panel, the largest element is the assistant's avatar with its name and last-active label. Two contact actions sit beneath it. The browser appears as a launch row. A device row combines the computer, access state, online marker, and overflow. A list of outputs follows. The card sits above the canvas using a rounded border and soft shadow.

Use that information hierarchy in a distinct profile design. Add an inset tinted identity header and a separate context line for the assistant's scope. Use the original Fern mark from [10. Assistant](#10-assistant). The examples use generic device, channel, and file names. Filenames and device labels come from the host. A card example should remain understandable without a proprietary avatar or provider logo.

```text
Assistant toolbar       [Activity] [Call] [Profile •] [More]  │  [Close pane]

Profile ┌──────────────────────────── 360 px ───────────────────────────┐
        │ ╭─ Tinted identity ────────────────────────────────────────╮  │
        │ │ [Fern mark]  Fern                                        │  │
        │ │              Active yesterday                           │  │
        │ │              Team workspace                             │  │
        │ ╰──────────────────────────────────────────────────────────╯  │
        │ [Call Fern]                   [Open team chat]                │
        │                                                               │
        │ Browser                                                       │
        │ [Globe]  Assistant browser                            [Open] │
        │                                                               │
        │ Devices                                                       │
        │ [Laptop •] Studio Laptop                              [More] │
        │            This computer · Access allowed                     │
        │                                                               │
        │ Recent outputs                                                │
        │ [File]  Venue comparison.xlsx                [Open] [More]  │
        │ [File]  Travel notes.md                       [Open] [More]  │
        └───────────────────────────────────────────────────────────────┘
```

| Part | Geometry | Theme and interaction |
|---|---|---|
| Pane canvas and padding | Pane uses 392 px at default dock. Give it 16 px horizontal inset and 16 px top inset. Profile card fills it at 360 px. Set a 480 px maximum on larger panels. | `panel` background, clipped independently from center scroll. A mobile pane uses its own scroll and heading with Back. |
| Card perimeter | 16 px radius, 1 px border, 16 px internal padding, 16 px between groups | Fill `profile-bg` and stroke `profile-border`. Apply `shadow-card` once to the perimeter. Fixed profile cards keep the same depth on hover. |
| Identity header | 12 px radius and padding, 60 px avatar, 12 px icon-to-text gap. Name 20 / 26 px at 650. Last seen 14 / 20 px, then scope 12 / 16 px. | `profile-identity-bg`, name `text`, labels `text-muted`. If no reliable timestamp exists, omit it. Use an explicit Online label only when the host confirms it. |
| Avatar | 60 px square area for the original themed avatar, 40 px in compact header, 28 px in task/card rows. | Use `profile-avatar-bg`, `profile-avatar-mark`, and `shadow-avatar`. An image failure falls back to the original mark or initials. Avatar remains decorative next to a name. |
| Contact controls | Two equal 40 px tall targets in a 2-column group, 8 px gap, 8 px radius. On a coarse pointer use 44 px. Stack if the available space forces ambiguous wrapping. | Use hover or surface fill with accent only on selected view state. On hover lift no individual control. Text stays `text`, outline icon stays `icon-action`. |
| Browser | A 40 px row, 18 px glyph, one-line title, optional status, and an action. | Collapse optional metadata under title if narrow. “Open” opens a preview when supported. Show Take control inside the preview. |
| Device | Icon column 24 px, text column flexible, trailing 32 px More on fine input. Use a 40 px minimum row and let a long name wrap. | Use `icon-quiet` for the neutral device glyph. Dot is 7 px with a 2 px card outline, anchored to the bottom trailing corner of the glyph. Use `success` for online and `text-subtle` for offline, alongside plain text. |
| Output | 40 px target, 18 px type glyph and an 8 px gap. Use 4 px between rows. Keep trailing action area stable. | Title uses `text`; file glyph uses `icon-quiet`. Hover can fill the row. Equal filenames remain separate entries keyed by output ID and get a date or type label when it disambiguates them. |

For profile actions, show current state and next step. A connected channel can open its approved destination. A service awaiting setup can show Connect. Use the proper provider prompt. On a completed action return to the same profile and update only the affected row. On disconnection show the actual status even if the last task still has an old channel reference. Revoking one device changes its row and affected tasks. Distinguish no outputs from loading and access loss. Hide the output list only when the feature is unsupported. If it is available and empty, use “No outputs yet.” When a result is unavailable, preserve the visible event metadata and replace its action with an access or retry message.

### Profile example

The following static profile pairs with the toolbar in section 15. Place it inside the pane's 16 px inset. The large avatar uses a small abstract mark. Bind actions to the host's approved capabilities before using this example outside a preview.

```html
<aside class="ds-agent-profile" id="fern-profile" aria-label="Fern's profile">
	<header class="ds-agent-profile__identity">
		<span class="ds-agent-avatar" aria-hidden="true"><span></span></span>
		<div class="min-w-0">
			<h2 class="ds-agent-profile__name">Fern</h2>
			<p class="ds-agent-profile__meta">Active yesterday</p>
			<p class="ds-agent-profile__scope">Team workspace</p>
		</div>
	</header>

	<div class="ds-agent-profile__contacts" role="group" aria-label="Contact Fern">
		<button class="ds-agent-contact" type="button">Call Fern</button>
		<button class="ds-agent-contact" type="button">Open team chat</button>
	</div>

	<section aria-labelledby="fern-browser">
		<h3 class="ds-agent-profile__heading" id="fern-browser">Browser</h3>
		<div class="ds-agent-row">
			<span class="ds-agent-row__icon" aria-hidden="true">◎</span>
			<p>Assistant browser</p>
			<button type="button" class="ds-agent-row__action">Open<span class="sr-only"> assistant browser</span></button>
		</div>
	</section>

	<section aria-labelledby="fern-devices">
		<h3 class="ds-agent-profile__heading" id="fern-devices">Devices</h3>
		<div class="ds-agent-row">
			<span class="ds-agent-row__icon" data-connection="online" aria-hidden="true">▣</span>
			<div>
				<p>Studio Laptop</p>
				<p class="ds-agent-profile__scope">Online · This computer · Access allowed</p>
			</div>
			<button type="button" class="ds-agent-row__action" aria-label="Studio Laptop options">More</button>
		</div>
	</section>

	<section aria-labelledby="fern-outputs">
		<h3 class="ds-agent-profile__heading" id="fern-outputs">Recent outputs</h3>
		<ul class="ds-agent-output-list">
			<li class="ds-agent-row">
				<span class="ds-agent-row__icon" aria-hidden="true">▤</span>
				<p>Venue comparison.xlsx</p>
				<button type="button" class="ds-agent-row__action">Open<span class="sr-only"> venue comparison</span></button>
			</li>
			<li class="ds-agent-row">
				<span class="ds-agent-row__icon" aria-hidden="true">▤</span>
				<p>Travel notes.md</p>
				<button type="button" class="ds-agent-row__action">Open<span class="sr-only"> travel notes</span></button>
			</li>
		</ul>
	</section>
</aside>
```

```css
.ds-agent-profile {
	box-sizing: border-box;
	display: grid;
	gap: var(--profile-gap);
	inline-size: 100%;
	max-inline-size: 480px;
	min-inline-size: 0;
	padding: var(--profile-pad);
	border: 1px solid var(--profile-border);
	border-radius: var(--profile-round);
	background: var(--profile-bg);
	box-shadow: var(--shadow-card);
	color: var(--text);
	font: 500 14px / 21px var(--font-ui);
}

.ds-agent-profile p, .ds-agent-profile h2, .ds-agent-profile h3 { margin: 0; }

.ds-agent-profile__identity {
	display: grid;
	grid-template-columns: var(--profile-avatar) minmax(0, 1fr);
	gap: 12px;
	align-items: center;
	padding: 12px;
	border-radius: var(--radius-card);
	background: var(--profile-identity-bg);
}

.ds-agent-profile__name { font-size: 20px; line-height: 26px; font-weight: 650; overflow-wrap: anywhere; }
.ds-agent-profile__meta { color: var(--text-muted); }
.ds-agent-profile__scope { color: var(--text-subtle); font-size: 12px; line-height: 16px; }
.ds-agent-avatar {
	display: grid;
	place-items: center;
	inline-size: var(--profile-avatar);
	block-size: var(--profile-avatar);
	border-radius: 22% 38% 29% 36%;
	background: var(--profile-avatar-bg);
	color: var(--profile-avatar-mark);
	box-shadow: var(--shadow-avatar);
}

.ds-agent-avatar > span {
	position: relative;
	inline-size: 16px;
	block-size: 16px;
	border: 2px solid currentColor;
	border-radius: 50%;
}

.ds-agent-avatar > span::after {
	content: "";
	position: absolute;
	inset-block-start: -6px;
	inset-inline-end: -6px;
	inline-size: 5px;
	block-size: 5px;
	border-radius: 50%;
	background: currentColor;
}

.ds-agent-profile__contacts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

.ds-agent-contact, .ds-agent-row__action {
	min-block-size: var(--profile-row);
	min-inline-size: 32px;
	border: 1px solid var(--control-border);
	border-radius: var(--radius-control);
	padding: 5px 8px;
	color: var(--text);
	background: var(--surface);
	font: inherit;
	cursor: pointer;
}

.ds-agent-contact { background: var(--panel); font-weight: 650; }
.ds-agent-contact:hover, .ds-agent-row__action:hover { background: var(--hover); }
.ds-agent-contact:focus-visible, .ds-agent-row__action:focus-visible {
	outline: 2px solid var(--focus);
	outline-offset: 2px;
}

.ds-agent-profile .ds-agent-profile__heading {
	margin-block-end: 4px;
	color: var(--text-muted);
	font-size: 12px;
	line-height: 16px;
	font-weight: 650;
}

.ds-agent-row {
	display: grid;
	grid-template-columns: 24px minmax(0, 1fr) auto;
	align-items: center;
	gap: 8px;
	min-block-size: var(--profile-row);
	overflow-wrap: anywhere;
}

.ds-agent-row__icon {
	position: relative;
	display: grid;
	place-items: center;
	inline-size: 24px;
	block-size: 24px;
	color: var(--icon-quiet);
}

.ds-agent-row__icon[data-connection="online"]::after {
	content: "";
	position: absolute;
	inset-block-end: 0;
	inset-inline-end: 0;
	inline-size: 7px;
	block-size: 7px;
	border-radius: 50%;
	background: var(--success);
	box-shadow: 0 0 0 2px var(--profile-bg);
}

.ds-agent-output-list { display: grid; gap: 4px; list-style: none; padding: 0; margin: 0; }

@media (pointer: coarse) {
	.ds-agent-profile { --profile-row: 44px; }
}

@media (max-width: 360px) {
	.ds-agent-profile { --profile-pad: 12px; --profile-gap: 12px; --profile-avatar: 48px; }
	.ds-agent-profile__contacts { grid-template-columns: minmax(0, 1fr); }
}
```

### Task, agent, and output card variants

Use one card family for related objects. Every variant shares the perimeter, spacing, and type rules. A nested list inside a card uses flat rows and inherits the parent fill. Hover elevation applies only to single-action cards that are not nested.

| Piece | Expanded anatomy | Example |
|---|---|---|
| Agent identity card | 40 px avatar, name and role, environment and state, one Open details action | “Fern · Assistant · Cloud” with “Working on venue comparison” |
| Delegated runner | 28 px avatar or runner glyph, task title, owning mode, environment, latest event, Open task | “Atlas · Code worker” with “Running focused upload tests · Local worktree” |
| Task handoff | 16 px title, 2–3 lines of context, owner and scope line, secondary Edit or View and a named main action | “Confirm the offsite date” with “Fern · Team workspace”, then “Choose date” |
| Permission or blocked card | Semantic border, status word, concise effect, scope, and a supported recovery | “Device is offline” with “Studio Laptop · Last seen yesterday”, then “View device” |
| Output card | Type icon, title, format or updated time, owner if known, Open in current pane and optional Download | “Venue comparison.xlsx · Spreadsheet · Fern” with “Open” and “Download” |

Agent identity refers to a real profile or a reproducible preview fixture. Use exact environment names from the host. If it cannot name a runner, use the reported role or job title. Use status chips that show which work Chat, Work, Code, or the Assistant owns and what action is next. “Working” uses a quiet progress mark. “Waiting for you” uses warning text and a direct route to the decision. “Completed” is green only after the result is confirmed and still shows the word. For multiple simultaneous agents, render them in the same list and animate only the selected active card's entrance one time. Do not invent additional agents to fill the panel.


## 18. Motion recipes

### Motion budget and timing

Use motion to show where a panel came from, which control changed, or when a result arrived. Keep the text, reading order, and keyboard contract unchanged. Use transforms and opacity for floating surfaces, button glyphs, and small accents. Use measurable size interpolation only for a disclosure that changes the document flow. Panel resizing follows the pointer directly and never animates between drag positions. Design for interruptible input. A second action can reverse or replace a transition in progress.

| Interaction | Enter | Exit or reset | Easing and conditions |
|---|---|---|---|
| Hover and selected icon color | 120 ms color and background | 120 ms | Standard ease. On focus show the ring immediately. |
| Press icon | 80 ms scale 1 to .94 on the icon | 120 ms scale .94 to 1 | Standard ease on press, ease-out on release. Fixed hit area. |
| Popover or overflow | 180 ms opacity 0 to 1, translate 4 to 0 px toward anchor | 120 ms opacity 1 to 0, translate 0 to 2 px away | Ease-out in, ease-in out. Placement determines sign of translation. |
| Tooltip | After 500 ms hover, fade in over 120 ms. For keyboard focus start immediately. | Fade out over 80 ms on blur or leave | Static position. Escape dismisses without moving focus. |
| Sidebar or detail overlay | 240 ms translate 16 to 0 px and fade. Scrim 180 ms | 180 ms translate 0 to 12 px and fade. Scrim 160 ms | Ease-out in, ease-in out. Mirror movement from the actual anchored edge. Use visually hidden or inert states during teardown. |
| Docked panel | Layout snaps to final width, then panel content fades in 160 ms | Content fades only when supported by the host. Layout and scroll anchor restore in the same update. | No interpolation of the transcript width. Open or close ends with the original scroll anchor. |
| Thinking compact row | First token-free waiting display after 180 ms. Fade row in one time over 160 ms if mounted. | Dots removed on first visible output or terminal state. Preserve a persistent activity row if one exists. | Reserve its size. Existing title changes update in place. Use no transition on the timer or when switching quickly between tool labels. |
| Waiting dots | 900 ms cycle, 120 and 240 ms offsets, 3 px rise | Remove promptly at state change. No exit loop. | Ease-in-out. Static three dots and explicit status in reduced motion. See the CSS in section 6. |
| Expanded Thinking or tool activity | 200 ms height change when using a controlled disclosure, and opacity fade | 160 ms height change. A native disclosure may close immediately. | Ease-out in, ease-in out. On reversal start from the current height. Chevron rotates 90 degrees over 140 ms. |
| First visible answer | Existing article gets content in place. A separate status label can settle over 120 ms. | No exit for the article; persist stopped or completed content | No per-token fade, width transition, or bounce. Batch frame updates in the stream renderer. |
| New tool event | 160 ms opacity and 4 px rise for a new grouped event that is currently in view | Existing event settles in place | Ease-out. Do not stagger a replayed batch. Use one announcement per material transition. |
| Card hover | 120 ms color and border | 120 ms | Only an actionable single card lifts by 1 px. Fixed profile panels keep position. Never create a movable target for actions inside a card. |
| Profile card arrival | 160 ms opacity 0 to 1 and 4 to 0 px rise | Instant if the containing pane manages exit, else 120 ms fade | Run on pane entry only. Child rows never appear on a long staged sequence. |
| Assistant avatar first entrance | 360 ms scale .96 to 1 and rotate −2 to 0 degrees | Keep a stable resting state | Ease-out. Do not replay on click, streaming updates, or task changes. A running state uses a stationary ring. |
| Toast | 180 ms opacity and 4 px rise | 120 ms opacity and 2 px drop | Ease-out in, ease-in out. The reading duration begins when visible. Alerts that need action also remain in context. |
| Tab or segmented view | Underline or selected tint changes over 140 ms | Same | Keep selected contrast and focus. Avoid auto-running an expensive request on every arrow key unless the view supports automatic activation. |

An opening overlay receives focus when its interactive content is available. Restore focus on close immediately after the active layer is dismissed, even if a non-interactive visual exit is still present. During the exit, the overlay is inert. Escape, Stop, and Back remain available wherever their context still owns the action. Use the host's transition primitives when they support these rules. Stop CSS animations for offscreen or backgrounded transient indicators when the runtime can track them. End loops on every settled state. No new attention animation solely to tell the user the app is idle.

### CSS for entry, interruption, and reduced motion

The following shared CSS applies only to nodes explicitly mounted with its attributes or classes. Remove an entry attribute when its one-shot animation ends if the same node will be reused. For reversal of a partly visible overlay, restart from its current computed transform and opacity in the host's transition API. The CSS classes below describe uninterrupted entry and exit. If a floating element lives in a mirrored layout, set `--entry-offset` in the actual entry direction. Never apply an independent profile-card exit when the entire panel is already exiting.

```css
.ds-overlay-panel {
	--entry-offset: var(--travel-panel);
	transform-origin: center;
}

.ds-overlay-panel[data-edge="start"] { --entry-offset: calc(0px - var(--travel-panel)); }
[dir="rtl"] .ds-overlay-panel[data-edge="start"] { --entry-offset: var(--travel-panel); }
[dir="rtl"] .ds-overlay-panel[data-edge="end"] { --entry-offset: calc(0px - var(--travel-panel)); }

.ds-overlay-panel[data-state="entering"] {
	animation: ds-panel-enter var(--motion-panel) var(--ease-out) both;
}

.ds-overlay-panel[data-state="exiting"] {
	pointer-events: none;
	animation: ds-panel-exit var(--motion-drawer-exit) var(--ease-in) both;
}

.ds-enter-card[data-enter="true"] {
	animation: ds-card-enter var(--motion-result) var(--ease-out) both;
}

.ds-agent-avatar[data-enter="true"] {
	animation: ds-avatar-enter var(--motion-avatar) var(--ease-out) both;
}

.ds-collapse-panel {
	overflow: hidden;
}

.ds-collapse-panel[hidden] { display: none; }
.ds-collapse-panel > [data-disclosure-inner] { display: flow-root; }
.ds-collapse-trigger { inline-size: 100%; }

@keyframes ds-panel-enter {
	from { opacity: 0; transform: translateX(var(--entry-offset)); }
	to { opacity: 1; transform: translateX(0); }
}

@keyframes ds-panel-exit {
	from { opacity: 1; transform: translateX(0); }
	to { opacity: 0; transform: translateX(calc(var(--entry-offset) * .75)); }
}

@keyframes ds-card-enter {
	from { opacity: 0; transform: translateY(var(--travel-card)); }
	to { opacity: 1; transform: translateY(0); }
}

@keyframes ds-avatar-enter {
	from { opacity: .85; transform: scale(.96) rotate(-2deg); }
	to { opacity: 1; transform: scale(1) rotate(0); }
}

@media (prefers-reduced-motion: reduce) {
	.ds-overlay-panel[data-state],
	.ds-enter-card[data-enter],
	.ds-agent-avatar[data-enter] {
		animation: none;
		transition: none;
		transform: none;
	}
}
```

A framework can drive entering and exiting through a mount state, apply the `inert` attribute on exit, and remove a closed layer after finish. Under reduced motion it must also settle without receiving an animation event. Cancel a scheduled exit if reopened. For body-locking overlays, apply and release scroll lock with the focused modal lifecycle. Use the backdrop and offset rules in [3. App shell](#3-app-shell).

### Controlled Thinking disclosure

Use this example when the app needs measured height animation in both directions. Keep the accessible button and region. The content is still rendered by the existing app and can change independently. Start with the native disclosure in section 16 if the host does not need controlled motion. Use one of the two patterns per run.

```html
<section class="ds-run">
	<button type="button" class="ds-run__toggle ds-collapse-trigger" id="activity-trigger" aria-controls="activity-panel" aria-expanded="false">
		<span class="ds-run__leading" aria-hidden="true">✓</span>
		<span class="ds-run__label">Response activity</span>
		<span class="ds-run__meta">Summary</span>
		<span class="ds-run__chevron" aria-hidden="true">›</span>
	</button>
	<div class="ds-collapse-panel" id="activity-panel" role="region" aria-labelledby="activity-trigger" hidden inert>
		<div data-disclosure-inner>
			<div class="ds-run__body">
				<p class="ds-run__heading">Thinking summary</p>
				<p>Compared the venue quotes and recorded the missing AV fees.</p>
			</div>
		</div>
	</div>
</section>
```

The example function returns a cleanup callback. Call that callback when unmounting or changing the owner. If the browser has no usable animation API, the disclosure toggles immediately.

```js
function bindActivityDisclosure(trigger, panel) {
	const content = panel.querySelector("[data-disclosure-inner]");
	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
	let expanded = trigger.getAttribute("aria-expanded") === "true";
	let animation = null;
	let destination = 0;

	function settle() {
		animation?.cancel();
		animation = null;
		panel.style.removeProperty("height");
		panel.hidden = !expanded;
		panel.inert = !expanded;
	}

	function update(next) {
		const startingHeight = panel.hidden ? 0 : panel.getBoundingClientRect().height;
		animation?.cancel();
		animation = null;
		expanded = next;
		trigger.setAttribute("aria-expanded", String(next));

		if (!next && panel.contains(document.activeElement)) trigger.focus();
		panel.hidden = false;
		panel.inert = !next;
		destination = next ? content.getBoundingClientRect().height : 0;

		if (reduced.matches || !panel.animate || startingHeight === destination) {
			settle();
			return;
		}

		const style = getComputedStyle(panel);
		const duration = parseFloat(style.getPropertyValue(next ? "--motion-expand" : "--motion-collapse"));
		const easing = style.getPropertyValue(next ? "--ease-out" : "--ease-in").trim();
		const current = panel.animate(
			[{ height: startingHeight + "px" }, { height: destination + "px" }],
			{ duration, easing, fill: "both" },
		);
		animation = current;
		current.addEventListener("finish", () => {
			if (animation === current) settle();
		}, { once: true });
	}

	const onClick = () => update(!expanded);
	const onPreferenceChange = () => { if (reduced.matches) settle(); };
	const observer = new ResizeObserver(() => {
		if (expanded && animation && Math.abs(content.getBoundingClientRect().height - destination) > 1) {
			update(true);
		}
	});

	settle();
	trigger.addEventListener("click", onClick);
	reduced.addEventListener("change", onPreferenceChange);
	observer.observe(content);
	return () => {
		trigger.removeEventListener("click", onClick);
		reduced.removeEventListener("change", onPreferenceChange);
		observer.disconnect();
		settle();
	};
}
```

The controlled example expects the CSS tokens and template above to be present. Use the duration tokens in milliseconds. The resize observer only retargets a currently opening panel. After motion, the region has no fixed height and can grow naturally. During close the region is inert and focus stays on the toggle. When reducing motion during an animation, resolve immediately to the requested state.

### Verify motion as behavior

| Scenario | Expected evidence |
|---|---|
| Open, close, open quickly | State ends open, chevron or toggle is correct, no stale finish event closes it, Tab reaches disclosure actions. |
| Arriving event during expansion | Body retargets to fit new content. Scrolling earlier messages stays anchored. |
| Stop before first token | Dots vanish at authoritative Stop. Partial progress remains visible if applicable. |
| Response emits many deltas | Text updates in the same article. No repeated entry bounce or scroll jump when the user is reading earlier text. |
| Toggle reduced motion mid-flight | Focus and selected state remain correct. Opening or closing settles without relying on a transition event. |
| Open profile, change device access, close | First opening uses one panel entrance. Only the data in the changed row updates. Focus goes back to the original toolbar control. |
| Reopen an old run or assistant task | Activity renders fully visible without a staggered replay. No current loops for settled work. |
| Switch theme during hover or load | Icon roles, surface roles, and active markers settle to the selected theme. Avoid a global theme-transition on all elements or on first paint. |

## 19. Component examples and OpenCode build order

### Baseline fixtures

Use these example combinations as reusable component states. A standalone preview route can take a fixture name and theme, with a clearly labeled Demo state. The production route uses real capabilities. Verify each fixture independently so a broken scenario cannot pass because it reuses a settled visual state.

| Fixture name | Contents and expected UI |
|---|---|
| `chat-empty` | Centered desktop heading, a focused-capable empty composer, three suggestions, no Stop or transcript controls. On a 390 px device the composer moves to the bottom. |
| `activity-thinking-collapsed` | Same user prompt and compact Thinking row as expanded fixture. Start the waiting dots after 180 ms. No body is reachable until opened. |
| `activity-thinking-expanded` | The expanded public Thinking summary and two completed activity rows. A third row updates during opening. |
| `activity-complete` | Delivery title, four events, a ready artifact, settled answer, and secondary actions. Open and close disclosure after the answer is laid out. |
| `activity-no-summary` | One accessible activity list and no empty summary heading. A pure wait with no details has no disclosure. |
| `chat-stopped` | Assistant wrote one sentence before stopping. No animation remains. Partial text, stopped status, and a valid action are readable. |
| `assistant-profile` | Fern, active timestamp, two contact buttons, browser, one online local device, two outputs. Check spacing, text wrapping, and action order at 1440 and 390 px. |
| `assistant-offline` | Device card says Offline. Workspace still has a cloud browser when allowed. Last-seen information matches fixture data. |
| `assistant-agents` | Fern delegated a task to Atlas. Fern is available for replies, Atlas is waiting for a decision, and a previous task has a downloadable result. |
| `code-review` | One clean repo and one active worktree. Selected changed file, inline comment, terminal tab, test completion, and one pending approval in a different turn. |
| `toolbars-reduced-motion` | All toolbar states are reachable from keyboard, cards enter instantly, static dots still indicate pending, no transforms on press. |

### Composer with primary action

Copy this markup for the basic toolbar structure, then bind the form to an actual submit handler. Turn off Send when the draft is blank or a required attachment is unfinished. For an active run replace the submit action with a separately wired `type="button"` Stop and keep its square target. Keep this visible field label for the form's accessible name. The icon is decorative and the action has its own label.

```html
<form class="mx-auto w-full min-w-0 max-w-[var(--reading-width)] rounded-ui-composer border border-app-input bg-app-card p-3 text-app-ink">
	<label for="message-draft" class="sr-only">Message</label>
	<textarea id="message-draft" rows="1" placeholder="Ask a follow-up" class="block min-h-6 w-full resize-none bg-transparent px-1 py-1 font-product text-base text-app-ink outline-offset-2"></textarea>
	<div class="mt-2 flex flex-wrap items-center gap-2">
		<button type="button" class="min-h-9 rounded-ui px-2 text-sm font-semibold text-app-muted hover:bg-app-hover">
			Attach
		</button>
		<button type="button" class="min-h-9 rounded-ui px-2 text-sm font-semibold text-app-muted hover:bg-app-hover" aria-expanded="false">
			Standard
		</button>
		<button type="submit" class="ms-auto grid size-9 place-items-center rounded-ui bg-app-action text-app-on-action hover:bg-app-action-hover active:bg-app-action-pressed disabled:bg-[var(--disabled-fill)] disabled:text-[var(--disabled-text)]" aria-label="Send message" disabled>
			<span aria-hidden="true">↑</span>
		</button>
	</div>
</form>
```

### Empty, setup, and pending states

The same space can hold an absent result or a recovering operation. These examples show the right action instead of filling empty space with a false completion.

```text
No outputs yet
Files Fern creates will appear here.
[Open conversation]

Connecting team chat…
Keep the profile open to finish connecting.
[Cancel connection]

Device is offline
Studio Laptop · Last seen yesterday
[View device]

Upload failed
venue-quotes.pdf · Connection lost
[Retry upload] [Remove]
```

For a live card with status updates, keep action buttons outside the region that announces status. Use text above the button to explain pending and failure. With no action available, simply display the true state. A Demo fixture can expose toggle buttons for setting state that the production route never renders.

### Reviewable handoff for an implementing agent

| Step | Agent work | Evidence before advancing |
|---|---|---|
| 1. Inventory | Find the application's existing shell, styles entry, composer, event reducer, profile pane, and test scripts. Identify which of the requested views has a real adapter. | List real file paths, entry routes, and statuses. Read the current project's instructions. |
| 2. Token layer | Add roles and utility aliases without duplicating light or dark hex values. Preserve existing user preferences and webview behavior. | Compile v4 if used. Inspect rendered `bg-app-card`, `text-app-muted`, focus, and active colors in both themes. |
| 3. Component layer | Build icon controls, toolbar, disclosure, profile card, card rows, and empty states on the existing UI components. Use one example fixture per visual state. | Open and close an example disclosure in keyboard and pointer flows. Confirm profile at 390 px and on desktop without horizontal overflow. |
| 4. Event binding | Connect workflow components to actual status, tool activity, public summaries, authenticated asset URLs, and supported operations. | Replay the example run with synthetic events, then exercise applicable live workflows. Confirm stopped and failed states retain partial results. |
| 5. Motion and a11y | Apply the motion table and use reduced motion, focus restore, and stable scroll anchors. | Inspect settling after rapid toggles and a reduced-motion change. Check end-to-end actions and document any real capability gap. |
| 6. Delivery | Run project checks and use the walkthroughs in section 13 and motion checks in section 18. | Report which states were live, which were fixture-driven, and what moved to the app's unavailable path. |

Do not start adding new layouts or package dependencies until the existing matching components have been checked. If the app already has a button, dialog, or provider adapter that meets the contract, extend it in place. Match the geometry and roles in the sample while adapting ARIA, routing, event libraries, and lifecycle ownership to the host. Keep behavior and appearance together in the component stories or tests that already exist.

## 20. Sources

The reference links distinguish publicly documented product behavior from the original values and fixtures in this file. Check your installed version and provider capabilities when using a rollout-dependent feature.

| Reference area | Public sources |
|---|---|
| Current ChatGPT web, desktop, and mode boundaries | [ChatGPT web][s-web] · [ChatGPT desktop app][s-desktop] · [ChatGPT Work and Codex][s-work] · [ChatGPT release notes][s-release] |
| Conversation navigation and privacy | [Search][s-search] · [ChatGPT Projects][s-projects] · [Temporary chat][s-temporary] · [Data controls][s-data] |
| ChatGPT output and media | [ChatGPT capabilities][s-capabilities] · [Files and audio][s-files] · [Original Canvas announcement][s-canvas] · [Voice mode][s-voice] · [Deep research][s-research] |
| Desktop features and settings | [Windows app][s-windows] · [Settings][s-settings] · [Commands][s-commands] · [Changelog][s-changelog] · [Scheduled tasks][s-schedules] |
| Code environments and tools | [Modes][s-environments] · [Local environments][s-local] · [Worktrees][s-worktrees] · [Code review][s-review] · [Terminal][s-terminal] · [Developer settings][s-developer] · [Troubleshooting][s-troubleshooting] · [Remote connections][s-remote] |
| Dots | [Overview][s-dots] · [Getting started][s-dot-start] · [Tasks and memory][s-dot-tasks] · [Computers and apps][s-dot-computers] · [Controls][s-dot-controls] |
| OpenCode handoff | [OpenCode instructions][s-opencode] |
| Tailwind CSS v4 | [Theme variables][s-tailwind-theme] · [Dark mode][s-tailwind-dark] · [Class detection][s-tailwind-scan] · [Vite][s-tailwind-vite] · [PostCSS][s-tailwind-postcss] · [CLI][s-tailwind-cli] · [Compatibility][s-tailwind-compat] |
| Accessibility | [WCAG 2.2][s-wcag] |

[s-web]: https://chatgpt.com/
[s-desktop]: https://learn.chatgpt.com/docs/app
[s-work]: https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex
[s-release]: https://help.openai.com/en/articles/6825453-chatgpt-release-notes
[s-search]: https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt
[s-projects]: https://help.openai.com/en/articles/10169521-projects-in-chatgpt
[s-temporary]: https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt
[s-data]: https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt
[s-capabilities]: https://help.openai.com/en/articles/9260256-chatgpt-capabilities-overview
[s-files]: https://help.openai.com/en/articles/8555545-uploading-files-and-audio-to-chatgpt
[s-canvas]: https://openai.com/index/introducing-canvas/
[s-voice]: https://help.openai.com/en/articles/20001274-chatgpt-voice
[s-research]: https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt
[s-windows]: https://learn.chatgpt.com/docs/windows/windows-app
[s-settings]: https://learn.chatgpt.com/docs/reference/settings
[s-commands]: https://learn.chatgpt.com/docs/reference/commands
[s-changelog]: https://learn.chatgpt.com/docs/changelog
[s-schedules]: https://learn.chatgpt.com/docs/automations
[s-environments]: https://learn.chatgpt.com/docs/environments/modes
[s-local]: https://learn.chatgpt.com/docs/environments/local-environment
[s-worktrees]: https://learn.chatgpt.com/docs/environments/git-worktrees
[s-review]: https://learn.chatgpt.com/docs/code-review
[s-terminal]: https://learn.chatgpt.com/docs/integrated-terminal
[s-developer]: https://learn.chatgpt.com/docs/developer-settings
[s-troubleshooting]: https://learn.chatgpt.com/docs/reference/troubleshooting
[s-remote]: https://learn.chatgpt.com/docs/remote-connections
[s-dots]: https://learn.chatgpt.com/docs/dots
[s-dot-start]: https://learn.chatgpt.com/docs/dots/getting-started
[s-dot-tasks]: https://learn.chatgpt.com/docs/dots/tasks-and-memory
[s-dot-computers]: https://learn.chatgpt.com/docs/dots/computers-and-apps
[s-dot-controls]: https://learn.chatgpt.com/docs/dots/controls
[s-opencode]: https://opencode.ai/docs/instructions/
[s-wcag]: https://www.w3.org/TR/WCAG22/
[s-pets]: https://learn.chatgpt.com/docs/pets
[s-share]: https://help.openai.com/en/articles/7925741-sharing-conversations-and-scheduled-tasks-in-chatgpt
[s-images]: https://help.openai.com/en/articles/11084440-images-in-chatgpt
[s-library]: https://help.openai.com/en/articles/20001052-using-library-to-manage-files-in-chatgpt
[s-plugins]: https://learn.chatgpt.com/docs/plugins
[s-slash]: https://learn.chatgpt.com/docs/app/slash-commands
[s-gpts]: https://help.openai.com/en/articles/8554397-creating-and-editing-gpts
[s-tailwind-theme]: https://tailwindcss.com/docs/theme
[s-tailwind-dark]: https://tailwindcss.com/docs/dark-mode
[s-tailwind-scan]: https://tailwindcss.com/docs/detecting-classes-in-source-files
[s-tailwind-vite]: https://tailwindcss.com/docs/installation/using-vite
[s-tailwind-postcss]: https://tailwindcss.com/docs/installation/using-postcss
[s-tailwind-cli]: https://tailwindcss.com/docs/installation/tailwind-cli
[s-tailwind-compat]: https://tailwindcss.com/docs/compatibility
