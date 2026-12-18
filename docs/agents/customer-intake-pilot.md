# Local customer intake pilot

The pilot runs only with an explicitly supplied fixture inbox adapter. The normal
dashboard does not enable a customer listener or send invitations. No public
hosting, identity provider or live mail integration is configured.

Run the disposable rehearsal with Node 22.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
node --import tsx scripts/customer-intake-pilot.ts
```

The command creates a temporary fleet, an accepted fixture order and a private
fixture inbox. Read the inbox file shown in the terminal, open its link and
enter its code. The customer listener binds to loopback on a separate port and
serves only the intake page and its scoped API. Ctrl+C removes the temporary
home. A forced termination may leave that temporary directory behind.

## Owner and customer boundaries

The owner posts JSON to `/api/customer-intake/owner` on the dashboard origin.
Use `{"action":"invite","leadId":"…","orderId":"…"}` to deliver an invitation
to the verified buyer address through the configured fixture adapter.
`{"action":"review","id":"…"}` returns saved intake evidence to the local owner.
`{"action":"revoke","id":"…"}` invalidates the link and all its sessions.
`{"action":"ready"}` checks the local listener. Owner mutations require an
Origin matching the dashboard origin. The invitation response contains its
revocation ID and expiry only. The link and code go to the buyer inbox.

The link is single-use, expires after 15 minutes and locks after five wrong
codes. Sessions use an HttpOnly SameSite=Strict cookie, last no longer than the
grant and are checked on every request. The listener uses loopback HTTP for
this local pilot. Browser access to the dashboard remains subject to its
existing local trust boundary. Anyone with access to the host and its private
files has the host owner's privileges.

The customer can review the bound order and terms, view invoice instructions,
upload two validated CSVs, see comparison feedback, submit correction, support,
repeat-order and privacy requests, and download a verified delivered report.
A quote acknowledgement records the displayed terms digest. It does not
replace the existing buyer agreement, payment or delivery gates. Uploads and
requests are evidence for owner review and never dispatch work or move funds.
The original order remains authoritative. A mismatching upload requires owner
review. An interrupted upload can be retried with its original request ID.

The private `customer-intake.db` contains customer documents and requests.
It is excluded from the fleet backup allowlist. Restoring a fleet into a new
home does not restore pilot access or intake evidence. Preserve any necessary
records using an approved private retention process before removing the home.
No live delivery, external access, legal retention policy or production
identity service has been verified.

## Verification

Run `pnpm exec vitest run src/__tests__/customer-intake.test.ts` and
`pnpm typecheck` under Node 22. The tests exercise two buyers, link reuse,
incorrect codes, expiry, revocation, restart, interrupted uploads, replay,
altered quote digests, payment reversal and verified downloads. Narrow browser
flows run in Chromium and WebKit in both color schemes with reduced motion.
