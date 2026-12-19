# Public demand signals

In Settings → Commercial operations → Customer Finders, review a Business’s
handoffs and open Public demand signals. The Owner can import a bounded JSON
extract from a buyer’s own public HTTPS page after confirming the permitted
research use and attribution. The source URL, buyer domain, dated excerpt,
service, permission and attribution remain with the observation. The source
has zero read cost and performs no network access.

Each record contains `signalId`, `organization`, `buyerUrl`, `serviceId`,
`observedAt` in Unix milliseconds, `status` (`current` or `withdrawn`),
`text` and `problemEvidence`. The problem evidence must be an exact excerpt
of the text naming the buyer and its problem. Use the same page and signal ID
for a later observation or withdrawal. Conflicting replays are rejected.
An explicit buying request belongs in Public requests. Signals expire after
30 days and remain watch evidence. Neither a signal nor its import grants
contact permission. Third-party platforms and authenticated sources require
their own evaluated adapters and authority.
