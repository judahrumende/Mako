"""Export named organisation locations from an OSM PBF using pyosmium.
Usage: python3 scripts/export-osm-organisations.py input.osm.pbf FR output.json
Retains OSM object references, names, broad categories and supplied country only.
"""
import json
import re
import sys

import osmium


class Organisations(osmium.SimpleHandler):
    def __init__(self, country):
        super().__init__()
        self.country = country
        self.rows = {}

    def capture(self, item, kind):
        tags = item.tags
        sector = None
        if tags.get("office") == "company":
            sector = "office company"
        elif tags.get("industrial") and tags.get("landuse") != "industrial":
            sector = "industrial " + tags["industrial"]
        elif tags.get("shop") and tags["shop"] not in ("vacant", "no", "yes"):
            sector = "shop " + tags["shop"]
        name = (tags.get("name") or "").strip()
        if not sector or not name or len(name) > 200 or len(self.rows) >= 50000:
            return
        key = f"{kind}:{item.id}"
        self.rows[key] = {"key": key, "name": name, "country": self.country, "sector": sector[:80]}

    def node(self, item):
        self.capture(item, "node")

    def way(self, item):
        self.capture(item, "way")

    def relation(self, item):
        self.capture(item, "relation")


if len(sys.argv) != 4 or not re.fullmatch(r"[A-Z]{2}", sys.argv[2]):
    raise SystemExit("Provide a single-country OSM extract, ISO country and output path.")
handler = Organisations(sys.argv[2])
handler.apply_file(sys.argv[1], locations=False)
with open(sys.argv[3], "w", encoding="utf-8") as output:
    json.dump(list(handler.rows.values()), output, ensure_ascii=False)
