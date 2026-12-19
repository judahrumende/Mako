# Licensed directory identity imports

In Settings → Commercial operations → Customer Finders, review a Business and
open Licensed directory extracts. Supply the public extract URL, the licence or
agreement permitting this Business's identity research, and its attribution.
Paste a JSON array or load a local JSON file under 90 KB. Import at most 100
records per batch. Confirm the source permissions and independently checked
organisation and domain for every record. This confirmation records the Owner's
attestation. Mako does not independently retrieve the verification pages.

Each record contains `recordId`, `organization`, `domain`,
`verifiedOrganization`, `verificationUrl`, `observedAt` (Unix milliseconds)
and `status` (current or withdrawn). The verification URL must use the
organisation's exact domain, allowing a www prefix. Names must match after
case and whitespace normalization. A mismatch is recorded as rejected. Records
older than 30 days expire. Replaying the same observation is harmless, and
a newer withdrawal updates the Manager's view. Use the same extract URL and
record ID for a later observation of the same listing.

The Finder reads only the Business's saved snapshots. Directory entries can
establish identity, but carry zero demand score and no contact authority.
The local read has zero marginal cost. Any licence cost or share-alike
obligations remain the Owner's responsibility. OSM extracts require ODbL
attribution and applicable share-alike compliance. Public Overpass and
restricted ABR bulk access are not scheduled. Without a permitted extract,
the source has no inventory. A permitted public request remains a separate
source of demand evidence.
