"""Build each "My book" account's technology estate for the app's Architecture view (TechStack-6e94e684).
Primary platform components: service usage (latest closed month, services of $1K or more) and open or completed milestones.
Competitor, third-party and legacy components: mentions in the owner's call notes, notebook pages, milestones, opportunities
and account news, with the sentence they came from as evidence. Read-only on everything except TechStack.
Never touches rows the owner added or edited by hand (Origin "Manual"), never deletes, never un-hides a row they hid.
args: {"dry": true} reports what would change; {"account": <id>} limits the run to one account."""
import sys, re, json, datetime, collections, hashlib
sys.path.insert(0, ".aether/scripts")
from aether_tools import set_result, args
from sp_shim import SP
from cc_config import SITE, SITE_ID, L, MY_BOOK, EXCLUDED_IDS
import tech_catalog as C

A = args() or {}
DRY = bool(A.get("dry"))
ONLY = A.get("account")
TODAY = datetime.date.today().isoformat()
PRI_SVC, PRI_TXT, OTH = C.compile_all()
PRI_KIND = C.PRIMARY_KIND
PRI_VENDOR = C.PRIMARY_VENDOR
out = {"accounts": 0, "added": 0, "updated": 0, "unchanged": 0, "by_account": {}, "errors": []}

def rows(key):
    return [dict(x["fields"], id=int(x["id"])) for x in SP.ListListItems(site_id=SITE_ID, list_id=L[key]).payload["value"]]

accounts = {
    a["id"]: a for a in rows("Accounts")
    if (a.get("Book") or MY_BOOK) == MY_BOOK and not a.get("MergedInto") and a.get("HandoffStatus") != "Handed off"
    and str(int(a.get("ExternalAccountId") or 0)) not in EXCLUDED_IDS
}
if ONLY:
    accounts = {k: v for k, v in accounts.items() if k == int(ONLY)}
opps = rows("Opportunities"); opp_acc = {o["id"]: int(o.get("AccountRef") or 0) for o in opps}
miles = rows("Milestones"); notes = rows("Notes"); pages = rows("NotebookPages"); news = rows("NewsItems"); svc = rows("ServiceUsage")
existing = {r.get("ItemKey"): r for r in rows("TechStack")}

found = collections.defaultdict(dict)
def add(acct, key, kind, status, evidence, usage_k=None):
    if acct not in accounts: return
    cur = found[acct].get(key)
    order = {"In use": 3, "Retiring": 2, "Planned": 1, "Evaluating": 0}
    if not cur:
        found[acct][key] = cur = {"kind": kind, "status": status, "evidence": [], "usage": None}
    elif order.get(status, 0) > order.get(cur["status"], 0) and cur["status"] != "Retiring":
        cur["status"] = status
    if status == "Retiring": cur["status"] = "Retiring"
    if usage_k is not None: cur["usage"] = round((cur["usage"] or 0) + usage_k, 1)
    if evidence and evidence not in cur["evidence"]: cur["evidence"].append(evidence)

# 1. Service usage, latest closed month per account
latest = {}
for s in svc:
    a = int(s.get("AccountRef") or 0); mk = int(s.get("MonthKey") or 0)
    if a and mk > latest.get(a, 0): latest[a] = mk
usage_map = collections.defaultdict(float); month_label = {}
for s in svc:
    a = int(s.get("AccountRef") or 0)
    if not a or int(s.get("MonthKey") or 0) != latest.get(a): continue
    name = s.get("Title") or ""
    for k, rx in PRI_SVC:
        if rx.search(name):
            usage_map[(a, k)] += float(s.get("UsageK") or 0); month_label[a] = s.get("Month"); break
for (a, k), v in usage_map.items():
    if v >= 1.0:
        add(a, k, PRI_KIND, "In use", f"Usage: ${v:,.1f}K in {month_label.get(a)}", usage_k=v)

# 2. Milestones
for m in miles:
    a = opp_acc.get(int(m.get("OpportunityRef") or 0))
    if not a: continue
    st = m.get("Status") or ""
    if st == "Cancelled": continue
    wl = (m.get("Workload") or "") + " " + (m.get("Title") or "")
    for rx, k in C.WORKLOAD:
        if re.search(rx, wl, re.I):
            status = "In use" if st == "Completed" else ("Evaluating" if re.search(r"poc|pilot", wl, re.I) else "Planned")
            if (a, k) in usage_map and usage_map[(a, k)] >= 1.0: status = "In use"
            add(a, k, PRI_KIND, status, f"Milestone: {m.get('Title')} ({st or 'open'})")
            break

# 3. Text: call notes, notebook pages, opportunities, milestones, account news
def scan(a, text, label):
    if not a or a not in accounts or not text: return
    t = re.sub(r"\s+", " ", str(text))
    for k, rx in OTH:
        mm = rx.search(t)
        if not mm: continue
        status, sent = C.status_near(t, mm.start(), mm.end())
        add(a, k, C.OTHER[k][2], status, f"{label}: “{sent[:180]}”")
    for k, rx in PRI_TXT:
        mm = rx.search(t)
        if not mm: continue
        status, sent = C.status_near(t, mm.start(), mm.end())
        if k in found.get(a, {}) or status in ("Evaluating", "Planned"):
            add(a, k, PRI_KIND, status if k not in found.get(a, {}) else found[a][k]["status"], f"{label}: “{sent[:180]}”")

for n in notes:
    scan(int(n.get("AccountRef") or 0), f"{n.get('Title') or ''}. {n.get('Body') or ''}\n{n.get('Takeaways') or ''}", f"Call {n.get('NoteDate') or ''}".strip())
for p in pages:
    if (p.get("Book") or MY_BOOK) != MY_BOOK: continue
    scan(int(p.get("AccountRef") or 0), f"{p.get('Title') or ''}. {p.get('Summary') or ''}\n{p.get('Content') or ''}", f"Notebook {p.get('PageDate') or ''}".strip())
for o in opps:
    scan(int(o.get("AccountRef") or 0), o.get("Title"), "Opportunity")
for m in miles:
    scan(opp_acc.get(int(m.get("OpportunityRef") or 0)), m.get("Title"), "Milestone")
for i in news:
    if i.get("Section") == "Account":
        scan(int(i.get("AccountRef") or 0), f"{i.get('Summary') or ''} {i.get('WhyItMatters') or ''}", f"News {i.get('BriefingDate') or ''}".strip())

# 4. Upsert
creates, updates = [], []
for a, comps in found.items():
    out["by_account"][accounts[a].get("Title")] = {
        "primary": sum(1 for c in comps.values() if c["kind"] == PRI_KIND),
        "competitor": sum(1 for c in comps.values() if c["kind"] == "Competitor"),
        "other": sum(1 for c in comps.values() if c["kind"] not in (PRI_KIND, "Competitor")),
    }
    for k, c in comps.items():
        if k in C.PRIMARY:
            name, layer, icon, url = C.PRIMARY[k][:4]; vendor, eq, cmp = PRI_VENDOR, "", ""
        else:
            name, vendor, _, layer, _, eq, url, cmp = C.OTHER[k]; icon = ""
        f = {
            "Title": name, "AccountRef": a, "Layer": layer, "Vendor": vendor, "Kind": c["kind"], "Status": c["status"],
            "Evidence": "\n".join(c["evidence"][:6]), "PlatformAlternative": eq, "DocsUrl": url, "CompareUrl": cmp,
            "IconKey": icon, "ItemKey": f"{a}|{k}", "Origin": "Auto", "LastSeen": TODAY,
        }
        if c["usage"] is not None:
            f["MonthlyUsage"] = c["usage"]
        ex = existing.get(f["ItemKey"])
        if not ex:
            creates.append({"list_id": L["TechStack"], "fields": f}); continue
        if (ex.get("Origin") or "Auto") == "Manual":
            out["unchanged"] += 1; continue
        def _n(v):
            if v is None: return ""
            try: return f"{float(v):.1f}"
            except (TypeError, ValueError): return str(v).strip()
        ch = {kk: v for kk, v in f.items() if kk not in ("ItemKey", "LastSeen") and _n(ex.get(kk)) != _n(v)}
        if "MonthlyUsage" in ch and ex.get("MonthlyUsage") is not None and abs(float(ex["MonthlyUsage"]) - float(f["MonthlyUsage"])) < 0.05:
            ch.pop("MonthlyUsage")
        if not ch:
            out["unchanged"] += 1; continue
        ch["LastSeen"] = TODAY
        updates.append((ex["id"], ch))

out["accounts"] = len(found)
if DRY:
    out["would_add"], out["would_update"] = len(creates), len(updates)
    out["sample"] = [c["fields"] for c in creates[:6]]
else:
    for i in range(0, len(creates), 20):
        try:
            batch = creates[i:i + 20]
            op = "tech-" + hashlib.sha1(json.dumps([c["fields"]["ItemKey"] for c in batch]).encode()).hexdigest()[:20]
            r = SP.CreateListItems(site_url=SITE, operation_id=op, items=batch).payload
            if isinstance(r, str):
                try: r = json.loads(r)
                except Exception: r = {}
            res = (r or {}).get("results") or []
            ok = sum(1 for x in res if x.get("itemId"))
            out["added"] += ok
            if ok < len(batch):
                out["errors"].append(f"create batch {i}: {len(batch) - ok} of {len(batch)} not created")
        except Exception as e:
            out["errors"].append(f"create batch {i}: {str(e)[:200]}")
    for iid, ch in updates:
        try:
            SP.UpdateListItem(site_id=SITE_ID, list_id=L["TechStack"], item_id=str(iid), fields=ch); out["updated"] += 1
        except Exception as e:
            out["errors"].append(f"update {iid}: {str(e)[:200]}")
out["stats"] = SP.stats
set_result(out)
