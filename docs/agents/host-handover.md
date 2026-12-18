# Paired execution handover

This is a local, disposable-host implementation of the handover protocol in
[decision 66](https://github.com/judahrumende/Mako/issues/66). The coordinator
is a private SQLite file on a single local filesystem. It must remain the
single authoritative file. Do not copy it, place it on a network filesystem,
or use this implementation to authorize a physical remote host. A secure
network coordinator and authenticated remote transport remain required for that
deployment. No live transfer has been performed.

## Local service commands

Run the commands with Node 22 and the appropriate `ARCHIPELAGO_HOME` for each
host. The examples use `node --import tsx src/index.ts`. A host home must be a
private directory. The coordinator must be a new file outside the fleet.

1. On the source, run `host enroll COORDINATOR`, then `host invite`. Enrollment
   pauses dispatch while checking legacy locks. The invitation is a short-lived,
   single-use secret. Transfer it through a private channel.
2. On an empty target staging home, run `host pair` and supply the invitation
   on standard input. `host status` shows the owner, epoch, phase and whether
   this home has dispatch authority.
3. Stop the source dashboard and standalone supervisor before running
   `host quiesce`. Both retain coordinator leases for their lifetimes, so
   quiescing waits for them to stop. Active execution and order writes also
   hold authority leases and prevent quiescing.
   Run `host export FILE` to create an authenticated AES-256-GCM bundle.
   Running or uncertain Jobs, charges and pending external effects block export.
   The existing backup verifier checks the restored databases and assignments.
4. On the paired target, run `host restore FILE NEW_HOME`. Restoration verifies
   the current bundle, database integrity, Job identities and ledger totals.
   It does not grant execution.
5. On the source, run `host transfer`. A lost acknowledgement cannot restore
   source authority. On the verified target home, run `host reconnect` to
   open the loopback-only reconnection page. Reconnect the original accounts
   and keys shown there, then run `host activate`. Required services must show
   verified connection evidence. ChatGPT checks the signed account identity,
   Gmail checks the provider mailbox, and API keys are pinned to the original
   key fingerprint. Business tools retain the original provider user and
   billing identity and check the recorded inbox where one exists.
   The fleet remains paused until the owner explicitly resumes it.
   The listener is available only for the verified, unarmed target. A Brave
   check may incur one provider charge. The Business tools check uses a fixed
   search within the saved allowance and mandate, and can also check the
   existing inbox. Reported charges use the normal reservation and
   reconciliation records.
6. To cancel before transfer, run `host cancel` on the source. Its pause
   remains in place. After transfer, rollback requires a new invitation and
   another complete quiesce, export, restore and transfer from the current
   host. The old copy never resumes automatically.

The bundle contains private operational history and service identity
fingerprints. Store and remove it according
to the owner's retention policy. Pairing secrets and provider credentials must
not be shared in logs. Existing provider credentials are excluded from the
backup. The isolated listener supports AI, Business tools, Brave and Gmail
reconnection. The gate remains closed when their evidence is missing. A
failed or interrupted paid verification can leave an unresolved reservation;
activation then stays blocked until the evidence is reconciled. This local
implementation has no unarmed recovery interface for an ambiguous paid
verification. Preserve both homes and the bundle for review.

## Verification

Run `pnpm exec vitest run src/__tests__/host-handover.test.ts` under Node 22.
The disposable homes exercise pairing, successful transfer, a lost
acknowledgement, active execution, coordinator unavailability, tampering,
rollback, copied identity and stale Continue. The tests use local state and
never contact a live provider. Physical network partitions, remote identity,
live credential reconnection and live effects remain unverified.

The exporter also blocks fleets containing an agent inbox database, assigned
legacy provider keys, or OnlinePay merchant records. These stores need a
verified migration and reconnection path before transfer. Worker performance
evidence keys are carried inside the encrypted bundle.


Browser records and persistent browser profiles are excluded from fleet backups.
A fleet containing either cannot be exported until a verified migration exists.
Browser sessions live in the process that runs the Job. A dashboard can view
its own sessions, while a standalone supervisor or another process has its own
browser viewer boundary. Stop that process before transferring the fleet.
Existing per-agent worker locks prevent simultaneous execution of the same
agent when the dashboard and supervisor coexist.
