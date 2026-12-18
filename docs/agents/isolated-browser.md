# Agent browsers, inboxes and operating funds

This guide tracks the 30 implementation slices of [PRD #158](https://github.com/judahrumende/Mako/issues/158). The numbers below refer to the implementation plan. They are not GitHub issue numbers.

## Use the local workspace

Open **Start Archipelago.command** in this checkout. On macOS the launcher runs `scripts/setup-isolated-browser.sh` automatically when the Docker CLI and Colima are installed. This creates or starts the dedicated `archipelago-isolation` profile without host mounts and builds the pinned browser image. The script does not activate a Docker context. Run `scripts/setup-isolated-browser.sh --check` for a read-only readiness check. Keep the dedicated profile running while browsing. The launcher also checks the pinned local Playwright headless shell for dashboard tests. Keep the server running and the Mac awake. Closing a dashboard tab leaves work running. Sleep, power loss and server shutdown interrupt local execution.

In **Agents**, choose a permanent agent. In authorised work mode, give it the public URL and the task. For example, ask it to inspect a specific public catalogue and save a comparison to its workspace. Include each authorised site in the task. A text-only reply does not enable browser work. A configured model and its existing allowance are still required. The browser itself runs locally.

The active tab appears beside the conversation. Select **Open** to expand. Narrow layouts use the context drawer. Watching uses no model calls. **Take control** pauses agent input. **Hand back** requires the agent to inspect the page again. Leaving while in control keeps the agent waiting. Collapse with Escape. **Teach a task** records a limited list of interactions for review. Saved steps omit typed values. They are guidance for the same agent and site and do not grant authority. Screenshots are opt-in, limited to ten per agent, and deletable in the viewer.

Home links to any pending verification. For a trusted-device request, approve through the site’s own device prompt. The browser checks for clearance for up to 90 seconds, requires a new inspection and defers unresolved challenges without resubmitting.

A new registration needs the exact free registration request reviewed in the viewer. Account confirmation and returning sign-in depend on a supported site and a verified account. Password and verification steps can hide the screen. Human challenges and unsupported flows can block a task. Use the original account and the site's supported verification flow or choose another permitted service. A blocked task never authorises a fee or an identity change.

## Setup and operating boundaries

- **Settings → Agent inboxes** offers two options. For hosted addresses, use the [AgentMail console](https://console.agentmail.to/) to obtain a key for a dedicated free account. Enter it only in Settings, confirm the free account and choose **Connect hosted inboxes**. Connection lists inboxes. The first authorised use provisions a separate receive-only address with a stable client ID. The local cap is three across the account, including existing addresses. The app cannot verify your billing plan or guarantee provider costs. No automatic upgrade or spending is enabled. New credentials are scoped to the fleet in macOS Keychain. Keep an existing connection for assigned addresses.
- **Use Autopilot Mail with Cloudflare** requires a dedicated domain. See the [Cloudflare setup and probe](../../infrastructure/agent-mail/README.md). The Worker uses Autopilot Mail's MIME parser with a custom D1 gateway. This is a partial Autopilot Mail integration. DNS, provider quotas, mail routing, verified destinations and Keychain access need confirmation on the operating machine. The original sales mailbox remains separate.
- **Home** presents funding decisions. **Finance** shows available funds, verified payouts, monthly activity and renewal requests. The Chief can request an expense. Approving a shortfall does not add cash. Confirm real transactions against the statement before recording evidence. Scheduling or stopping requests changes local reservations only. Vendor transfers are manual. Copy the service, amount and reference from Finance, make the transfer through your bank and mark it as awaiting statement evidence. The reservation stays held until reconciliation. Account downgrades and cancellations also require external action. No general-purpose payment provider is connected.
- Milestones are cumulative AUD 1,000, 10,000, 100,000 and 1,000,000 at 7, 30, 180 and 365 days. They are targets. Verified payouts count once. The default allocation of eligible surplus is 50% additional Owner share, up to 30% growth and 20% additional reserve. A lower mandate cap still applies. Discretionary growth requires the current minimum to have been received. Bootstrap funding is limited to the configured seed.
- The default browser runs in an unprivileged Docker container in the dedicated Colima VM. Each agent has a separate labeled Docker volume for its Chromium profile. The container has no host bind mounts, daemon socket or network interface beyond loopback. Its root filesystem is read-only, capabilities are dropped, and temporary storage is bounded. Chromium runs with its sandbox enabled and the launcher checks the renderer sandbox report before opening the private, token-protected loopback control relay. Browser requests go through the existing host bridge, which checks public DNS results, restricts requests to assigned sites and rejects unsupported submissions. The Docker daemon and host remain trusted. A compromised browser could affect its own volume and session. The explicit `ARCHIPELAGO_BROWSER_ISOLATION=local` mode is for fixture tests and runs under the host account without the container boundary. Docker mode fails closed if the dedicated profile, image or sandbox is unavailable.
- A single fleet slot and up to three tabs limit resource usage. The runtime checks memory before launches and new tabs, releases idle capacity after 15 seconds and sets a ten-minute session watchdog. It does not promise uninterrupted operation on every site. Cross-origin resources, unrecognised forms and redirects may be blocked. Never retry an uncertain submission based only on a page change.

## Standalone worker viewing

Dashboard-managed jobs and standalone workers use the same browser runtime.
When a worker owns the single fleet browser lock, it publishes a short-lived
viewer address and random credential in the private `browser/active.lock`
directory. The dashboard reads this locally and contacts the loopback listener.
The worker checks the agent, Job and tab generation on each frame and control
request. The dashboard's normal local-origin checks still apply. Opening a
viewer never starts a browser or a Job.

Takeover is exclusive. The dashboard renews the worker's control lease while
the viewer is connected. If the dashboard closes or stops renewing, the
worker revokes input and waits for explicit handback. After handback the
agent must inspect the page before continuing. A restarted worker or a
different Job receives a fresh viewer credential and generation. The viewer
credential and browser profiles are excluded from fleet backups.

If a standalone session shows **Browser unavailable**, check that the
dashboard and worker use the same `ARCHIPELAGO_HOME`, that the worker is
still running, and that local loopback connections are permitted. Check the
worker's existing browser isolation and capacity status. The listener exists
only while the browser is owned. Do not copy viewer credentials or remove a
live browser lock. If the process crashed, use the existing recovery checks
and reconcile any uncertain external action before retrying.

The disposable `browser-process.test.ts` starts a separate worker fixture
using the normal browser runtime and a separate dashboard server. It checks
scoped frames, takeover, handback, sensitive-page suppression, lock turnover,
and lease expiry after dashboard shutdown. Its site responses are fixtures.
Run it serially with `pnpm exec vitest run src/__tests__/browser-process.test.ts --maxWorkers=1 --minWorkers=1`
under Node 22. It does not establish live site or target-device clearance.

## Implementation and verification map

| Slices | Local behaviour and evidence | Remaining verification or limits |
| --- | --- | --- |
| 01–03 | Headless launch, persistent profiles, public navigation, limited search and form controls. See browser-public, browser-persistence, browser-network and browser-search tests. | Docker mode provides a container filesystem boundary. One real public demo read does not validate arbitrary sites. |
| 04–06 | Fleet queue, scoped file operations and assignment checks. Browser runtime, priority and dispatch tests cover capacity, Team authority, child origin restrictions and replay. | File formats and supported controls are restricted. No broad third-party workflow certification. |
| 07–09 | Conversation preview, expansion and links from Live, Chief and running Jobs. Chromium and WebKit clients viewed a real public demo. Separate worker and dashboard processes are covered by browser-process.test.ts. | Authenticated Grok reference was not independently available. |
| 10–12 | Exclusive takeover, handback, opt-in teaching, history and bounded captures. Agent screen tests cover revocation, saving, deletion and narrow layouts. | No continuous recording. Protected pages suppress viewing and input. |
| 13–15 | Gateway adapter, persistent inbox claims, private credentials and Settings. Agent mail fixtures exercise routing, storage and confirmation. | Hosted setup tested with a simulated provider. A disposable macOS Keychain round trip passed. Cloudflare deployment and real mail delivery remain unverified. |
| 16–18 | Free registration review, protected sign-in, permitted correspondence and alternative discovery. Browser and mail tests use controlled providers. | No unsolicited sending, automatic paid upgrade or challenge bypass. |
| 19–21 | Reinspection, restricted overlay dismissal, action limits, checkpoints, watchdog and memory guard. Idle release and profile separation were tested with real Chromium. | Recovery is limited to safe pages. Uncertain effects need reconciliation. Host measurements used a 16 GB Mac. The 8 GB Mac mini remains unmeasured. |
| 22–23 | Automatic connectivity revalidation and Chief queue priority. Connectivity and browser priority tests preserve independent holds. | Local work cannot run through power loss. Recovery requires a running server. |
| 24–26 | Expense requests, protected cumulative payouts, capped growth funding and bounded renewal schedules. Operating expense tests cover deficits, reversals and duplicate evidence. | No provider-side automatic downgrade or cancellation. |
| 27–29 | Home decisions, verified statement evidence and Finance reporting. Dashboard tests exercise both engines. | Recording a payment requires verified external evidence. No live money movement was tested. |
| 30 | Run the commands below against disposable fleets. The public check is opt-in. | Full production acceptance still needs the target host, authorised providers and end-to-end live evidence. |

## Capacity sample

The available Mac has 16 GiB of RAM. With a disposable catalogue containing 100 buttons per page, the Docker container used 206, 225 and 245 MiB of cgroup memory for one, two and three tabs. These numbers exclude the VM and host dashboard. Launch took 5.47 seconds while other tests were running. At 15.19 seconds idle the viewer detached. At 16.91 seconds Chromium had flushed the profile, the container was gone, and the host had released the slot. Keep one slot on the 8 GB target until measuring representative sites there.

An early browser exit before the sandbox report gets one fresh startup attempt. Both attempts require the same checks. A website action is never replayed by this startup retry. Docker profile data stays in the dedicated VM. A local Playwright test profile is separate and does not migrate into the VM.

## Repeatable checks

Use Node 22. For the Docker public check, run `scripts/setup-isolated-browser.sh` first and set `ARCHIPELAGO_BROWSER_ISOLATION=docker` alongside `ARCHIPELAGO_PUBLIC_BROWSER_CHECK=1`. The public check opens a public Playwright demonstration page without submitting data. Run it once for each dashboard engine.

```sh
pnpm typecheck
pnpm build:workspace
node --import tsx scripts/verify-browser-capacity.mjs
pnpm test --maxWorkers=3 --minWorkers=1
pnpm exec vitest run src/__tests__/{report-order-pay-gate,onlinepay,manual-finance}.test.ts
for engine in chromium webkit; do
  PLAYWRIGHT_ENGINE=$engine pnpm exec vitest run src/__tests__/{agent-screen,operating-expense-dashboard}.test.ts
  PLAYWRIGHT_ENGINE=$engine ARCHIPELAGO_BROWSER_ISOLATION=docker ARCHIPELAGO_PUBLIC_BROWSER_CHECK=1 pnpm exec vitest run src/__tests__/browser-public.test.ts
  PLAYWRIGHT_ENGINE=$engine node --import tsx scripts/verify-cloud.mjs
done
```

The WebKit screenshot helper in Playwright 1.58.2 injects an empty inline stylesheet. The dashboard blocks that stylesheet. Capture and layout checks were separated during verification to distinguish this console error from application failures. The dashboard CSP is unchanged.

## Standards

The independent review of the initial changes found one rules violation and three maintenance concerns.

- The publication check for a previously reserved Worker could use nominal growth while the minimum payout remained unpaid. This conflicted with the Owner decision in the commercial progress tracker. Publication now rechecks the protected allocation. The legacy-authority fixture verifies refusal before both the earnings and payout are verified.
- Repeated free-registration checks in the runtime remain a maintenance risk. Changes to permission language must be tested at each gate.
- The browser coordinator combines queue ownership, recovery, registration and file actions. Future changes should preserve serial execution when separating those responsibilities.
- The viewer used a hardcoded blue and dialog shadow. It now derives its blue from the shared activity colour and uses the dialog shadow token.

## Spec

The independent review found six gaps in the initial implementation.

- Docker mode isolates browser files in per-agent volumes without host bind mounts. The host dashboard and Docker daemon remain trusted. Local fixture mode does not provide OS-level file isolation.
- Child assignments now constrain each network request and restoration of browser checkpoints to the child's sites.
- The bridge rejects arbitrary query navigation. Recognised searches and scoped account confirmations have specific paths. A website that mutates data on an ordinary public page read cannot be reliably identified from its URL alone.
- Returning login now uses a confirmed account on the exact authorised HTTPS service and waits for a visible sign-out control. The tests cover delayed confirmation and credential redaction.
- The search action supports recognised read-only search forms. General side-effecting forms remain restricted to supported workflows.
- The Chief can inspect and prioritise the current Team's existing browser queue. A stale management turn cannot update a Worker's priority.

The highest-risk standards finding concerned payout revalidation, which was corrected. Verify isolated browsing on the target host after setup.
