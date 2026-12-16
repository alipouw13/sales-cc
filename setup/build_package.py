#!/usr/bin/env python3
"""Build ready-to-deploy M365 Copilot packages into dist/:

1. dist/m365-declarative-agent.zip
   Upload directly in Microsoft 365 Copilot (Apps > Manage your apps > Upload an app)
   or M365 Admin Center > Integrated apps.
2. dist/account-command-center-cowork.zip
   Clean repository archive ready to attach to Microsoft 365 Copilot Cowork + App Builder,
   excluding git history, local_overlays/, *.local.*, node_modules/, and dist/.

Usage:
  python setup/build_package.py --site-url "https://contoso.sharepoint.com/sites/AccountCommandCenter"
  python setup/build_package.py --config my_setup.json
"""
from __future__ import annotations

import argparse
import json
import uuid
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AGENT_DIR = ROOT / "m365-agent" / "appPackage"
DIST_DIR = ROOT / "dist"

EXCLUDE_DIRS = {
    ".git",
    "dist",
    "local_overlays",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".venv",
    "venv",
    "build",
}
EXCLUDE_SUFFIXES = (".local.json", ".local.md", ".pyc", ".pyo")
EXCLUDE_FILES = {"my_setup.json", ".env.dev", ".env.local", ".DS_Store", "Thumbs.db"}


def _sub_tokens(text: str, mapping: dict[str, str]) -> str:
    for k, v in mapping.items():
        text = text.replace(f"${{{{{k}}}}}", v)
    return text


def build_declarative_agent_zip(
    out_zip: Path,
    *,
    site_url: str,
    app_name: str,
    app_id: str,
    developer_name: str,
    website_url: str,
) -> dict:
    mapping = {
        "TEAMS_APP_ID": app_id,
        "APP_DISPLAY_NAME": app_name[:30],
        "APP_NAME_SUFFIX": "",
        "SHAREPOINT_SITE_URL": site_url,
        "DEVELOPER_NAME": developer_name[:32],
        "DEVELOPER_WEBSITE_URL": website_url,
        "DEVELOPER_PRIVACY_URL": f"{website_url.rstrip('/')}/privacy",
        "DEVELOPER_TERMS_URL": f"{website_url.rstrip('/')}/terms",
    }

    manifest_raw = (AGENT_DIR / "manifest.json").read_text(encoding="utf-8")
    da_raw = (AGENT_DIR / "declarativeAgent.json").read_text(encoding="utf-8")
    instr_raw = (AGENT_DIR / "instruction.txt").read_text(encoding="utf-8")

    manifest_txt = _sub_tokens(manifest_raw, mapping)
    da_txt = _sub_tokens(da_raw, mapping)

    # Validate rendered JSON schemas & lack of unresolved template tokens
    manifest_obj = json.loads(manifest_txt)
    da_obj = json.loads(da_txt)
    if "${{" in manifest_txt or "${{" in da_txt:
        raise ValueError("Unresolved ${{...}} placeholder remained in rendered M365 manifest.")
    if len(manifest_obj["name"]["short"]) > 30:
        raise ValueError("Teams/M365 manifest short name must be <= 30 characters.")

    out_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest_obj, indent=2) + "\n")
        zf.writestr("declarativeAgent.json", json.dumps(da_obj, indent=2) + "\n")
        zf.writestr("instruction.txt", instr_raw)
        zf.write(AGENT_DIR / "color.png", "color.png")
        zf.write(AGENT_DIR / "outline.png", "outline.png")

    return {"zip": str(out_zip), "app_id": app_id, "site_url": site_url, "short_name": manifest_obj["name"]["short"]}


def build_cowork_bundle_zip(out_zip: Path) -> dict:
    out_zip.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(ROOT.rglob("*")):
            if path.is_dir():
                continue
            rel = path.relative_to(ROOT)
            if any(part in EXCLUDE_DIRS for part in rel.parts):
                continue
            if rel.name in EXCLUDE_FILES or rel.name.endswith(EXCLUDE_SUFFIXES):
                continue
            zf.write(path, str(Path("account-command-center") / rel).replace("\\", "/"))
            count += 1
    return {"zip": str(out_zip), "files": count}


def main() -> int:
    ap = argparse.ArgumentParser(description="Build M365 Copilot Declarative Agent and Cowork deployment zips")
    ap.add_argument("--config", type=Path, help="Optional path to cc_config.json / my_setup.json")
    ap.add_argument("--site-url", default="", help="SharePoint site URL for declarative agent grounding")
    ap.add_argument("--app-name", default="", help="Short display name (<=30 chars)")
    ap.add_argument("--app-id", default="", help="Stable GUID for Teams/M365 app manifest")
    ap.add_argument("--developer-name", default="Customer Organization", help="Developer/org name in manifest")
    ap.add_argument("--website-url", default="https://example.com", help="HTTPS website URL in manifest")
    ap.add_argument("--out-dir", type=Path, default=DIST_DIR, help="Output directory (default: dist/)")
    args = ap.parse_args()

    cfg = {}
    if args.config and args.config.exists():
        cfg = json.loads(args.config.read_text(encoding="utf-8"))

    branding = cfg.get("branding") or {}
    site_cfg = cfg.get("site") or {}

    site_url = (
        args.site_url
        or site_cfg.get("url")
        or "https://contoso.sharepoint.com/sites/AccountCommandCenter"
    )
    if site_url.startswith("<"):
        site_url = "https://contoso.sharepoint.com/sites/AccountCommandCenter"

    app_name = args.app_name or branding.get("app_title") or "Account Command Center"
    if app_name.startswith("<"):
        app_name = "Account Command Center"

    # Deterministic UUID5 per site URL when --app-id is omitted so re-builds update cleanly in M365 Copilot
    app_id = args.app_id or str(uuid.uuid5(uuid.NAMESPACE_URL, f"m365-declarative-agent:{site_url}"))

    da_info = build_declarative_agent_zip(
        args.out_dir / "m365-declarative-agent.zip",
        site_url=site_url,
        app_name=app_name,
        app_id=app_id,
        developer_name=args.developer_name,
        website_url=args.website_url,
    )
    cw_info = build_cowork_bundle_zip(args.out_dir / "account-command-center-cowork.zip")

    print(json.dumps({"declarative_agent": da_info, "cowork_bundle": cw_info}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
