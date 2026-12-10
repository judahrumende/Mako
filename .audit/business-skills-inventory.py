"""Read GitHub skill manifests as data. Never extract archives or run skill code."""

import concurrent.futures
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.request


REPOS = """
NousResearch/hermes-agent anthropics/skills openai/skills
vercel-labs/agent-skills microsoft/playwright-cli google/skills
coreyhaines31/marketingskills supabase/agent-skills cloudflare/skills
stripe/ai stripe/skills Shopify/agent-skills Shopify/Shopify-AI-Toolkit
base/skills coinbase/agentic-wallet x402-foundation/x402
posthog/skills firecrawl/cli resend/resend-skills getsentry/skills
expo/skills RevenueCat/revenuecat-agent-skills apollographql/skills
makenotion/skills Airtable/skills googleworkspace/cli
garrytan/gstack obra/superpowers mattpocock/skills
ml4t/skills JerryLiu369/awesome-quant-skills
huggingface/skills tavily-ai/skills conorluddy/ios-simulator-skill
apavlex/marketing-skills Canva/canva-connect-api-starter-kit
NVIDIA/skills daytonaio/skills browserbase/skills
coinbase/agentic-wallet-skills coinbase/agents upwork/upwork-agent-plugin
JKILLR/0xwork gamedev-skills/awesome-gamedev-agent-skills
""".split()


def field(frontmatter, key):
    match = re.search(
        rf"^{key}:[ \t]*(.*(?:\n[ \t]+[^\n]*)*)", frontmatter, re.MULTILINE
    )
    if not match:
        return ""
    return " ".join(match[1].strip(" \t|'\">-\n").split()).strip("'\"")


def inventory(repo):
    repo, _, requested_sha = repo.partition("@")
    hermes_checkout = os.environ.get("HERMES_SOURCE_CHECKOUT")
    if repo == "NousResearch/hermes-agent" and hermes_checkout:
        revision = requested_sha or "b250c15e"
        sha = subprocess.check_output(
            ["git", "-C", hermes_checkout, "rev-parse", revision], text=True
        ).strip()
        blob = subprocess.check_output([
            "git", "-C", hermes_checkout, "archive", "--format=tar.gz",
            "--prefix=hermes-agent/", sha, "skills", "optional-skills",
        ], timeout=30)
        return manifests(repo, sha, blob)

    sha = requested_sha
    if not sha:
        remote = subprocess.run(
            ["git", "ls-remote", f"https://github.com/{repo}.git", "HEAD"],
            capture_output=True, text=True, timeout=20, check=True,
            env={"PATH": "/usr/bin:/bin:/usr/local/bin", "GIT_TERMINAL_PROMPT": "0",
                 "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
                 "GIT_CONFIG_SYSTEM": "/dev/null"},
        )
        sha = remote.stdout.split()[0]
    if not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("unrecognized Git revision")
    request = urllib.request.Request(
        f"https://codeload.github.com/{repo}/tar.gz/{sha}",
        headers={"User-Agent": "Archipelago-skill-inventory"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        blob = response.read(64 * 1024 * 1024 + 1)
    if len(blob) > 64 * 1024 * 1024:
        raise ValueError("archive over 64 MiB")
    return manifests(repo, sha, blob)


def manifests(repo, sha, blob):
    skills = []
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
        for member in archive:
            if not member.isfile() or not member.name.endswith("/SKILL.md"):
                continue
            if member.size > 256 * 1024:
                continue
            _, _, path = member.name.partition("/")
            if re.search(r"(?:^|/)(?:tests?|fixtures|\.git|node_modules|\.archive)/", path):
                continue
            handle = archive.extractfile(member)
            raw = handle.read()
            text = raw.decode("utf-8-sig", errors="replace")
            parts = re.split(r"^---[ \t]*\r?$", text, maxsplit=2, flags=re.MULTILINE)
            if len(parts) != 3 or parts[0].strip():
                continue
            name = field(parts[1], "name")
            desc = field(parts[1], "description")
            if not name or not desc:
                continue
            skills.append({
                "repo": repo, "commit": sha, "path": path,
                "name": name, "description": desc,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "license_declared": field(parts[1], "license"),
            })
    return skills


def collect(repo):
    try:
        result = inventory(repo)
        print(f"{len(result):4} {repo}", file=sys.stderr)
        return result
    except (OSError, ValueError, IndexError, tarfile.TarError, subprocess.SubprocessError) as error:
        print(f"skip {repo}: {error}", file=sys.stderr)
        return []


if __name__ == "__main__":
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        rows = [row for group in pool.map(collect, sys.argv[1:] or REPOS) for row in group]
    json.dump(rows, sys.stdout, ensure_ascii=False, indent=2)
    print()
