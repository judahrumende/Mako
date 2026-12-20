# Authorised analytics imports

Google Search Console and eBay seller traffic provide aggregate demand for
properties and listings that the operator has permission to access. Neither
API identifies individual prospective buyers. Imported records remain scoped
to the specified Business and cannot earn first-relevant buyer credit.

The operator supplies a short-lived OAuth access token from an authorised
application in `MAKO_ANALYTICS_ACCESS_TOKEN`. Use Google's
`https://www.googleapis.com/auth/webmasters.readonly` scope for Search Console
and eBay's `https://api.ebay.com/oauth/api_scope/sell.analytics.readonly`
scope for seller analytics. The token is read from the environment and is
never stored in the discovery database. Obtain it through the provider's
official consent flow. This importer does not issue or refresh tokens.

Create a private JSON file for one Business. Use the real Business ID,
permission record, property and recent UTC dates. The date range may cover
up to 30 days and must begin within the last 60 days.

```json
{
  "businessId": "replace-with-business-id",
  "permission": "Owner approved access to this property",
  "property": "https://example.org/",
  "start": "2026-12-10",
  "end": "2026-12-18"
}
```

For eBay use `listings` in place of `property` with an array of up to 100
objects containing a numeric string `id` and the authorised listing `title`.
The listing IDs must belong to the authorised seller.

```sh
node --import tsx scripts/import-authorized-analytics.mjs search-console /private/path/config.json --confirm-authorised-property
node --import tsx scripts/import-authorized-analytics.mjs ebay-traffic /private/path/config.json --confirm-authorised-property
```

The Search Console adapter queries final search analytics for up to 500
rows. Google may return only top rows. The eBay adapter reads listing search
impressions and views for the specified listing IDs. It does not retrieve
buyer names or send messages. Repeating the same range is idempotent.
These commands require an active token and provider permissions. They have
fixture tests, but no live account has been connected or verified here.

Official references

- [Search Analytics query](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
- [Search Console authorisation](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing)
- [eBay traffic reports](https://developer.ebay.com/api-docs/sell/static/performance/traffic-report.html)
- [eBay authorisation](https://developer.ebay.com/develop/guides/sell/authorization)

## Optional daily refresh

The dashboard checks `analytics-connections.json` in the fleet home every
five minutes. No file means no connections. Create this file only for
authorised properties, set permissions to 0600, and keep it out of backups,
source control and shared folders. It contains credentials. Each entry
explicitly enables one Business and one provider. The Business must have an
active funded Finder and commercial automation must be enabled.

```json
[
  {
    "id": "search-business-a",
    "businessId": "replace-with-business-id",
    "enabled": true,
    "kind": "search-console",
    "permission": "Owner approved this property",
    "expiresAt": 1798761600000,
    "token": "replace-with-authorised-short-lived-access-token",
    "property": "https://example.org/"
  }
]
```

For `ebay-traffic` replace `property` with `listings`, an array of objects
with `id` and `title`. Use a seller token with the read-only scope above.
Set `expiresAt` to the actual token expiry in UTC epoch milliseconds.
Refresh tokens externally through the provider's authorised flow and update
the file before expiry. No refresh token is accepted by this scheduler.
Disable an entry or remove the file to stop future requests. Existing
aggregate evidence remains until its retention deadline or explicit withdrawal.

The scheduler processes up to 24 due connections every five minutes with three concurrent reads
under a fleet lock. Successful connections are due again after 24 hours.
Failures retry after one hour while consent and credentials remain valid.
The query covers seven completed days ending three days before the current
UTC day. A changed scope is eligible on the next pass. Rotating a token alone keeps the schedule. The file accepts up to 6,000 entries and 32 MiB. Requests time out
after 30 seconds and stop on dashboard shutdown. No paid APIs, outreach,
personal browser sessions or token renewal are initiated.
