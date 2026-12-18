# Agent inbox gateway

The public Cloudflare Worker receives mail through Email Routing and stores
plain-text messages in D1 while the Mac is asleep. The private dashboard
connects over authenticated HTTPS. It never exposes the dashboard publicly.
The gateway uses the pinned Autopilot Mail 1.0.0 MIME parser. Its package root
imports missing optional files in that release, so the Worker imports the
parser entry directly. A change of SDK version requires a new bundle check.

## Owner setup

1. Choose a domain you control in Cloudflare DNS. Check the account's
   [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
   [D1](https://developers.cloudflare.com/d1/platform/pricing/) and
   [Email Service](https://developers.cloudflare.com/email-service/platform/pricing/)
   plans and quotas first. Free plans have limits. Email Sending on Workers
   Free is restricted to verified destination addresses. Do not enable a paid
   plan or automatic upgrade for this integration.
2. In a separate copy of this directory, install the pinned package with
   `npm install`. Copy `wrangler.toml.example` to `wrangler.toml`, supply
   your domain and your D1 database ID, and set conservative inbox and daily
   limits. Set `FREE_PLAN_CONFIRMED` to `yes` only after checking the plan.
   Create the D1 database and apply `schema.sql` with Wrangler's D1 execute
   command. These actions require your Cloudflare account and approval.
3. Set a strong random `API_KEY` using Wrangler's secret command. Deploy the
   Worker only after reviewing the account and costs. Enable Email Routing
   for the chosen domain and route its catch-all to this Worker. Send a
   harmless test message to `probe@YOUR_DOMAIN` from a mailbox you control.
   The gateway reports readiness only after it receives the probe.
4. In Archipelago Settings → Agent inboxes, enter the Worker's HTTPS origin
   and the same API key. Verify and connect. The local token is stored in
   macOS Keychain. New agent addresses are provisioned on demand.

## Optional outbound

Inbound routing alone cannot send mail. For ordinary correspondence to
verified destinations only, configure a Cloudflare `send_email` binding
named `EMAIL` and set `VERIFIED_RECIPIENTS` to a comma-separated list of
addresses already verified in your Cloudflare account. Restrict the binding
to those destinations as well. Keep the Free plan confirmation and limits
current. The gateway never upgrades a plan. Archipelago separately checks the
Operating mandate and the current Owner task before sending. Commercial
sales and paid report delivery continue through their original mailbox and
approval workflows. An uncertain send is checked using its original draft
identity and is never automatically resubmitted.

The local test suite exercises the gateway with a SQLite-backed D1 fixture.
It does not establish a real DNS route, Cloudflare account eligibility,
outbound delivery, or macOS Keychain access. Keep API tokens and mail content
out of source control and backups. The local `agent-mail.db` and Keychain
items are excluded from fleet backups. Restored copies cannot dispatch.
