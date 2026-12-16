"""SharePoint list access for the sync scripts: ListListItems, UpdateListItem, CreateListItems.
Reads go through Microsoft Graph by default (paged, throttle-aware, each list read once per run) so the SQL allowance is
kept for CRM; pass {"sql_reads": true} to a script to read lists through the SQL surface instead. Writes wait the time
SharePoint asks for and retry. List IDs and names come only from cc_config.json."""
import json, os, re
from aether_tools import tools

import sys as _s; _s.path.insert(0, ".aether/scripts")
from cc_config import SITE as SITE_URL, LIST_NAMES, SITE_ID
NAMES = dict(LIST_NAMES)
SKIP = {"webUrl", "createdDateTime", "lastModifiedDateTime"}

class _R:
    def __init__(self, payload): self.payload = payload; self.status = "ok"
    def __getitem__(self, k): return self.payload[k]
    def get(self, k, d=None): return self.payload.get(k, d) if isinstance(self.payload, dict) else d

def _result_file(txt):
    """Path of the saved result file a tool answer points at, or None. Only the tool's own preamble is searched (never
    row data, which is untrusted), and the file must sit inside .mcp-results."""
    head = txt[:1500]
    cut = re.search(r"Showing (all )?\d+ rows?:", head)
    if cut: head = head[:cut.start()]
    m = re.search(r"(\.mcp-results/[A-Za-z0-9_./-]+?/result\.jsonl)", head)
    if not m: return None
    for base in ("", "/mnt/workspace"):
        fp = os.path.join(base, m.group(1)) if base else m.group(1)
        if os.path.exists(fp):
            root = os.path.realpath(os.path.join(os.path.dirname(fp).split(".mcp-results")[0], ".mcp-results"))
            if os.path.realpath(fp).startswith(root + os.sep): return fp
    return None

def _rows_from_text(txt):
    fp = _result_file(txt)
    if fp:
        lines = [json.loads(l) for l in open(fp) if l.strip()]
        h = lines[0]
        return [dict(zip(h, r)) for r in lines[1:]]
    # small inline TSV result
    ls = txt.splitlines()
    try: start = next(i for i, l in enumerate(ls) if l.startswith("cols are tab-separated")) + 1
    except StopIteration: return []
    hdr = ls[start].split("\t"); rows = []
    consts = {}
    for l in ls[start + 1:]:
        if re.match(r"^\d+ rows?$", l.strip()) or l.startswith("note:"): break
        if l.startswith("constant across"):
            for k, v in re.findall(r"(\w+)=(.*?)(?=, \w+=|$)", l.split(":", 1)[1].strip()): consts[k] = v
            continue
        vals = l.split("\t")
        if len(vals) != len(hdr): continue
        d = {}
        for k, v in zip(hdr, vals):
            if v == "-": v = None
            elif v.startswith("\\"): v = v[1:]
            else:
                try: v = float(v) if re.fullmatch(r"-?\d+\.\d+", v) else v
                except Exception: pass
            d[k] = v
        rows.append(d)
    for l in ls:
        if l.startswith("constant across"):
            for k, v in re.findall(r"(\w+)=(.*?)(?=, \w+=|$)", l.split(":", 1)[1].strip()): consts[k] = v
    for d in rows:
        for k, v in consts.items(): d.setdefault(k, v)
    return rows

import time as _time, os
from urllib.parse import urlparse as _up, parse_qsl as _pq

# ---- Throttle handling (Nov 2) -------------------------------------------
# SharePoint/Graph throttle per user. Every call here waits the time the
# service asks for and retries, paces writes, and never reads the same list
# twice in one run unless that list was written to in between.
MAX_WAIT_S = 150          # longest single wait we honour
TRIES = 5                 # attempts per call
WRITE_GAP_S = 0.4         # pause between writes so they don't burst
STATS = {"waits": 0, "waited_s": 0, "sql_reads": 0, "graph_reads": 0, "cache_hits": 0, "writes": 0, "throttled_lists": {}}
_sql_dead = True          # app lists are read through Graph so the SQL allowance is kept for CRM reads (pass {"sql_reads": true} to use SQL)
try:
    from aether_tools import args as _a
    if (_a() or {}).get("graph_reads"): _sql_dead = True
    if (_a() or {}).get("sql_reads"): _sql_dead = False
except Exception:
    pass
_cache = {}               # list_id -> rows

def _retry_after(txt, default=30):
    t = str(txt)
    m = re.search(r"retry after (\d+)\s*ms", t, re.I)
    if m: return min(MAX_WAIT_S, max(1, int(m.group(1)) / 1000.0))
    m = re.search(r"retry[- ]after[^0-9]{0,12}(\d+)", t, re.I)
    if m: return min(MAX_WAIT_S, max(1, int(m.group(1))))
    return default

def _throttled(txt):
    return bool(re.search(r"\b429\b|throttl|rate limit|too many requests|activityLimitReached", str(txt), re.I))

MAX_TOTAL_WAIT_S = 360    # across the whole run: beyond this, stop cleanly and let the next run pick it up
def _wait(txt, attempt, label=None):
    w = _retry_after(txt, default=min(MAX_WAIT_S, 15 * (2 ** attempt)))
    if STATS["waited_s"] + w > MAX_TOTAL_WAIT_S:
        raise RuntimeError(f"SharePoint busy: already waited {int(STATS['waited_s'])}s this run and it asks for {int(w)}s more. Stopping here; the next run continues.")
    STATS["waits"] += 1; STATS["waited_s"] = round(STATS["waited_s"] + w, 1)
    if label:
        short = str(label).split("-")[0]
        STATS["throttled_lists"][short] = STATS["throttled_lists"].get(short, 0) + 1
    _time.sleep(w + 1)

def _sql(q):
    r = tools.ExecuteSql.ExecuteSql(sql=q)
    return str(r.payload)

def _graph_rows(list_id):
    """Fallback read through Graph, paging and honouring Retry-After."""
    path = f"/sites/{SITE_ID}/lists/{list_id}/items"
    params = {"$expand": "fields", "$top": "500"}
    out = []
    for _ in range(40):
        for attempt in range(TRIES):
            try:
                r = tools.graph.QueryGraph(path=path, query_params=params, description="Reading app data")
                p = r.payload
                if isinstance(p, str) and _throttled(p): raise RuntimeError(p)
                break
            except Exception as e:
                if not _throttled(e) or attempt == TRIES - 1: raise
                _wait(e, attempt, NAMES.get(list_id, list_id))
        STATS["graph_reads"] += 1
        for _again in range(3):
            if not (isinstance(p, dict) and "value" not in p and p.get("file_path")): break
            # large responses are saved to a file instead of returned inline: read the full file
            fp = p["file_path"]
            if not os.path.exists(fp) and os.path.exists(os.path.join("/mnt/workspace", fp)): fp = os.path.join("/mnt/workspace", fp)
            if os.path.exists(fp):
                p = json.load(open(fp)); break
            # the saved file is gone (another run cleaned it up): ask again rather than fail the whole script
            _time.sleep(2)
            p = tools.graph.QueryGraph(path=path, query_params=params, description="Reading app data").payload
        if isinstance(p, dict) and "value" not in p:
            raise RuntimeError("SharePoint read failed (no rows in the response): " + str(p)[:300])
        if isinstance(p, str):
            try: p = json.loads(p[p.find("{"):p.rfind("}") + 1])
            except Exception: raise RuntimeError("SharePoint read failed: " + p[:300])
        for v in p.get("value", []):
            f = {k: x for k, x in (v.get("fields") or {}).items() if not k.startswith("@odata") and k not in SKIP}
            for k in [k for k in f if k.endswith("LookupId") and k[:-8] not in f]:
                try: f[k[:-8]] = float(f[k])
                except Exception: f[k[:-8]] = f[k]
            # who created / last changed the row (lower-case email, "" when SharePoint gives none): guard.py uses these
            f["_author"] = (((v.get("createdBy") or {}).get("user") or {}).get("email") or "").strip().lower()
            f["_editor"] = (((v.get("lastModifiedBy") or {}).get("user") or {}).get("email") or "").strip().lower()
            out.append({"id": str(v.get("id")), "fields": f})
        nxt = p.get("@odata.nextLink") or p.get("next_link")
        if not nxt: break
        u = _up(nxt); path = u.path.split("/v1.0", 1)[-1]; params = dict(_pq(u.query))
    return out

def _sql_rows(list_id):
    global _sql_dead
    name = NAMES.get(list_id, list_id)
    try:
        txt = _sql(f"SELECT TOP 5000 * FROM list_items WHERE site = '{SITE_URL}' AND list = '{name}'")
    except Exception as e:
        txt = "refused: " + str(e)[:300]
    if "cols are tab-separated" not in txt:
        # throttled or out of refusal budget: switch this run to Graph reads
        if _throttled(txt) or "no further statement" in txt or "refus" in txt.lower():
            _sql_dead = True
            return None
        raise RuntimeError("SharePoint read failed: " + txt[:300])
    STATS["sql_reads"] += 1
    out = []
    for d in _rows_from_text(txt):
        f = {("Title" if k == "title" else k): v for k, v in d.items() if k not in SKIP}
        out.append({"id": str(d.get("id")), "fields": f})
    return out

_TRUST_LISTS = {"PrepRequests", "ReplyRequests", "HandoffRequests", "SyncRuns", "Suggestions", "Activities", "Milestones", "Opportunities"}
def _tool_rows(list_id):
    """Last-resort read through the SharePoint list tool (paged, throttle-aware)."""
    fn = getattr(tools.sharepoint_onedrive_deferred, "ListListItems")
    out, link = [], None
    for _ in range(40):
        for attempt in range(TRIES):
            try:
                r = fn(next_link=link) if link else fn(site_id=SITE_ID, list_id=list_id, top=1000)
                p = getattr(r, "payload", r)
                if isinstance(p, str):
                    if _throttled(p): raise RuntimeError(p)
                    p = json.loads(p[p.find("{"):p.rfind("}") + 1])
                break
            except Exception as e:
                if not _throttled(e) or attempt == TRIES - 1: raise
                _wait(e, attempt, f"tool:{NAMES.get(list_id, list_id)}")
        STATS["tool_reads"] = STATS.get("tool_reads", 0) + 1
        for v in p.get("value", []):
            f = {k: x for k, x in (v.get("fields") or {}).items() if not k.startswith("@odata") and k not in SKIP}
            f.setdefault("_author", ""); f.setdefault("_editor", "")
            out.append({"id": str(v.get("id")), "fields": f})
        link = p.get("next_link") or p.get("@odata.nextLink")
        if not link: break
    return out

class _SP:
    stats = STATS
    def ListListItems(self, site_id=None, list_id=None, fields=None, top=None, next_link=None, fresh=False, **kw):
        if next_link: return _R({"value": [], "next_link": None})
        if not fresh and list_id in _cache:
            STATS["cache_hits"] += 1
            return _R({"value": [dict(id=v["id"], fields=dict(v["fields"])) for v in _cache[list_id]], "next_link": None})
        rows = None
        if not _sql_dead:
            try: rows = _sql_rows(list_id)
            except RuntimeError: raise
            except Exception as e:
                if not _throttled(e): raise
        if rows is None:
            try: rows = _graph_rows(list_id)
            except Exception as e:
                # third route (Dec 7 2026): the SharePoint list tool has its own allowance; one rate limit should not end the run
                if not (_throttled(e) or "SharePoint busy" in str(e)): raise
                # request and approval lists need who-created/changed details for the trust check: no fallback for them
                if NAMES.get(list_id, "").split("-")[0] in _TRUST_LISTS: raise
                rows = _tool_rows(list_id)
        _cache[list_id] = rows
        return _R({"value": [dict(id=v["id"], fields=dict(v["fields"])) for v in rows], "next_link": None})
    def _call(self, name, **kw):
        last = None
        for srv in ("sharepoint_onedrive_deferred", "sharepoint_onedrive"):
            try: fn = getattr(getattr(tools, srv), name)
            except Exception as e: last = e; continue
            for attempt in range(TRIES):
                try:
                    r = fn(**kw)
                    p = getattr(r, "payload", r)
                    if isinstance(p, str) and _throttled(p) and "error" in p.lower(): raise RuntimeError(p)
                    STATS["writes"] += 1
                    _time.sleep(WRITE_GAP_S)
                    return r
                except Exception as e:
                    if "not found" in str(e).lower() and attempt == 0: last = e; break
                    if not _throttled(e) or attempt == TRIES - 1: raise
                    lid = kw.get("list_id") or ((kw.get("items") or [{}])[0].get("list_id")) or name
                    _wait(e, attempt, f"write:{NAMES.get(lid, lid)}")
        raise last
    def UpdateListItem(self, **kw):
        _cache.pop(kw.get("list_id"), None)
        return self._call("UpdateListItem", **kw)
    def CreateListItems(self, **kw):
        for it in kw.get("items") or []: _cache.pop(it.get("list_id"), None)
        return self._call("CreateListItems", **kw)

SP = _SP()
