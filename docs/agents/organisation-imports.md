# Import organisation registers

Companies House publishes the [free company data product](https://download.companieshouse.gov.uk/en_output.html).
Its [field specification](https://resources.companieshouse.gov.uk/toolsToHelp/pdf/freeDataProductDataset.pdf)
lists CompanyName, CompanyNumber, CompanyStatus and SICCode1. Download a
permitted ZIP part from the official page and extract the CSV locally. Check
available disk space before downloading or extracting. The importer streams
the CSV and keeps up to 500 mapped rows per write. It retains active companies
only and excludes addresses and officer information.

Create a private mapping JSON file for the funded Business. The permission
field records the source and permission basis. Check the source terms and
attribution requirements before importing. For example

```json
{
  "kind": "companies-house",
  "businessId": "replace-with-active-business-id",
  "permission": "Companies House Free Company Data Product, snapshot date and attribution"
}
```

Run under Node 22 with the fleet's ARCHIPELAGO_HOME set.

```sh
node --import tsx scripts/import-organisations.mjs mapping.json companies.csv --confirm-permitted-import 0 100000
```

The last two arguments are the number of data rows to skip and the maximum
number to read. The output includes nextOffset for the next invocation.
Repeated imports use stable source keys. Resume by skipping to that offset
in the same unchanged file. The importer stops when the Business is paused
or funding or commercial authority is unavailable.

## Share the Companies House free product

To make this public register available to eligible Businesses, add
`"sharedPublic": true` to the Companies House mapping. The import still
requires an active funded Finder for the specified Business and an active
public research scope. The feed is fixed to `companies-house:free`.
Other sources cannot use this shared import mode. The public rows contain
company names, registration numbers, status-filtered identity, country,
sector and official record links. Verify suitability before using a company
as a prospect.

## Other permitted registers

The same importer accepts kinds association, marketplace, government,
technology and register. Use organisation-only exports with permission for
this use. Map columns explicitly and set the exact evidence hostname.
The source URL must use HTTPS without credentials, query parameters or a
fragment. Do not map personal contacts or descriptions containing them.
For example

```json
{
  "kind": "association",
  "feed": "association:canada-members",
  "businessId": "replace-with-active-business-id",
  "permission": "Association directory licence and export date",
  "allowedHost": "directory.example.org",
  "country": "CA",
  "columns": {"key": "organisation_id", "name": "organisation_name", "url": "record_url", "sector": "industry", "status": "status"}
}
```

Use a distinct, stable feed ID for each source. Companies House defaults to
`companies-house`. Optional `feed` overrides that default. Reusing a feed ID
updates matching keys in that Business.

Alternatively map a country column containing two-letter codes or ZZ.
Optional detail and event fields can describe observed organisation
technology, website or hiring evidence. Map a published column to UTC ISO
timestamps such as `2026-12-19T12:00:00Z` when the source provides a date.
Records with invalid or future timestamps are skipped. Use an event only when the source
actually supports it. A directory entry supplies an organisation identity
and sector. Buying intent and permission to contact require separate evidence.
Marketplace seller exports must contain business organisations only.
Imports are scoped to the selected Business.

No bulk downloads or external messages are initiated by the importer.

## Withdraw a source

To remove the imported organisations and their events for one Business and
one feed, run the following command with the exact identifiers.

```sh
node --import tsx scripts/withdraw-organisations.mjs BUSINESS_ID association:canada-members --confirm-withdrawal
```

This deletes the selected source's stored organisation rows and events.
Previously handed-off evidence remains in the audit trail. Pause imports
or remove the source configuration before running the command to prevent
future reimports. Full snapshots do not automatically remove missing rows,
so withdraw the source and import the replacement when appropriate.


## Resume a large import

Use the checkpoint importer for large unchanged CSV files. Choose a new private
checkpoint path in an existing directory. The command refuses an existing file
unless it is a matching private checkpoint. Repeat the same command after an
interruption. The byte offset advances only after a database batch commits.
Replaying a committed batch after a crash is safe for unchanged records.

```sh
node --import tsx scripts/import-organisations-checkpoint.mjs mapping.json export.csv import-checkpoint.json --confirm-permitted-import
```

An optional final number limits rows processed in one invocation, up to
10,000,000. Repeat until the result reports `complete: true`. The checkpoint
binds the source path, device, inode, size, modification time and mapping.
Keep the source unchanged. A new export needs a new checkpoint. LF and CRLF
record separators are supported, including quoted multiline fields. Records
are limited to 64 KiB. The checkpoint is local state and does not establish
source permission. Keep it private and do not run concurrent importers against
the same checkpoint.

For a disposable synthetic scale test, run

```sh
MAKO_ORG_MULTISHARD=1 pnpm exec vitest run src/__tests__/organisation-import-checkpoint.test.ts --maxWorkers=1 --minWorkers=1
```

This imports two million unique synthetic rows in twenty successive
100,000-row databases and deletes each shard before opening the next. It
exercises checkpoint resumes and ingestion, with mocked funding authority.
It does not measure a single multi-million-row database, real buyer yield or
the operating fleet. Allow sufficient temporary disk space for one shard.

On the local Node 22 run, the sharded test imported 2,000,000 synthetic rows
in 36.193 seconds across 20 disposable 100,000-row databases. Each shard
was imported in four resumable 25,000-row invocations. This timing includes
input generation and cleanup. It does not establish throughput for a single
multi-million-row database or for live public sources.
