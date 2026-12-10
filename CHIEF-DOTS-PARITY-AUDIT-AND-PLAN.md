# Chief of Staff: Dots visual parity audit and refinement plan

December 8, 2026. Audit and proposed changes only.

## 1. Goal

Refine the existing `/chief` page to match the supplied Dots conversation screenshot much more closely. The previous redesign established the correct overall layout. This pass addresses the differences in visual scale, conversation rhythm, navigation placement, profile identity, typography, and material.

The screenshot is the visual authority. It is a 2000 × 1255 image of an established conversation. The original application's CSS, display scaling, font files, colors, mobile design, and motion are unknown. Reference coordinates below are estimates from that image. Archipelago values are CSS pixels at a matching viewport, unless otherwise stated.

**Scope:** only the Chief of Staff conversation, its local dialogs, and the shell adjustments required on that route. The Agents directory and specialist detail pages are outside scope.

Preserve the durable conversation store, real provider waiting and provisional output, saved profile, archived chats, request recovery, owner approvals, actual output links, and business discovery evidence. The visual target does not warrant new voice, microphone, file attachment, or internet browser capabilities.

## 2. Executive findings

The first Chief redesign is structurally close to Dots. At 2000 px, its message column and composer have almost exactly the same horizontal position and width. Both use a white field, right-aligned coral owner messages, gray replies, an on-demand shortcuts panel, and a floating profile.

The remaining differences are visible even at thumbnail size:

1. **The navigation starts in the wrong place.** Our selected Chief icon is at the top of the left rail. Dots has a separate full-width top control row; the selected destination begins below it. Our rail is narrower and its icons are packed closer together.
2. **Conversation text is undersized.** Our 16 px answer text and 15.2 px owner text are smaller than the reference's apparent 18–19 px conversation type. Profile metadata and outputs are smaller still.
3. **The profile lacks the reference's personal identity.** A small initial on a colored circle, three separate identity/status lines, and tiny output labels make it feel like an administrative summary. Dots uses an expressive 80 px avatar, larger name and activity line, and generous readable rows.
4. **The thread reads as separate task/result cards.** Every completed turn has a permanent Activity and Copy strip. The reference reads as consecutive messages, with very small spaces between related received messages and discreet date separators.
5. **The composer is too sharply outlined.** It has a dark 1 px border, 56 px height, and a 12 px bottom margin. The reference is a softer 61 px capsule with a faint edge, about 20 px from the bottom.
6. **Missing scroll-edge treatment.** Dots visibly fades older content near the top toolbar. Our message scroll region begins abruptly below it.

The recommended result is a focused refinement, not another full-page rebuild. Retain the existing right-column geometry and backend contracts. Change the visual hierarchy and presentation of the records already available.

## 3. Exact desktop comparison

The reference coordinates in this table are approximate image-space bounds. The incumbent geometry initially comes from the completed 2000 × 1255 fixture capture:

`/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/dots-final-proof.4okPz4/desktop.png`

Two independent assessments also inspected the current running Chief page on a disposable fixture. The fresh Chromium capture corroborates the earlier screenshot's geometry. Its content is a single completed turn, so its vertical whitespace differs from the earlier three-turn fixture. Do not use different message content as a pixel-diff failure.

Fresh evidence:

- [Desktop capture, 2000 × 1255](file:///private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/agents-assessment-b.BpXshx/chief-corrected-2000x1255.png)
- [Phone capture, 390 × 844](file:///private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/agents-assessment-b.BpXshx/chief-corrected-390x844.png)
- [Narrow phone capture, 320 × 844](file:///private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/agents-assessment-b.BpXshx/chief-corrected-320x844.png)
- [Full measured geometry and computed styles](file:///private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/agents-assessment-b.BpXshx/chief-detailed-geometry.json)
- [Independent browser assessment](file:///private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/agents-assessment-b.BpXshx/chief-only-report.md)

### Measured responsive baseline

Rectangles are `x, y, width, height` in CSS px at device scale factor 1. The values are rounded for display.

| Object | 2000 × 1255 | 1440 × 900 | 390 × 844 | 320 × 844 |
|---|---|---|---|---|
| Rail | 0, 0, 60, 1255 | 0, 0, 60, 900 | Hidden | Hidden |
| Header | 60, 0, 1940, 55.2 | 60, 0, 1380, 55.2 | 0, 0, 390, 60 | 0, 0, 320, 60 |
| Actual reading region | 342, 63.2, 976, 337 | 110, 63.2, 976, 337 | 16, 69.6, 358, 528.6 | 16, 69.6, 288, 648.2 |
| Owner bubble | 850.2, 111.1, 467.8, 44.3 | 618.2, 111.1, 467.8, 44.3 | 80.5, 117.5, 293.5, 67.9 | 67.8, 117.5, 236.2, 91.5 |
| Received bubble | 342, 166.7, 858.9, 187.2 | 110, 166.7, 858.9, 187.2 | 16, 196.6, 329.4, 355.2 | 16, 220.2, 265, 451.2 |
| Activity / Copy strip | 342, 356.2, 250, 44 | 110, 356.2, 250, 44 | 16, 554.2, 250, 44 | 16, 673.8, 250, 44 |
| Composer | 342, 1187, 976, 56 | 110, 832, 976, 56 | 16, 776, 358, 56 | 16, 776, 288, 56 |
| Profile card | 1600, 57.6, 387.2, 496.4 | 1136, 57.6, 291.2, 496.4 | Modal | Modal |

No outer page overflow was observed at these four widths. Expanding the activity list made the conversation scroll independently; the toolbar and composer stayed in place. A 20-line unsent draft grew the composer from 56 to 170 px without bottom-edge movement. The textarea capped at 160 px; internal scroll handled remaining text. Actual software keyboard and safe-area behavior were not measured.

The table below compares the visual elements against the Dots screenshot.

| Component | Dots, reference | Archipelago, incumbent | Difference and target |
|---|---|---|---|
| White canvas | White across the main area | `#fff` Chief canvas | Already close; keep. |
| Left rail | x=0–69, faint divider | x=0–60, `#fcfcfc`, pale edge | About 9 px narrower. Test 68–69 px for Chief only. |
| Top left controls | Centers near x=31,71,108,147; y=29 | Chat/previous/next/compose start after the rail, with fixture label before them in fixture mode | The first control is too far right, and the rail begins above the intended row. Move Chief's navigation into one full-width bar. Retain fixture identification. |
| Selected rail icon | Approximately y=91, beneath toolbar | Approximately y=36 | About 55 px too high. Start destination navigation below the control row. |
| Rail destination pitch | Approximately 56–59 px | 46 px (44 px target + 2 px gap) | Increase rhythm to 56–58 px; keep accessible hit targets and all actual destinations. |
| Toolbar right | Ellipsis, phone, settings/list, right-panel glyph. Centers approximately x=1829,1874,1919,1970 | Ellipsis, activity and right-panel glyph. Centers approximately x=1880,1924,1968 | Use actual actions. Do not add a nonfunctional Call button to fill a slot. Align the three supported glyphs to the right. |
| Reading region | x≈344–1320, width≈976 | x≈342–1318, width≈976 in prior capture | Near-exact horizontal match. Preserve max width and centered reserved region. |
| Received max width | x≈344–1201, width≈857 (88% of reading region) | x≈342–1201, width≈859 (88%) | Already close. Keep the percentage. |
| Assistant bubble padding | Approx. 20–22 px horizontal, 12–14 px vertical | 16 px horizontal, 11.2 px vertical | Increase inline padding by 4–6 px and block padding by 1–3 px. |
| Assistant corner radius | Approx. 28–30 px on long responses | 23.2 px | Increase to 26–30 px, responsive to content. |
| Assistant body | Approx. 18–19 px, line pitch 26 px | 16 px / 24 px | Increase reading text to 18 px / 26 px. Test 17 and 18 at smaller widths. |
| Assistant fill | Soft, slightly green-gray neutral | `#f0f1f1` | Very close. Compare a warmer green-neutral such as `#F0F2F0` in a still. Do not claim an exact sampled color. |
| Owner short bubble | “yes” around x1245–1319, width 74 px, 48 px high; white lettering | Current owner text 15.2 px, 23.56 px line height, 20.8 px vertical + 32 px horizontal padding | Use 18 px / 26 px, 11 px vertical, 20–22 px inline. Exact width depends on text. Keep contrast-safe ink. |
| Owner fill | Soft coral approximately the shade of `#F18770` | `#f18770`, dark `#271611` text | Hue is already close. Retain accessible dark text unless a darker coral with white text is chosen. |
| Within response grouping | About 5–7 px between related received bubbles | One received block per persisted turn | Keep a single canonical result per turn. Group only genuinely separate recorded response parts, if a future backend supports them. |
| Speaker gap | Approx. 20–24 px | Turn grid gap 11.2 px, then 44 px Activity/Copy row, then 16 px next turn gap | Permanent turn tools create larger and irregular visual gaps. Make completed-turn tools compact and contextual without removing access. |
| Date separator | Centered, approx. 16 image px, around y679 | 12.8 px, top and bottom padding 12/5.6 | Increase to 14–15 px; use date/time as the group separator, instead of extra per-message chrome. |
| Top scroll edge | Older content fades up beneath toolbar | Hard top boundary; no fade | Add a short fade only when older content extends under floating chrome. |
| Latest message vs composer | Latest visible answer ends around y1154, composer starts y1174, ~20 px gap | In prior short fixture, last answer/tools end around y986, composer starts y1187, ~201 px of spare space | Different history length explains some difference. For long history at latest, preserve a 16–20 px bottom content gap. Keep short histories naturally top-aligned; do not artificially push one reply to the bottom. |
| Composer bounds | x344–1320, y1174–1235, h61, bottom 20 | x342–1318, approximately y1187–1243, h56, bottom 12 | Increase height by 5 px and bottom margin by 8 px. Target y1174–1235 at 1255 px height. |
| Composer material | Near-white capsule with very light hairline edge and diffuse shadow | `#fff`, `#c4c5c5` border, 26.4 px radius, `0 2px 12px / 5%` shadow | Use lighter border, true capsule at one line, and more subtle separation. Maintain visible focus. |
| Composer controls | Plus, light placeholder, mic, round upward send | Plus opens real prompt menu, placeholder, round send (44 px) | Preserve plus and send. Omit unsupported mic. Visually size the circle around 38–40 px inside a 44 px target, with equal insets. |
| Profile position | x1593–1992, y69–550 | Approx. x1600–1987, y58–554 in prior capture | Start about 11 px higher and 7 px farther right; card approx. 388 vs 399 px wide. Target x1592–1992 and y69. |
| Profile radius | Approx. 22 px | 20 px | Target 22 px. |
| Profile inset | Approx. 21–23 px | 18.4 px | Target 20–22 px. |
| Avatar | Orange illustrated mascot ~80×80 | 64×64 sage letter avatar | Increase 16 px. Add an optional original illustrated identity; preserve all saved choices. |
| Profile name | Approx. 22 px, medium/semibold | 18.4 px control, inherited strong weight | Increase to 21–22 px / 26–28 px. |
| Presence line | One concise “Active 22 hours ago” line, approx. 18 px | “Idle” then “Last activity …” on separate 13.4 px lines | Combine idle and recorded last activity into one concise line. For queued, running, paused, partial or unavailable states, preserve the exact status. |
| Profile primary action | x1615–1969, y200–248, h48 | Full-width View team, y171–215 in prior capture, h44 | Position follows avatar/header. Use 48 px min height, 16–17 px text, neutral fill. |
| Discovery row | Browser, icon and label around y290 | Business discovery, count/chevron around y251 | Keep real discovery and count. Increase text to 16–17 and row spacing. Do not imply web browsing. |
| Recent activity row | Text + adjacent chevron around y346 | Text and chevron at opposite card edges around y295 | Bring chevron near label and align it with icon/label lane. |
| Outputs | Section label around y398; title text ~18 px; three document rows roughly y435,473,510 | Label ~14.4 px, output text ~13.8 px, text `▤` glyph, trailing View all results link | Increase type; use consistent document icon; show View all beside heading if supported. Preserve link to actual job record and full text for truncated labels. |

### Priority review and confirmed usability gaps

Assessment A focused on design and hierarchy. Assessment B recorded geometry, responsiveness, and interaction evidence. Their findings agree that the layout should be refined rather than replaced.

| Priority | Finding | Resolution |
|---|---|---|
| P1 | The name is visibly `A...` at 320 px. Its text box is only 24.8 px wide; header controls shrink to 40 px. | Allocate a real identity region. Move secondary actions into a labeled menu before reducing hit sizes. Keep fixture identification. |
| P1 | Small profile and message type plus an initial avatar weaken the conversational identity. | Enlarge the type, avatar and insets; keep saved identity choices. |
| P1 | Permanent activity/copy strips interrupt the main reading rhythm. | Compare compact/contextual completed tools. Keep review and execution state visible. |
| P2 | Profile edit target measures about 49.8 × 27.6 px and View all results target is 34.7 px high. | Preserve the visual size but expand hit areas to at least 44 px. |
| P2 | At 1440 px all three output titles truncate visually. | Allow controlled two-line titles or an accessible title expansion without requiring hover. |
| P2 | In a Chromium accessibility snapshot, icon-only `summary` controls appeared as a group rather than exposing their name. | Verify the names through the accessibility tree and a real screen reader. Use native buttons with explicit expanded state if the disclosure semantics remain insufficient. |
| P3 | The circular icon styling is overridden by `.chief-control`'s later 12 px radius. | Define scoped icon-only control geometry after shared control styles. |

The independent design assessment rated the interface against Nielsen's ten heuristics. Normalizing its severity scale to a four-point quality scale gives 27/40, a provisional expert judgment rather than a usability test. The weakest areas are natural conversational presentation, consistent navigation, recognition of icon-only actions, and visual hierarchy. Strong areas are durable request recovery, activity evidence and explicit review behavior. The new design should preserve these strengths.

The local Impeccable detector returned no regex findings but reported missing HTML parser modules (`htmlparser2`, `css-select`, `css-tree`, `domutils`). Selector matching, CSS custom properties and computed contrast were not evaluated. This is an incomplete automated scan, not a clean accessibility result. The manual browser observations above take precedence. No detector overlay or remote script was injected.

The Chief-only geometry run made 90 fixture-local GET requests. It captured 14 screenshots, including expanded activity, profile modals and multiline drafts. The audit used only disposable state; it did not submit messages or perform provider or bank actions. The fixture server has stopped.

### Contrast evidence

Calculated WCAG contrast ratios for the current color tokens:

| Foreground / background | Ratio |
|---|---:|
| White / `#F18770` coral | 2.49:1 |
| `#271611` dark ink / `#F18770` coral | 6.98:1 |
| White / darker `#BF4B35` coral | 4.91:1 |
| `#161616` / `#F0F1F1` received | 15.99:1 |
| `#676A6A` / white | 5.46:1 |
| `#77716A` / white (current composer placeholder) | 4.82:1 |

Keep the current coral/dark text treatment. A white short message on light coral in the screenshot does not meet the 4.5:1 target for ordinary text. The same applies to making the placeholder as faint as the reference. A pale placeholder can still be visually subordinate with a compliant foreground.

## 4. Root causes in the current implementation

| File / area | Current behavior | Proposed responsibility |
|---|---|---|
| `workspace-shell.ts` navigation and toolbar | Shared left rail begins at top of screen. Chief-specific toolbar contains fixture label and mobile menu. | Scope a Chief-only layout with one top bar across the full viewport and a rail positioned below it. |
| `workspace-shell.js:25–38` | Moves shared toolbar into `.chief-nav-actions`. Default Chief shortcuts closed. | Keep existing preference isolation; place fixture label in a separate fixed chrome slot that does not push navigation buttons. |
| `workspace.css:102–153,622–625` | 60 px rail, 44 px button heights, 2 px main navigation gap. | Chief-only 68 px rail, approximately 56 px row pitch. Preserve other pages. |
| `workspace-chief.html:3–30` | Chat, previous/next, compose, identity, actions and profile controls. | Keep actual controls, but use a continuous toolbar and make current conversation identity discoverable when profile is hidden. |
| `workspace-chief.css:155–222` | 61 rem column, 88% answer width; 16 px body and permanent per-turn tools. | Retain horizontal geometry, enlarge text and padding, refine grouped rhythm. |
| `workspace-chief.js:473–611` | Each owner message and canonical response has stable turn nodes. Activity disclosure and Copy always render for completed turns. Date groups use a 30-minute boundary. | Retain turn identity, status, and approvals; change completed-turn action presentation and date typography. |
| `workspace-chief.css:314–355` | Border-heavy, 56 px composer; 12 px bottom padding. | Light capsule, 60–61 px minimum, 20 px bottom inset, multiline growth. |
| `workspace-chief.css:398–425` | Small fonts and avatar, separate status lines, full-width chevron row, text output glyph. | Enlarge card identity and controls with consistent icon lanes and document icon. |
| `workspace-chief.js:385–422` | Chief-only presence and output metadata. Presence shows separate `Idle` and `Last activity`. Output titles come from actual job refs. | Present state and last activity compactly. Move View all into the Outputs heading; continue to show partial states. |
| `workspace-chief.js:647–725` | Two read calls; active poll 1 s, idle 10 s, retry 5 s. Restores pending submission by message ID. | Retain refresh cadence and recovery. Only update changed display content. |
| `workspace-chief.js:788–894` | Reserved card at 1080 available px, modeless desktop inspector, native modal on narrow screens. | Preserve panel semantics and focus fixes. Add subtle symmetric motion only where useful. |
| `job-export.js` | Safe block/inline formatting, validated HTTP(S) links, exact copy/download. | Keep renderer and raw export. Adjust Chief typography, not model content. |
| `workspace-reads.ts:236–290` | Chief-specific latest activity and successful output refs. | Existing data is sufficient for visual polish. No new worker or provider architecture. |

Two important content distinctions explain why Dots has shapes that Archipelago should not copy literally.

**Independent received messages.** Dots shows interim text, final results and a later unsolicited update as separate bubbles. Archipelago currently has one persisted owner message and one supervised result per turn. A provisional answer is the temporary version of that result. Do not invent a second message or retain an extra provisional bubble after completion. If the product later adds independent scheduled Chief notifications, they require their own durable event/message identity and delivery model.

**Permissions and outputs.** The reference shows inline permission choices and files with `.md` names. Archipelago exposes real worker proposals, review-required jobs, and job results. Keep actual review links and saved job names. Do not create fake Allow/Deny actions or pretend a textual job result is a file.

## 5. Proposed design

### 5.1 Desktop composition

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│ ◫  ‹  ›  ✎                                                 ···   ≋   ◫      │
├───┐                                                                         │
│ ◉ │          [Older work gently fades at the scroll edge]   ╭──────────────╮ │
│ ⌂ │                                                         │ [Avatar] Avery│ │
│ ♙ │          ╭────────────────────────────────────╮        │ Active …     │ │
│ ▷ │          │ Actual Chief reply with larger      │        │              │ │
│ ▤ │          │ text and generous rounded padding.  │        │  View team   │ │
│   │          ╰────────────────────────────────────╯        │              │ │
│   │                                   ╭───────────╮         │ Discovery  › │ │
│   │                                   │ Thank you │         │ Activity   › │ │
│   │                                   ╰───────────╯         │              │ │
│   │                    Yesterday 9:47 AM                    │ Outputs  All │ │
│   │          ╭────────────────────────────────────╮        │ ▤ Actual ref │ │
│   │          │ A recorded completed response.      │        │ ▤ Actual ref │ │
│   │          │ Its details are available on demand.│        │ ▤ Actual ref │ │
│   │          ╰────────────────────────────────────╯        ╰──────────────╯ │
│   │                                                                         │
│   │          ╭─────────────────────────────────────────╮                    │
│ ⌕ │          │ +    Send a message                 ↑   │                    │
│ ⚙ │          ╰─────────────────────────────────────────╯                    │
└───┴─────────────────────────────────────────────────────────────────────────┘
```

Use one clear foreground object: the conversation. The profile is a supporting object with the same visual weight as the reference. Keep its intrinsic height so a review, unavailable source, long name or partial result can enlarge it as needed. Do not fill empty space with extra tools or charts.

### 5.2 Coordinate targets

At 2000 × 1255:

- Full-width toolbar 56 px high, with control centers near y28. Left group begins about x10. Use 44 px targets and 18–20 px glyphs. Avoid overlapping targets to replicate the reference's denser pitch.
- Rail width 68 px. Start destination rows below the header, first row around y68–112. Use 44–48 px targets with 10–12 px row gaps.
- Right track about 408 px, with 8–12 px side inset. Profile begins near x1592 and y69.
- Reading max width 976 px. Center it in the remaining region. The calculated start at x342 is within 2 px of the reference.
- Received max width 88%; owner max width 76%. Natural width for short messages, bounded on small viewports.
- Profile avatar 80 px on wide screens, 64–72 px on narrow panel. Name 22 px, status 16–18 px. Neutral primary row 48 px.
- Bottom composer 60–61 px, lining up with the thread, bottom margin 20 px. Leave 16–20 px between the current end of a long thread and the composer.

### 5.3 Typography tokens

Use scoped Chief tokens so changing type does not affect dashboard screens:

| Token | Current | Proposed |
|---|---:|---:|
| Answer body | 16 / 24 | 18 / 26 |
| Owner message | 15.2 / 23.56 | 18 / 26 |
| Answer paragraph spacing | 6.4 px | 8 px |
| List indent | 22.4 px | 30–34 px, with adequate bullet gap |
| Date stamp | 12.8 px | 14–15 / 21 |
| Card name | 18.4 px | 22 / 28, medium or semibold |
| Card status | 13.4 px | 16 / 23 |
| Card action | 14.4 px | 16–17 / 24 |
| Output and discovery row | 13.6–13.8 px | 16–17 / 23 |
| Composer | 16 px | 17–18 / 26 |
| Completed-turn tools | 11.7 px | 13 px, contextual |

Retain the bundled Inter Variable initially. The screenshot looks closer to a platform UI font, but the actual font is unknown. Compare two stills with Inter at 18/26 and the platform system font at the same optical size. Choose the closest readable result across Chrome and WebKit without changing global typography.

Use optical sizing where supported. Keep body tracking near zero. Avoid applying the shared heading tracking or small-text tracking to the full conversation.

### 5.4 Conversation rhythm and action disclosure

The reply bubble is the primary reading object. Related blocks within a response should use paragraph and list spacing, rather than separate outer cards. Keep a gap of about 20 px between speaker changes. Use extra separation for actual date groups.

Completed-turn tools are necessary but should not compete with the answer.

- Keep the existing expandable Activity content and Copy behavior.
- On pointer hover or keyboard focus within a completed turn, show a compact tool row or anchor it to the bottom edge of the bubble without obscuring text.
- On touch, provide an always discoverable compact **More** control or a short action row. Do not require a long press or hover.
- When Activity is expanded, show its real record list in normal document flow.
- Queued, running, recovery, stale, failed, needs-review, provisional, and proposal states remain visibly labeled independently of hover. A pending owner decision must never be hidden in an overflow menu.
- Preserve stable `article` and received bubble nodes keyed by message ID; update only the parts that changed.

Choose between two treatments in a disposable prototype:

1. **Compact always-visible strip** with a small Activity chevron and Copy icon, 44 px controls. Best discoverability; more vertical space.
2. **Contextual completed-turn actions** with a stable action slot, visible on focus/touch and on pointer intent. Closest to Dots; requires careful focus and no layout jump.

Recommend the second only if the live interaction test proves equivalent keyboard and touch access. Keep the first as fallback. The screenshot alone cannot establish what Dots does on hover.

### 5.5 Profile identity, rows and material

The profile card is the most important remaining visual mismatch. It should read as a person rather than an admin panel.

- Use a saved avatar at 80 px, with even insets around the object. An optional original warm-coral, sculptural avatar can provide the same personality as the reference. Add it as a locally bundled preset or allow the user to upload a personal image. Never overwrite an existing saved upload or chosen preset. Do not copy the reference's proprietary mascot.
- Make the identity edit action at least 44 px high without increasing the apparent name size beyond the typography target.
- For an idle Chief with dated activity, use a single line such as **Active 22 hours ago**. For no dated history, use **No activity recorded** only when the read is complete. For partial history, use **Last known activity**. For running, queued, paused, or unavailable state, show the appropriate state and relevant timestamp without implying activity.
- Use **View team** for the existing actual navigation, with the same full-width quiet 48 px button as the reference. Do not use a telephone icon or label.
- Keep **Business discovery** as one row with a meaningful count or unavailable label. Keep its real source provenance on expansion. If there are no sources, the disclosure still explains state and links to Sales.
- Make **Recent activity** a single predictable row with a right-pointing chevron near the label. It opens the same inspector. Keep review count and active team state only when they convey something actionable or incomplete.
- Use one consistent document/result icon from the workspace sprite, not a text fallback glyph. Keep three bounded actual output references and their stable links. Move **View all results** beside the Outputs heading.
- A title that truncates visually must retain its full accessible name and a path to the actual result. Prefer two-line wrapping in narrow profile columns. The card's height should follow content rather than match the reference's 481 px exactly.
- Use a faint outline and small shadow. No layered blur or gradients on the card itself. The white surface remains opaque to preserve legibility.

### 5.6 Composer

The composer is a single object aligned to the exact same reading edges as the thread.

- Resting height 60–61 px; capsule radius roughly half the actual height. Use a faint neutral border, soft shadow and a visibly stronger focus state.
- Use 44 px pointer targets for add/prompt and send; visual send disc 38–40 px. Equal insets make the inner circle relate to the outer capsule.
- Keep the prompt inserter available through its labeled plus. Keep only the existing three real prompts. Do not draw upload or microphone controls.
- Allow up to 4000 characters, normal Enter submission, Shift+Enter line breaks, input method composition, and multiline growth up to the existing cap of approximately 160 px.
- Preserve recovery banner and explicit hint when sending is blocked. Do not reserve empty helper rows at rest.
- The editor, send control and draft stay mounted through polling and response state changes.
- Account for `visualViewport` and safe-area bottom on phone. Keep the focus and send action visible when the software keyboard opens.

### 5.7 Navigation and toolbar

Use a full-width top toolbar. On desktop, put the rail below it instead of treating the rail as a separate full-height column. This is the most important structural difference still visible in the screenshot.

- First group: Chats, Previous conversation, Next conversation, New chat. Keep existing action semantics. A previous conversation control is not browser Back; keep its actual accessible label and don't advertise an unsupported keyboard shortcut.
- Support workspace shortcuts through the existing rail toggle. Avoid a second visible sidebar button with the same meaning.
- Right group: Conversation actions, Team activity, Profile. Preserve real live/review count when it is relevant. No phone control.
- The profile card stays default open at wide width. When it is closed, keep a compact identity in the toolbar so the user knows which Chief is open.
- Keep fixture identification visible in a dedicated slot outside the main geometry. Never hide it merely to improve screenshot similarity.
- Preserve all actual Archipelago destinations. Dots has fewer visible rail icons and a different product information architecture. Group with whitespace or a separator where helpful, but do not silently remove destinations.

### 5.8 Scroll and date behavior

A long conversation should open at its latest response, with the newest content above the composer. When the owner scrolls upward, maintain that reading position through polls and streamed updates. The existing “Load earlier messages” behavior must preserve its anchor.

For short histories, follow StageShow's Messages guidance: keep real content at the top rather than manufacturing a bottom-aligned gap. For a long history, compare the latest visible crop with Dots at matching scroll position.

Use a short (16–24 px) visual edge fade where content actually passes behind the top toolbar. Enable it only when older content exists above the viewport. Do not fade focused links, expanded approvals or the first readable line. A reduced-transparency or high-contrast preference uses a plain boundary.

Keep group dates based on stored message timestamps. The current 30-minute grouping is reasonable. Update the relative Today/Yesterday label when crossing local midnight without rebuilding the turn. Keep exact timestamps accessible.

## 6. Responsive design

The screenshot is desktop-only. The following mobile behavior follows the existing Chief implementation and Apple Design's flexibility principle.

| Available workspace width | Behavior |
|---|---|
| At least 1080 CSS px | Reserved right profile/inspector column; centered thread capped at 976 px. |
| Below 1080 CSS px | Single reading region; compact identity in top bar; profile opens as a modal. |
| Below 960 CSS px viewport | Shared rail becomes a menu/drawer; no horizontal rail. |
| 600 CSS px and narrower | Prioritize menu, chats, identity and profile. Move new chat, history navigation and other secondary actions into accessible menus. |
| 320 CSS px / enlarged text | Never reduce interactive targets merely to fit. Collapse secondary toolbar actions first. Use wrapping and accessible focus. |

At 390 × 844, use approximately 16 px side insets, 16–17 px conversation text, received max width 92%, owner max 82%, and a low capsule composer. When the profile opens, use the existing full-height native dialog with a clear Close action, real identity and stacked rows.

The phone layout should be a separate composition, not a scaled desktop screen:

```text
┌───────────────────────────────┐
│ ☰  Chats   [Avatar] Avery  ◫  │
│          Today 9:47 AM        │
│                               │
│ ╭──────────────────────────╮  │
│ │ Actual response. Larger  │  │
│ │ readable text wraps here.│  │
│ ╰──────────────────────────╯  │
│                   ╭────────╮  │
│                   │ Thanks │  │
│                   ╰────────╯  │
│                               │
│ ╭───────────────────────────╮ │
│ │ +  Send a message     ↑   │ │
│ ╰───────────────────────────╯ │
└───────────────────────────────┘
```

An explicit profile opening should survive a resize into modal mode. Keep focus in the corresponding control, or restore it to the nearest visible trigger. Preserve the previous fix for WebKit, where clicking a control may not focus it automatically.

## 7. Material and motion

StageShow's `messages`, `ai-chat` and `panel-annotation` examples establish the composition. Use real content for the hero object, one neutral family, restrained outer shadows, consistent icons, and meaningful grouping. The conversation stays mounted. Use a separate StageShow demonstration only if a preview is requested; scripted playback is not the live application's behavior.

Apple Design provides interaction principles:

| Interaction | Required behavior |
|---|---|
| Tool or message press | Immediate pressed feedback, no delay before the action. |
| Panel open/close | Enter and exit along the same anchored path. Keep content mounted through the short transition; allow reversal. |
| Profile size change | Reflow the reading region without stretching text or moving the composer independently. |
| Message send | Retain request identity; reveal the confirmed sent message at its actual insertion point. No scripted optimistic completion. |
| Waiting | Animate dots only during confirmed provider waiting; queued or stale work gets a static status. |
| Provisional to final | Same reply bubble grows from observed text into the committed response. Preserve focus and reading interval. |
| Copy | Feedback on the control that performed the copy. Do not move the surrounding content. |
| Reduced motion | Static status and immediate or short-opacity transitions, no pulse or translation. |
| Increased contrast | Stronger outline and opaque backgrounds, no fade over actionable content. |

For click-driven controls use short 100–200 ms feedback and 180–240 ms panel transitions. Only introduce spring physics if interactive dragging is actually required. Dots' real animation timing cannot be determined from the still image.

Do not introduce a third-party motion runtime for this refinement. Existing DOM, CSS, and native dialogs are adequate. Use StageShow's authored components for a separate visual prototype, not as replacements for the production controls.

## 8. Compare alternative compositions before implementation

The current reserved profile layout was a sound decision. A calculation with 2000 px viewport, 68 px rail, 408 px profile track, and 976 px reading width places the reading region at x342–1318. That matches the reference within about 2 px.

At 1440, a centered 976 px full-width conversation with a right overlay would cover part of the message region. The reserved track prevents the collision. Retain it.

Prototype three bounded visual decisions against the same saved fixture records:

| Decision | A | B | Gate |
|---|---|---|---|
| Toolbar | Current rail at top, compact group | Full-width toolbar over rail | Reference silhouette and all targets remain usable. Recommend B. |
| Type | Inter 17/25 | Inter 18/26 or platform system at equivalent scale | Compare line breaks and reading weight at desktop and phone. Recommend 18/26 desktop. |
| Completed controls | Compact permanently visible strip | Contextual actions with keyboard/touch fallback | Choose B only if keyboard and touch access is proven. |

Create stills from the same actual fixture content and the same viewport. Use a long conversation for the top fade. Use a short “yes” or “Thanks” turn for bubble geometry. Keep the captured data and baseline unchanged. No visual parity claim based solely on rescaling a screenshot.

## 9. Implementation phases

The plan is sequenced into independent checks. It does not authorize production changes yet.

```text
C0 Capture baseline and compare prototypes
 ├── C1 Chief-only shell and compact toolbar
 └── C2 typography, bubbles and composer
      └── C3 completed-turn tools and scroll behavior
C1 + C2 ── C4 profile identity and details
C3 + C4 ── C5 integrated verification
```

### C0. Baseline and visual decisions

- [ ] Freeze the supplied Dots screenshot as the visual reference.
- [x] Capture current Chief with identical fixture content at 2000 × 1255, 1440 × 900, 390 × 844, and 320 × 844. Record bounds, computed typography, padding, colors and active controls in the linked evidence.
- [ ] Supplement the baseline with 1280 × 800, 1024 × 768 and the long-history states used in implementation.
- [ ] Capture a short chat, a long established chat at its latest message and while scrolled up, empty state, fresh execution, stale status, provisional, and completed answer.
- [ ] Compare the typography and action-strip options in a disposable prototype. Use both desktop and mobile frames.
- [ ] Record baseline poll counts and changed DOM nodes across an idle interval. The new presentation should not increase read frequency.

### C1. Full-width Chief navigation

- [ ] Depends on C0.
- [ ] Files: `workspace-shell.ts`, `workspace-shell.js`, `workspace.css`, `workspace-chief.html`, `workspace-chief.css`, and existing workspace icon sprite.
- [ ] Scope new rail width, header position, and row pitch to Chief. Preserve default-closed shortcut preference isolation.
- [ ] Keep Chats, New chat, Previous/Next, Conversation actions, Activity and Profile accessible. Keep all original workspace destinations.
- [ ] Isolate the fixture label from the control alignment.
- [ ] Verify: open/close drawer, search, switch chats, back/forward behavior, keyboard focus and navigation on phone. Other workspace pages must look and behave as before.
- [ ] Pass predicate: single top bar; first selected rail control below it; no duplicate navigation; all controls accessible at 320 px and enlarged text.
- [ ] Performance check: no extra shell request or unnecessary layout on idle polls.

### C2. Reading type, messages and composer

- [ ] Depends on C0. Can proceed separately from C1 with agreed geometry.
- [ ] Files: `workspace-chief.css` and the relevant composer markup only. Modify shared formatting only if genuine existing behavior requires it.
- [ ] Set the proposed scoped type, spacing, bubble padding and corner radii. Keep safe rendering and full copy output.
- [ ] Refine the composer to a 60–61 px light capsule, bottom inset around 20 px, 44 px accessible control targets and multiline expansion.
- [ ] Verify: short owner response, long owner message, long Markdown answer, code, list, link, 4000-character input, Enter/Shift+Enter and input method composition.
- [ ] Pass predicate: reading region and composer match reference geometry within 8 px at 2000 × 1255; body line pitch matches target; no clipped text or controls at 320 px.
- [ ] Performance check: typing stays responsive and does not remount the editor.

### C3. Turn actions and scroll

- [ ] Depends on C2.
- [ ] Files: `workspace-chief.js`, `workspace-chief.css`, `workspace-chief.html`, and the existing browser audit.
- [ ] Adopt tested completed-turn action pattern while retaining expanded activity, Copy, every real review action, state label, and exact timestamp.
- [ ] Add conditional scroll-edge fade and ensure short histories remain natural. Keep date grouping and update stale relative labels.
- [ ] Keep stable message and response node identity through polls and preserve scroll on older pages and browser resize.
- [ ] Verify: hover, keyboard, touch, copy, expansion, long scroll, load earlier, streaming, completion, failure, unconfirmed execution and archived chat.
- [ ] Pass predicate: no obscured approval or status, no synthetic bubbles, no scroll jumps outside deliberate latest-scroll behavior; equivalent response retains original nodes.
- [ ] Performance check: compare idle DOM changes against C0. No forced scroll/geometry recalculation on unchanged response.

### C4. Profile identity and details

- [ ] Depends on C1 and C2.
- [ ] Files: `workspace-chief.html`, `workspace-chief.css`, `workspace-chief.js`, `workspace-icons.svg`. Only if adding a new illustrated preset: the existing profile validation and rendering paths in `chief-service.ts`, `local-config.ts`, shared sidebar/avatar rendering, and local image asset.
- [ ] Preserve 1080 px available-space threshold and right region reservation; align card near x1592–1992, y69 at reference width.
- [ ] Increase avatar, name, status, action and output text sizes. Use consistent glyphs. Consolidate presence without hiding unavailable or paused state.
- [ ] Keep discovery and output details real. Put View all results beside Outputs heading. Preserve exact links, truncation access and partial state.
- [ ] If a new avatar preset is approved, make it an opt-in original asset. Existing saved images and choices must remain unchanged.
- [ ] Verify: saved avatar upload/preset, long name, no outputs, old undated output, complete and partial source records, running and paused Chief, actual result links, review count, and Sources dialog.
- [ ] Verify: desktop to phone and phone to desktop with explicit profile open, focus, Escape, activity inspector transition, reduce motion, and high contrast.
- [ ] Pass predicate: card never covers message text or composer; actual identity persists; no false presence or fabricated outputs; one clear primary action.
- [ ] Performance check: no new fetch per avatar or result; do not refresh unchanged image DOM.

### C5. Verification and review

- [ ] Depends on C3 and C4.
- [ ] Run Node 22 typecheck and all Vitest tests.
- [ ] Run `scripts/verify-dashboard-audit.mjs` in Chrome and WebKit using a disposable fleet. Extend existing Chief checks for intentional changes; preserve their semantic assertions.
- [ ] Capture matched before/after fixture states. Check the Dots reference geometry and the independently recorded CSS target bounds.
- [ ] Verify existing message submission/retry, pending recovery, draft persistence, safe Markdown, profile save, archive/restore, discovery and real activity. Verify a complete local fixture job response.
- [ ] Check 320 and 390 px, keyboard appearance, 200% text/browser zoom, long strings, reduced motion, forced colors, and focus order. Record any OS/device-specific behavior not tested.
- [ ] Check other routes using screenshot and behavior regression evidence. No visual change outside Chief.
- [ ] Update `DESIGN.md`, `OPENCODE-REDESIGN-HANDOFF.md` and the project verification recipe after implementation. Refresh the code graph.
- [ ] Independent review of visual comparison and existing permission/approval behavior. Implementation only proceeds after user approval.

## 10. Acceptance matrix

| Check | Required result |
|---|---|
| Reference-size geometry | Thread width about 976 px, x≈344; profile about 400 px with top y≈69; composer about 61 px high, bottom 20 px. |
| Rail and toolbar | Top row is continuous; selected Chief icon below it; no misleading or unavailable controls. |
| Text | 18/26 desktop body, readable status and outputs; no tiny metadata below the agreed visual minimum. |
| White and neutral color | One white field, soft gray received bubbles and coral owner messages. Required contrast remains compliant. |
| Short vs long conversation | Natural short history; latest long-history response sits near composer without extra dead strip; top fade shows only when appropriate. |
| Live response | Actual queued/active/provisional/final transitions and truthful status. No synthetic intermediate or proactive messages. |
| Finished tools | Accessible with pointer, keyboard and touch; activity and copy still work. |
| Profile | Saved identity, true last activity, real sources/results and accessible deeper activity. |
| Mobile | Compact header, visible composer with software keyboard, profile modal and preserved focus. |
| Recovery | One durable request identity, no duplicated response after reload, unsent draft preserved. |
| Approval | Existing review links and money/provider safeguards operate as before. |
| Accessibility | Visible focus, 44 px controls where possible, no horizontal clipping at narrow width, reduced-motion static alternative. |

The first implementation should concentrate on C1–C4. The main visual differences are measurable without changing the data model. Do not implement unsupported reference features merely to fill a visual gap.
