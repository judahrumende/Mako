# Cloudflare agent inbox gateway

The public Worker receives mail through Email Routing and stores plain-text
messages in D1 while the Mac is asleep. The private dashboard connects over
authenticated HTTPS. The gateway uses the pinned Autopilot Mail 1.0.0 MIME
parser. Its package root imports missing optional files in that release, so the
Worker imports the parser entry directly. A change of SDK or Wrangler version
requires a new local Worker check.

## Requirements

Use Node 22 and the repository's installed dependencies. This option requires an
**active, dedicated Cloudflare DNS zone** you control. The gateway uses catch-all
routing for dynamically allocated agent addresses. Choose a zone with no existing
mail service, MX or TXT records, named routing rules, or active catch-all. A
registered domain or a separately delegated Cloudflare zone is needed. The tool
does not buy domains or modify an existing mail service.

Check the account's [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[D1](https://developers.cloudflare.com/d1/platform/pricing/) and
[Email Service](https://developers.cloudflare.com/email-service/platform/pricing/)
plans and quotas first. Enable a workers.dev account subdomain if needed.
The tool does not upgrade plans or send mail. The default limits are 100 inboxes
and 100 received messages per UTC day. These application limits do not guarantee
that provider usage stays within a free tier. Review the account's actual quotas
and other usage before authorizing setup.

Create a narrowly scoped Cloudflare API token for the chosen zone and account.
It needs zone read, DNS read, zone settings read/write, Email Routing Rules
read/write, D1 read/write and Workers Scripts read/write permissions. The exact
permissions depend on account configuration. The token is requested privately
in the terminal and is not saved. `CLOUDFLARE_API_TOKEN` can also be supplied
securely by the calling environment. Never put a token in a command, source file,
or chat message. macOS Keychain access is required for the gateway key.

## Setup

From the repository root, under Node 22, install the pinned gateway dependencies
once with `npm ci --prefix infrastructure/agent-mail`. Replace the example
with your dedicated zone in the read-only preflight command.

```sh
node --import tsx infrastructure/agent-mail/setup.mjs --domain your-dedicated-zone.com
```

Preflight reads Cloudflare account, DNS and routing state. It refuses existing
mail configuration and unrecognized resources. It makes no provider changes.
A passed preflight does not establish plan eligibility or live mail delivery.

After reviewing the plan and quotas, authorize setup with the same command
plus `--apply --confirm-free-plan`. Type the zone when prompted. This creates
or reuses the gateway's own D1 database and Worker, applies the schema, sets a
random Worker secret, enables Email Routing DNS and points the dedicated
zone's catch-all at the Worker. Cloudflare manages its required MX and SPF
records. Existing conflicting DNS and routes cause setup to stop for review.
The tool retains private, nonsecret setup state under `.local/` and the gateway
key in macOS Keychain. Re-run the command to resume an interrupted setup.
If a stale `setup.lock` remains, first establish that no setup process is
running and inspect the provider state before removing the lock. Do not delete
the saved state or Keychain item while the gateway is in use.

When prompted by the command's output, send a harmless email to
`probe@YOUR_DOMAIN` from a mailbox you control. DNS propagation may take time.
Run the same apply command again. Once the Worker has received the probe, the
real Archipelago connection verifies the gateway over HTTPS and saves its key
in Keychain. A probe older than 30 days requires another owner-sent message.
The tool never sends this message for you. If a provider operation fails,
review the account state before retrying. Cloudflare may charge for usage
outside the applicable free limits.

## Outbound

Outbound is disabled by this setup. The Worker supports an optional Cloudflare
`send_email` binding named `EMAIL` with `VERIFIED_RECIPIENTS` restricted to
addresses already verified in the account. Review Cloudflare's current sending
eligibility and restrict the binding itself to those destinations before any
manual configuration. The setup tool will not enable sending or upgrade a plan.
Archipelago separately checks the Operating mandate and current Owner task
before sending. Commercial sales and paid report delivery keep their original
mailbox and approval workflows. An uncertain send is checked using its original
draft identity and is never automatically resubmitted.

## Local verification

```sh
node --test infrastructure/agent-mail/setup-policy.test.mjs
node --import tsx infrastructure/agent-mail/verify-local.mjs
```

The second command runs the actual Worker in local workerd with a disposable
D1 database, simulated inbound email, the real MIME parser and the application
connection and inbox read path. It uses a temporary in-memory vault and local
HTTP transport. It does not access a Cloudflare account or send email. It
does not verify live DNS, provider billing, delivery, public TLS or macOS
Keychain access. The local `agent-mail.db` and Keychain items are excluded
from fleet backups. Restored copies cannot dispatch.
