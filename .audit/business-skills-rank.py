"""Bind the reviewed role map to exact GitHub files and render the catalog."""

import csv
import json
from pathlib import Path
import re
import sys
from urllib.parse import quote


REPOS = dict(pair.split("=") for pair in """
a=anthropics/skills o=openai/skills v=vercel-labs/agent-skills
pw=microsoft/playwright-cli m=coreyhaines31/marketingskills
c=cloudflare/skills su=supabase/agent-skills ap=apollographql/skills
s=getsentry/skills g=garrytan/gstack b=browserbase/skills p=posthog/skills
sp=obra/superpowers st=stripe/ai r=resend/resend-skills
t=tavily-ai/skills f=firecrawl/cli h=NousResearch/hermes-agent gs=googleworkspace/cli
sh=Shopify/Shopify-AI-Toolkit ad=apavlex/marketing-skills
at=Airtable/skills mp=mattpocock/skills q=ml4t/skills
gd=gamedev-skills/awesome-gamedev-agent-skills bs=base/skills
up=upwork/upwork-agent-plugin x=x402-foundation/x402
cb=coinbase/agents aw=coinbase/agentic-wallet-skills
ex=expo/skills boot=ficilcom/bootstrap-startup-skills
fin=FoundationalResearch/skills me=meshcode-ai/skills
ng=SkillMedev/nonprofit-grants-toolkit np=sector-skills/nonprofit-skills
story=danjdewhurst/story-skills bp=blacklogos/book-publisher
ib=dmccreary/ibook-skills kd=jessl2juice/kindlepub
rc=RevenueCat/ai-toolkit aws=aws-samples/sample-agent-skills-for-builders
ec=nexscope-ai/eCommerce-Skills wc=woocommerce/agent-skills zk=SkillMedev/skills
""".split())
ROLE_MAP = Path(__file__).with_name("business-skills-roles.txt")
EXPANSION_MAP = Path(__file__).with_name("business-skills-expansion.txt")
ROLE_SIZE = 20


def candidates(paths):
    by_name = {}
    for path in paths:
        for row in json.loads(Path(path).read_text()):
            by_name.setdefault((row["repo"], row["name"]), []).append(row)
    return by_name


def canonical(matches, skill):
    # Vendor publication mirrors often package the same skill under several providers.
    def order(row):
        return (row["path"].startswith("providers/"), row["path"].count("/"), row["path"])
    matches = sorted(matches, key=order)
    if len(matches) > 1 and order(matches[0]) == order(matches[1]) and matches[0] != matches[1]:
        raise ValueError(f"Ambiguous canonical source: {skill}")
    return matches[0]


def active_lines(path):
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            yield line


def expansion_map():
    pools = {}
    methods = {}
    for line in active_lines(EXPANSION_MAP):
        if " = " in line:
            name, tokens = line.split(" = ")
            if name in pools:
                raise ValueError(f"Duplicate pool: {name}")
            pools[name] = tokens.split()
        elif (header := re.fullmatch(r"(\d+)\.", line)):
            number = int(header[1])
            if number in methods:
                raise ValueError(f"Duplicate method coverage: {number}")
            methods[number] = []
        else:
            specialist, supporting = line.split(" | ")
            methods[number].append((
                list(dict.fromkeys(token for pool in specialist.split() for token in pools[pool])),
                list(dict.fromkeys(token for pool in supporting.split() for token in pools[pool])),
            ))
    return pools, methods


def source_skill(by_name, token):
    alias, name = token.split(":")
    matches = by_name.get((REPOS[alias], name))
    if not matches:
        raise ValueError(f"No source manifest for {token}")
    return canonical(matches, token)


def expanded_roles(by_name, number, roles, coverage):
    if len(roles) != 5 or len(coverage) != len(roles) or any(len(skills) != 6 for skills in roles.values()):
        raise ValueError(f"{number}: expected five roles, each with six core skills and one coverage row")
    selected = {role: [] for role in roles}
    names = set()
    hashes = set()

    def assign(role, row, tier):
        name, fingerprint = row["name"], row["sha256"]
        if name in names or fingerprint in hashes:
            return False
        names.add(name)
        hashes.add(fingerprint)
        selected[role].append((row, tier))
        return True

    for role, tokens in roles.items():
        for token in tokens:
            if not assign(role, source_skill(by_name, token), "core"):
                raise ValueError(f"{number} {role}: duplicate core skill {token}")

    for tier_index, (tier, target) in enumerate((("specialist", 8), ("supporting", 6))):
        for role, role_coverage in zip(roles, coverage):
            added = 0
            for token in role_coverage[tier_index]:
                if assign(role, source_skill(by_name, token), tier):
                    added += 1
                if added == target:
                    break
            if added != target:
                raise ValueError(f"{number} {role}: found {added} distinct {tier} skills, need {target}")
    if any(len(skills) != ROLE_SIZE for skills in selected.values()):
        raise ValueError(f"{number}: wrong role size")
    return selected


def catalog(by_name, coverage):
    methods = {}
    for line in active_lines(ROLE_MAP):
        if (header := re.fullmatch(r"(\d+)\. (.+)", line)):
            number = int(header[1])
            if number in methods:
                raise ValueError(f"Duplicate method: {number}")
            methods[number] = (header[2], {})
            continue
        role, raw_skills = line.split(" | ")
        roles = methods[number][1]
        if role in roles:
            raise ValueError(f"Repeated role in method {number}: {role}")
        roles[role] = raw_skills.split()
    if list(methods) != list(range(1, 18)) or set(coverage) != set(methods):
        raise ValueError("Expected methods and coverage for 1 through 17")
    results = []
    for number, (method, roles) in methods.items():
        expanded = expanded_roles(by_name, number, roles, coverage[number])
        for order, round_robin in enumerate(zip(*expanded.values())):
            for position, (role, (row, tier)) in enumerate(zip(expanded, round_robin), 1):
                repo = row["repo"]
                github = f"https://github.com/{repo}/blob/{row['commit']}/{quote(row['path'])}"
                results.append({
                    "method": number, "business": method, "rank": order * len(roles) + position,
                    "role": role, "role_rank": order + 1,
                    "selection": "role default" if order == 0 else tier,
                    "skill": row["name"], "github": github, "sha256": row["sha256"],
                    "repo": repo, "commit": row["commit"],
                    "declared_skill_license": row["license_declared"] or "review required",
                    "archipelago_status": "candidate only", "description": row["description"],
                })
    return results


def csv_value(value):
    if isinstance(value, str) and value.startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def render_markdown(rows):
    print("# Archipelago business skill catalog\n")
    print("Each method has 100 ranked GitHub candidates across five roles. Each role has six core skills, eight specialist skills, and six supporting skills.")
    print("The first five rows give one core default per role. The catalog is a shortlist, separate from the approved skills an agent can load.")
    print("An assignment is a review candidate. It does not grant tools, imply license clearance, or establish revenue.")
    print("The [CSV](business-skills-catalog.csv) includes the upstream description, commit, and file hash.\n")
    method = None
    for row in rows:
        if method != row["method"]:
            method = row["method"]
            print(f"\n## {method}. {row['business']}\n")
            print("| Rank | Agent role | Coverage | Skill |")
            print("|---:|---|---|---|")
        print(f"| {row['rank']} | {row['role']} | {row['selection']} | [`{row['skill']}`]({row['github']}) |")


if __name__ == "__main__":
    args = sys.argv[1:]
    mode = args.pop(0) if args and args[0].startswith("--") else "--csv"
    by_name = candidates(args)
    pools, coverage = expansion_map()
    rows = catalog(by_name, coverage)
    if mode == "--markdown":
        render_markdown(rows)
    elif mode == "--sources":
        sources = {f"{row['repo']}@{row['commit']}" for row in rows}
        for tokens in pools.values():
            for token in tokens:
                row = source_skill(by_name, token)
                sources.add(f"{row['repo']}@{row['commit']}")
        print("\n".join(sorted(sources)))
    elif mode == "--csv":
        writer = csv.DictWriter(sys.stdout, list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows({key: csv_value(value) for key, value in row.items()} for row in rows)
    else:
        raise ValueError(f"Unknown output mode: {mode}")
