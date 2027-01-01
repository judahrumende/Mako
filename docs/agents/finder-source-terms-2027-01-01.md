# Public source terms and inventory snapshot, 1 January 2027

This note records a single read-only public inventory sample used by issue
[#384](https://github.com/judahrumende/Mako/issues/384). It is evidence of
returned public records only. It does not establish buyer demand, permission
to contact, future inventory, a stable quota, or a source price. No paid source,
login, outbound contact, or production authority was used.

## Observed sample

The sample ran once at `2027-01-01T08:17Z`. The exact input counts below are
requests or records returned to the bounded fixture. Accepted output counts
reflect adapter validation, filtering and deduplication; they are not estimates
of the full provider inventory.

| Public source | Input count | Accepted or normalized output | Official entry point |
| --- | ---: | ---: | --- |
| World Bank procurement | 146 | 91 | [Procurement notices API](https://search.worldbank.org/api/v2/procnotices) |
| TED Europe | 2,872 | 2,872 | [TED Search API](https://docs.ted.europa.eu/api/latest/search.html) |
| SECOP II | 46 | 46 | [SECOP II process dataset](https://www.datos.gov.co/Contracts/SECOP-II-Procesos-de-Contrataci-n/p6dx-8zbt) |
| CanadaBuys | 400 | 144 | [Open tender CSV](https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv) |
| Brazil PNCP | 167 | 167 | [PNCP public portal](https://pncp.gov.br/app/editais) |
| France BOAMP | 500 | 500 | [BOAMP open data and API](https://www.boamp.fr/pages/donnees-ouvertes-et-api/) |
| Poland BZP | 300 | 300 | [BZP integration guide](https://ezamowienia.gov.pl/pl/integracja/) |
| Ukraine ProZorro | 23 | 23 | [ProZorro API](https://prozorro-api-docs.readthedocs.io/en/latest/) |

Combined output: 4,143 notices, 2,933 buyer keys and 72 countries. A separate
fixture-only assignment of 3,000 synthetic offer/country profiles produced
zero title candidates and zero first-relevant matches. Replay delta was zero.
Ingestion took 528 ms, routing 30 ms, and normalized storage occupied 2,068,480
bytes. Timing and storage describe that local run only.

## Published limits and unknowns checked on 1 January 2027

- **TED:** its current fair-use page states limits of 600 notice views or
  downloads per IP within six minutes and 700 HTTP requests per minute. Search
  pagination has a 15,000-notice maximum, with at most 250 notices per page;
  scroll search has no stated total maximum. See the official
  [reuse and search API limits](https://docs.ted.europa.eu/ODS/latest/reuse/search-api.html).
- **Poland BZP:** the official integration guide states 30 requests per minute
  per IP. It also announces that scheduled-procurement page size is reduced
  from 500 to 100 effective 11 January 2027. At this snapshot date, that
  announced future change was not yet effective. See the
  [integration guide](https://ezamowienia.gov.pl/pl/integracja/).
- **CanadaBuys:** the Open Government API page showed a temporary maximum of
  1,000 records per query. The dataset page showed an update on 28 December
  2026. The bounded sample reads the published tender dataset as CSV, so the
  API query limit is not evidence of a CSV rate allowance. See the
  [API documentation](https://open.canada.ca/en/open-data-api) and
  [tender dataset](https://open.canada.ca/data/en/dataset/6abd20d4-7a1c-4b38-baa2-9525d0bb2fd2).
- **SECOP II / Socrata:** Socrata documents shared anonymous throttling but no
  numeric anonymous request allowance that establishes a safe daily capacity.
  See [Socrata API limits](https://dev.socrata.com/docs/app-tokens.html#limits).
- **World Bank, PNCP and BOAMP:** the reviewed official pages did not state a
  numeric allowance applicable to this fixture. Treat the quota as unknown.
- **ProZorro:** its official API documentation describes open data and
  attribution requirements for commercial reuse; it did not provide a numeric
  quota that establishes sustainable throughput. Treat quota and stable
  inventory as unknown.

Unknown numeric quotas remain unknown. Public access does not grant permission
for buyer contact, does not establish legal eligibility for a specific offer,
and does not imply that future records will be relevant. The sample made no
source-cost measurement. Source schedules persist cents but no currency code,
so the Manager view labels denomination as unrecorded and this report assigns
no price or currency to those counters.

## Evidence boundaries

The sample was not repeated and must not be used as a time series. Zero
first-relevant yield in this finite sample gives no finite evidence-based
observation requirement for either 10,000 or 100,000 new relevant buyers per
Business/day. It does not prove that future yield is zero. A repeat sample on
separate UTC days, with a permitted inventory plan and source-specific outcome
attribution, is needed before estimating a yield range. Any source account,
eligibility decision, paid quota, pricing denomination, or contact permission
not recorded in this note remains an Owner or provider gate.

The least-cost next evidence step is an Owner-approved repeat of the already
public, bounded, read-only sample on three separate UTC days, without adding a
paid source or contacting buyers. Keep each source's request count, returned
and accepted records, normalized buyer keys, relevant/qualified/contactable
outcomes, duration, storage delta, published quota and stated cost currency
separate. Stop and record the missing gate if a source's current terms or
eligibility cannot be established. Three days would still be an initial sample,
not a sustained-capacity guarantee.
