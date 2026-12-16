#!/usr/bin/env python3
"""Interactive or CLI-driven customer onboarding helper for Account Command Center.

Creates a gitignored `my_setup.json` from `config/cc_config.template.json`, optionally
updates `app/src/data/owner.ts`, and builds `dist/m365-declarative-agent.zip` +
`dist/account-command-center-cowork.zip` ready for M365 Copilot deployment.

Examples:
  python setup/configure.py
  python setup/configure.py --non-interactive --owner-name "Jordan Taylor" --owner-email "jordan@contoso.com" \
      --site-url "https://contoso.sharepoint.com/sites/AccountCommandCenter" \
      --crm-url "https://contoso.crm.dynamics.com" --apply-app
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE_CFG = ROOT / "config" / "cc_config.template.json"
DEFAULT_OUT = ROOT / "my_setup.json"


def _ask(prompt: str, default: str, non_interactive: bool) -> str:
    if non_interactive or not sys.stdin.isatty():
        return default
    ans = input(f"{prompt} [{default}]: ").strip()
    return ans if ans else default


def _deep_merge(base: dict, patch: dict) -> dict:
    for k, v in patch.items():
        if k.startswith("_"):
            continue
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _deep_merge(base[k], v)
        else:
            base[k] = v
    return base


def main() -> int:
    ap = argparse.ArgumentParser(description="Configure Account Command Center for your M365 tenant & CRM")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Output config path (default: my_setup.json, gitignored)")
    ap.add_argument("--overlay", type=Path, help="Optional gitignored local overlay JSON (e.g. local_overlays/*.local.json)")
    ap.add_argument("--non-interactive", action="store_true", help="Use CLI flags/defaults without prompting")
    ap.add_argument("--app-title", default="Account Command Center")
    ap.add_argument("--owner-name", default="Your Name")
    ap.add_argument("--owner-email", default="you@example.com")
    ap.add_argument("--manager-name", default="Your Manager")
    ap.add_argument("--manager-email", default="manager@example.com")
    ap.add_argument("--timezone", default="America/New_York")
    ap.add_argument("--site-url", default="https://contoso.sharepoint.com/sites/AccountCommandCenter")
    ap.add_argument("--crm-label", default="Dynamics 365")
    ap.add_argument("--crm-org", default="Dynamics 365 Sales")
    ap.add_argument("--crm-url", default="")
    ap.add_argument("--crm-app-id", default="")
    ap.add_argument("--vendor-name", default="Primary")
    ap.add_argument("--industry", default="Financial services")
    ap.add_argument("--apply-app", action="store_true", help="Also sync settings into app/src/data/owner.ts")
    args = ap.parse_args()

    cfg = json.loads(TEMPLATE_CFG.read_text(encoding="utf-8"))
    if args.overlay and args.overlay.exists():
        _deep_merge(cfg, json.loads(args.overlay.read_text(encoding="utf-8")))
    ni = args.non_interactive

    cfg["branding"]["app_title"] = _ask("App title", args.app_title, ni)
    cfg["branding"]["crm_label"] = _ask("CRM display label (e.g. Dynamics 365, Salesforce, CRM)", args.crm_label, ni)
    cfg["branding"]["vendor_name"] = _ask("Primary portfolio vendor label", args.vendor_name, ni)

    cfg["owner"]["name"] = _ask("Owner full name (as shown in CRM)", args.owner_name, ni)
    cfg["owner"]["email"] = _ask("Owner M365 email", args.owner_email, ni)
    cfg["owner"]["manager_name"] = _ask("Manager name", args.manager_name, ni)
    cfg["owner"]["manager_email"] = _ask("Manager email", args.manager_email, ni)
    cfg["owner"]["timezone"] = _ask("IANA timezone", args.timezone, ni)

    cfg["site"]["url"] = _ask("SharePoint site URL", args.site_url, ni)
    cfg["crm"]["org"] = _ask("CRM Business-Data SQL connection name", args.crm_org, ni)
    cfg["crm"]["url"] = _ask("CRM base URL (optional, for clickable record links)", args.crm_url, ni)
    cfg["crm"]["app_id"] = _ask("CRM model-driven app ID (optional)", args.crm_app_id, ni)
    cfg["news"]["industry"] = _ask("Industry focus for News page", args.industry, ni)
    cfg["news"]["industry_label"] = cfg["news"]["industry"]

    args.out.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote customer configuration -> {args.out}")

    if args.apply_app:
        subprocess.run([sys.executable, str(ROOT / "setup" / "sync_app_config.py"), "--config", str(args.out)], check=True)

    subprocess.run([sys.executable, str(ROOT / "setup" / "build_package.py"), "--config", str(args.out)], check=True)
    print("\nNext steps:")
    print("  1. Upload dist/m365-declarative-agent.zip in Microsoft 365 Copilot (Apps > Manage your apps > Upload an app).")
    print("  2. Attach dist/account-command-center-cowork.zip (or this repo) to M365 Copilot Cowork and paste setup/bootstrap_prompt.md.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
