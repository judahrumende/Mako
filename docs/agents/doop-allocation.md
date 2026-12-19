# Private Doop allocation

The dashboard exposes a local-only, read-only status projection at
`GET /api/doop/allocations?offset=0`. It lists validated Business IDs,
current revisions, last-confirmed assignment states and counts of observed
slot conflicts. Pagination uses `nextOffset`. A saved state does not establish
current Doop access. The allocation service rechecks the provider before use.

## Private setup

Keep account IDs, canvas IDs, and any prepared Business associations outside
Git. The owner-only `ARCHIPELAGO_HOME/doop-allocation.json` contains the
connected account ID, ten ordered slots, each slot's canvas ID and fingerprint,
and an optional `preparedFor` association containing the exact Business ID
and current site revision. A nonempty canvas can only be assigned to that
explicit Business and revision. Unmapped work is skipped. A changed
fingerprint, changed owner, unavailable access or changed revision requires
review. Existing work is never replaced.

To collect fingerprints read-only, supply private JSON on stdin to
`node --import tsx scripts/inspect-doop.ts` using Node 22. The input has
`accountId` and `slots`, where each slot contains `canvasId` and optionally
`preparedFor`. The command checks ownership and creates the private
configuration exclusively. It leaves implementation acceptance and creation
disabled. It cannot update an existing configuration. The owner must review
the associations and fingerprints before enabling generation. Set
`implementationAccepted` only after the implementation acceptance gate.
Creation requires `creation.allowed`, a positive `maxAdditional`, explicit
`privateCreationConfirmed` and a zero `costCents`. The privacy confirmation
covers the connected account's default creation destination. The provider's
inventory does not establish that destination's sharing settings. Private frame creation separately requires
`frameCostCents: 0`. These values are owner-confirmed authority and capacity
limits, not provider price quotes. Doop offers no price quote in the exposed
creation tool. Revoke authority if the zero-cost assumption cannot be
confirmed. Never commit the private configuration.

## Adapter and recovery

Use `withDoopMcp(async adapter => { ... })` from
`src/commerce/doop-mcp.ts` to open the authenticated Codex app-server Doop
connection for a bounded operation. The bridge uses the fixed `doop` server
and exposes profile, inventory, canvas and frame reads, private canvas creation
and additive frame creation. No publication, deletion, payment or replacement
operations are exposed. A missing connection fails visibly. The bridge does
not copy credentials.

Construct `new DoopAllocator(fleetDirectory(), adapter, readDoopConfig,
siteAuthorityFor)`. The authority resolver requires an enabled commercial
mandate, an active Business with a current supported offer decision, and its
bound seller, catalogue and inbox. It derives a revision from that evidence.
`reserve(id)` allocates in supplied order, with explicit prepared mappings
taking precedence. It records the assignment before creating anything.
Creation retries recover by the persisted unique name and owner. An ambiguous
result remains unconfirmed until the provider shows the matching canvas.
A confirmed `DoopCreationRejected` can be retried through
`retryRejectedCreation(id, true)` after review. Generic provider failures stay
ambiguous and cannot be blindly retried.

For #292, call `check(id)` before using an assignment. Use
`advanceRevision(id)` after a validated offer changes and prior work is
reconciled. `addFrame(id, revision, {name, html, width, fitToContent:"height"})`
supports widths 1440 and 390. Names must be unique per canvas. The operation
records the exact intent before dispatch and compares the added frame and
unchanged prior content on recovery. After a lost acknowledgement call
`reconcileFrame(id, revision, name)`. A pending effect without a matching
frame is held for review. Doop may normalize HTML or change other metadata;
if exact reconciliation fails, the allocator stops for review. It never
replaces a frame. Once the site verifier has checked desktop, mobile,
enquiry and checkout, it may call `verifyRevision` with those four true
flags and a private evidence reference. That call records the verifier's
attestation and does not itself run browser tests.

The private SQLite mapping is included in fleet backups. The configuration
and provider credentials are excluded. A restored mapping still requires
current configuration, authority and provider checks before writes. Keep
backup material private. Live writes, launches, charges and publishing are
outside the allocation acceptance tests.
