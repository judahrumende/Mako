# Archipelago component library

[Cloud catalogue](index.html) · [Original catalogue](classic.html) · [Workspace tour](../cloud-library/tour.html) · [Chat preview](../cloud-library/index.html)

The Cloud catalogue uses the dashboard’s shared `cloud.css` and `cloud-catalogue.css`. Run `node design-reference/library/build.mjs` to refresh it. The original catalogue is a frozen comparison. Each category has a direct link, including [Work](index.html#work) and [Foundations](index.html#foundations).

[Open the offline catalogue](index.html) · [Component source](../../src/dashboard/public/workspace-library.js) · [CSS](../../src/dashboard/public/workspace-library.css) · [Examples](examples.js) · [Base kit](../archipelago-design-system/README.md)

The catalogue runs directly from disk. Choose **Foundations** for computed theme values, icon names and token references. Choose **Overview** to search across component examples. The copy icon opens the running example's source, usage guidance and a copy button. Example state is temporary and resets when the section or search changes. The gallery never reads the local fleet.

## Composer and checkout additions

[Composer](react/Composer.tsx) · [Benchmark data](react/models.ts) · [Hold and undo](react/DeleteAction.tsx) · [Picker preview](picker.png)

The **Composer** example runs a client component inside the catalogue. Copy the react folder into the source tree of a React or Next.js app. Include React, React DOM, @base-ui/react and Tailwind CSS v4. Make sure Tailwind scans the copied folder. The component imports its own stylesheet. The catalogue build compiles the corresponding utilities separately and embeds the provider marks from @lobehub/icons-static-svg 1.107.0 (MIT). The React mount adapter is specific to this catalogue.

```tsx
"use client";
import { Composer, type Selection } from "./react/Composer";

export function Prompt({submit}: {
  submit: (request: Selection & {text: string}) => void
}) {
  return <Composer onSend={submit} />;
}
```

Search by model or provider. Hover a row for its source profile. Tab to **Compare & configure** to inspect the selected model by keyboard or tap it on a phone. Focus a metric for underlying values. The default preferences are Medium and Standard. Settings persist per model for the lifetime of the mounted picker. The host receives the selected model, preferences and draft. The catalogue only echoes text.

The production Chief composer uses the same component through `scripts/workspace-composer.tsx` and the account-aware controller in `workspace-chief-models.js`. A comparison entry confers no provider access. Keep the existing dispatch, identity, retry and cost checks. Only map a preference to a provider option when the runtime explicitly supports and reserves it.

### Benchmark snapshot, 12 December 2026

Each row links to its Artificial Analysis model summary. Output rates change over time. Prices below are standard USD per million input and output tokens. Context is 1M tokens for each profile.

| Model and measurement profile | Intelligence | Output tok/s | Input | Output |
| --- | ---: | ---: | ---: | ---: |
| [GPT-6.2 Astra, Max](https://artificialanalysis.ai/models/gpt-6-2-astra) | 62 | 38 | $8 | $40 |
| [Claude Fable 5.2, Max with default fallback](https://artificialanalysis.ai/models/claude-fable-5-2) | 65 | 108 | $8 | $40 |
| [Gemini 4 Neon, Xhigh](https://artificialanalysis.ai/models/gemini-4-neon) | 62 | 113 | $3 | $15 |
| [GPT-6 Luna, Max](https://artificialanalysis.ai/models/gpt-6-luna) | 28 | 148 | $0.10 | $0.50 |

Intelligence, speed and context divide the observation by the maximum in this set, multiply by ten and round. Cost uses a 3:1 input/output mix. For blended cost C, the filled fraction is 1 − log(C / cheapest) / log(priciest / cheapest). The logarithmic scale accommodates the 80-fold range. The most expensive models get zero filled cost segments. Hover for raw prices. No matched per-preference measurements were available for the full set, so changing preferences leaves baseline measurements intact.

The Fast switch applies to [Claude Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/fast-mode) and [GPT-6 Luna](https://developers.openai.com/api/docs/guides/fast-mode). Astra's separate Ultrafast tier is outside this switch. Premium prices are excluded from standard bars.

### Interaction rules

Use TactileButton for ordinary actions. HoldToConfirmButton accepts pointer, Space and Enter. Releasing early or leaving the target cancels. The illustrative DeleteAction allows five seconds to undo after the 1.6 second hold. It changes local UI state only. For persistent resources stage the pending deletion, cancel on undo, and commit once when the window expires.

### Owner checkout

[Open the reader](index.html#owner-checkout) · [ContactlessPayment](react/checkout/components/ContactlessPayment.tsx) · [Showcase](react/checkout/Showcase.tsx)

The supplied React example simulates a £24/month Pro plan. Cycle between four fictional cards using the arrows, swipe or keyboard. Drag up or tap to present a card. Review the selected card and choose **Accept** to hear the optional chime and print a demo receipt, or **Cancel** to return. The [supplied printer](react/checkout/components/ReceiptPrinter.tsx) cycles through Processing, Printing and Complete with a 1.75-second stepped feed. **Home** resets the wallet. Reduced motion shows the receipt immediately after acceptance. Customer invoices continue to open Westpac directly. No owner billing API or card credentials are involved.

The original component uses the @ alias resolved by react/checkout/tsconfig.json. The isolated package pins Motion, Phosphor, clsx and tailwind-merge. Local helpers supply the missing button styles and arrow. The host provides the grayscale ramp, a scoped reset and responsive sizing. The offline build substitutes an embedded grain texture for the missing plastic-noise.webp file.

## Design brief

The owner should be able to scan the workspace and answer three questions quickly. What has the Chief achieved? What is still running? Which decision needs me? Put confirmed outcomes first. Keep background activity quieter than the next genuine decision. Reveal the supporting records on demand.

The supplied frame is a cropped, low-resolution montage. Its useful signals are relative scale, grouping and hierarchy. The measurements below are implementation choices. [The December kit](../archipelago-design-system/docs/visual-specification.md) remains authoritative for the shell. These additions are opt-in.

| Reference observation | Archipelago application | Constraint |
| --- | --- | --- |
| Three free-height columns of charcoal panels on a cool black canvas | Gallery groups independent specimens without stretching adjacent panels. Use a single embedded panel inside a route. | Keep chat in its reading column. Avoid a wall of equally prominent cards on Home. |
| A compact owner bubble floats above an ordered checklist | End-align the owner's message. Show public operations with a slim connecting line and one icon per step. | Never derive a thinking transcript or fabricate intermediate completion. |
| Bright segments contrast with quiet controls | Use five categorical colors for operation counts and capacity. Reserve a neutral high-contrast fill for the primary action. | Color order is stable within a chart. Text and exact values remain available. |
| Checked avatar rows and a short role line | Use bundled agent art, a name and a role with a full-row label. | Identity comes from an immutable scoped ID. Selecting a row cannot delegate work. |
| Context bar with unused capacity | Show consumed units, denominator and breakdown above a visible remainder. | Do not mix token counts with monetary limits. |
| Stacked decline alerts, reactions and media controls | Use a single persistent settlement notice, a report preview and a decision disclosure. | A retry must be safe. Decorative reactions, playback and generic payment retries have no corresponding job action. |

## Integration

Use Node 22 for local work. The server exposes the DOM helpers and bundled React islands through [page-routes.ts](../../src/dashboard/page-routes.ts). Reuse matching components. See [DESIGN.md](../../DESIGN.md) for the island build and data boundaries.

1. Keep the existing theme script, root `ac-scope` class and `workspace-theme.css`. Link `/workspace-library.css` after the route styles. Avoid importing the offline catalogue.
2. In the existing route module, import only the helpers you use. Each call returns an HTMLElement. Pass plain strings or trusted DOM nodes, never HTML from a model.
3. Keep the existing controller responsible for loading, validation, authorization, idempotency, disabled states and reconciliation. Replace the smallest changed region. Preserve the active input, selected text, open disclosures and scroll position.
4. Bind the real evidence adapter before enabling actions. The copyable examples deliberately contain local callbacks and demo values. Never mount those fixtures on a workspace page.

```js
import { card, label, meta, status, timeline } from "/workspace-library.js";

export function renderOperations(host, observation) {
  if (!observation) {
    host.replaceChildren(status("Activity unavailable", "failed"));
    return;
  }
  const { title, publicSteps, observedAt } = observation;
  host.replaceChildren(card(
    label(title),
    publicSteps.length ? timeline(publicSteps) : meta("No operations recorded"),
    meta(observedAt),
  ));
}
```

This example accepts a presentation model. For partial reads retain the previous confirmed records in the same scope and add an availability notice. Clear them on a change of Business, agent or permission. Avoid calling the full render function on every streaming delta.

## Foundations

The kit's [token source](../archipelago-design-system/archipelago.tokens.json) generates the base variables. [Workspace roles](../../src/dashboard/public/workspace-theme.css) supply light overrides. The library stylesheet owns the small set of additional `--ar-*` roles and scoped classes. Never hand-edit the generated base CSS. The catalogue builds from the dashboard's installed token and asset files so differences from the reference kit can be diagnosed at their source.

### Surfaces and color

[Rendered activity card](activity-card.png) · [Dashboard application rules](../../DESIGN.md)

| Role | Dark | Light | Use |
| --- | --- | --- | --- |
| ac-canvas | #0d0f13 | #fafafa | Working area. The isolated specimen backdrop is #0d0f13 or #f5f6f8. |
| ac-surface | #232528 | #ffffff | Standard panels and popovers |
| ar-face | ac-surface | ac-surface | Shared dashboard card, soft ar-shadow |
| ac-raised | #32353b | #e5e5e5 | Secondary action, unused meter and segmented track |
| ac-ink / ac-muted | #f0f0f0 / #acacac | #202020 / #505050 | Primary text and supporting copy |
| ac-accent / ac-on-accent | #f0f0f0 / #171717 | #202020 / #ffffff | Primary control only |
| ac-control / ac-focus | #6c7583 / #6298ff | #777777 / #202020 | Field boundaries and keyboard focus |
| ar-series-0 through 4 | #54cbe1, #6298ff, #ac91fa, #f1a3cd, #f6cb73 | #008398, #386ad5, #8156cc, #c45585, #af7211 | Cyan, blue, violet, pink, gold. Categorical data only. |

Use the complete variable name in CSS, for example `var(--ac-ink)`. System follows the OS. Dark is the default. The catalogue keeps this choice in memory to avoid changing the owner's saved preference. In product routes use the existing before-paint resolver.

### Type, geometry and motion

| Element | Specification | Rationale |
| --- | --- | --- |
| Body / answer | Geist 14/23, regular | Keep prose readable across a 744 px maximum column. |
| Panel heading | Geist 14/18, 550 | Let the content lead. Use sentence case. |
| Metadata | Geist 12, approximately 17 px line height | Use for source, time, unit or dependency. Keep critical amounts in the primary line. |
| Metric | Geist 1.85rem, 500, tabular figures | Allow long values to wrap. Keep a visible unit beside the figure. |
| Code | SF Mono fallback stack 13/20 | Keep copyable content intact. Allow horizontal scrolling for tabular data. |
| Rhythm | 4 px base, 8 px inline gap, 12 px stack, 16 px panel inset and gap | Use proximity before adding separators. Avoid nesting raised panels. |
| Radius | 8 px inputs, 14 px panels, floating cards, messages and composer, full pill for primary actions | Do not apply pill corners to fields or tables. |
| Feedback | 120 ms background transition, no animated counters | Reduced motion removes transitions. A change of appearance cannot indicate a successful mutation by itself. |

The catalogue uses three columns from 1000 px, two from 660 px and one below. Those thresholds apply only to the reference page. Product navigation remains 272 px from 1100 px, a 64 px rail from 768 px and a drawer on smaller screens. The Agents inspector docks at 1200 px. Chief detail needs 1280 px and at least 600 px remaining for reading. Let the host control those transitions.

### Accessible interaction

- Use native buttons, labelled inputs, checkboxes, progress, details, popovers and modal dialogs. Every icon-only action needs an accessible name. Use the root Phosphor font and asset license supplied by the kit.
- Use a restrained blue underline or a change in elevation for focus. Avoid monochrome focus outlines. Keep at least 44 px hit areas for coarse pointers. Keep route shortcuts inactive inside editable controls. Escape dismisses transient surfaces. When removing a focused item, move focus to its next useful neighbour.
- Target 4.5:1 for normal text and 3:1 for necessary control graphics. Validate on the actual composited background. Use the chart table for exact values and never require a hover to understand an outcome.
- Announce changes to a stable status region. Avoid repeatedly reading token deltas. A blocking decision must remain discoverable in Inbox after any toast is dismissed.
- At narrow widths and enlarged text, wrap toolbars and labels before truncating. Scroll wide tables internally. Confirm reachability with the actual on-screen keyboard on a device before claiming mobile acceptance.

## API reference

Arguments ending in an ellipsis are DOM children. The library does not own application state or persistent storage. Mount each DOM node once. Handlers receive native events unless the table specifies a value.

| Export | Contract |
| --- | --- |
| row(...), stack(...), grow(...) | Wrapping horizontal group, vertical group, or flexible child. Put grow around labels that share a row with an action. |
| card(...) | Raised section for one outcome. Supply a meaningful heading in the page hierarchy. |
| label(text), meta(text), icon(name) | Strong text, supporting text and decorative Phosphor glyph. Names are listed under Foundations. |
| action(text, run, variant, glyph), iconButton(name, text, run) | Button type is always button. Variants are primary, secondary, quiet and danger. A missing handler disables the control. Explain why nearby. |
| segments(name, choices, value, change) | A pressed-button group. Pass unique choices and a valid initial choice. Callback receives the selected string. |
| field(name, options) | Label wraps the input. Supply value, placeholder, type, hint or error. An options array creates a select. Type textarea creates multiline input. Query the native child for form binding. |
| toggle(name, checked, change, kind) | Name can be a text label or an agent row. Use switch for immediate preferences. Callback receives a boolean. |
| navigation(name, links, current), breadcrumb(name, trail) | Fixed links use [label, workspace path, icon]. Current path gets aria-current. Breadcrumbs are orientation text. Preserve the existing shell for global navigation. |
| popover(name, ...items), dialog(title, ...children) | Use small secondary actions in a popover. Dialog mounts immediately and returns the modal. Call close() after a completed choice. Keep the initial action safe. |
| status(text, tone), notice(title, body, tone, control), notification(title, body, tone, close) | Inline state, persistent status panel or dismissible update. The close callback runs after removal. |
| disclosure(title, ...body), timeline(steps) | Native details and ordered [public title, tone, detail] entries. Include outcome wording in the step for nonvisual readers. |
| agent(name, role, art), roster(people, selection, change) | People have id, name, role and art. Use coral, scout, brief, docs, review or ledger. Callback receives an array of selected IDs. |
| message(text, owner), composer(placeholder, submit, draft) | Text rendering and a lightweight input. Submit receives the raw nonblank draft. Parent controls admission, pending state, draft clearing and keyboard behavior. Keep the production conversation controller. |
| metric(amount, unit, note), progress(name, value, max) | Preformat currency at the adapter. Progress requires a positive maximum and a finite value between zero and that maximum. |
| table(head, rows, caption) | Native caption, column headers and scrollable body. Match cell count to headers. Include currency or measurement units. |
| chart(series, rows) | One to five named additive series. Rows begin with a period label followed by finite nonnegative numbers. One shared peak, oldest first, table disclosure included. Prefer 7–20 buckets for compact cards. |
| allocation(limit, items, unit) | Up to five [category, value] pairs in identical units. Use integer minor units for money. Displays the actual total above the limit with an explicit alert. |

## Evidence and route decisions

| Signal | Tone | Evidence required | Recovery |
| --- | --- | --- | --- |
| Queued or unknown | neutral | Explicit queue entry or unavailable observation, labelled separately | Refresh the read. Never assume a zero. |
| Working | working | Active operation in the current job | Show public progress and last update. |
| Waiting | waiting | Known dependency or unresolved receipt | Name the dependency. Keep the same request identity. |
| Needs review | attention | A genuine owner decision | Show exact scope, amount, recipient or draft before confirmation. |
| Completed | success | Committed result | Lead with the outcome and verified artifact. |
| Failed | failed | Definitive failure | Explain what was preserved and which action is safe. |

| Product surface | First content | Integration boundary |
| --- | --- | --- |
| Home and Finance | Confirmed AUD receipts by UTC day, unreversed only | Keep purchases, requests, subscriptions, USD API charges and reservations separate. A missing charge remains unconfirmed. Keep the established receipt chart. |
| Sales and checkout | Qualified contact, approved draft or payment evidence | Respect opt-outs and exact approval. Card capture cannot release a paid report. Recheck settlement at delivery. |
| Chief and Workers | Current work session and public operations | Retain provisional text until commitment, scope delegated evidence and verify file contents. Never retry an ambiguous charged attempt. |
| Agents | Real records, roles and scoped work | Only a confirmed empty read shows “You don’t have any agents yet.” and “Set up an agent” linking to /agents/new. A load error needs recovery. |
| Setup | Connect, Invest, Enable, Launch | Both AI connections are required. Preserve explicit zero and saved banking. Keep keys and banking out of drafts. Label illustrative forecasts. |
| Jobs and Work | Committed result, exact supplier differences and accessible table | Keep practice records in the explicit walkthrough. Show missing products as missing. Preserve original IDs across recovery. |
| Inbox | One decision per request, status and provenance | Disable expired choices. Recheck permission and current request version on the server. An open dialog never constitutes consent. |

See the [owner contract](../../AUTOPILOT-OWNER-EXPERIENCE.md) and [evidence guide](../archipelago-design-system/docs/work-and-evidence.md) before connecting new routes.

## Maintenance and acceptance

Run from the repository root with installed project dependencies.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
npm ci --prefix design-reference/library/react/checkout --legacy-peer-deps
node design-reference/library/build.mjs
node design-reference/library/verify.mjs
node design-reference/library/interactions.mjs
pnpm exec tsc -p design-reference/library/react/checkout/tsconfig.json
pnpm typecheck
```

For the additional module check start a disposable local workspace in a separate terminal with Node 22.

```sh
ARCHIPELAGO_HOME="$(mktemp -d)" PORT=4174 pnpm demo:portfolio
```

```sh
LIBRARY_ORIGIN=http://127.0.0.1:4174 node design-reference/library/verify.mjs
node design-reference/library/checkout-test.mjs
node --import tsx scripts/verify-dashboard-audit.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-dashboard-audit.mjs
```

Keep each example self-contained in examples.js. Its function source becomes the copyable recipe. Rebuild index.html after changing examples, CSS, JS, fonts or artwork. The generated file embeds assets for offline use. Retain the kit's [Geist](../../src/dashboard/public/design-system/assets/OFL-Geist.txt) and [Phosphor](../../src/dashboard/public/design-system/assets/LICENSE-Phosphor.txt) licenses when redistributing.

Before adopting a component on a route, verify keyboard order, focus after dismissal, stale and partial data, long labels, authorization loss, duplicate activation, light and dark themes, reduced motion and narrow touch layouts. The standalone checks cover the gallery. Fixture audits cover existing journeys. Neither establishes live provider, payment or delivery behavior.
