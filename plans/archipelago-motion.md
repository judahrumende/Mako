# Archipelago motion audit

Baseline 422eea4 plus the local Cloud changes. `scripts/record-motion.mjs before` captured the dashboard and both libraries in Chromium. See `artifacts/motion/before`. Scores in metrics.json are individual layout instability entries, not total CLS. User-triggered expansion is expected. The dashboard uses DOM, CSS and native dialogs; the composer and wallet use React, Base UI and Motion. Keep the sky fixed and make the controls feel direct.

|Priority / frequency|Before|After|Why|
|---|---|---|---|
|P0 / occasional|ContactlessPayment.tsx:774 locks the axis, :966–1037 queues sleeps and calls onPaid without review|Capture one pointer, track both axes directly, spring back with velocity, present a separate Accept/Cancel state|Movement cannot authorize even the demo. No chime before acceptance.|
|P0 / occasional|CheckoutStatus.tsx:37 advances after 650/1800 ms independently of ReceiptPrinter.tsx:377, 1.75 s|Processing completion starts the feed, actual feed completion ends printing|One clock. Preserve the stepped feed, torn edge and direct reduced-motion result.|
|P1 / daily|workspace.css:952, workspace-chief.css:64–99,141,445 replay entry keyframes and cut exits|Retarget the surface from its current edge, preserve focus and pointer cancellation; skip keyboard travel|Drawer and inspector should be catchable. No route transitions.|
|P1 / frequent|workspace-chief.css:276,333 and workspace-run-activity.css:20 replay arrivals/disclosures; footer moves on mount|Animate only new identities, anchor history and composer; keep streaming text still|No motion on refresh, fast reversal with no lost place.|
|P1 / frequent|react/composer.css:65,294 and DeleteAction.tsx:27,97 use independent feedback clocks and remounts|Trigger origins, linear 1.6 s deliberate hold, short cancellation, stable undo footprint|Two library shifts move later cards. Do not change destructive deadlines.|
|P1 / first use|workspace-owner-setup.js:155–162 switches pages and resets scroll|Direction-aware content and progress together; keep heading, stage strip and actions stable|A single transition per stage, not a stagger of fields.|
|P1 / daily|Home mobile startup shifts finance and fleet panels (0.156 entry); late fonts and CSS alter sizing|Reserve matching slots, load critical styles early|Controls should stay where they appeared.|
|P2 / frequent|cloud.css:172,371, workspace.css:949 and workspace-live.css:88 animate nested presses and chart top on updates|One press target, keep live data still, instant selection and keyboard feedback|Avoid stacked transforms and layout per frame.|
|P2 / occasional|Cloud library components.js:60 replaces notice text, gallery.js:28 fabricates waiting|Immediate local reply, reversible confirmation; keep real pending states|A local example should not pretend to be a slow request.|

Use the existing strong ease-out (.23,1,.32,1), drawer (.32,.72,0,1), 100–160 ms press, 125–200 ms overlays and a low-bounce release spring. Run gesture cancellation, repeat, Escape, reduced motion and keyboard tests alongside normal-speed recordings. Compare fresh and populated fixtures. Preserve permissions, navigation, visible records and the existing design. No remote operations.

## Review results

[Play the seven before/after pairs](../artifacts/motion/index.html). The same interactions run at normal speed and can be replayed at half or quarter speed. The new checkout recording includes an explicit Accept. The old recording proceeds automatically. The two timelines diverge at that point.

- Chromium touch emulation reproduced the old diagonal tracking failure. The new test follows the front card's centre in both axes, interrupts its return, cancels and then presents it. Chromium and WebKit exercised Accept, Cancel, Escape, Home, reduced motion, keyboard holds, receipt movement and narrow layouts.
- Desktop setup originally pushed the action bar out of view on long stages. The recording now checks its vertical position on Connect, Invest, Back, Enable and Launch. The long form scrolls inside the glass on roomy screens.
- The catalogue's two large initial shifts occurred before the hold interaction. Its React roots were filling already painted slots. Synchronous mounting in the gallery removed both entries on the replay. A smaller header shift remains.
- The mobile Home fixture's largest non-input shift fell from 0.156 to 0.0032. The header and pause control appear first. Finance and activity mount with actual data. These are individual entries from this recording, not whole-site CLS.
- The Chief and Worker recordings include multiline input, a local response, repeated disclosure reversals and panel toggles. The stress run uses long unbroken text and a mobile resize. Some startup and editor-size changes remain visible in the metrics. The app has no Stop command for these providers.
- Chromium traced layout, paint and raster activity. Repeating the panel sequence with filters and shadows disabled removed the measured glass surfaces, but the largest Worker layout event remained around 30 ms in both runs. These captures do not establish a GPU bottleneck. Retain the artwork and glass. Profile the Worker layout separately before claiming a frame-rate improvement.

The browser matrix covers both themes, ten sizes and both browser engines. Device input was emulated. The recordings cover the listed flows, not every route or every possible interruption on physical hardware.
