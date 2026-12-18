# Archipelago motion

Keep the sky, frame and reading column still. Move the part the owner touched. A gesture can change a selection or open a review. Only an explicit action can authorize work.

## Choose the response

|Interaction|Response|
|---|---|
|Typing, streaming, refresh, navigation, keyboard selection, range input|Immediate. No entry animation on history, polling or each token. Keep the thumb under the pointer.|
|Press|One target, 100 ms down and up to 160 ms back. Use a small scale change (typically .975). Never shrink both the icon and its parent. Keep focus rings and disabled states steady.|
|Checkbox, radio, segment, switch|Show selection immediately. A switch thumb can travel one thumb width in 160 ms. Use native keyboard behavior.|
|Tooltip, model preview|Delay the first hover to reject passes across the target. Neighbours open immediately. Focus never waits for a hover timer.|
|Menu or picker|125–180 ms from the trigger edge. Use the actual placement after collision handling. Exit faster. The closed overlay cannot intercept the next click.|
|Message and disclosure|A newly sent message can settle 5 px in 160 ms. Reveal the first answer in 140 ms. Expand details in 200 ms and collapse in 160 ms. Keep the summary in place.|
|Drawer|Enter from its owning edge in 240 ms, exit in 150 ms. Scrim opacity follows the surface during direct manipulation.|
|Setup|Incoming content travels 12 px from the next or previous side. The outgoing step retires in 150 ms while the next settles in 240 ms. Keep the stage strip and footer mounted.|

Use the roles in `src/dashboard/public/cloud.css` and `workspace-theme.css`. The isolated libraries supply equivalent fallbacks.

- `--ease-out` = `cubic-bezier(.23,1,.32,1)` for an immediate response followed by settling.
- `--ease-drawer` = `cubic-bezier(.32,.72,0,1)` for an edge panel.
- `--ease-travel` = `cubic-bezier(.77,0,.175,1)` for deliberate travel between two visible locations. Do not apply it to a held object.
- Use linear time for measured progress. A 1.6 s hold and a 5 s Undo window are action deadlines. Cancelling a hold clears its deadline immediately. Restarting requires a full hold.

## Interruption and input

Prefer CSS transitions for reversible state. Keep the element mounted, change the target, and let the browser start at the current value. Limit the property list. Use `@starting-style` and discrete `display` or `overlay` transitions where supported. The fallback must open, close and restore focus without animation.

```css
@media (prefers-reduced-motion: no-preference) {
  .switch[role="switch"]:not(:focus-visible)::before {
    transition: transform var(--motion-result) var(--ease-out);
  }
}
.switch[aria-checked="true"]::before { transform: translateX(100%); }
```

In React, reuse the existing Motion values for the wallet. In vanilla controls, use native pointer capture and CSS transitions. Keep one active pointer. On grab, stop the return and retain the current offset. During movement, add the pointer delta directly:

```js
x.set(grab.offset.x + event.clientX - grab.start.x);
y.set(grab.offset.y + event.clientY - grab.start.y);
```

`useCardGesture.ts` keeps scale and tilt on the face, anchored at the grab point. Release uses stiffness 420, damping 34 and velocity in px/s. Ignore stale velocity after 80 ms. A second pointer, lost capture, blur or cancellation must never present the card. Preserve vertical scrolling in side panels. A drawer commits on outward velocity above .5 px/ms or sufficient distance (40% without a strong reverse flick).

## Sequences and completion

- **Wallet:** present → review → Accept or Cancel. Cancel and Escape return to the same selection. Only Accept starts the fictional receipt. The printer screen's entrance completes processing. The paper's own 1.75 s stepped transform completes printing. Clip the feed at the slot and keep the torn edge on the paper. Home can interrupt it. Never use a matching timeout for completion.
- **Chat:** key arrivals by message identity. Respect the reader's scroll anchor and follow new output only near the end. Use actual waiting, tool and completion records. Keep copy confirmation local. A preview with an immediate answer needs no pending state.
- **Setup:** derive direction from the stage order. Make outgoing fields inert immediately. On desktop scroll the contents of long steps within the available space. On small screens let the document scroll. Focus the new heading without moving the page twice.

Reduced motion keeps direct tracking, state, focus, deadlines and approval requirements. Skip decorative travel, tilt, pulsing and spring returns. Show the completed receipt directly after Accept. Never make a business action depend on `animationend`.

## Performance and verification

Use transforms and opacity first. Reserve space for async content. Limit size interpolation to a disclosure whose neighbours must move. Keep glass and shadows static, and change a shadow layer's opacity rather than animating blur radius. Avoid permanent `will-change`, forced layout on pointer moves, whole-page transitions and rebuilding the tree on resize.

Run from the repository root with Node 22. The browser scripts use local fixtures and fictional cards.

```sh
pnpm build:workspace
node design-reference/library/build.mjs
node design-reference/library/interactions.mjs
node scripts/check-motion.mjs
node --import tsx scripts/record-motion.mjs after
SLOW_NETWORK=1 node --import tsx scripts/record-motion.mjs slow setup drawer chief worker
LONG_REPLY=1 node --import tsx scripts/record-motion.mjs stress chief worker
PROFILE_FLAT=1 node --import tsx scripts/record-motion.mjs flat drawer chief worker
```

Open [the paired recordings](artifacts/motion/index.html) at 1× and ½×. The `before` directory records the old automatic demo flow. Use a new label for future captures. `metrics.json` contains frame intervals, layout-shift sources, long tasks and, for new captures, Chromium trace aggregates in microseconds. The flat run disables shadows and backdrop filters in the test page only. Trace totals can include parallel raster work. They are not frame times. See [the audit](plans/archipelago-motion.md).
