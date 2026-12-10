# Home redesign plan

## Job and hierarchy

Home is the local owner's daily overview. Make it possible to open an agent, see whether jobs are running or queued, and review verified finances. Give the cloud office visual priority. Give the directory priority over finances in the reading order.

## Composition and theme

- **Navigation:** use a full-width navy masthead with the brand, a left-side Agents launcher, section links on wide screens, and a single persistent location in the header for Create agent. When the fleet is empty, the office offers a second entry point at the point of need.
- **Cloud office:** remove the inset picture and card border. Put the display title directly on the fixed sky. Reserve the lower edge for five real desks, an empty-state prompt, or page controls. Keep the sky and its illustrated cloud visible without treating it as an agent.
- **Fleet Radar:** use a single ruled strip beneath the office. The radar illustration is decorative; four live readings carry the information. Give tokens room for long values.
- **Directory:** retain links, state, provider order, usage, and job hints. Use a full-width table-like list with a clear empty state.
- **Finances:** put lifetime earnings, net profit and loss, and Outlook in one ruled summary column. Put the month controls and calendar beside the summary. Preserve the distinction between missing financial records and an actual zero.
- **Theme:** use midnight blue, warm white, and berry. Use opaque paper for all widget surfaces and the drawer. Separate sections with rules rather than individual card borders, shadows, or tints. Use compact headings and tabular data, with one oversized display title against the sky.
- **Adaptation:** fold radar readings to two columns on phones. Stack the finance summary and calendar. Wrap all five desks into multiple rows on narrow screens. Keep all content in the same reading order.
- **Interaction:** keep the drawer opening from the left, preserve the fixed sky, and return keyboard focus to the launcher on close. Pager focus follows the remaining control at either end. Respect reduced motion.

## Alternatives and ownership

A scene beside a control rail would put every action within reach, but repeats the rejected main-and-sidebar layout. A full-screen office would emphasize the art but hide fleet state below the fold. The chosen open office and ruled operations sheet preserve the art and make the operational summary visible at typical desktop heights.

The existing fleet response remains the single source for agents, job states, usage totals, and verified finance aggregates. Home markup owns section order; CSS owns the visual layout. The browser script continues to own paging, drawer, and setup behavior.

## Execution

- [x] Trace Home, its data binding, and the shared styles.
- [x] Plan the hierarchy, theme, breakpoints, and interaction states before building.
- [x] Build the new Home markup and styles; preserve other dashboard routes.
- [x] Verify desktop, tablet, and phone layouts, empty and populated states, paging, the drawer, and calendar controls.
- [x] Run focused dashboard checks and update the project graph.

Markup and styles are one coupled implementation. Browser verification can run alongside the dashboard test suite after integration. No agent data or workspace files need to be shared or written during the build.

## Verification

The live dashboard passed layout checks at widths of 1440, 900, 600, 390, and 320 pixels. An isolated local fleet tested an empty office and paging with six agents. The browser verified keyboard focus, left drawer motion, the fixed sky, reduced motion, calendar controls, and opening and closing agent setup. Typecheck and all 613 tests passed. The design detector fell back to regex because its parser modules were unavailable.

The independent visual review found no material issues in the desktop, tablet, mobile, or populated desktop captures. The phone paging check also confirmed that switching workspaces leaves the controls in place and that agent links resolve.
