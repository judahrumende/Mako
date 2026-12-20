# Public organisation monitoring

The organisation scheduler can read public Greenhouse and Lever job boards,
explicitly approved company pages and exact Common Crawl URL index entries.
These observations are research signals. A mention of a technology does not
establish installation or buying intent. A crawl digest changes when the
archived content changes, and the archive can lag the current site.

Create `organisation-sites.json` in the fleet home with mode 0600. Include
only organisation boards and public pages approved for fleet research. Each
entry requires a unique ID, name, ISO two-letter country or ZZ, public domain
and permission record. The four source fields are optional.

```json
[
  {
    "id": "example-org",
    "name": "Example organisation",
    "country": "ZZ",
    "domain": "example.org",
    "permission": "Owner approved public research",
    "greenhouse": "board-token",
    "lever": "site-name",
    "website": "https://example.org/",
    "crawl": "https://example.org/"
  }
]
```

Replace the placeholders with verified public board identifiers and URLs
belonging to the organisation. A grant applies to the whole fleet. Remove
or change the entry to invalidate its feed IDs. Credentials, personal contact
details and private pages are unsupported. The file supports up to 50,000
entries and 64 MiB. The scheduler controls cadence and source pacing.
Common Crawl index requests are serialized with at least two seconds
between starts. Exact HTTPS URL matching excludes captures from HTTP or
another destination. Public pages are read using the existing public address
validation and permitted URL checks.

The adapters use the public [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html),
[Lever postings API](https://github.com/lever/postings-api) and
[Common Crawl index](https://www.commoncrawl.org/faq). The job boards contain
published listings and may be incomplete because Lever reads are limited to
100 postings per board. Common Crawl applies shared service rate limits.
Failed reads retain the previous observation until the index expires it.


## Scheduling at larger scale

Each five-minute scheduler pass selects up to 90 due sources per lane
(Greenhouse, Lever, direct website and Common Crawl). Each lane runs
sequentially with a minimum one-second pause between requests. The crawl
adapter additionally serializes requests with a two-second start interval.
The oldest due sources are selected first. This permits at most 360 starts
per pass under ideal conditions. Actual throughput depends on network
latency, the fleet lock, service limits and available permissions. A large
backlog can delay a nominal hourly or daily refresh. Site configuration is
loaded and cached locally, and changed permissions invalidate old feed IDs.
