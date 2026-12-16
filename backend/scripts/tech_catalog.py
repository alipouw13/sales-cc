"""Catalog behind each account's architecture view (tech_stack.py) and News relevance scores (news_score.py).
Loaded from config/product_catalog.json so customers can define their own primary product portfolio,
third-party integrations, legacy systems, and competing platforms without editing Python code."""
import json, os, re

def _load_catalog():
    here = os.path.dirname(os.path.abspath(__file__))
    rel = "config/product_catalog.json"
    for p in (os.path.join(here, "cc_config.json"), ".aether/scripts/cc_config.json"):
        if os.path.exists(p):
            try:
                rel = ((json.load(open(p, encoding="utf-8")).get("catalog") or {}).get("schema_file")) or rel
                break
            except Exception:
                pass
    for base in ("", here, os.path.dirname(os.path.dirname(here)), "working/account-command-center", "working/se-command-center"):
        cand = os.path.join(base, rel) if base else rel
        if os.path.isfile(cand):
            return json.load(open(cand, encoding="utf-8"))
    return {"primary_vendor_name": "Primary", "primary_kind_label": "Primary", "layers": [], "primary_solutions": [], "workload_mappings": [], "ecosystem_and_competitors": []}

_CAT = _load_catalog()
PRIMARY_VENDOR = _CAT.get("primary_vendor_name") or "Primary"
PRIMARY_KIND = _CAT.get("primary_kind_label") or "Primary"
LAYERS = _CAT.get("layers") or [
    "Sources & apps", "Integration & ingestion", "Storage & databases", "Processing & engineering",
    "BI & analytics", "AI & agents", "Security & governance", "Infrastructure & ops",
]

# key: (name, layer, icon, docs_url, usage_service_regex, text_regex)
PRIMARY = {
    x["key"]: (x["name"], x["layer"], x.get("icon") or "", x.get("docs_url") or "", x.get("usage_service_regex") or None, x.get("text_regex") or None)
    for x in (_CAT.get("primary_solutions") or [])
}
WORKLOAD = [(pair[0], pair[1]) for pair in (_CAT.get("workload_mappings") or []) if len(pair) == 2]
# key: (name, vendor, kind, layer, text_regex, platform_alternative, docs_url, compare_url)
OTHER = {
    x["key"]: (x["name"], x["vendor"], x["kind"], x["layer"], x["text_regex"], x.get("platform_alternative") or "", x.get("docs_url") or "", x.get("compare_url") or "")
    for x in (_CAT.get("ecosystem_and_competitors") or [])
}

STATUS_RX = [
    ("Retiring", r"migrat\w* (off|away|from)|moving off|move off|replac\w*|sunset\w*|decommission\w*|retir\w*|consolidat\w* (off|away)"),
    ("Evaluating", r"evaluat\w*|\bpoc\b|proof of concept|pilot\w*|consider\w*|explor\w*|assess\w*|compar\w*|bake-?off|rfp"),
    ("Planned", r"plan\w* to|roadmap|will (move|migrate|adopt|use)|next (year|quarter)|target (state|architecture)"),
]

def compile_all():
    pri_svc = [(k, re.compile(v[4], re.I)) for k, v in PRIMARY.items() if v[4]]
    pri_txt = [(k, re.compile(v[5], re.I)) for k, v in PRIMARY.items() if v[5]]
    oth = [(k, re.compile(v[4], re.I)) for k, v in OTHER.items()]
    return pri_svc, pri_txt, oth

def status_near(text, start, end):
    """Status words in the same sentence as a mention (In use when none)."""
    a = max(text.rfind(".", 0, start), text.rfind("\n", 0, start)) + 1
    b_dot, b_nl = text.find(".", end), text.find("\n", end)
    b = min([x for x in (b_dot, b_nl) if x >= 0] or [len(text)])
    s = text[a:b]
    for name, rx in STATUS_RX:
        if re.search(rx, s, re.I): return name, s.strip()
    return "In use", s.strip()
