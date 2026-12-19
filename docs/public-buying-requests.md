# Public buying request snapshots

The Customer Finders panel in Commercial operations accepts Owner-attested
snapshots from a buyer's public site or the official AusTender site. The
Owner identifies the Business, approved service, public URL, organisation,
buying window, observation time, deadline, excerpt and permitted use.
Importing a snapshot does not fetch a page, grant contact authority or send
anything. The Owner must check the source's terms and the buyer's identity.
This is the permitted fallback described in the discovery source selection
report. XPOZ access and credits remain unverified and no XPOZ calls occur.

The adapter requires an explicit request and a matching approved service.
It rejects unsupported matches, expires requests at the deadline or after
30 days without a fresh observation, and records withdrawals. A new window
has its own source identity even when the buyer is already known. Handoffs
are deduplicated by organisation within the Business, with source windows
retained in the scoped observation history. The scheduler reads bounded
pages at zero provider cost and retries interrupted local reads with backoff.
Private snapshots and evidence stay in the local commercial operation store.
