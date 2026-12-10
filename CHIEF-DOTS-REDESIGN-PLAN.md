# Chief of Staff: Dots-style conversation redesign

**Design specification and implementation plan · December 2026**

## 1. Goal

Make `/chief` look and behave as closely as possible to the supplied ChatGPT Dots screenshot. The reference is the visual authority for this screen, superseding its current dashboard-like composition.

The Chief should feel like a familiar individual you message throughout the day. Its name, avatar, availability, recent activity and outputs belong in a quiet profile card at the right. The conversation itself should be the primary object, with soft gray assistant bubbles, coral owner bubbles, sparse date separators and a compact floating composer.

Retain the previous implementation's real worker observations, durable conversations, approval boundaries and source provenance. Move their presentation into the reference's conversation and profile hierarchy. This is a redesign of the Chief page, rather than a second redesign of Finance, Sales, Agents or the wider workspace.

The product remains Archipelago. Use its own destinations and saved Chief identity. Do not copy the reference's service name or fabricate its voice, browsing or file capabilities.

### Success criterion

When the owner opens the page at a wide desktop viewport, its silhouette should be recognizable as the supplied reference: a narrow icon rail, minimal top controls, a spacious column of left-aligned soft gray and right-aligned coral messages, a one-line composer close to the bottom, and one compact floating profile card. The owner can still discover exactly what the team is doing, what it finished and what needs approval in one click.

## 2. Reference analysis

The supplied 2000 × 1255 image is a screenshot of an established conversation. Approximate positions below refer to the displayed image, rather than measured browser CSS or a claim about the original application's implementation.

| Feature | What the screenshot shows | Implication for Archipelago |
|---|---|---|
| Canvas | Almost entirely white, with a very narrow left icon rail. | Use a white Chief-specific canvas. Remove the large docked shortcut panel from the default Chief layout. |
| Top controls | Back, forward, sidebar and compose at the left; small utility icons at the right. | Replace the two large stacked current headers with one quiet navigation row. |
| Conversation | Starts near x=344 and ends near x=1320, roughly half the full image width. | Center the thread in the space remaining after the rail and right profile card. Do not center it across the entire viewport. |
| Assistant messages | Left-aligned light neutral bubbles, with rounded corners and no outer card border. The longest uses about 88% of the thread width. | Wrap each existing assistant response in a soft gray message bubble. Keep the text width readable. |
| Owner messages | Right-aligned coral pill for short replies, with natural-width geometry. | Introduce a Chief-only coral accent for owner messages and the send control. |
| Time | A discreet centered date or time separates groups of messages. | Replace the timestamp under every owner bubble with contextual separators and accessible exact timestamps. |
| Composer | A shallow floating pill aligned to the message column, with a plus, text field and circular send control. | Reduce the current two-row composer and its explanatory footer to a single growing input row. |
| Profile card | The right card is approximately 400 px in the displayed image and begins around y=70. It has an expressive avatar, name, last active text, a primary action, recent activity and a short outputs list. | Use one bounded profile card and an expandable activity detail view. No full-height secondary dashboard by default. |
| Depth | Only the composer and profile card have small shadows. Message bubbles use fill. | Use depth selectively. Avoid nested cards, strong outlines, glass effects and decorative gradients. |

The screenshot's key quality is the balance between a very plain application frame and a conversation with personality. The profile card is useful context and should not compete with the messages.

## 3. Current implementation and design gap

The earlier whole-workspace pass is already implemented. The [experience audit plan](ARCHIPELAGO-EXPERIENCE-AUDIT-AND-PLAN.md) and [handoff](OPENCODE-REDESIGN-HANDOFF.md) document it.

Existing screenshot evidence from the previous disposable fixture:

`/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/experience-final-proof.bRzs24/chief-activity-desktop.png`

The current source corroborates that screenshot. It uses the shared workspace rail, expanded shortcuts, page toolbar, Chief header, centered thread, neutral owner bubble, unboxed assistant answer, team activity card and a large Activity inspector. The composer takes two rows and includes persistent helper copy. The expanded source list is already restrained relative to the earlier version but occupies a separate section below the conversation.

| Current design | New design |
|---|---|
| Workspace toolbar plus Chief identity header | One low-height Chief toolbar |
| Docked shortcuts visible by default | Icon rail by default; open chats or shortcuts on demand |
| Neutral owner bubble | Coral owner bubble |
| Plain assistant answer on canvas | Soft gray received bubble |
| Timestamp on each owner message | Group date/time stamps |
| Separate team update panel in the thread | Profile card summary, with actual work linked through Activity |
| Large optional full-height Activity column | Compact visible profile card; detailed Activity on demand |
| Two-row composer with helper footer | Single-row growing composer |
| Sources as a large workspace context card | Compact source disclosure in the profile card, with independent search provenance |

### Existing code to preserve and adapt

| File | Current responsibility |
|---|---|
| `src/dashboard/public/workspace-chief.html` | Chat structure, composer, notices, welcome, activity and profile dialogs |
| `src/dashboard/public/workspace-chief.css` | Chief layout, appearance, responsive behavior and motion |
| `src/dashboard/public/workspace-chief.js` | Message rendering, polling, recovery, sources, activity, profile and dialogs |
| `src/dashboard/public/workspace-activity.js` | Shared interpretation of confirmed running work and team status |
| `src/dashboard/public/workspace-sidebar.js` | Conversation shortcuts, search, pins, recents and Chief summary |
| `src/dashboard/public/workspace-shell.js` | Shared sidebar expansion, responsive navigation and focus |
| `src/dashboard/workspace-shell.ts` | Server-rendered navigation and outer page chrome |
| `src/dashboard/public/job-export.js` | Safe text and basic block Markdown rendering, copy and Markdown download |
| `src/dashboard/chief-service.ts` | Persisted messages, conversation state, saved identity, activity and sources |
| `src/dashboard/workspace-reads.ts` | Owner-facing job outcomes, timestamps, exact counts and dispatcher observations |
| `scripts/verify-dashboard-audit.mjs` | Browser audit of existing Chief chat and related workflows |

The main visual redesign can use the current overview and conversation responses. A new inference architecture, runtime or provider integration is unnecessary.

## 4. Desktop composition

```text
┌─────┬──────────────────────────────────────────────────────────────────────────┐
│ ◫   │  ‹   ›   ✎                                            ⋯   ≡   ◫         │
│     │                                                                          │
│ ◉   │            ┌───────────────────────────────┐     ╭─────────────────────╮ │
│ ▤   │            │ The team has completed three   │     │ [Avatar] Avery     │ │
│ ◇   │            │ jobs. Here's the next step.    │     │ Active recently    │ │
│ ▷   │            └───────────────────────────────┘     │                     │ │
│     │                                  ╭─────────╮     │     View team       │ │
│ ⋯   │                                  │ Thanks  │     │                     │ │
│     │                                  ╰─────────╯     │ Business discovery ›│ │
│     │            ╭────────────────────────────────╮    │ Recent activity    ›│ │
│     │            │ Milo's result is ready to read.│    │                     │ │
│     │            ╰────────────────────────────────╯    │ Outputs             │ │
│     │                         Today 10:42 AM           │ ▤ Supplier review   │ │
│     │            ╭────────────────────────────────╮    │ ▤ Operations brief  │ │
│     │            │ [Recorded response]            │    ╰─────────────────────╯ │
│     │            ╰────────────────────────────────╯                            │
│     │                                                                          │
│     │            ╭─────────────────────────────────────────╮                   │
│     │            │ +   Send a message                  ↑  │                   │
│     │            ╰─────────────────────────────────────────╯                   │
└─────┴──────────────────────────────────────────────────────────────────────────┘
```

This is a layout sketch, not sample application data. The labels and records in production come from the saved profile and actual results.

### Geometry

Use these as initial CSS targets. Compare against the supplied screenshot and adjust in the visual prototype and browser pass.

| Element | Desktop target |
|---|---|
| Outer rail | 56–64 px wide, white or near-white, a single pale right hairline |
| Top toolbar | 52–56 px high, no prominent page heading; 44 px hit areas with 18–20 px glyphs |
| Main area | A flexible reading region plus an allocated right region |
| Profile region | `clamp(18rem, 20vw, 25rem)` on wide screens, with 12–20 px edge margins |
| Profile card | Intrinsic height, 18–24 px radius, white surface, 20 px padding, quiet outline and shadow |
| Thread and composer | Same centered column, maximum 60rem; 20–28 px horizontal gutters |
| Assistant bubble | Natural width, maximum 88% of the thread; 14–18 px horizontal padding, 10–13 px vertical padding |
| Owner bubble | Natural width, maximum 76%; same insets and approximately 22–24 px radius |
| Composer | Minimum 50–56 px overall height; 999 px capsule radius at one line; grows for multiline input |
| Date separators | 12–13 px muted text, centered, with 20–28 px breathing room |

The profile card reserves its own space when visible so it cannot obscure the message text. Its card is visually floating but does not require absolute positioning over the thread.

Avoid a fixed percentage for the entire thread at all widths. At 2000 px, a reference-like maximum width is appropriate. At 1440 px, allow the thread to contract while retaining comfortable text. If both regions cannot fit, collapse the profile card before squeezing the thread.

### Top navigation

- Left: shortcut panel toggle, previous conversation, forward conversation where available, and new chat. Keep existing browser navigation semantics. If an in-app history action has no known destination, omit or disable it.
- Right: conversation actions menu, Activity, and profile card toggle.
- Put Rename, Archive, Restore and chat search in their appropriate existing menus or dialogs. Keep them accessible by keyboard.
- Keep the current conversation title accessible as the page heading, optionally visually compact. Do not introduce a large masthead.
- The test fixture indicator remains visible when applicable.
- Use the existing workspace icon sprite; add a missing icon only from a consistent icon set. Tooltips expose text labels. Navigation continues to use ordinary links where possible.

The sidebar remembers its ordinary workspace expansion preference. Chief starts with the narrow rail. Opening or closing its chat list does not change the user's expanded-sidebar preference in other destinations.

## 5. Message design

### Assistant

The assistant bubble sits on the left and follows natural content width. Short acknowledgements form short bubbles. Long answers use the full permitted reading width. Rounded corners remain consistent across the group; avoid speech tails.

Use actual paragraph, heading, list, inline code and code-block structures. Compared with the current result renderer, add the inline emphasis and links needed for the screenshot's content style:

- Bold and italic for genuine Markdown emphasis.
- Underlined, readable links for safe HTTP and HTTPS URLs. A link returned in model text is not a verified source or visited site.
- Proper bullet and numbered lists with aligned text.
- Fenced code as a distinct, horizontally scrollable region within the bubble.
- Long paths, URLs, filenames and unbroken text wrap without page overflow.

`renderJobDraft()` currently uses text nodes and basic headings, lists and fenced code. Extend its safe rendering behavior or use a narrowly scoped Chief renderer that preserves the existing job detail behavior. Never inject model HTML. Keep external-link behavior and the worker-proposal block's existing special handling. Use the same parser for complete responses and supported streaming fragments where practical.

Do not arbitrarily split one stored response into multiple independently authored messages. The existing data model contains one owner message and an associated response. Preserve that relationship. Render its paragraphs as one coherent assistant bubble; display additional bubbles only when the underlying recorded content warrants them.

### Owner

The owner bubble aligns right and uses coral. A short response such as “yes” remains a compact pill. Multiline content grows up to its maximum width without turning into a full-width card.

Keep every original owner message and timestamp. Copying a message yields the exact stored text, without timestamp labels or UI controls.

### Grouping and timestamps

Group adjacent turns by local calendar date, or by a gap of roughly 30 minutes where showing time aids navigation. A group receives a centered date separator. Do not show a duplicate timestamp under each short reply by default.

Use the original `createdAt` and recorded `finishedAt` values. Preserve precise times through a `time` element and accessible label or an on-demand message detail. Older records with missing completion times remain undated.

### Approvals, errors and results

Keep real approval requests close to the message that produced them. Use a compact embedded action surface only for an existing verified proposal or decision. Show the current decision state and link to its original review route.

The screenshot contains a permission choice. The equivalent in Archipelago is its existing owner review, not a newly invented “Allow once” command. Do not create generic tool permissions or money movement controls.

An error appears as a short readable message beneath its associated turn, with the applicable retry action. An uncertain submission retains its request identity and draft. Do not offer another inference request until the existing recovery rules permit it.

## 6. Profile card: the main destination for work evidence

The card stays open by default on wide Chief screens, matching the reference. It has a profile view and an Activity detail view. The card can be closed through the top-right control.

### Resting profile

```text
╭────────────────────────────────╮
│ [Saved avatar] Avery           │
│                Idle            │
│                Last finished   │
│                today, 10:42 AM │
│                                │
│           View team            │
│                                │
│ Business discovery       3  ›  │
│ Recent activity             ›  │
│                                │
│ Outputs                        │
│ ▤ Supplier price review     ›  │
│ ▤ Research summary          ›  │
│ ▤ Operations checklist      ›  │
╰────────────────────────────────╯
```

The first row contains the actual saved Chief avatar and display name. Profile editing opens the existing form. Keep the saved PNG upload and color presets. The screenshot's expressive mascot suggests an optional original coral avatar preset for Archipelago. It must be an identity choice, not a generic AI sparkle or an external image fetch. Prefer the user's already saved avatar over a new default.

The reference's “Call” button maps to **View team**, linking to the existing Agents roster, for the current product. Speech calls are outside the existing feature set. “Hannah's browser” maps to the existing **Business discovery** records. Do not introduce a controllable browser or show general website visits. **Recent activity** opens the detailed panel, avoiding two actions with the same destination.

### Availability semantics

The card describes the Chief's own most recent confirmed activity. The team activity summary can report distinct work by another agent. Do not use aggregate fleet work to say the Chief personally performed a task.

| Observation | Compact card copy |
|---|---|
| Chief has a fresh running claim | “Working” or “Waiting for response” |
| Another agent has a fresh running claim | “Milo running” beneath the Chief's own idle state |
| No work executing, with a dated result | “Idle · Last completed [time]” |
| No work recorded | “Idle · No work recorded yet” |
| Manual dispatch required | Secondary detail “Manual job launches” |
| Queued work | “1 queued” and a real next action or explanation |
| Paused | “Chief paused” or “Fleet paused”, using the correct scope |
| Stale or unavailable | “Activity unconfirmed” or “Status unavailable” |
| Owner decisions | “2 decisions to review”, with direct access to review |

Relative times are calculated from actual event timestamps. A successful polling request is not activity. Never say “Active 22 hours ago” merely because the app was open then. An older undated job can appear as a result with “Time unavailable.”

The current overview's `recent` list is capped across the fleet. Do not derive the Chief's last activity or absence of results from that list alone. If needed, add a bounded Chief-specific read of its latest recorded event, completion and up to three confirmed outputs. Reuse `JobStore` and the owner read model. Explicitly distinguish incomplete history from a confirmed empty result.

If the profile card contains a current-work line, use one subtle fresh-activity marker. Keep idle and historical states static. A disconnected overview must immediately stop any ongoing indicator.

### Activity detail

Retain the existing Activity inspector's recorded information. Open it from **Recent activity** or the top toolbar. On desktop, replace the card's contents within the same right region or expand the card vertically into its available height. Preserve the card's anchor and a Back control. Use independent scrolling for longer history.

The detail order is:

1. Decisions awaiting owner review.
2. The actual executing job and latest recorded event, if any.
3. Queued and scheduled jobs, including their dispatch constraints.
4. Recently completed or failed results with timestamps and links.
5. The seven-day outcome chart where history is complete.
6. Last checked time and dispatcher details.

The chart remains one level deeper than the resting profile. It describes recorded outcomes, not a productivity estimate. Do not insert animated counts or a fake progress meter into the compact card.

### Outputs

Use existing owner-visible result references, with filename or title, agent and real completion metadata on demand. Keep the list to three rows with a **View all results** link. Each row opens its corresponding job result. The existing job detail supports copying and downloading Markdown.

Use an existing job result as a “Result” rather than a file if the system cannot prove that a file exists. Do not derive filenames or file paths from arbitrary response text. Do not enumerate unrelated private agent files.

For the first release, scope Outputs to the Chief's confirmed results and label team results separately when useful. If artifact provenance becomes available through existing verified workspace operations, display those real files in a distinct section with their original job association. A new artifact registry, uploads and file-sharing permissions are optional follow-up work, not prerequisites for the visual redesign.

### Sources

Display a single **Business discovery · N results** row. Open a compact list using the existing `overview.sources` and search run status. Keep titles, domains, two-line excerpts and a shared provenance line. The complete view contains full excerpts.

If a recorded response has no explicit source association, show these in the profile card as fleet discovery rather than as citations below that response. Keep the existing search-unavailable and stale-cache behavior. Provide a stable URL-based key and preserve external-link privacy settings.

## 7. Composer

The composer is a floating capsule aligned with the reading column. It contains one text area, a send control and an optional left insert-prompt menu.

- Default placeholder: “Send a message”.
- Keep the hidden accessible label “Message your Chief of Staff”.
- Start at one line and grow naturally to a reasonable maximum height, then scroll within the textarea.
- Use a circular 36–40 px coral send glyph within a 44 px interaction area. Keep it mounted when its enabled state changes.
- Enter sends according to the existing keyboard behavior. Shift+Enter inserts a line break. Preserve IME composition and the 4,000-character limit.
- The `+` control, if included, opens the existing starter prompts as an insert-text menu. It does not upload a file or start a job by itself.
- Omit the microphone and call controls unless the corresponding capability is implemented. Do not use disabled decorative controls to match a screenshot.
- Keep persistent helper copy out of the resting composer. Surface specific failure, pause, pending recovery and approval information above it when relevant.
- Preserve unsent drafts, request recovery and the existing `canSend` checks. Do not clear sent text before the durable submission has been accepted.
- Keep the composer above the mobile software keyboard and safe-area inset. The message area scrolls independently.

## 8. Visual tokens

Apply Chief-specific overrides inside the Chief page or its shell variant. The existing global Archipelago tokens continue to govern other destinations.

These colors are initial proposed values. They are visual estimates from the supplied image, not sampled source-app tokens.

| Token | Initial value |
|---|---|
| Chief canvas | `#FFFFFF` |
| Rail | `#FCFCFC` |
| Incoming bubble | `#F0F1F1` |
| Owner bubble | `#F18770` |
| Owner bubble ink | `#271611` |
| Primary text | `#161616` |
| Secondary text | `#676A6A` |
| Card border | `#E8E9E8` |
| Soft neutral action | `#F1F2F2` |
| Profile and composer shadow | `0 2px 12px rgb(0 0 0 / 5%)` |
| Active send | Accessible coral with contrasting send glyph |

The screenshot uses white owner-bubble text on coral. Confirm contrast in the prototype. Dark text on the lighter coral preserves the reference's fill and meets legibility needs. If white text is preferred, use a darker coral that achieves at least 4.5:1 for normal text. Disabled controls still need recognizable geometry.

Use the bundled Inter Variable font for continuity, with system fallback. The reference has a native messaging rhythm. Start at 15–16 px for message text with 1.45–1.55 line height, 12–13 px for time and status, and 18 px medium-weight profile name. Use weight and spacing to establish hierarchy. Do not enlarge page headings or sprinkle badges across messages.

## 9. Motion and interaction

StageShow's `messages` example is the primary reference for the bubble handoff. Its `ai-chat` example supplies the separation between a pending response, streamed content and later evidence. The `panel-annotation` and `overlap` examples inform the floating profile composition.

Apple Design supplies the interaction rules: immediate feedback, spatial consistency, interruptibility, legibility and respect for reduced motion.

The ordinary app uses actual asynchronous state rather than StageShow scripts or authored typing delays.

| Interaction | Recommended motion |
|---|---|
| Send pressed | Immediate surface feedback, a small scale to about 0.97; the action commits on release |
| Owner message accepted | One natural-width bubble enters from the composer side; 150–220 ms opacity and small translation |
| Confirmed model request | A small received bubble with three subtly animated dots, plus accessible waiting status; only while a current provider request is observed |
| Queued message | Static “Queued” or waiting-for-dispatch label, no typing dots |
| Provisional response | Keep the same received bubble in place as real text appears. Expand its height without stretching glyphs |
| Response completed | Replace the provisional state with the committed response inside the same bubble. Stop the dots. Keep all earlier messages |
| Profile card opens | Small right-anchored slide and fade, roughly 180–240 ms, with no blocking scrim on desktop |
| Activity detail | Content crossfades or slides slightly within the existing card; preserve header and anchor |
| Source disclosure | Chevron rotation and natural-height reveal, roughly 160–220 ms |
| Mobile sheet | Short directional entrance and return, using native dialog or equivalent accessible semantics; no required swipe |
| Error or stale state | Immediate text change and stop active motion |
| Reduced motion | Immediate state and layout changes, with a static dot or text equivalent |

The pending dots are intentionally different from the previous page's generic activity pulse. They belong inside the assistant's response slot and represent confirmed response execution. The owner may be waiting for the queue, a review or recovery; none of those states should appear as typing.

Avoid starting a new animation on every poll, rebuilding existing message bubbles, or moving the composer when only the card's text changes. The implementation should animate changed geometry from its current value or use interruptible CSS transitions. No new animation dependency is required for these button and panel interactions.

## 10. Responsive layouts

### Wide desktop

At approximately 1280 px and above, default to the visible card and narrow rail when the remaining chat region is at least 640 px wide. At larger widths, use the reference proportions. Ensure the card cannot cover the composer or conversation.

### Compact desktop and tablet

When the rail, card and readable thread no longer fit, close the card by default and expose it from the top-right profile control. Use an anchored side sheet when sufficient space exists or an accessible modal otherwise. Keep the conversation centered and avoid a horizontally scrolling main page. Reopening the card should preserve the current conversation scroll position.

### Phone

```text
╭─────────────────────────╮
│ ‹  [Avatar] Avery  ⋯  ◫ │
│                         │
│ ╭───────────────────╮   │
│ │ Assistant answer  │   │
│ ╰───────────────────╯   │
│              ╭──────╮   │
│              │ yes  │   │
│              ╰──────╯   │
│        Today 10:42      │
│ ╭─────────────────────╮ │
│ │ New response        │ │
│ ╰─────────────────────╯ │
│                         │
│ ╭─────────────────────╮ │
│ │ +  Send a message ↑ │ │
│ ╰─────────────────────╯ │
╰─────────────────────────╯
```

The rail becomes the existing workspace navigation drawer. The Chief name and avatar occupy the compact header. The profile opens as a full-height sheet or page with a visible close control. Activity and Outputs remain accessible from it.

Use 12–16 px content margins and maximum bubble widths near 92% incoming and 82% outgoing. Preserve text legibility at 320 px and at increased text scale. Long answers, outputs and source excerpts scroll naturally.

Test both fresh loads and resizing between desktop and phone while the card, source disclosure or composer is open. Restore focus to the opener on dismissal. Preserve drafts and scroll positions.

## 11. Implementation sequence

The target layout is fixed by the screenshot. Before production edits, compare an isolated static prototype of the proposed reserved-column card with an overlay variant at 1440, 1024 and 390 px. The reserved-column direction is preferred because it matches the screenshot and keeps the conversation unobscured. Use the comparison to settle actual breakpoints and margins. Do not use prototype data in the real workspace.

The following phases are proposed landing units. Each ends in an independently usable state.

```text
P1 Reference baseline and prototype
  → P2 Chief shell and desktop composition
      → P3 Messages and composer
      → P4 Profile card, activity, outputs and sources
  P3 + P4 → P5 Motion and responsive behavior
            → P6 Integrated verification and handoff
```

### P1. Reference baseline and prototype

- [ ] Capture current `/chief` with the existing disposable fixture in settled, running and idle states.
- [ ] Record desktop and phone screenshots and current geometry of thread, headers, composer and Activity panel.
- [ ] Use the StageShow `messages` and `ai-chat` examples for motion and message geometry. Compare a reserved profile column with an anchored overlay using the same fictional prototype text.
- [ ] Review the prototype with the supplied screenshot at matching viewport proportions, selecting the version that preserves the reference silhouette and a usable reading width.
- [ ] Result: agreed visual target and baseline evidence. No production change.

### P2. Chief shell and desktop composition

- [ ] Depends on P1. Edit `workspace-shell.ts`, `workspace-shell.js`, `workspace-chief.html`, Chief-scoped CSS and relevant navigation styles.
- [ ] Collapse Chief shortcuts by default without changing other pages' docking preference. Implement one compact toolbar and the reserved right profile region.
- [ ] Preserve destinations, search, archived conversations, new chat, profile editing and direct links.
- [ ] Verify at reference-like desktop, 1440 px, 1024 px, 390 px and 320 px. On other destinations, compare against the existing shell screenshots.
- [ ] Result: the new silhouette matches the screenshot, with a centered conversation and one floating card region.

### P3. Messages and composer

- [ ] Depends on P2. Edit `workspace-chief.html`, `workspace-chief.js`, `workspace-chief.css`, and `job-export.js` if inline formatting is shared.
- [ ] Render natural-width incoming and outgoing bubbles; add date grouping, safe inline formatting, and a compact growing composer.
- [ ] Retain stable records and output text. Preserve send, draft, reload, recovery, archive and review behavior.
- [ ] Verify one-line, multiline, extremely long and code-rich messages; exact text on copy. Compare the composer and bubble geometry with P1's reference.
- [ ] Result: the conversation resembles the reference without sacrificing real response content.

### P4. Profile card and evidence

- [ ] Depends on P2. Edit Chief HTML, CSS and JS, `workspace-activity.js` if needed, and existing owner read mapping only for absent factual metadata.
- [ ] Move workspace-level context out of the chat footer into the real profile card. Add saved identity, last observed activity, recent work, verified outputs and the compact source disclosure.
- [ ] Preserve the existing detailed Activity view, valid review links, chart conditions and partial-read semantics.
- [ ] Verify one running worker and two queued workers, idle, manual mode, failed jobs, uncertain activity, no outputs, old undated results, partial reads, and source errors.
- [ ] Result: the card is compact while the owner can reach all operational evidence.

### P5. Motion and responsive behavior

- [ ] Depends on P3 and P4. Edit Chief styles and event rendering, with small shared-shell changes only where needed.
- [ ] Animate the accepted message, actual waiting dots, provisional response handoff, profile card and source disclosure. Implement reduced-motion alternatives.
- [ ] Keep message IDs, focus, scroll anchor and draft intact. Restore the opener on close. Confirm the header and composer remain stationary.
- [ ] Record a real fixture conversation from send through completion at desktop and phone sizes. Inspect the intermediate frames and the final result, not just a still.
- [ ] Result: interactions are responsive and calm in the same visual language as the reference.

### P6. Integrated verification and documentation

- [ ] Depends on P5. Extend `scripts/verify-dashboard-audit.mjs` and targeted tests to assert new behavior while preserving the existing execution and payment assertions.
- [ ] Run Node 22 `pnpm typecheck`, `pnpm test`, Chrome and WebKit dashboard audits. Use disposable `ARCHIPELAGO_HOME` and existing local provider fixtures.
- [ ] Check desktop and phone geometry against P1 and the reference. Verify contrast, keyboard, screen reader landmarks, reduced motion and 200% text zoom.
- [ ] Update Chief-specific design/handoff documentation. Run `graphify update .` after the code changes.
- [ ] Present before/after screenshots and a short motion capture for owner review before merging a change to these interactions.

## 12. Verification gates

| Check | Pass condition |
|---|---|
| Visual silhouette | At a reference-like viewport, one narrow left rail, one conversation column, one shallow composer and one right profile card; no extra fixed dashboard column |
| Bubble parity | Natural-width received and sent bubbles with the specified neutral/coral treatment; long text remains legible and wraps |
| Composer | Single line when empty; grows for text; retains draft and existing send/recovery semantics |
| Worker truth | Fresh running versus queued, paused, idle, failed and unknown are distinguishable; no active dots for stale or unconfirmed work |
| Profile | Saved name/avatar, correct last recorded activity; no invented date or cross-agent activity attribution |
| Outputs | Rows correspond to actual recorded results and open those exact records |
| Sources | Real returned discovery records, run provenance and no implied website access; disclosure remains open on refresh |
| Approvals | Exact existing review route and amount/scope requirements preserved |
| Navigation | Back, new chat, history, rename, archive, restore, search, workspace destinations and direct links still operate |
| Responsive | No document-level horizontal overflow at 320, 390, 768, 1024, 1280, 1440 and 2000 px; no card overlaps and no hidden composer |
| Accessibility | WCAG AA contrast, meaningful labels, visible focus, keyboard dismissal, reduced motion and enlarged text |
| Polling | Unchanged messages remain mounted. Changes update only the affected message/card regions. No fake progress and no extra inference requests |
| Performance | Compare P1's same fixture and browser with P6. No extra polling requests per cycle, no unchanged-message child-list replacement, and no new persistent full-page animation. Investigate any measurable increase in render work or dropped animation frames before release |

Use the existing `verify` skill's disposable-state browser workflow. The previously tested execution read model and worker freshness are the authority for this redesign. The full visual target, actual text zoom behavior, motion and profile-card breakpoints remain to be proved during implementation. The supplied screenshot and source inspection establish the plan, not a claim that the updated UI already exists.

## 13. Scope

The launch target is visual parity for the Chief's existing conversation experience and a more compact presentation of its actual operational evidence. Future calls, speech dictation, new browser capabilities, autonomous background chat messages and file uploads require their own capability design and approval. They are not required to reproduce the reference's appearance.

The plan is ready for implementation approval. No production application files are changed by this planning pass.
