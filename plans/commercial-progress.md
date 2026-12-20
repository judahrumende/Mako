# Customer Finder daily capacity

The local codex/finder-100k branch targets 100,000 first-relevant organisations
per operating Business per UTC day. [Finder workflow](../docs/agents/customer-finder.md),
[Sellbird binding](../docs/agents/sellbird-discovery.md) and
[capacity evidence](../docs/agents/finder-capacity.md) describe the integration.
Node 22 typecheck passed. The focused discovery, Team, acquisition, qualification
and commercial tests passed, including scoped MCP reads, pause, replay, alias
rejection, withdrawn signals and paid feedback. The synthetic two-Business and
registered public-signal volume tests passed. No live Sellbird installation,
provider supply, full-portfolio daily throughput or paid conversion was verified.
The existing fleet cadence remains a capacity limit. Next verify an approved
source on an isolated seller workspace and measure actual supply and retention
cost before enabling wider operations.
