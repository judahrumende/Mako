"""Build the embedded catalogue from the reviewed, portable Business Stack."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = root / "plans/business-stack"
evidence = {
    "chief-of-staff": "mandate, decision, accountable owner, cost",
    "business-manager": "case, source revision, lead, deadline, stop condition",
    "customer-finder": "source, observation date, buyer identity, qualification",
    "sales-assistant": "buyer, approved offer, quote scope, expiry, permission",
    "delivery-coordinator": "accepted scope, inputs, verified output, receipt",
    "money-monitor": "settled receipt, cost, reconciliation, variance",
    "customer-care": "case, original thread, issue, resolution",
    "offer-analyst": "offer revision, observed evidence, proposed change",
    "marketing": "audience, channel, hypothesis, approved budget",
    "content-creator": "brief, source rights, asset, review",
    "seo": "site scope, observed page, proposed change",
    "advertising": "approved budget, campaign, attributable results",
    "partnership-finder": "partner evidence, eligibility, permitted route",
    "supplier-finder": "supplier, terms, availability, verification",
    "inventory-manager": "stock, reservations, inbound, shortfall",
    "procurement": "approved need, supplier terms, pending orders",
    "developer": "scope, change, test results, review",
    "designer": "brief, asset, accessibility, review",
    "recruitment": "approved vacancy, criteria, candidate evidence",
}
def digest(data):
    return hashlib.sha256(data).hexdigest()

roles = {}
for folder in sorted(source.glob("mako-*")):
    if folder.name == "mako-business":
        continue
    role = folder.name.removeprefix("mako-")
    files = {str(p.relative_to(folder)): p.read_text() for p in sorted(folder.rglob("*")) if p.is_file()}
    hashes = {name: digest(text.encode()) for name, text in files.items()}
    tree = digest(json.dumps(hashes, separators=(",", ":"), ensure_ascii=False).encode())
    roles[role] = dict(revision="business-stack-1", origin="plans/business-stack/" + folder.name,
                       digest=tree, status="approved", retired=False,
                       capabilities=["read_file", "preview_service_quote"] if role == "sales-assistant" else ["read_file"],
                       evidence=evidence[role].split(", "),
                       fallback="Return a private report identifying missing evidence or authority.",
                       files=files, hashes=hashes)
if set(roles) != set(evidence):
    raise ValueError("Role coverage changed")
router = {str(p.relative_to(source / "mako-business")): digest(p.read_bytes())
          for p in sorted((source / "mako-business").rglob("*")) if p.is_file()}
data = dict(router=dict(agent=None, origin="plans/business-stack/mako-business", hashes=router), roles=roles)
out = json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
(root / "src/skills/business-stack-data.json").write_text(out)
print(digest(out.encode()))
