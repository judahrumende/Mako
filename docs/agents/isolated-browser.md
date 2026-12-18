# Agent browsers, inboxes and operating funds

This guide tracks the 30 implementation slices of [PRD #158](https://github.com/judahrumende/Mako/issues/158). The numbers below refer to the implementation plan. They are not GitHub issue numbers.

## Use the local workspace

Open **Start Archipelago.command** in this checkout. The launcher checks for the pinned Playwright headless shell and can install it. Keep the server running and the Mac awake. Closing a dashboard tab leaves work running. Sleep, power loss and server shutdown interrupt local execution.

In **Agents**, choose a permanent agent. In authorised work mode, give it the public URL and the task. For example, ask it to inspect a specific public catalogue and save a comparison to its workspace. Include each authorised site in the task. A text-only reply does not enable browser work. A configured model and its existing allowance are still required. The browser itself runs locally.

The active tab appears beside the conversation. Select **Open** to expand. Narrow layouts use the context drawer. Watching uses no model calls. **Take control** pauses agent input. **Hand back** requires the agent to inspect the page again. Leaving while in control keeps the agent waiting. Collapse with Escape. **Teach a task** records a limited list of interactions for review. Saved steps omit typed values. They are guidance for the same agent and site and do not grant authority. Screenshots are opt-in, limited to ten per agent, and deletable in the viewer.

A new registration needs the exact free registration request reviewed in the viewer. Account confirmation and returning sign-in depend on a supported site and a verified account. Password and verification steps can hide the screen. Human challenges and unsupported flows can block a task. Use the original account and the site's supported verification flow or choose another permitted service. A blocked task never authorises a fee or an identity change.

## Setup and operating boundaries

- **Settings → Agent inboxes** connects the authenticated gateway. See the [Cloudflare setup and probe](../../infrastructure/agent-mail/README.md). The Worker uses Autopilot Mail's MIME parser with a custom D1 gateway. It is not a deployment of the full Autopilot Mail stack. DNS, provider quotas, mail routing, verified destinations and Keychain access need confirmation on the operating machine. The original sales mailbox remains separate.
- **Home** presents funding decisions. **Finance** shows available funds, verified payouts, monthly activity and renewal requests. The Chief can request an expense. Approving a shortfall does not add cash. Confirm real transactions against the statement before recording evidence. Scheduling or stopping requests changes local reservations only. Vendor payments, account downgrades, cancellations and bank transfers need an authorised external route. No general-purpose payment provider is connected.
- Milestones are cumulative AUD 1,000, 10,000, 100,000 and 1,000,000 at 7, 30, 180 and 365 days. They are targets. Verified payouts count once. The default allocation of eligible surplus is 50% additional Owner share, up to 30% growth and 20% additional reserve. A lower mandate cap still applies. Discretionary growth requires the current minimum to have been received. Bootstrap funding is limited to the configured seed.
- Each Chromium profile runs in a separate agent folder with its own home, temporary directory and restricted environment. Chromium's sandbox stays enabled. The bridge checks public DNS results, restricts requests to assigned sites and rejects unsupported submissions. This is a local browser running under the Mac user account. It has no independent OS account or virtual machine. Do not treat it as a boundary against a compromised browser process. A second macOS sandbox prevented Chromium from starting in local testing.
- A single fleet slot and up to three tabs limit resource usage. The runtime checks memory before launches and new tabs, releases idle capacity after 15 seconds and sets a ten-minute session watchdog. It does not promise uninterrupted operation on every site. Cross-origin resources, unrecognised forms and redirects may be blocked. Never retry an uncertain submission based only on a page change.

## Implementation and verification map

| Slices | Local behaviour and evidence | Remaining verification or limits |
| --- | --- | --- |
| 01–03 | Headless launch, persistent profiles, public navigation, limited search and form controls. See browser-public, browser-persistence, browser-network and browser-search tests. | No OS-level filesystem enclosure. One real public demo read does not validate arbitrary sites. |
| 04–06 | Fleet queue, scoped file operations and assignment checks. Browser runtime, priority and dispatch tests cover capacity, Team authority, child origin restrictions and replay. | File formats and supported controls are restricted. No broad third-party workflow certification. |
| 07–09 | Conversation preview, expansion and links from Live, Chief and running Jobs. Chromium and WebKit clients viewed a real public demo. | Authenticated Grok reference was not independently available. |
| 10–12 | Exclusive takeover, handback, opt-in teaching, history and bounded captures. Agent screen tests cover revocation, saving, deletion and narrow layouts. | No continuous recording. Protected pages suppress viewing and input. |
| 13–15 | Gateway adapter, persistent inbox claims, private credentials and Settings. Agent mail fixtures exercise routing, storage and confirmation. | Cloudflare deployment, domain ownership, delivery and live Keychain access remain unverified. |
| 16–18 | Free registration review, protected sign-in, permitted correspondence and alternative discovery. Browser and mail tests use controlled providers. | No unsolicited sending, automatic paid upgrade or challenge bypass. |
| 19–21 | Reinspection, restricted overlay dismissal, action limits, checkpoints, watchdog and memory guard. Idle release and profile separation were tested with real Chromium. | Recovery is limited to safe pages. Uncertain effects need reconciliation. Host measurements were on a 16 GB Mac, not an 8 GB Mac mini. |
| 22–23 | Automatic connectivity revalidation and Chief queue priority. Connectivity and browser priority tests preserve independent holds. | Local work cannot run through power loss. Recovery requires a running server. |
| 24–26 | Expense requests, protected cumulative payouts, capped growth funding and bounded renewal schedules. Operating expense tests cover deficits, reversals and duplicate evidence. | No provider-side automatic downgrade or cancellation. |
| 27–29 | Home decisions, verified statement evidence and Finance reporting. Dashboard tests exercise both engines. | Recording a payment requires verified external evidence. No live money movement was tested. |
| 30 | Run the commands below against disposable fleets. The public check is opt-in. | Full production acceptance still needs the target host, authorised providers and end-to-end live evidence. |

## Repeatable checks

Use Node 22. The public check opens a public Playwright demonstration page without submitting data. Run it once for each dashboard engine.

```sh
pnpm typecheck
pnpm build:workspace
pnpm test --maxWorkers=3 --minWorkers=1
pnpm exec vitest run src/__tests__/{report-order-pay-gate,onlinepay,manual-finance}.test.ts
for engine in chromium webkit; do
  PLAYWRIGHT_ENGINE=$engine pnpm exec vitest run src/__tests__/{agent-screen,operating-expense-dashboard}.test.ts
  PLAYWRIGHT_ENGINE=$engine ARCHIPELAGO_PUBLIC_BROWSER_CHECK=1 pnpm exec vitest run src/__tests__/browser-public.test.ts
  PLAYWRIGHT_ENGINE=$engine node --import tsx scripts/verify-cloud.mjs
done
```

The WebKit screenshot helper in Playwright 1.58.2 injects an empty inline stylesheet. The dashboard blocks that stylesheet. Capture and layout checks were separated during verification to distinguish this console error from application failures. The dashboard CSP is unchanged.
