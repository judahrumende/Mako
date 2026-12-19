"""Offline source comparison for #251. No credentials or network by default."""
import argparse
import hashlib
import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "docs/research/austender-contract-sample.json"
URL = ("https://api.tenders.gov.au/ocds/findByDates/contractPublished/"
       "2026-12-15T00:00:00Z/2026-12-16T00:00:00Z")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()[:20]


def project(raw):
    rows = []
    for release in raw["releases"]:
        buyers = [p for p in release.get("parties", [])
                  if "procuringEntity" in p.get("roles", [])]
        descriptions = " ".join(c.get("description", "") for c in release.get("contracts", []))
        # Awarded contracts cannot establish an open buying request.
        rows.append({
            "notice": digest(release["ocid"]),
            "buyer": digest(buyers[0]["id"]) if buyers else None,
            "date": release["date"],
            "priceListMention": bool(re.search(r"price list|price comparison|catalogue", descriptions, re.I)),
            "explicitRequest": False,
            "contactPermission": False,
        })
    return {"source": URL, "publisher": "Australian Department of Finance",
            "licence": "https://creativecommons.org/licenses/by/3.0/au/", "rows": rows}


def compare(sample):
    rows = sample["rows"]
    buyers = {r["buyer"] for r in rows if r["buyer"]}
    qualified = {r["buyer"] for r in rows if r["buyer"] and r["explicitRequest"]}
    contactable = {r["buyer"] for r in rows if r["buyer"] in qualified and r["contactPermission"]}
    return {"observations": len(rows), "uniqueBuyers": len(buyers),
            "uniqueNotices": len({r["notice"] for r in rows}),
            "priceListMentions": sum(r["priceListMention"] for r in rows),
            "qualified": len(qualified), "contactable": len(contactable)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true",
                        help="Read the public contract API and print a new projection without writing files")
    args = parser.parse_args()
    if args.refresh:
        with urllib.request.urlopen(URL, timeout=30) as response:
            print(json.dumps(project(json.load(response)), indent=2))
    else:
        result = compare(json.loads(FIXTURE.read_text()))
        assert result["qualified"] == 0 and result["contactable"] == 0
        assert result["uniqueBuyers"] <= result["observations"]
        print(json.dumps(result, indent=2))
