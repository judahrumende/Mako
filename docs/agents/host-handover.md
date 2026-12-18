# Paired execution handover

The coordinator is a single authoritative SQLite file on the coordinator
machine's private local disk. Never share the file over a network filesystem,
run two coordinators from copies, or restore an older copy while a host can
still execute. Hosts use authenticated HTTPS requests to the coordinator.
No live transfer has been performed in this project.

## Bootstrap a separate coordinator

Use Node 22 and `node --import tsx src/index.ts` below. Set
`ARCHIPELAGO_HOME` separately on each execution host. The coordinator needs a
private directory, a TLS certificate for its reachable DNS name and its private
key. Configure the certificate's CA in Node's trust store or through
`NODE_EXTRA_CA_CERTS`. Certificate verification is required.

1. Stop the source dashboard and supervisor. On the source, run
   `host enroll /private/source-coordinator.db`. Enrollment pauses dispatch
   while checking legacy locks.
2. On the source, run
   `host prepare-network /private/source-coordinator.db /private/coordinator-snapshot.db`.
   This fences the local coordinator protocol before creating a private
   snapshot. Move that snapshot to the coordinator machine over a protected
   channel. Keep exactly one authoritative copy. Retire the source file after
   publication. A failed preparation leaves local execution fenced.
3. On the coordinator, run
   `host serve /private/coordinator-snapshot.db CERT KEY BIND_ADDRESS PORT`.
   Keep this process supervised on the coordinator. Allow only the intended
   hosts to reach its TLS port. The listener accepts the fixed `/host-rpc`
   endpoint. Do not expose the SQLite file to execution hosts.
4. On the source, run `host publish https://COORDINATOR_NAME:PORT/host-rpc`.
   Publication checks the remote identity and saves the endpoint. The source
   identity is bound to its real fleet path and OS device identifier. That
   identifier detects accidental copies and is not hardware attestation.
   Host secrets authenticate requests and must stay private.

## Transfer

1. On the source run `host invite`. Transfer the short-lived single-use
   invitation through a private channel. On an empty target staging home run
   `host pair` and supply the invitation on standard input. The invitation
   also encrypts the transfer bundle, so protect it like a credential.
2. Stop the source dashboard and supervisor. Run `host quiesce` on the source.
   Running authority leases prevent quiescing. Run `host export FILE` to
   create an AES-256-GCM bundle. Transfer the bundle privately.
3. On the target staging home run `host restore FILE NEW_HOME`. Restoration
   checks the authenticated bundle, databases, assignments, Job identities
   and ledger totals. It creates a non-executing home.
4. On the source run `host transfer`. A lost acknowledgement cannot restore
   source authority. Query `host status` on both hosts to determine the
   committed owner. Retrying transfer returns the recorded result only while
   that same ownership epoch remains current. On the restored target run `host reconnect`, and use the
   loopback page to verify the original required services. Then run
   `host activate`. The fleet stays paused until the owner explicitly resumes.
   Provider credentials are re-entered locally. ChatGPT checks the signed
   account identity, Gmail checks the mailbox, and API keys are pinned to
   their original fingerprints. Business tools retain their original provider
   identity and inbox. Potentially billable checks require separate consent.
   Activation can be retried after an interrupted manifest publication or
   cleanup. The published manifest is checked against the original evidence
   before arming, and a retry completes any remaining cleanup after arming.
5. To cancel before cutover, run `host cancel` on the source. Its pause
   remains. Rollback after cutover requires a new invitation and a complete
   transfer from the current owner. The old copy never resumes automatically.

## Partitions and recovery

Every execution lease is durable on the coordinator and has no automatic
expiry. A partition blocks new authority checks and prevents cutover while a
lease remains. A lost lease acknowledgement can also strand a lease. Restore
connectivity and stop the affected host processes. Reconcile uncertain
external effects before any further transfer.

Remote execution acquires a lease over verified HTTPS before entering
synchronous execution checks. A dashboard holds its lease until shutdown.
An operation's scoped lease stops authorizing synchronous checks when the
operation returns, including in detached callbacks.

On the coordinator machine, `host leases FILE` lists outstanding lease IDs
and host IDs. Only after physically fencing the listed host and verifying its
processes cannot continue may the coordinator operator run
`host clear-lease FILE LEASE_ID --host-fenced`. This is an administrative
override and cannot independently prove the host is stopped. Never clear a
lease merely because a host is unreachable. If exclusivity cannot be
established, keep dispatch suspended. The coordinator file and its backups
contain private authority state and require restricted access.

## Private state boundaries

Reconciled browser records, guides and screenshots are included in the
encrypted bundle. Active browser queues, submitted or uncertain grants,
recording sessions and persistent browser profiles block transfer. Browser
profiles may contain live cookies and require separate secure recovery.
Agent inbox history is included when no registration records or pending sends
exist. A configured inbox requires the original provider token, verified
through the isolated reconnect listener and saved to the target's macOS
Keychain. Registration passwords and confirmation secrets remain in the
source Keychain and are unsupported for migration.

Assigned legacy provider keys and OnlinePay merchant connections or invoices
still block handover. Their protected credentials and merchant reconnection
need a separate verified migration. Pending or uncertain Jobs, charges,
checkouts, mail sends and sales effects also block export. No provider
credentials are copied in the bundle. Keep both homes and the bundle for
review if a paid reconnect is interrupted or its result is ambiguous.

## Verification

Run `pnpm exec vitest run src/__tests__/host-handover.test.ts src/__tests__/host-network.test.ts --maxWorkers=1`
under Node 22. The network fixture uses a generated TLS certificate, a separate
coordinator process, independent CLI processes and distinct fleet directories.
It exercises pairing, lease fencing and stranded-lease recovery, transfer,
discarded acknowledgement, rollback, browser history and coordinator loss.
The local tests cover tampering, copied identity and stale Continue. Physical
host isolation, live provider reconnection and production effects remain
unverified.
