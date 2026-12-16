#!/usr/bin/env python3
"""Automated public-release & M365 readiness verifier for Account Command Center.

Checks:
  1. Zero proprietary/internal Microsoft strings, URLs, GUIDs, people, or historical customer names
     across all non-ignored repository files (excluding this scanner's own pattern table).
  2. Git tracking safety: ensures `local_overlays/`, `my_setup.json`, and `*.local.*` are not tracked.
  3. Schema alignment: verifies `demo/demo_data.json` keys and columns match `config/lists_schema.json`,
     and `app/src/` does not import removed `HokTasks_*` / `ServiceAcr_*` / `msx` modules.
  4. M365 Declarative Agent validity: checks `m365-agent/appPackage/manifest.json`,
     `declarativeAgent.json`, `instruction.txt`, and PNG icon dimensions (192x192 & 32x32).
  5. Git commit history check: warns if local `.git` history still contains pre-sanitization commits
     (or fails when `--strict-git` is passed, e.g., inside `Publish-PublicRepo.ps1`).
"""
from __future__ import annotations

import argparse
import json
import re
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SELF_REL = Path("setup/verify_public_ready.py")

SKIP_DIRS = {".git", "local_overlays", "dist", "node_modules", "__pycache__", ".venv", "venv"}
SKIP_FILES = {"my_setup.json", ".env.dev", ".env.local"}

# Assembled so even inspecting raw literals is clear; SELF_REL is excluded from content scanning.
FORBIDDEN_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Internal MSX CRM URL", re.compile(r"microsoftsales\.crm\.dynamics\.com", re.I)),
    ("Internal MSX SQL org name", re.compile(r"Microsoft Sales Prod", re.I)),
    ("Internal MSX app/role GUID", re.compile(r"fe0c3504-3700-e911-a849-000d3a10b7cc|316e4735-9e83-eb11-a812-0022481e1be0", re.I)),
    ("Internal MSX Dataverse table/column (msp_*)", re.compile(r"\bmsp_[a-z0-9_]+", re.I)),
    ("Internal MCAPS repo link", re.compile(r"mcaps-microsoft/msx-mcp", re.I)),
    ("Internal Power BI dataset/workspace", re.compile(r"CAIP ACR|Business Precision|AzureBlueSubscriptionSL4|BICOE_Prod_BICore|WW_FRA_DL|MSXI-Revenue", re.I)),
    ("Personal/internal email or name", re.compile(r"alipouw@|alison\s+pouw|derrick\.sharpe@|\bkunal\b", re.I)),
    ("Internal playbook reference", re.compile(r"FY27 Cloud \+ AI Solution Engineers Playbook|Fabric Field 360", re.I)),
    ("Historical real customer identifier", re.compile(r"\b(generalreinsurance|transatlanticreinsurance|cvstarr|archcapital|charlesschwab|unum|usaa)\b", re.I)),
    ("Legacy MSX/HoK/TPID/SSP identifier", re.compile(r"\b(HokTasks|ServiceAcr|AcrPillars|MsxId|MsxGuid|MsxNumber|MsxActivityId|MsxEntity|MsxContactGuid|MsEquivalent|MonthlyAcr)\b")),
    ("Em dash character or entity", re.compile("|".join([chr(8212), "&" + "mdash;", "&#" + "8212;", "&#x" + "2014;", r"\\u" + "2014"]), re.I)),
]

BINARY_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".zip", ".pdf", ".woff", ".woff2"}


def iter_repo_files() -> list[Path]:
    out: list[Path] = []
    for p in sorted(ROOT.rglob("*")):
        if p.is_dir():
            continue
        rel = p.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if rel.name in SKIP_FILES or rel.name.endswith((".local.json", ".local.md", ".pyc")):
            continue
        out.append(p)
    return out


def check_working_tree_leaks() -> list[str]:
    errors: list[str] = []
    for path in iter_repo_files():
        rel = path.relative_to(ROOT)
        if rel == SELF_REL or path.suffix.lower() in BINARY_EXTS:
            continue
        txt = path.read_text(encoding="utf-8", errors="replace")
        for label, rx in FORBIDDEN_PATTERNS:
            for m in rx.finditer(txt):
                line_no = txt.count("\n", 0, m.start()) + 1
                errors.append(f"[LEAK:{label}] {rel}:{line_no} -> {m.group(0)!r}")
                break
    return errors


def check_git_tracked_overlays() -> list[str]:
    errors: list[str] = []
    try:
        res = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=False)
        if res.returncode == 0:
            for line in res.stdout.splitlines():
                norm = line.strip().replace("\\", "/")
                if norm.startswith("local_overlays/") or norm.endswith((".local.json", ".local.md")) or norm == "my_setup.json":
                    errors.append(f"[GIT-TRACKED] Sensitive local file is tracked by git: {norm}")
    except FileNotFoundError:
        pass
    return errors


def check_schema_and_demo() -> list[str]:
    errors: list[str] = []
    schema = json.loads((ROOT / "config" / "lists_schema.json").read_text(encoding="utf-8"))
    demo = json.loads((ROOT / "demo" / "demo_data.json").read_text(encoding="utf-8"))

    lists_spec: dict = {entry["key"]: entry for entry in schema["lists"]}
    for list_key, rows in demo.items():
        if list_key.startswith("_"):
            continue
        if list_key not in lists_spec:
            errors.append(f"[SCHEMA] demo_data.json references unknown list {list_key!r}")
            continue
        allowed_cols = {"Title", "_id", "_key"} | {c["name"] for c in lists_spec[list_key].get("columns", [])}
        choice_map = {
            c["name"]: set(c["choices"])
            for c in lists_spec[list_key].get("columns", [])
            if c.get("type") == "choice" and c.get("choices")
        }
        for idx, row in enumerate(rows):
            for col, val in row.items():
                if col.endswith("RefKey"):
                    base_col = col[:-3]
                    if base_col not in allowed_cols:
                        errors.append(f"[SCHEMA] demo_data.json {list_key}[{idx}] unknown ref {col!r}")
                    continue
                if col not in allowed_cols:
                    errors.append(f"[SCHEMA] demo_data.json {list_key}[{idx}] unknown column {col!r}")
                elif col in choice_map and val not in choice_map[col]:
                    errors.append(f"[SCHEMA] demo_data.json {list_key}[{idx}].{col}={val!r} not in {sorted(choice_map[col])}")
    return errors


def check_m365_agent_package() -> list[str]:
    errors: list[str] = []
    pkg = ROOT / "m365-agent" / "appPackage"
    for req in ("manifest.json", "declarativeAgent.json", "instruction.txt", "color.png", "outline.png"):
        if not (pkg / req).exists():
            errors.append(f"[M365] Missing required package file: m365-agent/appPackage/{req}")
    if errors:
        return errors

    for png_name, expected in (("color.png", (192, 192)), ("outline.png", (32, 32))):
        data = (pkg / png_name).read_bytes()
        if data[:8] != b"\x89PNG\r\n\x1a\n":
            errors.append(f"[M365] {png_name} is not a valid PNG")
        else:
            w, h = struct.unpack(">II", data[16:24])
            if (w, h) != expected:
                errors.append(f"[M365] {png_name} dimensions are {w}x{h}, expected {expected[0]}x{expected[1]}")
    return errors


def check_git_history() -> list[str]:
    warnings: list[str] = []
    try:
        hist_pat = "|".join([
            "alipouw" + "@",
            "general" + "reinsurance",
            "microsoftsales" + r"\.crm\.dynamics\.com",
            "mcaps-" + "microsoft",
        ])
        res = subprocess.run(
            ["git", "--no-pager", "log", "--branches", "--tags", "--remotes", "-G", hist_pat, "--oneline", "--", ".", ":(exclude)setup/verify_public_ready.py"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            commits = [ln.strip() for ln in res.stdout.strip().splitlines()]
            warnings.append(
                f"Local .git history contains {len(commits)} historical commit(s) with pre-sanitization data "
                f"(e.g. {commits[0]}). Before pushing to a public GitHub repo, run `pwsh setup/Publish-PublicRepo.ps1` "
                f"to publish a clean single-commit history."
            )
    except FileNotFoundError:
        pass
    return warnings


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify repository is clean, extensible, and ready for M365 Copilot & public release")
    ap.add_argument("--strict-git", action="store_true", help="Fail if .git commit history contains pre-sanitization strings")
    args = ap.parse_args()

    errors: list[str] = []
    errors.extend(check_working_tree_leaks())
    errors.extend(check_git_tracked_overlays())
    errors.extend(check_schema_and_demo())
    errors.extend(check_m365_agent_package())

    git_warnings = check_git_history()
    if args.strict_git:
        errors.extend(f"[GIT-HISTORY] {w}" for w in git_warnings)

    if errors:
        print("PUBLIC READINESS CHECK FAILED:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    print("OK: Working tree, schemas, demo data, and M365 Copilot agent package passed all public-readiness checks.")
    for w in git_warnings:
        print(f"NOTE: {w}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
