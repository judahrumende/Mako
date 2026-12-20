# Organisation registry sources

Registry records establish possible organisation identity and sector. They
provide no evidence of a current purchase request or permission to contact.

## GLEIF

The [GLEIF API](https://www.gleif.org/en/lei-data/gleif-api/) supplies LEI
reference records. The adapter requests active entities and retains general
legal entities with issued or lapsed registrations. It uses the LEI as its
source key and the legal jurisdiction as its country. Registration status can
change. Lapsed registrations need review. The adapter rotates three
jurisdictions daily and advances page numbers after a full rotation. GLEIF
limits page-number access to 10,000 records per query. Complete coverage
requires a cursor-based export, available from the GLEIF data services.

## France

The [French enterprise search API](https://recherche-entreprises.api.gouv.fr/docs/)
provides public French business records. The adapter rotates the activity
section each day and reads up to three pages. It retains active, publicly
distributed companies in legal category 5 and uses SIREN as the source key.
The API is a search service with coverage restrictions. For comprehensive
coverage use the published [Sirene datasets](https://www.sirene.fr/).

## OpenStreetMap

OpenStreetMap data is supplied by its contributors under the ODbL. See
[attribution and licence](https://www.openstreetmap.org/copyright).
The adapter reads a local extract and retains object references and
categories. A location is not a verified legal entity and multiple locations
may belong to one organisation. Keep OSM-derived data identifiable and review
ODbL attribution and database obligations before distributing or combining it.

Public Overpass instances restrict commercial workloads. Use an authorised
[self-hosted service or downloadable extracts](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances).
The [Geofabrik downloads](https://download.geofabrik.de/) provide regional PBF
extracts. Extracts are snapshots and need periodic replacement. With Python
and the optional pyosmium package installed, prepare a country extract as
follows.

```sh
python3 scripts/export-osm-organisations.py country.osm.pbf FR /private/path/osm.json
export MAKO_OSM_EXTRACT=/private/path/osm.json
node --import tsx scripts/probe-organisation-registries.mjs
```

Choose the actual country code for each single-country extract. The exporter
selects named offices, shops and industrial locations and caps output at
50,000 records. A geographically mixed extract cannot use a single country
code. Extract replacement must be atomic while the scanner is running.
Multiple countries require separate extracts and a reviewed merge preserving
per-record country codes. The JSON reader accepts at most 32 MiB. No contact
addresses or personal contact fields are collected.

## Verification

Run `pnpm exec vitest run src/__tests__/registry-feeds.test.ts` under Node 22.
The probe accepts an optional output filename for the public projected rows.
The 20 December 2026 live probe returned 184 GLEIF legal entities, 13 French
companies and 201 OSM locations from the Liechtenstein Geofabrik extract.
Counts vary by day. The registry sample is not a measure of relevant buyers.
