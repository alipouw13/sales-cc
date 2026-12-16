"""Notebook & To Do sync: OneNote account notebooks + Microsoft To Do -> NotebookPages / TodoItems lists.
Settings: cc_config.json "notebooks" (search_folders, aliases, notebooks, call_notes_since, reread_days, todo).
args: {"dry": bool, "force": bool (re-read every page), "max_reads": 60, "budget_s": 420, "graph_reads": bool, "only": "todo"}
- Finds OneNote notebooks in the search folders (and one level of sub-folders), maps each to an account by its
  name or its folder name (aliases in settings win); notebooks that match no account are scanned for pages whose
  title or section names an account.
- Reads new pages, and re-reads pages dated in the last reread_days (OneNote gives no edit time), storing plain text,
  a short summary, the page date and an "Open in OneNote" link. UseInPrep defaults to Yes and is never overwritten.
- Returns call_candidates: pages dated on/after call_notes_since for a known account, with the matching
  Calendar meeting (same day, similar subject or same start time) and any Notes row for that meeting, so the
  scheduled run can turn unrecorded sessions into call notes.
- To Do: open tasks from lists named after an account, or whose title names an account; tasks that are no longer
  open are marked Completed. Never writes to OneNote, To Do, CRM or email."""
import sys, re, json, time, hashlib, datetime as dt
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args, log
from sp_shim import SP as sp
import sp_shim
from cc_config import SITE, SITE_ID, L, CFG, OWNER, FY_START
from zoneinfo import ZoneInfo

A = args() or {}
DRY, FORCE = bool(A.get("dry")), bool(A.get("force"))
MAX_READS, BUDGET = int(A.get("max_reads", 60)), int(A.get("budget_s", 420))
if A.get("graph_reads"): sp_shim._sql_dead = True   # read lists through Graph only
NB = CFG.get("notebooks", {})
def setting(v):
    """A settings value, or "" while it still holds a <placeholder> from the template."""
    return "" if isinstance(v, str) and v.strip().startswith("<") else (v or "")
TZ = ZoneInfo(OWNER.get("timezone", "America/New_York"))
now = dt.datetime.now(TZ); T0 = time.time()
_since = str(setting(NB.get("call_notes_since")) or FY_START or "")
SINCE = int(_since.replace("-", "")[:8]) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", _since) else int((now - dt.timedelta(days=365)).strftime("%Y%m%d"))
REREAD = int(NB.get("reread_days", 14))
G, SPD, GQ = tools.graph_deferred, tools.sharepoint_onedrive_deferred, tools.graph
res = {"notebooks": [], "skipped": [], "pages_new": 0, "pages_updated": 0, "pages_read": 0, "pages_unmapped": 0,
       "todo_new": 0, "todo_updated": 0, "todo_completed": 0, "call_candidates": [], "errors": []}

def same(a, b):
    """Compare a stored SharePoint value with a new one (numbers come back as floats, empty as None)."""
    if a in (None, "") and b in (None, ""): return True
    try: return float(a) == float(b)
    except (TypeError, ValueError): pass
    if isinstance(a, dict): a = a.get("Value")
    if isinstance(b, dict): b = b.get("Value")
    return str(a).strip() == str(b).strip()
def num(v):
    try: return int(float(v))
    except Exception: return None
def items(lid):
    out, link = [], None
    for _ in range(40):
        r = sp.ListListItems(next_link=link) if link else sp.ListListItems(site_id=SITE_ID, list_id=lid, top=1000)
        for v in r.payload.get("value", []):
            f = dict(v["fields"]); f["_id"] = int(v["id"]); out.append(f)
        link = r.payload.get("next_link")
        if not link: break
    return out
PACE_S = 1.5   # pause between OneNote/drive reads so a large notebook does not burst the allowance (Dec 7 2026)
_last = [0.0]
def call(fn, **kw):
    """Paced reads; up to 3 retries after the wait Graph asks for (max 120 s each), within the run's time budget."""
    for attempt in range(4):
        gap = PACE_S - (time.time() - _last[0])
        if gap > 0: time.sleep(gap)
        _last[0] = time.time()
        try:
            return fn(**kw)
        except Exception as e:
            s = str(e)
            if attempt < 3 and ("timed out" in s.lower() or "transport" in s.lower() or re.search(r"\b50[234]\b", s)):
                time.sleep(10 * (attempt + 1)); continue
            if attempt < 3 and ("429" in s or "throttl" in s.lower()):
                m = re.search(r"[Rr]etry[- ]?[Aa]fter[^0-9]{0,12}(\d+)", s)
                w = min(int(m.group(1)) if m else 30 * (attempt + 1), 120)
                if time.time() - T0 + w > BUDGET: raise
                log(f"throttled; waiting {w}s"); time.sleep(w); continue
            raise
def pl(r):
    p = getattr(r, "payload", r)
    if isinstance(p, str):
        try: return json.loads(p)
        except Exception: return p
    return p

# ---------- accounts and aliases
GENERIC = {"ltd", "inc", "corp", "corporation", "group", "company", "co", "insurance", "financial", "services", "the", "of", "and",
           "international", "management", "reinsurance", "property", "casualty", "life", "associates", "investments", "bank"}
accts = items(L["Accounts"])
ok = {}
for a in accts:
    if (a.get("Book") or "") != "My book" or (a.get("HandoffStatus") or "") == "Handed off" or a.get("MergedInto"): continue
    ok[a["_id"]] = a
def squash(t):  # "A C M E LIFE" -> "ACME LIFE"
    return re.sub(r"\b((?:[A-Za-z] ){1,}[A-Za-z])\b", lambda m: m.group(1).replace(" ", ""), t or "")
alias = {}
for aid, a in ok.items():
    t = squash(re.sub(r"\(.*?\)", " ", a.get("Title") or ""))
    words = [w for w in re.findall(r"[A-Za-z0-9&]+", t)]
    sig = [w for w in words if w.lower() not in GENERIC]
    s = set()
    if sig: s.add(" ".join(sig).lower()); s.add(sig[0].lower() if len(sig[0]) >= 4 else sig[0].upper())
    m = re.search(r"\(([A-Za-z]{2,6})\)", a.get("Title") or "")
    if m: s.add(m.group(1).upper())
    alias[aid] = s
for aid, extra in (NB.get("aliases") or {}).items():
    if num(aid) in ok: alias.setdefault(num(aid), set()).update(extra)
def match_account(text):
    """Best account named in text: short aliases (<=3) only as an exact upper-case word; longer ones as a
    case-insensitive word, or squashed (AcmeRe = Acme Re) when 5+ letters."""
    hits, low = {}, (text or "").lower()
    flat = re.sub(r"[^a-z0-9]", "", low)
    for aid, al in alias.items():
        for x in al:
            if len(x) <= 3:
                hit = re.search(rf"(?<![A-Za-z]){re.escape(x.upper())}(?![A-Za-z])", text or "")
            else:
                xf = re.sub(r"[^a-z0-9]", "", x.lower())
                hit = re.search(rf"(?<![a-z]){re.escape(x.lower())}(?![a-z])", low) or (len(xf) >= 5 and xf in flat)
            if hit: hits[aid] = max(hits.get(aid, 0), len(x))
    return max(hits, key=hits.get) if hits else None

# ---------- find notebooks
drive = setting(NB.get("drive_id"))
if not drive:
    d = pl(call(SPD.GetDefaultDrive)); drive = d.get("id") if isinstance(d, dict) else None
if not drive: raise SystemExit("Could not resolve the owner's OneDrive")
def kids(**kw):
    p = pl(call(SPD.GetDriveChildren, drive_id=drive, top=200, **kw))
    return p.get("value", []) if isinstance(p, dict) else []
import os
STATE = "working/notebook/state.json"
state = json.load(open(STATE)) if os.path.exists(STATE) else {}
found = {}
def add_nb(x, folder_hint=None):
    nm = x.get("name") or ""
    aid = None
    for pin in NB.get("notebooks") or []:
        if pin.get("item_id") == x.get("id"): aid = num(pin.get("account"))
    aid = aid or match_account(nm) or (match_account(folder_hint) if folder_hint else None)
    found[x["id"]] = {"item_id": x["id"], "name": nm, "account": aid, "web": x.get("webUrl"), "folder": folder_hint}
fresh_disc = state.get("found") and (time.time() - state.get("found_at", 0)) < 20 * 3600 and not FORCE
if fresh_disc:
    found = {k: v for k, v in state["found"].items()}
for path in ([] if fresh_disc else (NB.get("search_folders") or ["OneNote"])):
    try:
        for x in kids(item_path=path):
            if (x.get("package") or {}).get("type") == "oneNote": add_nb(x, None)
            elif "folder" in x:
                for y in kids(item_id=x["id"]):
                    if (y.get("package") or {}).get("type") == "oneNote": add_nb(y, x.get("name"))
                    elif "folder" in y:
                        for z in kids(item_id=y["id"]):
                            if (z.get("package") or {}).get("type") == "oneNote": add_nb(z, x.get("name"))
    except Exception as e:
        res["errors"].append(f"folder {path}: {str(e)[:160]}")
for pin in NB.get("notebooks") or []:
    if pin.get("item_id") and pin["item_id"] not in found:
        found[pin["item_id"]] = {"item_id": pin["item_id"], "name": pin.get("name") or "", "account": num(pin.get("account")), "web": pin.get("web"), "folder": None}
if not fresh_disc and found:
    os.makedirs("working/notebook", exist_ok=True)
    json.dump({**state, "found": found, "found_at": time.time()}, open(STATE, "w"), indent=1)
skip_names = {n.lower() for n in NB.get("skip_notebooks") or []}
general = {n.lower() for n in NB.get("general_notebooks") or []}
# account notebooks, plus general notebooks whose pages name an account; other unmatched notebooks are skipped
nbs = [n for n in found.values() if n["name"].lower() not in skip_names and (n["account"] or n["name"].lower() in general)]
if A.get("only") == "todo": nbs = []
res["notebooks_not_matched"] = sorted(n["name"] for n in found.values() if not n["account"] and n["name"].lower() not in general | skip_names)

# ---------- existing rows
pages_sp = items(L["NotebookPages"]) if nbs else []
by_key = {p.get("PageKey"): p for p in pages_sp if p.get("PageKey")}

DATE_PATS = [(r"\b(\d{1,2})/(\d{1,2})/(20\d\d)\b", "mdy"), (r"\b(20\d\d)-(\d{2})-(\d{2})\b", "ymd"),
             (r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{1,2}),? (20\d\d)\b", "bdy")]
MON = {m: i for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
def find_date(t):
    """Earliest date written in the text that is not in the future (a page's own date, not a deadline it mentions).
    'Meeting Date:' and email 'Sent' lines win when present."""
    t = t or ""
    for lead in (r"Meeting Date:[^\n]*", r"^Sent\s*[|:][^\n]*"):
        m = re.search(lead, t, re.I | re.M)
        if m:
            d = _scan(m.group(0))
            if d: return d
    return _scan(t)
def _scan(t):
    hits = []
    for pat, kind in DATE_PATS:
        for m in re.finditer(pat, t or ""):
            try:
                if kind == "mdy": d = dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
                elif kind == "ymd": d = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
                else: d = dt.date(int(m.group(3)), MON[m.group(1)[:3]], int(m.group(2)))
            except ValueError: continue
            if d <= dt.date.today() + dt.timedelta(days=1): hits.append((m.start(), d))
    return min(hits)[1] if hits else None
def fmt(d): return d.strftime("%b %-d, %Y") if d else ""
def key(d): return int(d.strftime("%Y%m%d")) if d else None

BOILER = re.compile(r"^(Meeting Date|Location|Link to Outlook Item|Invitation Message|Participants|Microsoft Teams|Join (on your computer|the meeting)|Meeting ID|Passcode|Need help|For organizers|Dial in|Find a local number|Phone conference ID|_{5,}|Click here)", re.I)
def page_text(blocks):
    out = []
    for b in blocks:
        t = (b.get("text") or "").replace("\u202f", " ").strip()
        k = b.get("kind"); d = int(b.get("depth") or 0)
        if k == "table":
            for row in b.get("rows") or []:
                cells = [str(c.get("text") if isinstance(c, dict) else c).strip() for c in (row.get("cells") if isinstance(row, dict) else row) or []]
                if any(cells): out.append("  " * d + " | ".join(cells))
            continue
        if not t: continue
        tags = b.get("tags") or []
        mark = "[x] " if any((x.get("completed") if isinstance(x, dict) else False) for x in tags) else ("[ ] " if any("to do" in str(x).lower() for x in tags) else "")
        bullet = "- " if k in ("list_item", "bullet", "number") or b.get("list") else ""
        out.append("  " * d + bullet + mark + t)
    return "\n".join(out)
def summarize(text):
    lines = [l.strip(" -") for l in text.splitlines()]
    body, skip_invite = [], False
    for l in lines:
        if re.match(r"^Invitation Message", l, re.I): skip_invite = True; continue
        if skip_invite and re.match(r"^(Notes|Meeting Notes|My notes|Takeaways|Summary|Action items|Next steps)\b", l, re.I): skip_invite = False
        if skip_invite or not l or BOILER.match(l) or len(l) < 3: continue
        body.append(l)
    s = " ".join(body)
    return (s[:400].rsplit(" ", 1)[0] + "…") if len(s) > 400 else s

cal_rows = None
def calendar():
    global cal_rows
    if cal_rows is None: cal_rows = items(L["Calendar"])
    return cal_rows
def toks(s): return {w for w in re.findall(r"[a-z0-9]{3,}", (s or "").lower()) if w not in {"the", "and", "for", "with", "call", "meeting", "sync", "microsoft"}}

writes_new, writes_upd, reads = [], {}, 0
PER_NB = max(8, MAX_READS // max(1, len(nbs)))   # share reads so every notebook fills in over a few runs
for nb in sorted(nbs, key=lambda n: sum(1 for p in pages_sp if p.get("NotebookItemId") == n["item_id"])):
    if time.time() - T0 > BUDGET: res["skipped"].append(f"{nb['name']}: time budget"); continue
    try:
        txt = pl(call(G.ListOneNoteNotebook, drive_id=drive, item_id=nb["item_id"]))
    except Exception as e:
        res["skipped"].append(f"{nb['name']}: {str(e)[:120]}"); continue
    txt = txt if isinstance(txt, str) else json.dumps(txt)
    pages = []
    for l in txt.splitlines():
        if l.startswith('{"section"'):
            try: pages.append(json.loads(l))
            except Exception: pass
    info = {"name": nb["name"], "account": ok.get(nb["account"], {}).get("Title") if nb["account"] else None, "pages": len(pages), "read": 0}
    res["notebooks"].append(info)
    cand = []
    for p in pages:
        sec = p.get("section") or ""
        if "recyclebin" in sec.lower().replace(" ", "") or not p.get("page_id"): continue
        aid = nb["account"] or match_account(f"{p.get('title') or ''} {sec}")
        if not aid: res["pages_unmapped"] += 1; continue
        pk = f"{nb['item_id']}|{p['page_id']}"[:255]
        d = find_date(p.get("title") or "")
        row = by_key.get(pk)
        fresh = d and (now.date() - d).days <= REREAD
        cand.append((0 if not row else 1, -(key(d) or 0), p, aid, pk, d, row, fresh))
    cand.sort(key=lambda x: (x[0], x[1]))
    for state, _, p, aid, pk, d, row, fresh in cand:
        need_read = row is None or FORCE or fresh
        fields = {"Title": (p.get("title") or "(untitled page)")[:255], "Notebook": nb["name"][:255], "Section": (p.get("section") or "")[:255],
                  "PageUrl": p.get("web_url") or "", "AccountRef": aid, "Book": "My book", "PageId": p["page_id"][:255],
                  "NotebookItemId": nb["item_id"], "DriveId": drive[:255]}
        if need_read and reads < MAX_READS and info["read"] < PER_NB and time.time() - T0 < BUDGET:
            try:
                b = pl(call(G.ReadOneNotePage, drive_id=drive, item_id=nb["item_id"], page_id=p["page_id"]))
                blocks = b.get("blocks", []) if isinstance(b, dict) else []
                text = page_text(blocks)
                reads += 1; info["read"] += 1
                d = d or find_date("\n".join(text.splitlines()[:6]))
                h = hashlib.sha1(text.encode()).hexdigest()[:16]
                if not row or row.get("ContentHash") != h:
                    fields.update({"Content": text[:3900], "Summary": summarize(text), "ContentHash": h})
                fields["ReadOn"] = now.strftime("%Y-%m-%d %H:%M")
            except Exception as e:
                res["errors"].append(f"read {p.get('title')}: {str(e)[:120]}")
        elif need_read:
            res.setdefault("reads_deferred", 0); res["reads_deferred"] += 1
        if d: fields.update({"PageDate": fmt(d), "PageDateKey": key(d)})
        if row is None:
            if "Content" not in fields and need_read: continue   # not read yet: picked up next run
            fields.update({"PageKey": pk, "UseInPrep": True})
            writes_new.append(fields)
        else:
            diff = {k: v for k, v in fields.items() if k != "ReadOn" and not same(row.get(k), v)}
            if diff and "ReadOn" in fields: diff["ReadOn"] = fields["ReadOn"]
            if diff: writes_upd[row["_id"]] = diff
        # call-note candidate
        dk = key(d) if d else num((row or {}).get("PageDateKey"))
        if dk and dk >= SINCE and not num((row or {}).get("CallRef")):
            day = dt.date(dk // 10000, dk // 100 % 100, dk % 100)
            ptoks = toks(p.get("title"))
            m_time = re.search(r"Meeting Date:\s*\d{1,2}/\d{1,2}/\d{4}\s+(\d{1,2}):(\d{2})\s*(AM|PM)", fields.get("Content") or (row or {}).get("Content") or "", re.I)
            best, bs = None, 0
            for c in calendar():
                if str(c.get("MeetingKey") or "").startswith("demo|"): continue
                if (c.get("DayKey") or str(c.get("MeetingKey") or "").rsplit("|", 1)[-1]) != day.isoformat(): continue
                if c.get("IsCancelled") in (True, "true", "True", 1) or (c.get("ResponseStatus") or "") == "declined": continue
                sc = len(ptoks & toks(c.get("Title"))) / max(1, min(len(ptoks), len(toks(c.get("Title")))))
                if num(c.get("AccountRef")) == aid: sc += 0.3
                if m_time and (c.get("MeetingTime") or "").replace(" ", "").lower().startswith(f"{int(m_time.group(1))}:{m_time.group(2)}{m_time.group(3).lower()}"): sc += 0.6
                if sc > bs: best, bs = c, sc
            res["call_candidates"].append({"page_key": pk, "page_title": p.get("title"), "date": day.isoformat(), "account_ref": aid,
                                           "account": ok[aid].get("Title"), "notebook": nb["name"], "page_url": p.get("web_url"),
                                           "calendar_match": ({"title": best.get("Title"), "meeting_key": best.get("MeetingKey"), "calendar_id": best["_id"],
                                                               "is_customer": best.get("IsCustomer"), "score": round(bs, 2)} if best and bs >= 0.5 else None)})
res["pages_read"] = reads

# ---------- To Do
todo_rows = []
lists_read, todo_complete_read = set(), False   # To Do lists read to the end; True only when every list was
if NB.get("todo", True) and time.time() - T0 < BUDGET + 60:
    try:
        tl = pl(call(GQ.QueryGraph, path="/me/todo/lists", query_params={"$top": "100"}))
        lists = [l for l in (tl.get("value", []) if isinstance(tl, dict) else []) if l.get("wellknownListName") != "flaggedEmails"]
        for l in lists:
            lacct = match_account(l.get("displayName") or "")
            vals, q = [], {"$top": "100", "$filter": "status ne 'completed'"}
            t = pl(call(GQ.QueryGraph, path=f"/me/todo/lists/{l['id']}/tasks", query_params=q))
            vals += t.get("value", []) if isinstance(t, dict) else []
            more = False
            for _ in range(10):
                nl = (t.get("@odata.nextLink") or t.get("next_link")) if isinstance(t, dict) else None
                if not nl: break
                t = pl(call(GQ.QueryGraph, path=nl.split("graph.microsoft.com/v1.0", 1)[-1]))
                vals += t.get("value", []) if isinstance(t, dict) else []
            else:
                more = True   # still more pages after 10: this list was not read to the end
            if isinstance(t, dict) and not more: lists_read.add(l["id"])
            for x in vals:
                aid = lacct or match_account(x.get("title") or "")
                if not aid: continue
                todo_rows.append((x, l, aid, "list name" if lacct else "task title"))
        todo_complete_read = True
    except Exception as e:
        res["errors"].append(f"todo: {str(e)[:160]}")
    have_t = {r.get("TaskId"): r for r in items(L["TodoItems"])} if todo_rows or True else {}
    seen = set()
    for x, l, aid, how in todo_rows:
        st = "Completed" if x.get("status") == "completed" else "Open"
        seen.add(x["id"])
        due = None
        if (x.get("dueDateTime") or {}).get("dateTime"): due = dt.date.fromisoformat(x["dueDateTime"]["dateTime"][:10])
        f = {"Title": (x.get("title") or "")[:255], "TaskId": x["id"][:255], "ListId": l["id"][:255], "ListName": (l.get("displayName") or "")[:255],
             "TodoStatus": st, "Due": fmt(due), "DueKey": key(due), "CreatedOn": fmt(dt.date.fromisoformat(x["createdDateTime"][:10])) if x.get("createdDateTime") else "",
             "Importance": x.get("importance") or "", "Body": ((x.get("body") or {}).get("content") or "")[:4000], "MatchedBy": how, "AccountRef": aid, "Book": "My book"}
        r = have_t.get(x["id"])
        if r is None:
            if st == "Completed": continue
            res["todo_new"] += 1
            if not DRY: sp.CreateListItems(site_url=SITE, operation_id=f"todo-{x['id'][-20:]}-{int(T0)}", items=[{"list_id": L["TodoItems"], "fields": f}])
        else:
            cur = r.get("TodoStatus"); cur = cur.get("Value") if isinstance(cur, dict) else cur
            diff = {k: v for k, v in f.items() if k != "TodoStatus" and not same(r.get(k), v)}
            if cur != st: diff["TodoStatus"] = st; res["todo_completed"] += st == "Completed"
            if diff:
                res["todo_updated"] += 1
                if not DRY: sp.UpdateListItem(site_id=SITE_ID, list_id=L["TodoItems"], item_id=str(r["_id"]), fields=diff)
    # A task that is gone from To Do is shown as Completed, but only when its list was read to the end in this run and its
    # account is still active: a failed or partial read, or an account just handed off, never mass-completes rows.
    if todo_rows and todo_complete_read:
        for tid, r in have_t.items():
            cur = r.get("TodoStatus"); cur = cur.get("Value") if isinstance(cur, dict) else cur
            if tid not in seen and cur == "Open" and r.get("ListId") in lists_read and num(r.get("AccountRef")) in ok:
                res["todo_completed"] += 1
                if not DRY: sp.UpdateListItem(site_id=SITE_ID, list_id=L["TodoItems"], item_id=str(r["_id"]), fields={"TodoStatus": "Completed"})

# ---------- page writes
res["pages_new"], res["pages_updated"] = len(writes_new), len(writes_upd)
if not DRY:
    for i in range(0, len(writes_new), 20):
        r = sp.CreateListItems(site_url=SITE, operation_id=f"nbpages-{int(T0)}-{i}", items=[{"list_id": L["NotebookPages"], "fields": f} for f in writes_new[i:i + 20]])
        bad = [x for x in getattr(r, "payload", r).get("results", []) if not x.get("itemId")]
        if bad: res["errors"].append(f"{len(bad)} page rows not created (SharePoint busy) - next run retries")
    for iid, diff in writes_upd.items():
        try: sp.UpdateListItem(site_id=SITE_ID, list_id=L["NotebookPages"], item_id=str(iid), fields=diff)
        except Exception as e: res["errors"].append(f"update {iid}: {str(e)[:100]}")
res["elapsed_s"] = int(time.time() - T0)
os.makedirs("working/notebook", exist_ok=True)
json.dump(res, open(f"working/notebook/sync_{now.strftime('%Y%m%d_%H%M')}.json", "w"), indent=1, default=str)
set_result(res)
