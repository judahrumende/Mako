"""Run local skill package checks with Python 3. No network or fleet credentials needed."""

import json
import re
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
roles = sorted(root.glob("mako-*/SKILL.md"))
if len(roles) != 20:
    raise ValueError("Expected one router and nineteen roles")


def run(script, flags, expect=None):
    result = subprocess.run(
        [sys.executable, str(script), *flags],
        check=False,
        capture_output=True,
        text=True,
        timeout=10,
    )
    if expect is None:
        if result.returncode != 2:
            raise ValueError((script, flags, "expected argument rejection"))
        return
    if result.returncode:
        raise ValueError((script, result.stderr))
    data = json.loads(result.stdout)
    for key, value in expect.items():
        if (
            key not in data
            or data[key] != value
            or isinstance(data[key], bool) != isinstance(value, bool)
        ):
            raise ValueError((script, key, value, data))


for file in root.rglob("*.md"):
    for href in re.findall(r"\]\(([^)]+)\)", file.read_text()):
        if href.startswith(("https://", "http://")):
            continue
        target = (file.parent / href.split("#")[0]).resolve()
        if not target.is_file() or root not in target.parents:
            raise ValueError((file, href))

count = 0
for skill in roles:
    folder = skill.parent
    if not skill.read_text().startswith("---\nname: " + folder.name + "\n"):
        raise ValueError(skill)
    if folder.name == "mako-business":
        continue
    if (
        "../" + folder.name + "/SKILL.md"
        not in (root / "mako-business/SKILL.md").read_text()
    ):
        raise ValueError("Unrouted role " + folder.name)
    if not (folder / "sources.md").is_file():
        raise ValueError(folder)
    if folder.name == "mako-customer-finder":
        tool = folder / "scripts/capacity.py"
        run(tool, ["1"], {"pages_per_business_required": 200})
        run(tool, ["10", "--yield-rate", "0.25"], {"pages_required": 8000})
        run(tool, ["0"])
        count += 3
        continue
    cases = json.loads((folder / "scripts/cases.json").read_text())
    for case in cases:
        flags = []
        for name, value in case["inputs"].items():
            flags.extend(["--" + name.replace("_", "-"), str(value)])
        run(
            folder / "scripts/check.py",
            flags,
            None if case.get("reject") else case["expect"],
        )
        count += 1
print(
    f"{len(roles)} skill folders, {count} offline cases passed. Local file links resolved."
)
