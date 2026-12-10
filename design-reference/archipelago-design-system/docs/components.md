# Component reference

Use this reference with `styles/plain.css` or with the Tailwind entry. Put `ac-scope` on the root. The workspace example also uses `ac-workspace` for pane layout and frame controls. The component examples use plain CSS. [Run the catalog from the package server](../examples/catalog.html) · [Catalog screenshot](catalog-example.png) · [Workspace preview](../preview.html)

![Component appearance for tokens, artwork, state, sources, and references](component-examples.png)

## Component inventory

| Component | Hook | Surface and size | Required states and interaction |
|---|---|---|---|
| Workspace shell | `ac-workspace`, `.grid-shell` | Left navigation, center stage, right context, and 24 px status bar at desktop | Expanded, rail, drawer. Restore focus on dismissal. Width or zoom changes select the matching layout. |
| Desktop chrome | `.desktop-chrome`, `.chrome-history` in workspace | 36 px top row. Part of the left frame. | Decorative traffic lights. Named sidebar and history buttons when the relevant capability exists. |
| Search field | `ac-field`, `.search-trigger` in workspace | 8 px radius. Resting border uses `--ac-field-edge` in standalone CSS. | Idle, focus, loading, results, no matches, error. Associate the visible label and status. |
| Text and icon buttons | `ac-button`, `ac-button--primary`, `ac-button--quiet`, `ac-button--icon`, `ac-button--danger` | 30 px minimum on desktop, 44 px for coarse pointers. Gray primary, quiet text, failure red for a dangerous action. | Hover, focus, disabled, pending where supported. Give icon-only controls a name. Use a native link for navigation. |
| Bot row | `ac-row ac-row--agent` or `.bot-row` in workspace | 48 px minimum. 36 px avatar. Selected fill and visible edge. | Current bot, idle, active count, stale, no saved avatar. Read title and count together. |
| Agent child list | `ac-tree` or `.bot-children` in workspace | 16 px child indent. Worker model mark and trailing elapsed time. | Home chat, parallel worker, connected thread. Keep all open titles stable as statuses change. |
| Work tabs | `ac-tabs`, `ac-tab` | 36 px strip in workspace. Selected fill and white 2 px underline. | Selected, unselected, focused, optional unread and working marks. Arrow keys, Home, End and click. |
| Context tabs | `ac-tabs--context`, `ac-tab` | Filled active pill in right inspector. | Home, Sources, Connectors, Chats and Files. Switch content inside the current context. |
| Work state | `ac-status`, `data-state`, `ac-mark` | 10 px regular status mark. 8 px avatar overlay. | Live, attention, waiting, queued, planned, done, failed, cancelled and unavailable. Use text or accessible labels in addition to color. |
| Runner identity | `ac-runner-icon` | 12 to 16 px. Small enough to fit before the worker title. | Known provider mark or neutral placeholder. Expose the provider as text when it matters. |
| Timeline row | `ac-row ac-row--event` or `.event` | 23 to 30 px per line. Flat row with icon, verb, entity, and optional metadata. | Started, consulted, linked, delegated, completed, asked, failed. Wrap references and preserve order. |
| Receipt disclosure | `ac-disclosure` or `.worked` | Quiet row and 1 px divider. Header works as the native summary. | Live duration, completed duration, failed or interrupted duration. Keep disclosure open across event updates. |
| Assistant prose and code | `ac-prose`, `ac-code` | 14 px Geist with 23 px line height. Inline code uses the SF Mono stack. | Plain answer, streaming partial, interrupted partial, committed answer. Preserve useful text during interruptions. |
| Owner reply | `ac-reply` | 14 px radius, right aligned, up to 88% of its reading column. | Reply text and optional related entity chip. Wrap long words. |
| Source and entity chip | `ac-chip`, `ac-chip__label` | 20 px tall on desktop, neutral pill. Color at the glyph only. | Link, local preview button, current reference. Keep full link text accessible when truncated. |
| Source row | `ac-source`, `ac-source__title`, `ac-source__meta`, `ac-source__excerpt` | Grid with icon, flexible text, and trailing affordance. At least 56 px tall. | Used, verified read, discovered, attached, output, access required, stale, unavailable. |
| Task row | `ac-row`, `ac-row--closed`, `ac-time` | Status, ID, title, optional unread marker, and time. | Current, unread, waiting, planned, closed, needs review. Label unread independently. |
| Task group | `ac-disclosure` or `.inspect-group` | Native disclosure. Short title above its rows. | Open, closed, show more. Keep scroll and focus on list changes. |
| Automation row | `ac-row` | Calendar or trigger icon, automation name, and schedule or trigger summary. | Enabled, paused, unavailable. Use recorded schedules and disclose timezone if needed. |
| Composer | `ac-composer`, `ac-send` | 14 px radius, neutral circular action, and model or attachment controls. | Empty, drafting, sending, failed, retry, stop, disabled. Preserve the exact draft on failure. |
| Model control | `ac-button--quiet` with `ac-runner-icon` or `.model-control` | Runner mark, model label, effort, and optional chevron. | Selected, available, unavailable, loading. Future selection has its own state. |
| Usage bar | `ac-usage`, native `meter` | 40 px meter plus provider mark and textual value. | Available, stale, unknown. Use a labeled meter for a real fraction. |
| Dialog or drawer | `ac-dialog`, `ac-dialog--drawer` | 8 px dialog radius. Drawer has flush edges. | Open, close, nested close. Default to native top layer and Escape. |
| Feedback | `ac-feedback`, `data-tone` | Quiet panel with edge tint for attention, success, or error. | Loading, empty, failed, stale, access required, complete. Use action copy only for an action the user can take. |

Coarse-pointer layouts keep interactive targets at 44 px. Adjust adjacent hit areas for any custom control. Clip visual overflow on the text label. Keep borders, buttons, and focus outlines visible.

## Status marks and elapsed time

The outer `data-state` chooses the semantic color. The inner element chooses the shape. `ac-spinner` animates for 900 ms per turn and respects the reduced-motion preference. Keep it exclusive to actual running work.

```html
<span class="ac-status" data-state="running">
	<span class="ac-mark ac-spinner" aria-hidden="true"></span>
	Working
</span>

<span class="ac-status" data-state="attention">
	<span class="ac-mark attention-dot" aria-hidden="true"></span>
	Needs you
</span>

<span class="ac-status" data-state="planned">
	<span class="ac-mark ac-planned" aria-hidden="true"></span>
	Planned
</span>

<span class="ac-status" data-state="done">
	<i class="ph ph-check-circle" aria-hidden="true"></i>
	Completed
</span>
```

Put one persistent live region on the work view and announce changes to the actual status. Update elapsed text outside that live region. A sidebar row can use a decorative mark with the state in the row's accessible name. Keep stale work static. [Work-state mapping](work-and-evidence.md)

## Bot, worker, and receipt

An agent row names the person or bot that owns the work. Worker rows show the program running the job and the elapsed time. Use a button when the row selects content in place, or an anchor when it changes page.

```html
<button type="button" class="ac-row ac-row--agent" aria-current="true">
	<span class="ac-avatar"><img src="/design-system/assets/coral.png" alt=""></span>
	<span class="ac-grow">
		<span class="ac-label ac-truncate">Coral</span>
		<span class="ac-meta">3 working</span>
	</span>
</button>

<details class="ac-disclosure">
	<summary>Worked for 6m 12s <i class="ph ph-caret-right" aria-hidden="true"></i></summary>
	<div class="ac-disclosure__body">
		<div class="ac-row">
			<img class="ac-runner-icon" src="/design-system/assets/codex.png" alt="">
			<div class="ac-grow">
				<p class="ac-label">Normalise CSV rows</p>
				<p class="ac-meta">Codex · GPT-5.4 · High effort</p>
			</div>
			<span class="ac-time">2m 41s</span>
		</div>
	</div>
</details>
```

For a failed or interrupted run, show a real recovery action when available. Place a safe error summary inside the receipt. Keep worker events scrollable or expandable when the run has a long history.

## Tabs

Each tab points to a panel with its own stable ID. The panel points back to the tab. `bindTabs` applies roving focus and arrow-key behavior. Set `activation: 'manual'` when selecting a panel requires a fetch. In manual mode, Enter and Space activate the button through native click behavior. Use `ac-tabs--context` for the right pane. [WAI-ARIA tab pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)

```html
<div data-ac-tabs>
	<div class="ac-tabs ac-tabs--context" role="tablist" aria-label="Run context">
		<button type="button" class="ac-tab" role="tab" id="task-home"
		        aria-selected="true" aria-controls="panel-home">Home</button>
		<button type="button" class="ac-tab" role="tab" id="task-sources"
		        aria-selected="false" aria-controls="panel-sources" tabindex="-1">Sources</button>
	</div>
	<section id="panel-home" role="tabpanel" aria-labelledby="task-home" tabindex="0">
		<p>One task needs review.</p>
	</section>
	<section id="panel-sources" role="tabpanel" aria-labelledby="task-sources" tabindex="0" hidden>
		<p>One source was used in this run.</p>
	</section>
</div>
```

```js
import { bindTabs } from '/design-system/behavior/tabs.mjs';

const tabs = bindTabs(document.querySelector('[data-ac-tabs]'), { activation: 'manual' });

// An existing deep link can select the correct tab after authorization.
tabs.select('task-sources');
```

The returned object includes `dispose()` for unmount. Listen for `ac:tabchange` on the group when selection should update routing or initiate a read. If the host already handles tabs, use the styles and keep the host's interactions.

## Source row and local preview

Use an anchor for a source that navigates to an authorized destination. Use a button for a preview dialog or drawer. An unavailable item can be a static row with its access state. Bind the trigger after its dialog exists in the same root.

```html
<button type="button" class="ac-source" data-ac-dialog="quote-detail" aria-haspopup="dialog">
	<i class="ph ph-file-csv" aria-hidden="true"></i>
	<span>
		<span class="ac-source__title">Supplier quote · Q-184.csv</span>
		<span class="ac-source__meta">Uploaded file · Used in this run</span>
	</span>
	<i class="ph ph-caret-right" aria-hidden="true"></i>
</button>

<dialog class="ac-dialog" id="quote-detail" aria-labelledby="quote-title">
	<header class="ac-dialog__header">
		<h2 id="quote-title">Supplier quote · Q-184.csv</h2>
		<form method="dialog">
			<button type="submit" class="ac-button ac-button--quiet">Close</button>
		</form>
	</header>
	<div class="ac-dialog__content">
		<p>Row 11 lists base freight and surcharge as separate fields.</p>
	</div>
</dialog>
```

```js
import { bindDialogs } from '/design-system/behavior/dialogs.mjs';

const dispose = bindDialogs(document.querySelector('.ac-scope'));
```

On close, focus returns to the opener if it is still present. Keep the opener mounted during a read. The work-pane layout in `examples/workspace.js` shows how the same context view can move into a mobile drawer.

## Composer, model, and usage

Give the input an actual label. Keep it multiline and resize it within the frame. Use `ac-send` for the circular arrow and add a human-readable label. Do not use prefilled percentages in the app.

```html
<form class="ac-composer">
	<label class="ac-sr-only" for="draft-review">Write a message to Coral</label>
	<textarea id="draft-review" name="message" rows="2" required></textarea>
	<div class="ac-toolbar">
		<span class="ac-grow"></span>
		<button type="button" class="ac-button ac-button--quiet" aria-haspopup="dialog">
			<img class="ac-runner-icon" src="/design-system/assets/codex.png" alt="">
			GPT-5.4 <span class="ac-meta">High</span>
		</button>
		<button type="submit" class="ac-send" aria-label="Send message">
			<i class="ph ph-arrow-up" aria-hidden="true"></i>
		</button>
	</div>
</form>
```

```html
<span class="ac-usage">
	<img class="ac-runner-icon" src="/design-system/assets/codex.png" alt="">
	<meter min="0" max="100" value="12" aria-label="Codex example usage"></meter>
	<span>12%</span>
</span>
```

Link the production form to the existing message handler. Add a visible keyboard route for model, effort, attachment, and Stop controls when the host supports them. Usage is a readout for a recorded provider window. Keep its source, window, and last update in the details view.

## Feedback patterns

| Situation | Text and behavior |
|---|---|
| Initial fetch | **Loading sources**. Announce once. Set `aria-busy="true"` on the region, if the region is also being updated. |
| Confirmed empty | **No files in this chat**. Explain where added files appear. |
| No agents confirmed | **You don't have any agents yet** with a real **Set up an agent** link. |
| No matches | **No matching files** after a user applies a search. Keep the query and offer Clear if needed. |
| Data unavailable | **Source unavailable**. Say what failed and keep confirmed results if still authorized. |
| Permission required | **Access required**. Show the owner or existing request route if known. |
| Stale status | **Status unavailable** plus last confirmation, if recorded. Stop the ring. |
| Owner review | **Needs you**. Include the decision, reason, and exact pending action. |
| Complete | Use the green check and a readable result. Link the result when available. |
| Interrupted output | Label the partial text and show a real recovery path if the host supports one. |

## Tailwind v4 example

Use theme utilities on layouts and text. Use the supplied component classes for behavior-dependent styling.

```html
<article class="grid gap-ac-2 rounded-ac-panel border border-ac-line bg-ac-inspector p-ac-4">
	<h2 class="text-ac-heading font-semibold text-ac-ink">Sources</h2>
	<p class="text-ac-caption text-ac-muted">2 sources for the supplier margin review</p>
	<div class="grid gap-ac-2 ac-dock:grid-cols-2">
		<button type="button" class="ac-chip">
			<span class="ac-chip__label">Supplier quote · Q-184.csv</span>
		</button>
	</div>
</article>
```

Keep utility classes literal and map runtime states with attributes. The package's generated `styles/theme.css` holds the full set of aliases. [Tailwind v4 class detection](https://tailwindcss.com/docs/detecting-classes-in-source-files)
