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
