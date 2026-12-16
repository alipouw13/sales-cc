"""Usage / consumption refresh from configurable Power BI semantic models (closed months only):
monthly totals per account, service-level detail, an optional fallback model, and spike alerts.
Configured via cc_config.json "consumption" and config/telemetry_schema.json (no hard-coded models or DAX).
When no Power BI models are configured, exits cleanly without modifying existing manual or CSV-seeded usage rows.
args: {"dry": true} -> plan only; {"apply_plan": true} -> write a saved plan; {"detail_months": N}"""
import sys, json, csv, io, os, collections, datetime, time, re
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, log, set_result, args
from sp_shim import SP
from cc_config import SITE, SITE_ID, L, MY_BOOK, FY_START, CONSUMPTION, is_blank, load_json_config, fiscal_years

A = args() or {}
DRY = bool(A.get("dry"))
CONS = CONSUMPTION or {}
TSCHEMA = load_json_config(CONS.get("schema_file") or "config/telemetry_schema.json", default={})
QUERIES = {**(TSCHEMA.get("queries") or {}), **(CONS.get("queries") or {})}
COLS = TSCHEMA.get("columns") or {}
SPIKE_PCT = float(TSCHEMA.get("spike_threshold_pct") or 10)
GENERIC = set(TSCHEMA.get("generic_service_names") or ["Compute", "Storage", "Platform", "UNKNOWN"])

PREV_FY, CUR_FY = fiscal_years()
FY_KEY = int(FY_START[:4]) * 100 + int(FY_START[5:7])

SPLITS = {}
for _t, _parts in (CONS.get("enrollment_splits") or {}).items():
    if str(_t).isdigit() and isinstance(_parts, dict):
        SPLITS[int(_t)] = {str(k): {str(x) for x in (v or [])} for k, v in _parts.items()}

def part_of_enrollment(t, en):
    return next((k for k, ens in SPLITS.get(t, {}).items() if en in ens), None)

MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
os.makedirs("working/cons", exist_ok=True)

def write_plan(plan):
    made = collections.Counter()
    for name, items in (("Consumption", plan["c_new"]), ("Spikes", [{k: v for k, v in s.items() if not k.startswith("_")} for s in plan["sp_new"]]), ("ServiceUsage", plan["s_new"])):
        for i in range(0, len(items), 50):
            r = SP.CreateListItems(site_url=SITE, operation_id=f"cons-{name}-{plan['latest_closed']}-{i}", items=[{"list_id": L[name], "fields": f} for f in items[i:i + 50]])
            p = getattr(r, "payload", r)
            made[name] += sum(1 for x in (p.get("results") or []) if x.get("status") == "created" or x.get("category") == "completed")
    for u in plan["c_upd"]:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L["Consumption"], item_id=str(u[0]), fields=u[1]); made["cons_upd"] += 1
    for u in plan["s_upd"]:
        SP.UpdateListItem(site_id=SITE_ID, list_id=L["ServiceUsage"], item_id=str(u[0]), fields=u[1]); made["svc_upd"] += 1
    return dict(made)

if A.get("apply_plan"):
    set_result({"written": write_plan(json.load(open("working/cons/plan.json", encoding="utf-8"))), "sp_stats": SP.stats})
    raise SystemExit(0)

any_configured = any(not is_blank(CONS.get(k)) for k in ("monthly_model", "monthly_model_id", "services_model", "services_model_id", "fallback_model", "fallback_model_id"))
if not any_configured:
    set_result({"skipped": "no Power BI usage models configured in cc_config.json (optional)", "cons_new": 0, "svc_new": 0, "spikes": []})
    raise SystemExit(0)

pbi = tools.pbi_fabricaihub
MODEL_NOTES = {}
def resolve_model(key):
    if CONS.get(f"{key}_model_id") and not is_blank(CONS.get(f"{key}_model_id")):
        return CONS[f"{key}_model_id"]
    name, ws = (CONS.get(f"{key}_model") or "").strip(), (CONS.get(f"{key}_workspace") or "").strip()
    if not name or is_blank(name):
        MODEL_NOTES[key] = "not named in settings"; return None
    try:
        arts = (pbi.DiscoverArtifacts(searchQuery=name, artifactTypes=["SemanticModel"], maxResults=25).payload or {}).get("artifacts") or []
    except Exception as e:
        MODEL_NOTES[key] = f"search failed: {str(e)[:120]}"; return None
    hits = [a for a in arts if (a.get("Name") or "").strip().lower() == name.lower()]
    best = [a for a in hits if ws and (a.get("WorkspaceName") or "").strip().lower() == ws.lower()] or hits
    if not best:
        MODEL_NOTES[key] = f"'{name}' not found (no access?)"; return None
    return best[0].get("ArtifactId")

MONTHLY_MOD, SVC_MOD, FALLBACK_MOD = resolve_model("monthly"), resolve_model("services"), resolve_model("fallback")

def money(s):
    if isinstance(s, (int, float)): return float(s)
    s = (s or "").replace("$", "").replace(",", "").strip(); neg = s.startswith("(") or s.startswith("-"); s = s.strip("()-")
    try: return -float(s) if neg else float(s)
    except Exception: return None

def run_dax(mod_id, q):
    for attempt in range(6):
        time.sleep(1.0)
        try:
            r = pbi.ExecuteQuery(artifactId=mod_id, daxQueries=[q], maxRows=1000)
            break
        except Exception as e:
            if attempt == 5: raise
            m = re.search(r"wait at least (\d+) seconds", str(e))
            time.sleep((int(m.group(1)) + 3) if m else 15)
    content = list(r.content or [])
    for c in list(content):
        t = c.get("text", "") if isinstance(c, dict) else ""
        if t.startswith("{") and '"spilled"' in t[:60]:
            fp = json.loads(t).get("file_path")
            if fp and os.path.exists(fp): content = json.load(open(fp, encoding="utf-8")).get("content") or []
    for c in content:
        if isinstance(c, dict) and isinstance(c.get("resource"), dict) and c["resource"].get("text"):
            return list(csv.DictReader(io.StringIO(c["resource"]["text"])))
    for c in content:
        t = c.get("text", "") if isinstance(c, dict) else ""
        if t.startswith("{"):
            d = json.loads(t); er = d.get("executionResult")
            if isinstance(er, dict):
                tb = er["tables"][0]; cols = [x["name"] for x in tb["columns"]]
                return [dict(zip(cols, row)) for row in tb["rows"]]
            if isinstance(er, str): log(f"preview only: {er[:200]}")
    return []

def parse_period(s):
    s = str(s).strip()
    if re.match(r"^FY\d{2}-[A-Za-z]{3}$", s):
        fy, m = s.split("-"); fyn = 2000 + int(fy[2:]); mm = MON.index(m) + 1; y = fyn - 1 if mm >= 7 else fyn
        return f"{m} {y}", y * 100 + mm
    d = datetime.datetime.strptime(s.split(" ")[0], "%m/%d/%Y") if "/" in s else datetime.datetime.fromisoformat(s[:10])
    return f"{MON[d.month-1]} {d.year}", d.year * 100 + d.month

def fy_label(key):
    y, m = divmod(key, 100); fy = y + 1 if m >= 7 else y
    return f"FY{str(fy)[2:]}-{MON[m-1]}"

def g(r, *names):
    for n in names:
        if not n: continue
        for k in (n, n.split(" ", 1)[-1] if " " in n else n):
            if r.get(k) not in (None, ""): return r.get(k)
        for rk, rv in r.items():
            if rk.lower().endswith(n.lower()) and rv not in (None, ""): return rv
    return None

ni = lambda v: int(float(v)) if v not in (None, "") else None
rows = lambda n: [dict(x["fields"], _id=int(x["id"])) for x in SP.ListListItems(site_id=SITE_ID, list_id=L[n]).payload["value"]]
accs = rows("Accounts")
mine = [a for a in accs if a.get("Book") == MY_BOOK and not a.get("MergedInto") and (a.get("HandoffStatus") or "") != "Handed off"]
by_ext = collections.defaultdict(list)
for a in mine:
    t = ni(a.get("ExternalAccountId"))
    if t: by_ext[t].append(a)
no_ext_id = [a["Title"] for a in mine if not ni(a.get("ExternalAccountId"))]

def part(a):
    ck, t = str(a.get("ConsumptionKey") or ""), ni(a.get("ExternalAccountId"))
    return ck.split("-", 1)[1] if t in SPLITS and "-" in ck else None

primary = {}
for a in sorted(mine, key=lambda x: x["_id"]):
    ck = a.get("ConsumptionKey") or str(ni(a.get("ExternalAccountId")) or "")
    if ck and ck not in primary: primary[ck] = a["_id"]

ext_ids = sorted(t for t in by_ext if t not in SPLITS)
monthly_rows, monthly_err = [], ""
if MONTHLY_MOD and ext_ids and QUERIES.get("monthly_dax"):
    q_m = (QUERIES["monthly_dax"]
           .replace("{PREV_FY}", PREV_FY)
           .replace("{CUR_FY}", CUR_FY)
           .replace("{ACCOUNT_IDS}", ", ".join(map(str, ext_ids))))
    try:
        monthly_rows = run_dax(MONTHLY_MOD, q_m)
    except Exception as e:
        monthly_err = str(e)[:200]

totals = {}
for r in monthly_rows:
    t = ni(g(r, COLS.get("monthly_account_id"), "AccountId", "ExternalAccountId"))
    fmv = g(r, COLS.get("monthly_period"), "Fiscal Month", "Month")
    v = money(g(r, COLS.get("monthly_value"), "Usage"))
    if t is None or v is None or not fmv: continue
    lab, key = parse_period(fmv)
    totals.setdefault((t, None), {})[key] = (lab, v)
monthly_covered = set(totals)
latest_closed = max((k for d in totals.values() for k in d), default=None)

svc = collections.defaultdict(float)
svc_tot = collections.defaultdict(float); unattributed = collections.defaultdict(float); svc_err = {}; truncated = []
DETAIL_MONTHS = int(A["detail_months"]) if "detail_months" in A else (2 if rows("ServiceUsage") else 0)
en_col_expr = COLS.get("services_enrollment_dax_col") or ""

for t in (sorted(by_ext) if (SVC_MOD and QUERIES.get("services_totals_dax")) else []):
    en_col = en_col_expr if t in SPLITS else ""
    q_st = (QUERIES["services_totals_dax"]
            .replace("{ENROLLMENT_COL}", en_col)
            .replace("{ACCOUNT_ID}", str(t))
            .replace("{CUR_FY}", CUR_FY))
    try:
        rs = run_dax(SVC_MOD, q_st)
    except Exception as e:
        svc_err[t] = str(e)[:200]; continue
    months = set()
    cm_flag = COLS.get("services_current_month_flag") or "MonthRel"
    cm_val = COLS.get("services_current_month_value") or "CM"
    for r in rs:
        if (g(r, cm_flag) or "") == cm_val: continue
        v = money(g(r, COLS.get("services_value"), "Usage"))
        if not v: continue
        lab, key = parse_period(g(r, COLS.get("services_period"), "FiscalMonth"))
        if latest_closed and key > latest_closed: continue
        p = None
        if t in SPLITS:
            p = part_of_enrollment(t, str(g(r, COLS.get("services_enrollment"), "EnrollmentNumber") or ""))
            if p is None: unattributed[key] += v; continue
        svc_tot[(t, p, key, lab)] += v; months.add(key)
    if not QUERIES.get("services_detail_dax"):
        continue
    for key in (sorted(months)[-DETAIL_MONTHS:] if DETAIL_MONTHS else sorted(months)):
        q_sd = (QUERIES["services_detail_dax"]
                .replace("{ENROLLMENT_COL}", en_col)
                .replace("{ACCOUNT_ID}", str(t))
                .replace("{FY_MONTH_LABEL}", fy_label(key)))
        try:
            rs = run_dax(SVC_MOD, q_sd)
        except Exception as e:
            svc_err[f"{t}-{key}"] = str(e)[:200]; continue
        if len(rs) >= 1000: truncated.append((t, key))
        lab = f"{MON[key % 100 - 1]} {key // 100}"
        for r in rs:
            v = money(g(r, COLS.get("services_value"), "Usage"))
            if not v: continue
            p = None
            if t in SPLITS:
                p = part_of_enrollment(t, str(g(r, COLS.get("services_enrollment"), "EnrollmentNumber") or ""))
                if p is None: continue
            sname = g(r, COLS.get("services_name"), "ServiceName") or "UNKNOWN"
            pil = g(r, COLS.get("services_pillar"), "Pillar") or "General"
            grp = g(r, COLS.get("services_group"), "ServiceGroup") or "General"
            label = f"{sname} ({pil})" if sname in GENERIC else sname
            svc[(t, p, key, lab, label, grp, pil)] += v

for (t, p, key, lab), v in svc_tot.items():
    if t in SPLITS or (t, None) not in monthly_covered:
        totals.setdefault((t, p), {})[key] = (lab, v)

svc_failed = {int(str(k).split("-")[0]) for k in svc_err}
missing = [t for t in by_ext if t not in SPLITS and (t, None) not in totals and t not in svc_failed] if (FALLBACK_MOD and QUERIES.get("fallback_dax")) else []
fb_err = {}
fms = []
k = FY_KEY - 100
while latest_closed and k <= latest_closed:
    fms.append(fy_label(k)); k = k + 1 if k % 100 < 12 else (k // 100 + 1) * 100 + 1
for t in missing:
    q_fb = (QUERIES["fallback_dax"]
            .replace("{ACCOUNT_ID}", str(t))
            .replace("{FY_MONTH_LIST}", ", ".join('"' + x + '"' for x in fms)))
    try:
        rs = run_dax(FALLBACK_MOD, q_fb)
        for r in rs:
            fm = g(r, COLS.get("fallback_period"), "Fiscal Month")
            v = money(g(r, COLS.get("fallback_value"), "Usage"))
            if not v or not fm: continue
            lab, key = parse_period(fm)
            totals.setdefault((t, None), {})[key] = (lab, v)
    except Exception as e:
        fb_err[t] = str(e)[:200]

def targets(t, p):
    return [a["_id"] for a in by_ext.get(t, []) if not (t in SPLITS and part(a) != p)]

cons = rows("Consumption")
have = {(ni(c.get("AccountRef")), ni(c.get("WeekOrder"))): c for c in cons if ni(c.get("AccountRef")) and ni(c.get("WeekOrder"))}
c_new, c_upd, series = [], [], {}
for (t, p), months in totals.items():
    if t in svc_failed and (t, None) not in monthly_covered: continue
    for ref in targets(t, p):
        for key, (lab, v) in months.items():
            if t in SPLITS and key < FY_KEY: continue
            kv = round(v / 1000, 1)
            if not kv: continue
            series.setdefault(ref, {})[key] = v
            cur = have.get((ref, key))
            if cur is None:
                c_new.append({"Title": lab, "UsageK": kv, "WeekOrder": key, "AccountRef": ref})
            elif round(float(cur.get("UsageK") or 0), 1) != kv:
                c_upd.append((cur["_id"], {"UsageK": kv}, cur.get("UsageK")))

su_rows = rows("ServiceUsage")
s_have = {(ni(s.get("AccountRef")), ni(s.get("MonthKey")), s.get("Title"), s.get("ServiceGroup")): s for s in su_rows}
agg = collections.defaultdict(float); small = collections.defaultdict(float); meta = {}
for (t, p, key, lab, label, grp, pil), v in svc.items():
    if t in svc_failed: continue
    ck = f"{t}-{p}" if p else str(t)
    ref = primary.get(ck)
    if not ref: continue
    if v >= 1000:
        agg[(ref, key, label, grp)] += v; meta[(ref, key, label, grp)] = (lab, pil, t)
    else:
        small[(ref, key, grp)] += v; meta[(ref, key, "Other services under $1K", grp)] = (lab, "Mixed", t)
for (ref, key, grp), v in small.items():
    agg[(ref, key, "Other services under $1K", grp)] += v

s_new, s_upd = [], []
for k4, v in agg.items():
    ref, key, label, grp = k4; lab, pil, t = meta[k4]; kv = round(v / 1000, 1)
    if not kv: continue
    cur = s_have.get((ref, key, label[:255], grp[:255]))
    if cur is None:
        s_new.append({"Title": label[:255], "ServiceGroup": grp[:255], "Pillar": pil[:255], "Month": lab, "MonthKey": key, "UsageK": kv, "ExternalAccountId": t, "AccountRef": ref})
    elif round(float(cur.get("UsageK") or 0), 1) != kv:
        s_upd.append((cur["_id"], {"UsageK": kv}))

spk = rows("Spikes")
spk_have = {(ni(s.get("AccountRef")), s.get("Week")) for s in spk}
def svc_by(ref, key):
    d = collections.defaultdict(float)
    for (r, k, label, grp), v in agg.items():
        if r == ref and k == key: d[label] += v
    return d

sp_new = []
mon_lab = lambda key: f"{MON[key % 100 - 1]} {key // 100}"
for ref, months in series.items():
    if latest_closed not in months: continue
    prev_key = max([k for k in months if k < latest_closed], default=None)
    if not prev_key or months[prev_key] <= 0: continue
    pct = (months[latest_closed] - months[prev_key]) / months[prev_key] * 100
    if pct < SPIKE_PCT: continue
    lab = mon_lab(latest_closed)
    if (ref, lab) in spk_have: continue
    a = next((x for x in mine if x["_id"] == ref), {})
    ck = a.get("ConsumptionKey") or str(ni(a.get("ExternalAccountId")))
    pref = primary.get(ck, ref)
    cur_s, prev_s = svc_by(pref, latest_closed), svc_by(pref, prev_key)
    driver = max(cur_s, key=lambda s: cur_s[s] - prev_s.get(s, 0)) if cur_s else "All services"
    sp_new.append({"Title": f"{driver} (largest increase)"[:255], "Week": lab, "ChangePct": round(pct), "Status": "New", "AccountRef": ref, "_acct": a.get("Title")})

no_data = sorted(a["Title"] for a in mine if a["_id"] not in series)
plan = {"latest_closed": latest_closed, "c_new": c_new, "c_upd": c_upd, "s_new": s_new, "s_upd": s_upd, "sp_new": sp_new}
json.dump(plan, open("working/cons/plan.json", "w", encoding="utf-8"))
summary = {
    "latest_closed": latest_closed, "accounts": len(mine), "cons_new": len(c_new),
    "cons_new_months": sorted({x["Title"] for x in c_new}), "cons_upd": len(c_upd),
    "svc_new": len(s_new), "svc_upd": len(s_upd),
    "spikes": [(s["_acct"], s["Week"], s["ChangePct"], s["Title"]) for s in sp_new],
    "no_data": no_data, "no_external_id": no_ext_id, "svc_truncated": truncated,
    "unattributed_shared_id": {k: round(v) for k, v in unattributed.items()},
    "monthly_err": monthly_err, "services_err": svc_err, "fallback_err": fb_err,
    "models_unavailable": MODEL_NOTES,
}
if not DRY:
    summary["written"] = write_plan(plan)
summary["sp_stats"] = SP.stats
set_result(summary)
