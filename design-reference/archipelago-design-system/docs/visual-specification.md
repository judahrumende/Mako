# Archipelago — Agent Workspace Design System

> Dense, quiet chrome around active work. An amber ring shows live execution. Compact source links and a persistent right pane keep the evidence one click from the conversation.

**Dark theme**  
**Compact desktop density and touch-sized mobile controls**  
The supplied Orca Bots screenshot is the primary visual reference.  
The target project is the Automaton clone, branded Archipelago.

The left sidebar answers **who is working**. The center shows **what happened and why it matters**. The right sidebar answers **what needs attention and where the evidence lives**. Keep all three visible on a wide display. The interface can show several jobs, tool events and source references in one view because they use a consistent row rhythm and share the same status language.

![Archipelago desktop workspace example](workspace-example.png)

[Open the interactive preview](../preview.html) · [See component examples](component-examples.png) · [CSS tokens](../styles/tokens.css) · [Tailwind v4 entry point](../styles/tailwind.css) · [Component CSS](../styles/components.css) · [Bot avatar assets](../assets/README.md)

## Reference detail

| Part of the reference | Screenshot observation at approximately half scale | Archipelago interpretation |
|---|---|---|
| Frame | 2,536 × 1,578 raster. Coordinates are consistent with a 1,268 × 789 logical view | Treat the scale as an estimate. Use responsive layout dimensions rather than raster coordinates. |
| Left sidebar | First divider near x=542, roughly 271 logical px. Neutral charcoal `#2a2a2a`, search well `#353535`, selected bot `#403f3f` | 272 px charcoal sidebar at the reference viewport, with the sampled search fill and selected row |
| Center | Main divider near x=1,761. About 610 logical px for the center at the pictured width. Dominant canvas `#151515` | Dedicated reading column with a 744 px cap, activity rows and plain assistant prose |
| Right sidebar | About 388 logical px on `#171717`. Home, Connectors, Chats and Files sit above a bot header and grouped task list. | Approximately 386 px at the reference viewport, with an added Sources tab and a bot header beneath the tabs |
| Tabs | Active top tab `#232323` with an underline approximately 2 logical px in `#f0f0f0` | White active underline in the center, filled selected tab on the right, and separate scrollable strips |
| Bottom areas | Composer well `#1e1e1e`, owner bubble `#252525`, and about 25 logical px of global status | Sticky neutral composer, separate context line, and a 24 px status bar with Claude Code and Codex usage |
| Status colors | Sampled interiors include `#e2b53e` amber, `#e87b35` orange and `#a0ecb1` mint | Distinct load, attention and completion roles. Pair each color with a shape and accessible text. |
| Avatars and chrome | Small illustrated agent avatars give each bot a distinct identity. Desktop traffic lights and a cursor highlight appear in the image. | Use a saved avatar or a tinted identity tile. Native window controls belong to the host. The pointer highlight has no UI token. |

Colors for the visible shell, typography, chips and key marks come from flat pixel samples. Interaction-only roles and states outside the captured frame use nearby reference tones. The preview also uses the reference demo’s Geist font and SF Mono fallback stack.

## Tokens — Colors

The 12 December activity card supersedes the earlier pixel samples above for colour and elevation. Use the [current card reference](../../library/activity-card.png) and [series mapping](../../../DESIGN.md) for dashboard work.

Each role is a CSS custom property in `tokens.css`. Tailwind aliases refer to the same values. Use `bg-ac-canvas`, `text-ac-body`, `border-ac-line`, and similar role-based utilities.

| Role | Value | Custom property | Use |
|---|---|---|---|
| Canvas | `#0d0f13` | `--ac-canvas` | Conversation and reading area |
| Sidebar | `#16191e` | `--ac-sidebar` | Left navigation, agent tree, and projects |
| Inspector | `#191c21` | `--ac-inspector` | Right task and source pane, footer |
| Composer | `#232528` | `--ac-surface` | Message field and source preview well |
| Search | `#32353b` | `--ac-raised` | Raised search control |
| Hover | `#30343b` | `--ac-hover` | Neutral feedback for rows and buttons |
| Selected bot | `#394352` | `--ac-selected` | Selected bot row interior |
| Selected outline | `#6c7583` | `--ac-control` | Selected bot outline and floating pane edge |
| Owner message | `#292d34` | `--ac-owner` | Right-aligned user reply |
| Hairline | `#33373d` | `--ac-line` | Main column rules and tab dividers |
| Left divider | `#2a2f36` | `--ac-nav-line` | Navigation and Projects rules |
| Window backdrop | `#090b0e` | `--ac-window` | Backdrop surrounding workspace |
| Composer and bubble edge | `#383c43` | `--ac-edge` | Soft shape outline |
| Chip | `#2b2f36` | `--ac-chip` | Inline source and task pill |
| Chip on owner reply | `#373b44` | `--ac-chip-owner` | Referenced task inside a user reply |
| Code background | `#191c21` | `--ac-code` | Inline code well |
| Code and reply ink | `#dadada` | `--ac-code-ink` | Inline code, user reply, and strong emphasis |
| Selected tab | `#232528` | `--ac-tab` | Active work tab background |
| Inactive tab strip | `#181b20` | `--ac-tab-idle` | Open work tab strip and footer |
| Primary ink | `#f0f0f0` | `--ac-ink` | Active tabs, titles and key values |
| Transcript text | `#c8cbd1` | `--ac-body` | Assistant prose and entity link text |
| Secondary | `#acacac` | `--ac-muted` | Metadata, icons, time and inactive control text |
| Quiet | `#9ca3af` | `--ac-quiet` | Activity verbs, group labels and placeholder |
| Active accent | `#f0f0f0` | `--ac-accent` | White active tab line and optional high-emphasis action |
| Active accent hover | `#dadada` | `--ac-accent-hover` | Alternate bright foreground |
| On bright action | `#171717` | `--ac-on-accent` | Dark label on a filled bright action if needed |
| Focus | `#6298ff` | `--ac-focus` | Keyboard outline for dark controls |
| Composer action | `#343940` | `--ac-send` | Neutral circular send or add-note control |
| Composer action hover | `#424953` | `--ac-send-hover` | Hover feedback on the arrow control |
| Composer action ink | `#acacac` | `--ac-send-ink` | Arrow glyph |
| Working | `#f6cb73` | `--ac-working` | Live open ring |
| Attention | `#ff9863` | `--ac-attention` | Solid owner-attention mark |
| Success | `#88deb0` | `--ac-success` | Completed check |
| Waiting | `#ac91fa` | `--ac-waiting` | Static waiting clock |
| Failed | `#ff838c` | `--ac-failed` | Confirmed failed state |
| Neutral status | `#acacac` | `--ac-neutral` | Planned, queued and cancelled marks |
| Source | `#54cbe1` | `--ac-source` | Cyan origin icon |
| Change | `#ac91fa` | `--ac-change` | Violet pull request or change icon |
| Usage meter | `#54cbe1` | `--ac-meter` | Usage segment |
| Usage meter track | `#363b43` | `--ac-meter-track` | Remaining usage track |
| Claude Code mark | `#d97757` | `--ac-claude` | Orange provider mark from the public reference |
| Avatar backplate | `#22262c` | `--ac-avatar-badge` | Dark underlay for the small working ring |
| Avatar ink | `#20324f` | `--ac-avatar-ink` | Deep blue on illustrated avatar roles |
| Window close | `#ff5f57` | `--ac-window-close` | Red desktop window cue |
| Window minimize | `#ffbd2e` | `--ac-window-minimize` | Amber desktop window cue |
| Window zoom | `#28c840` | `--ac-window-zoom` | Green desktop window cue |
| Bot avatar fills | `#b0dff0` / `#bbdbf2` / `#b6dff3` / `#b0dff0` | `--ac-avatar-green` / `-blue` / `-peach` / `-violet` | Stable cool backplates for the original bot illustrations |

### Surfaces and elevation

| Level | Surface | Treatment |
|---|---|---|
| 0 | Canvas | Default background. Assistant text sits directly here. |
| 1 | Sidebars | Separate fills and a 1 px rule. The navigation column is visibly lighter than the center. |
| 2 | Cards and composer | Charcoal surface, 14 px corners and soft drop shadow. Keep rows flat inside. |
| 3 | Menus, command search and modal drawers | `--ac-float` = `0 16px 48px rgb(0 0 0 / 52%)`, with `--ac-scrim` for modal surfaces. |

The white underline carries active selection in the work tabs. The circular composer action is neutral gray. Use color on the small run and provider marks, such as amber for active work, orange for Claude Code or attention, mint for completion, and violet for a linked change.

## Tokens — Typography

Use **Geist Variable** and the reference’s `0.01em` tracking for workspace UI and conversation. The preview embeds the Geist font used by Orca’s public demo. Use **SF Mono** where available for code, technical paths, and worker durations. The exported stack falls back through SFMono-Regular, Menlo and other system monospace fonts. Use tabular digits for timing and quotas.

| Role | Size / line at 100% | Weight | Token | Usage |
|---|---|---|---|---|
| Caption | 12 / 16 px | 400–500 | `--ac-caption`, `--ac-caption-line` | Time, count, source metadata, origin |
| UI | 14 / 20 px | 400–600 | `--ac-ui`, `--ac-ui-line` | Rows, tabs, prompts and buttons |
| Reading | 14 / 23 px | 400, 600 emphasis | `--ac-prose`, `--ac-prose-line` | Assistant output, report summaries, longer user replies |
| Panel heading | 14 / 18 px | 600–700 | `--ac-heading`, `--ac-heading-line` | Agent, detail pane and short page titles |
| Code | About 12 / 20 px | 400 | `--ac-mono` | Inline code and logs. Preserve underlying copyable text. |

Labels are sentence case. Keep the same 0.01 em tracking across the body and workspace headings.

## Tokens — Spacing, shape and motion

| Role | Value | Token |
|---|---|---|
| Base unit | 4 px | `--ac-unit` |
| Steps | 4, 8, 12, 16, 20, 24, 32, 40 px | `--ac-space-1`, `-2`, `-3`, `-4`, `-5`, `-6`, `-8`, `-10` |
| Icon | 14 px | `--ac-icon` |
| Ticket mark | 10 px | `--ac-ticket-mark` |
| Avatar | 36 px list and inspector | `--ac-avatar`, `--ac-avatar-lg` |
| Standard row | 30 px standard | `--ac-row` |
| Coarse pointer target | 44 px minimum | `--ac-touch` |
| Radius | 8 px control / 14 px pane card / 14 px composer / 999 px chip | `--ac-r-control`, `--ac-r-panel`, `--ac-r-composer`, `--ac-r-pill` |
| Hairline and focus | 1 px / 2 px | `--ac-hairline`, `--ac-focus-width` |
| Hover / disclosure / drawer | 120 ms interaction, up to 180 ms entry for optional panel motion | `--ac-fast`, `--ac-panel-enter`, `--ac-ease` |
| Working ring | 900 ms linear rotation | `--ac-spin` |

The preview uses immediate field and pane transitions. The motion tokens are available when adding transitions to production controls.

## Layout

| Region | Default geometry | Scroll behavior |
|---|---|---|
| Global header | 36 px, `--ac-header` | Fixed at the frame edge |
| Left navigation | 240–304 px on wide screens, 272 px expanded in two-column mode, and a 64 px rail | Agent and shortcut list scrolls independently. Projects and utility area anchor low. |
| Work tabs | 36 px in preview | Horizontal scrolling. Selected tab stays in view. |
| Transcript | Centered up to 744 px, `--ac-reading`, with a 16–32 px inset | Owns vertical scroll. Follow streaming output only when the reader is near the bottom. |
| Composer | Same reading width, 8–14 px pad and 14 px radius | Pinned beneath the transcript. Draft and references stay in place while the inspector changes. |
| Inspector | 336–440 px on wide screens, approximately 386 px at 1268 px | Stable header and tabs, independently scrollable panel content |
| Global status | 24 px, `--ac-statusbar` | Fixed, with real counters at left and host or connection state at right |

At **1200 px and up**, dock all three panes. At 1268 px the screenshot-based columns are approximately 272, 610 and 386 px. At **1100–1199 px**, keep expanded navigation and open context in a right drawer. At **768–1099 px**, collapse the left into a labeled icon rail and preserve a context drawer. **Below 768 px**, the transcript gets the screen and both sidebars become modal drawers. Add a visible control for each drawer, preserve selected IDs across the change, and restore focus when dismissing it. At desktop zoom these same CSS-width rules apply. Wide code, logs and tables contain their own horizontal scroll.

## Components

### Left sidebar

| Element | Visual and behavior |
|---|---|
| Window / workspace header | Consistent title with optional Back/Forward when history exists. Give icon-only controls accessible names. The three decorative window dots echo desktop chrome in the wide preview. |
| Search | Neutral raised 36 px well, 16 px icon, text label and platform shortcut. Open one search dialog for routes, agents and authorized recent work. |
| Tasks and Automations | Stable destination rows. Task count reflects actual pending work. The automation surface shows schedule or trigger with the next run when known. |
| Agent section | Collapsible group in production with quiet search, filter or add controls where supported. Confirmed empty fleet uses the existing `Set up an agent` CTA via `/agents/new`. |
| Agent row | 48 px overall, 36 px avatar, name on the first line and activity summary on the second. Give the selected row an outline plus fill. Counts and timestamps sit in a fixed-width trailing slot. |
| Child row | Indent 16–24 px with optional branch line. Show Home chat, delegated workers and connector threads using their own icon and state. A finished worker keeps a check while the parent may still work. |
| Projects and utilities | Bottom group with a collapsed Projects summary, optional filesystem controls, and Settings/Help only where linked. |
| Keyboard | Native navigation landmarks and buttons are enough for a short nested list. If a true tree widget is used, implement the complete tree keyboard pattern. |

### Work tabs and context tabs

Work tabs identify open chats, runs or threads. Context tabs switch the view of the same subject. Use a 2 px active line, semibold active text and stable tab order. A working mark can sit beside a title. A visible unread dot needs an accessible equivalent and remains independent of a running count.

Use native buttons with `role="tab"` inside a labeled `role="tablist"`. Set roving `tabindex`, `aria-selected`, `aria-controls`, and the active panel’s `aria-labelledby`. Arrow keys move between tabs, Home and End go to the edges, and focus remains visible. The preview automatically activates local panels on focus movement. For slower panels, move focus with arrows and activate with Enter or Space. In the product, close a work tab without cancelling its run. Restore focus to a neighbor and keep drafts under their own conversation IDs.

### Assistant transcript and complex work

| Element | Specification |
|---|---|
| Origin label | 12 px metadata with one recognizable icon. Examples include scheduled rule, incoming issue, chat thread and uploaded file. Include the actual named trigger when recorded. |
| Assistant response | Plain 14/23 px text on canvas. Use paragraphs, short code spans, meaningful headings and inline source references. |
| Activity row | One verb, one entry point and optional time. Example `Started` + worker reference or `Linked` + pull request chip + task chip. Wrap chips between items. Leave full timestamps and IDs available in detail. |
| Running disclosure | Show a compact `Working for 1m 42s` line where a timer is available. As the phase changes, update a stable status node with plain copy such as Reading files, Waiting for review, or Responding. |
| Completed disclosure | `Worked for 6m 12s` with a chevron, then a divider. Expand to recorded steps, sources or tool output. Preserve expanded state when the run settles. |
| Workspace failure | Show the failed action, original scope and concise cause. Offer Retry or Open log only when those actions exist. Leave any partial result visibly labeled. |
| Owner reply | Right aligned, max width 80–88%, padded 12–16 px, 14 px radius. Put the linked task or quoted target above the reply when it matters. |
| Active review | Use the orange review mark and a direct action such as Review comparison. The linked detail shows the proposed action and consequence from the recorded request. |

Public progress labels and tool outcomes are suitable for the user’s activity log. Display a provider-supplied public summary only where the product exposes one. Deduplicate repeated events and preserve stable IDs. One listener or announcer can communicate meaningful transitions, with no announcement for spinner frames or timer ticks.

### Running, waiting and completion marks

| State | Shape and color | Label and runtime rule |
|---|---|---|
| Running | 10 px, approximately 2 px amber open ring, clockwise | **Working**. Animate while recorded execution is active. |
| Waiting | Static lavender clock | **Waiting** + reason, if known. A review, deploy or missing input may hold work. |
| Attention | Static orange bell or filled marker | **Needs you** + required decision. |
| Queued | Static neutral hollow ring | **Queued**. Give start conditions only when available. |
| Planned | Static neutral dashed ring | **Planned**. A defined task may have no execution ID. |
| Completed | Static mint circled check | **Completed** + outcome or duration when available. |
| Cancelled | Static muted slash or minus-circle | **Cancelled**. Include initiator or cause if recorded. |
| Failed | Static red cross circle | **Failed** + action. |
| Stale or unknown | Gray static mark | **Status unavailable**, with last confirmed time if known. |
| Unread | Small neutral dot | **Unread**. Keep read and work status independent. |

Animate one foreground mark per visible row. When a mark is offscreen, pause it if the list is long or already virtualized. In reduced motion the open ring stays still and labeled. On completion use the same slot and replace the ring with a static check, so the title and selection remain stable.

Use a neutral spinner with the enclosing label **Loading sources** or **Opening file** for an ordinary data request. The working ring is reserved for agent execution. Use progress meters only when a real total is known, such as completed files out of a recorded batch.

### Runner identity, model, and work receipts

Use the Claude Code sunburst and Codex/OpenAI knot as small runner marks. Keep those marks beside the worker name in the left tree, next to the corresponding event in the conversation, and beside each footer usage meter. Show the model and effort in the composer control and on expanded work receipts. Runner identity, work state, elapsed time, and usage are separate fields. A completed Codex worker can show its provider mark, a check, `GPT-5.4 · High`, and `2m 41s` while the parent bot still has active work.

The preview’s picker switches the displayed model for the current fixture chat. The expanded **Worked for 6m 12s** row shows both workers and their individual times. It keeps the worker’s historical model when the composer selection changes.

### Sources and reference chips

A **reference chip** opens an entity, such as a task, run, chat, file or pull request. A **source row** shows what the evidence is and its access or use in the run. A source can also appear as a chip in the exact sentence or event that used it. The right pane collects the source details and keeps the transcript in place.

| Case | Compact label | Expanded row |
|---|---|---|
| Uploaded input used in a run | File icon + `Supplier quote · Q-184.csv` | Title, type, safe file path or attachment ID, relevant range or row count, and recorded use |
| Discovery result | Globe + `Freight rates · November` | Domain and provider, supplied snippet if available, discovery time, and **Read unverified** |
| Verified read | Document icon + short page title | Domain or file label, verified access time, relevant excerpt or section, and an authorized open action |
| Generated artifact | File or diff icon + `Comparison draft` | Artifact type, owner run, draft/ready status and preview or download when available |
| Linked issue or PR | Issue / change icon + human-readable ID | Entity title, record ID and state, provider, and an authorized destination |
| Pending / blocked / stale | Neutral or locked mark + visible status | **Loading sources**, **Access required**, **Source unavailable**, or **Last confirmed** as applicable. Keep saved evidence visibly dated. |

Use native links for navigation. Use a button for a local preview. Opening a source keeps the active transcript, draft, list position and containing panel. Keep the exact title available after visual truncation. Carry source kind, opaque ID, owning run, title, provider or domain, recorded time, access/use state and optional excerpt. Deduplicate by canonical ID within that run. A generated output becomes a source for a later run only when that use is recorded. The current project's discovery adapter already distinguishes results from verified page access.

### Right sidebar

The agent header carries a 36 px illustrated avatar, the agent name and a verified presence summary. Optional controls manage filters, settings or related views with real destinations.

| Tab | Contents |
|---|---|
| Home | `Needs you`, `In progress`, `Planned`, `Closed`, `Automations` in that order. Hide empty groups or show a useful scoped empty state. |
| Sources | Current run or thread’s cited, accessed or discovered records, with provenance. |
| Connectors | Connection name, configured scope and real connection state. |
| Chats | Threads owned by the active agent or project with timestamp and origin. |
| Files | Inputs and outputs with recorded readiness, details and authorized open actions. |

Use a short group heading and a caret. Inside, align each row as **status → ID → flexible title → unread marker, if present → time**. Give 30 px rows room to grow. Closed items can use muted title text and a Show more disclosure when there are hidden records. Use **Needs you** ahead of routine activity when there is a real decision. Automations use a calendar for scheduled work and a bolt for event triggers, with trigger or next run trailing.

### Composer and status bar

The composer supports a multiline draft, context references, and a single filled primary action. Host-supported attachments, mentions, commands, model and effort selection, voice input, Stop and Retry use compact controls along the bottom. Keep the capability matrix honest. A preview without a backend can add an in-memory note and open fixture references. A live app can submit a message only through its existing send route. Keep draft text on failure and restore focus to the field after the result.

Beneath the composer, a quiet context line shows the active host, project and folder when known. The global status bar stays separate. Put named usage meters on the left and machine/connection and host count on the right. For unknown usage, provide an unavailable label. A meter needs a meaningful name and textual value.

## Example journeys

1. **Supervisor checks concurrent work.** Coral shows two active jobs in the left tree. Clicking a worker moves the center to its tab and keeps the navigation hierarchy. In the home chat, expand **Worked for 6m 12s** to read the recorded steps.
2. **Reviewer traces a claim.** Select **View both** in the source strip. The right pane presents the supplied CSV and the discovered rate sheet. Open the sheet preview to see the read-unverified status, then press Escape to return.
3. **Owner opens a decision.** Select **Review the freight assumptions** in Home. The detail shows the decision context and the linked comparison draft. The fixture illustrates the pending decision and its supporting document.
4. **Phone user checks context.** Open the labeled context button. Switch to Files, open an input, then dismiss the topmost layer. The active chat and draft remain in the center.

![Visual examples of palette, status marks and sources](component-examples.png)

## Implementation examples

### Plain CSS

Load the three-layer system with token values and standard CSS class hooks. Load Geist separately when you use the partials directly. The standalone preview already embeds it.

```html
<link rel="stylesheet" href="./tokens.css">
<link rel="stylesheet" href="./components.css">

<main class="ac-scope" data-workspace-theme="dark">
  <p role="status" aria-atomic="true">
    <span class="ac-status" data-state="running">
      <span class="ac-mark ac-spinner" aria-hidden="true"></span>
      Working
    </span>
  </p>

  <details>
    <summary>Worked for 6m 12s</summary>
    <ol>
      <li>Loaded two supplied CSVs.</li>
      <li>Matched 18 rows by SKU.</li>
      <li>Flagged the fuel surcharge for review.</li>
    </ol>
  </details>
</main>
```

In a live view, keep the `role="status"` element mounted and update its content on phase changes. Rows that repeat the same job can use a decorative ring and an accessible row label while the primary live region announces the status.

### Tailwind CSS v4

Keep the `styles/` directory together with the sibling `assets/` directory. Use `styles/tailwind.css` as a standalone entry or import `styles/plain.css` and `styles/theme.css` into an existing Tailwind entry. Theme aliases use `@theme inline` so a scoped override of an `--ac-*` property reaches the generated utility. If dashboard templates are outside your source scan, add an `@source` path for them. [Tailwind theme variables](https://tailwindcss.com/docs/theme)

```sh
npm ci
npm run build
```

The snippet below shows the parts of the shipped entry that connect surface, typography and dimensions to the tokens. The generated `styles/theme.css` file includes the full mapping.

```css
@import "tailwindcss";
@import "./tokens.css";
@import "./components.css";

@theme inline {
  --color-ac-canvas: var(--ac-canvas);
  --color-ac-working: var(--ac-working);
  --color-ac-source: var(--ac-source);
  --text-ac-prose: var(--ac-prose);
  --text-ac-prose--line-height: var(--ac-prose-line);
  --radius-ac-composer: var(--ac-r-composer);
}

@theme {
  --breakpoint-ac-rail: 48rem;
  --breakpoint-ac-nav: 68.75rem;
  --breakpoint-ac-dock: 75rem;
}
```

### Source preview button

```html
<button type="button" class="ac-source" aria-haspopup="dialog">
  <span class="ac-provider" aria-hidden="true">↗</span>
  <span>
    <span class="ac-source__title">Freight rates · November</span>
    <span class="ac-source__meta">Search result · example.com · Read unverified</span>
  </span>
  <span aria-hidden="true">›</span>
</button>
```

Wire the button to the existing source preview. For an external provider page, use an authorized anchor with the same class and explicit new-tab labeling if it opens a new tab.

### Work tab pair

```html
<div role="tablist" aria-label="Open work" class="flex overflow-x-auto border-b border-ac-line">
  <button type="button" class="ac-tab" role="tab" id="tab-coral"
          aria-controls="panel-coral" aria-selected="true" tabindex="0">Coral</button>
  <button type="button" class="ac-tab" role="tab" id="tab-freight"
          aria-controls="panel-freight" aria-selected="false" tabindex="-1">Freight quotes</button>
</div>
<section role="tabpanel" id="panel-coral" aria-labelledby="tab-coral" tabindex="0">
  <p class="text-ac-prose text-ac-body">Two quotes are ready for comparison.</p>
</section>
<section role="tabpanel" id="panel-freight" aria-labelledby="tab-freight" tabindex="0" hidden>
  <p class="text-ac-prose text-ac-body">Waiting for the updated rate sheet.</p>
</section>
```

The preview provides working keyboard and pointer behavior. To use the sample with separate panels, update both buttons and each panel’s `hidden` state together.

## Review checklist

- A single scan shows which agent owns the job, its latest confirmed state, and where to open the recorded evidence.
- Running, queued, waiting, unread, attention, failed, complete and stale states are legible without color. Verify reduced motion and keyboard outlines.
- Use the bright keyboard focus outline on required controls. Treat the sampled low-contrast hairlines as visual separators. Readable text targets 4.5:1 against its actual surface in an adopted implementation.
- Tabs and disclosures keep selection and focus through status updates. Drawer opening, Escape, and returning to the opener work at 390 px.
- Captions, titles, times and pills remain usable at 200% zoom and with long labels. Test narrow panels with scroll.
- A source link lands at the correct record and exposes its use and access state. A failed fetch, empty list and saved stale result read differently.
- Draft text, current run ID and scroll state survive changes to the context pane. Confirmed decisions and account capabilities come from the host.

## Agent prompt guide

1. **Workspace shell.** “For Archipelago, build a three-pane agent workspace using the `--ac-*` roles. Use the 272 px navigation and 386 px inspector at the 1268 px reference viewport, then apply the rail and drawer rules. Keep the composer in the reading column. Use the existing project’s actual route and access data.”
2. **Complex work.** “Render each recorded tool or worker action as a compact event row. Preserve the event ID and button focus while updating the state. Add a disclosure labeled with the final duration. Show an amber open ring only for active execution.”
3. **Sources.** “Create a short inline chip with a full source row in the Sources tab. Display title, provider/domain and whether the source was used, read, discovered or blocked. Keep the current draft and scroll position when opening details.”
4. **Task inspector.** “Add grouped Needs you, In progress, Planned, Closed and Automations. Align record ID and time on every task row. Use separate glyphs for working, waiting, queued, failed and completed. Above the groups, keep the active agent visible.”
5. **Composer.** “Use a 14 px neutral composer with the shared #232528 fill. Keep the circular arrow control #343940 with #acacac ink. Expose only supported actions. Retain the draft during send errors and pair any failure with the real retry or recovery route.”

## Project fit and verification scope

The kit is a standalone dark design system. To adopt it, use the host stylesheet and theme resolution in `src/dashboard/public/workspace-theme.css`, the shared navigation in `src/dashboard/workspace-shell.ts`, and the Chief surface in `src/dashboard/public/workspace-chief.js`. Reuse the current route, permissions, job state, disclosure behavior and discovery data. Scope the proposed dark palette to the selected workspace surface, and keep the project’s existing theme preference in charge. Existing agent setup and the explicit practice flow have their own real destinations. This refresh lives entirely in the standalone preview kit.

The preview runs as one local HTML file with embedded fonts, compiled Tailwind v4 CSS and fixture data. Its task, source preview and note interactions are local. The demo note is in memory for that page session. Production run launch, provider calls, connected apps, file selection and permission changes require the existing project runtime.

The preview was checked in Chrome at 1268, 1000, 390, and 320 px. Pane geometry, provider marks, work times, model selection, source details, reduced motion, keyboard tabs, and drawers were exercised. The preview bundles its font and art as local data. All example model selections, elapsed times, usage values, notes, and host names are fixture data.

## Reference evidence

| Evidence | Design detail informed | Scope |
|---|---|---|
| Supplied Orca PNG, 2,536 × 1,578 | Three-pane hierarchy, selected bot, compact nested jobs, active tab rule, source/entity chips, inline code, composer, group order and bottom status | One visual frame and bounded pixel sampling |
| REA on local Orca 1.4.299, renderer status + activity chunks. Evidence `ev_c54cc23272d45bc9e6bc4cec75834dc8d5297122b8a1c94d9876d833bde98f47`. | Shipped renderer distinguishes active and settled durations, includes title and filter affordances for work needing attention, and supports a compact phase label. | Static bundle analysis and focused review of `native-chat-turn-status` and `BotActivityPanel` |
| Shipped renderer CSS `client-DZPpzqZ4.css` | Working and loading spinner selectors, stepped shared rotation and reduced-motion fallback. Offscreen selectors pause eligible spinners. | Static CSS. The kit chooses a 900 ms ring with its own tokens. |
| REA on the bot-item-link renderer chunk. Evidence `ev_aa328197d481d7da4a2ef93f873bd84e49389d6741248cfdedf37f937f172477`. | Identifies the relevant shipped chunk. The visible entity-chip anatomy comes from the PNG. The Sources tab and source states are proposed for Archipelago. | Selected-module analysis. Exact string trace did not match a graph entity. |
| Public Orca product and docs | Documents nested workers, scheduled and connector-triggered work, user decisions and per-bot Home. | Public product descriptions. [Orca Bots](https://orca.dev/bots) · [Bots quickstart](https://api.onorca.dev/docs/bots) |

The font and runner mark shapes come from the public mockup. Bot avatars are original illustrations made for this preview. The 0.9 s spinner timing is defined by the public demo’s CSS. Orca runtime transition timings, signed-in connector behavior, and source-reading internals remain unverified. [Orca Bots](https://orca.dev/bots) · [Geist font](https://vercel.com/font)
