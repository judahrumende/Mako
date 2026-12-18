# Commercial assessment evidence

The assessment reads `commercial-evidence.signed.json` from the private fleet
home. An independent attestor supplies the file. Configure its Ed25519 public
key in `ARCHIPELAGO_COMMERCIAL_ATTESTOR_PUBLIC_KEY` through the trusted host
configuration. The application has no signing key or evidence issuance endpoint.
An absent key or invalid evidence leaves the corresponding assessment closed.

The private file contains `payload` as the exact signed JSON string and
`signature` as the base64 Ed25519 signature over its UTF-8 bytes. The payload
contains `kind` equal to `commercial-evidence-v1`, `source` equal to `live`,
`business` equal to the SHA-256 business binding returned by
`commercialBusinessBinding`, and integer millisecond `issuedAt` and
`expiresAt` values. The validity window is at most 24 hours. The attestor must
independently verify the evidence and the business binding before signing.

Each sale contains the reference, organization, timestamp, live source,
independence, agreement, settlement, delivery, acceptance, reversal status and
contribution in cents. The application also matches each sale to the current
local agreement, payment, pinned report, sent delivery and thread-bound buyer
acceptance. Each day contains a UTC day-start timestamp, live source,
continuity, intervention, commitments-met and profit fields. The attestor
must verify the complete day and reconciled profit independently. Duplicate
sale references or days, future or expired evidence, and simulated sources
are rejected. Re-reading a snapshot never accumulates evidence. The signed
snapshot is included in fleet backups. Its freshness window limits replay of
older signed snapshots, and sale reversals are checked against current local
records. The attestor must revoke or replace inaccurate snapshots promptly.
