"""CRM (Dataverse / Dynamics 365 Sales / SQL business-data) read adapter configured via config/crm_schema.json.

Drop-in query layer used by the CRM sync scripts:
    from dv_shim import DV
    rows = DV.read_query(tableName="opportunities", filters=[...], select="name,_parentaccountid_value", top=5).payload["value"]
Lookups come back as _<name>_value (the record id) plus _<name>_value@OData.Community.Display.V1.FormattedValue (the label)
and ...@Microsoft.Dynamics.CRM.lookuplogicalname; choice columns come back as their code plus FormattedValue label.

CRM WRITES ARE DISABLED BY DEFAULT: update_record and create_record raise CrmWriteUnavailable so callers use the
human-in-the-loop confirmation flow ("apply in CRM, the app confirms at the next sync").
A refused statement stops all further CRM SQL in the run (two refusals in a row end SQL for the whole turn).
"""
import re, os, json
from aether_tools import tools

def _load_crm_context():
    here = os.path.dirname(os.path.abspath(__file__))
    cfg = {}
    for p in (os.path.join(here, "cc_config.json"), ".aether/scripts/cc_config.json"):
        if os.path.exists(p):
            try:
                cfg = json.load(open(p, encoding="utf-8"))
                break
            except Exception:
                pass
    crm = cfg.get("crm") or {}
    target = crm.get("sql_target") or crm.get("org") or ""
    url = crm.get("url") or ""
    schema_rel = crm.get("schema_file") or "config/crm_schema.json"
    schema = {}
    for base in ("", here, os.path.dirname(os.path.dirname(here)), "working/account-command-center", "working/se-command-center"):
        cand = os.path.join(base, schema_rel) if base else schema_rel
        if os.path.isfile(cand):
            try:
                schema = json.load(open(cand, encoding="utf-8"))
                break
            except Exception:
                pass
    overrides = crm.get("schema_overrides") or {}
    for k, v in overrides.items():
        if isinstance(v, dict) and isinstance(schema.get(k), dict):
            schema[k] = {**schema[k], **v}
        else:
            schema[k] = v
    return target, url, schema

TARGET, CRM_ORG_URL, _SCHEMA = _load_crm_context()
FV = "@OData.Community.Display.V1.FormattedValue"
LN = "@Microsoft.Dynamics.CRM.lookuplogicalname"

class CrmWriteUnavailable(Exception):
    pass

class CrmReadError(Exception):
    pass

DEFAULT_ENTITIES = {
    "opportunities": "opportunity",
    "accounts": "account",
    "tasks": "task",
    "teams": "team",
    "teammemberships": "teammembership",
    "contacts": "contact",
    "connections": "connection",
    "systemusers": "systemuser",
}
ENTITY = {**DEFAULT_ENTITIES, **{k: v for k, v in (_SCHEMA.get("entities") or {}).items() if v}}
PK = {
    "opportunity": "opportunityid",
    "account": "accountid",
    "task": "activityid",
    "team": "teamid",
    "teammembership": "teammembershipid",
    "contact": "contactid",
    "connection": "connectionid",
    "systemuser": "systemuserid",
    **(_SCHEMA.get("primary_keys") or {}),
}
LOOKUPS = {
    ("opportunity", "parentaccountid"): [("account", "accountid")],
    ("opportunity", "ownerid"): [("systemuser", "systemuserid")],
    ("task", "regardingobjectid"): [("opportunity", "opportunityid"), ("account", "accountid")],
    ("task", "ownerid"): [("systemuser", "systemuserid")],
    ("connection", "record1id"): [("opportunity", "opportunityid")],
    ("connection", "record2id"): [("contact", "contactid"), ("systemuser", "systemuserid")],
    ("contact", "parentcustomerid"): [("account", "accountid")],
    ("contact", "parentcontactid"): [("contact", "contactid")],
    ("team", "regardingobjectid"): [("opportunity", "opportunityid")],
}
for dot_key, targets in (_SCHEMA.get("lookups") or {}).items():
    if "." in dot_key:
        ent_k, col_k = dot_key.split(".", 1)
        LOOKUPS[(ent_k, col_k)] = [tuple(pair) for pair in (targets or []) if len(pair) == 2]

_ms_ent = ENTITY.get("milestones")
if _ms_ent:
    _ms_pk = PK.get(_ms_ent, _ms_ent + "id")
    _ms_f = _SCHEMA.get("milestone_fields") or {}
    _ms_opp_col = (_ms_f.get("opportunity_lookup") or "_opportunityid_value").strip("_")
    if _ms_opp_col.endswith("_value"):
        _ms_opp_col = _ms_opp_col[:-6]
    LOOKUPS.setdefault((_ms_ent, _ms_opp_col), [("opportunity", "opportunityid")])
    LOOKUPS.setdefault((_ms_ent, "ownerid"), [("systemuser", "systemuserid")])
    if _ms_pk not in [p for _, p in LOOKUPS.get(("task", "regardingobjectid"), [])]:
        LOOKUPS[("task", "regardingobjectid")] = [(_ms_ent, _ms_pk)] + LOOKUPS.get(("task", "regardingobjectid"), [])
    LOOKUPS[("team", "regardingobjectid")] = [(_ms_ent, _ms_pk)] + LOOKUPS.get(("team", "regardingobjectid"), [])
    if _ms_f.get("workload"):
        _wl_col = _ms_f["workload"].strip("_")
        if _wl_col.endswith("_value"):
            _wl_col = _wl_col[:-6]
        LOOKUPS.setdefault((_ms_ent, _wl_col), [])

_dt_ent = ENTITY.get("dealteams")
if _dt_ent:
    _dt_f = _SCHEMA.get("dealteam_fields") or {}
    for lk, tgt in ((_dt_f.get("opportunity_lookup"), ("opportunity", "opportunityid")), (_dt_f.get("user_lookup"), ("systemuser", "systemuserid"))):
        if lk:
            col = lk.strip("_")
            if col.endswith("_value"):
                col = col[:-6]
            LOOKUPS.setdefault((_dt_ent, col), [tgt])

LOOKUP_NAMES = {k[1] for k in LOOKUPS}
STATE = {"Open": 0, "Active": 0, "Completed": 1, "Won": 1, "Inactive": 1, "Canceled": 2, "Cancelled": 2, "Lost": 2}
_task_cat_field = ((_SCHEMA.get("task_fields") or {}).get("category") or _SCHEMA.get("task_category_field") or "category")
_task_cat_codes = _SCHEMA.get("task_category_codes") or _SCHEMA.get("task_categories") or {}
CHOICE_CODES = {"statecode": STATE}
if _task_cat_codes:
    CHOICE_CODES[_task_cat_field] = _task_cat_codes
NUMERIC = {"estimatedvalue", "actualvalue"}
for _nf in (
    (_SCHEMA.get("milestone_fields") or {}).get("monthly_usage"),
    (_SCHEMA.get("contact_fields") or {}).get("mail_interactions"),
    (_SCHEMA.get("contact_fields") or {}).get("meeting_interactions"),
):
    if _nf:
        NUMERIC.add(_nf)
STRINGS = {
    (_SCHEMA.get("account_fields") or {}).get("external_id") or "accountnumber",
    (_SCHEMA.get("opportunity_fields") or {}).get("number") or "opportunityid",
}
if (_SCHEMA.get("milestone_fields") or {}).get("number"):
    STRINGS.add(_SCHEMA["milestone_fields"]["number"])
OPS = {"eq": "=", "ne": "<>", "gt": ">", "ge": ">=", "lt": "<", "le": "<="}

STATS = {"statements": 0, "rows": 0}
_dead = {"why": None}

class _R:
    def __init__(self, p): self.payload = p
    def __getitem__(self, k): return self.payload[k]
    def get(self, k, d=None): return self.payload.get(k, d)

def _q(v):
    """A value as a SQL string literal (quotes doubled; control characters dropped)."""
    return "'" + re.sub(r"[\x00-\x08\x0b-\x1f]", "", str(v)).replace("'", "''") + "'"

def _ident(name):
    """Table and column names are never taken on trust: letters, digits and underscores only."""
    n = str(name or "").strip()
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}", n):
        raise CrmReadError(f"refusing to build a query with the name {n[:60]!r}")
    return n

def _val(f):
    v, t = f.get("value"), (f.get("valueType") or "").lower()
    if t in ("number", "int", "integer", "decimal") or isinstance(v, (int, float)) and not isinstance(v, bool):
        n = str(v).strip()
        if not re.fullmatch(r"-?\d+(\.\d+)?", n): raise CrmReadError(f"not a number: {n[:40]!r}")
        return n
    if isinstance(v, bool): return "1" if v else "0"
    return _q(v)

def _base(col):
    return _ident(col[1:-6] if col.startswith("_") and col.endswith("_value") else col)

def _result_file(txt):
    """Saved result file named in the tool's own preamble (never in row data), and only inside .mcp-results."""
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

def _parse(txt):
    p = _result_file(txt)
    if p:
        lines = [json.loads(l) for l in open(p) if l.strip()]
        return [dict(zip(lines[0], r)) for r in lines[1:]]
    ls = txt.splitlines()
    try: start = next(i for i, l in enumerate(ls) if l.startswith("cols are tab-separated")) + 1
    except StopIteration:
        # a one-column answer has no tab marker: a bare header line, one value per line, then "N rows"
        end = next((i for i, l in enumerate(ls) if re.match(r"^\d+ rows?$", l.strip())), None)
        if end is None or end < 1 or not re.match(r"^\w+$", ls[0].strip()): return []
        col = ls[0].strip(); out = []
        for l in ls[1:end]:
            v = l.rstrip("\n")
            if v == "-": v = None
            elif v.startswith("\\"): v = v[1:].replace("\\n", "\n").replace("\\t", "\t")
            out.append({col: v})
        return out
    # an optional "N rows x M cols ..." line may sit between the marker and the header
    while start < len(ls) and "\t" not in ls[start] and not re.match(r"^\w+$", ls[start].strip()): start += 1
    hdr = ls[start].split("\t"); out, consts = [], {}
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
            elif v.startswith("\\"): v = v[1:].replace("\\n", "\n").replace("\\t", "\t")
            d[k] = v
        out.append(d)
    for d in out:
        for k, v in consts.items(): d.setdefault(k, None if v == "-" else v)
    return out

def _num(v):
    if v is None or isinstance(v, (int, float)): return v
    m = re.search(r"-?\d+(?:\.\d+)?", str(v).replace(",", ""))
    if not m: return v
    x = m.group(0)
    return int(x) if re.fullmatch(r"-?\d+", x) else float(x)

def sql(statement):
    """Run one SELECT against the configured CRM SQL target; returns parsed rows. Stops all CRM SQL in this run after a refusal."""
    if not TARGET or str(TARGET).strip().startswith("<"):
        raise CrmReadError("crm.org / crm.sql_target is not configured in cc_config.json")
    if _dead["why"]: raise CrmReadError("CRM reads stopped earlier in this run: " + _dead["why"])
    try:
        txt = str(tools.ExecuteSql.ExecuteSql(sql=statement, target=TARGET).payload)
    except Exception as e:
        _dead["why"] = str(e)[:300]
        raise CrmReadError(str(e)[:400])
    STATS["statements"] += 1
    head = txt[:300].lower()
    if "cols are tab-separated" not in txt and ("refused" in head or "error" in head or "no further statement" in head):
        _dead["why"] = txt[:300]
        raise CrmReadError(txt[:400])
    rows = _parse(txt)
    STATS["rows"] += len(rows)
    return rows

def _fetch_to_query(fx):
    ent = re.search(r'<entity name="([a-z_]+)"', fx).group(1)
    top = re.search(r'<fetch[^>]*\btop="(\d+)"', fx)
    attrs = re.findall(r'<attribute name="([a-z_0-9]+)"', fx)
    sel = [("_" + a + "_value") if (ent, a) in LOOKUPS else a for a in attrs]
    filters = []
    for a, op, body in re.findall(r'<condition attribute="([a-z_0-9]+)" operator="([a-z-]+)"\s*>(.*?)</condition>', fx, re.S):
        vals = re.findall(r"<value>(.*?)</value>", body)
        filters.append({"column": a, "operator": op, "value": vals})
    for a, op, v in re.findall(r'<condition attribute="([a-z_0-9]+)" operator="([a-z-]+)" value="([^"]*)"\s*/>', fx):
        filters.append({"column": a, "operator": op, "value": v})
    return ent, sel, filters, int(top.group(1)) if top else 50

_pre = {}   # (entity, column, id, other-filters signature) -> rows read in one batched statement

def _sig(filters):
    return tuple(sorted((_base(f["column"]), (f.get("operator") or "eq").lower(), str(f.get("value")).lower()) for f in filters or []))

class _DV:
    can_write = False
    stats = STATS

    def prefetch(self, tableName, key, ids, select, extra=None, chunk=40, top=1000):
        """Read many records in a few IN (...) statements; later read_query calls filtering key = id (plus the same
        extra filters) are answered from memory instead of one statement each."""
        ent = ENTITY.get(tableName, tableName)
        if not ent:
            return
        ids = [str(i).lower() for i in dict.fromkeys(i for i in ids if i)]
        if not ids:
            return
        kb = _base(key); kout = key if key != kb else kb
        cols = select if kout in [c.strip() for c in select.split(",")] else select + "," + kout
        sig = _sig(extra)
        for i in range(0, len(ids), chunk):
            part = ids[i:i + chunk]
            got = self.read_query(tableName=tableName, filters=[{"column": key, "operator": "in", "value": part}] + list(extra or []), select=cols, top=top).payload["value"]
            if len(got) >= top: raise CrmReadError(f"prefetch of {tableName} hit the {top}-row cap; use smaller chunks")
            grp = {}
            for r in got: grp.setdefault(str(r.get(kout) or "").lower(), []).append(r)
            for x in part: _pre[(ent, kb, x, sig)] = grp.get(x, [])
        STATS["prefetched"] = STATS.get("prefetched", 0) + len(ids)

    def list_orgs(self, **kw):
        return _R({"value": [{"name": TARGET, "url": CRM_ORG_URL}] if TARGET else []})

    def read_query(self, tableName=None, orgName=None, filters=None, select=None, orderBy=None, top=None, fetchXml=None, **kw):
        if tableName in (_SCHEMA.get("entities") or {}) and not ENTITY.get(tableName):
            return _R({"value": []})
        if not fetchXml and filters:
            e0 = ENTITY.get(tableName, tableName)
            for i, f in enumerate(filters):
                if (f.get("operator") or "eq").lower() != "eq" or isinstance(f.get("value"), list): continue
                k = (e0, _base(f["column"]), str(f.get("value")).lower(), _sig(filters[:i] + filters[i + 1:]))
                if k in _pre:
                    STATS["cache_hits"] = STATS.get("cache_hits", 0) + 1
                    return _R({"value": [dict(r) for r in _pre[k][:int(top or 50)]]})
        if fetchXml:
            ent, cols, filters, top = _fetch_to_query(fetchXml)
        else:
            ent = ENTITY.get(tableName, tableName[:-1] if tableName and tableName.endswith("s") else tableName)
            cols = [c.strip() for c in (select or "").split(",") if c.strip()]
        ent = _ident(ent)
        pk = PK.get(ent, ent + "id")
        if pk not in cols: cols = [pk] + cols
        sel, joins, jmap = [], [], {}
        for c in cols:
            b = _base(c)
            sel.append(f"t.{b}")
            if c != b or b in LOOKUP_NAMES and (ent, b) in LOOKUPS:
                for tgt, tpk in LOOKUPS.get((ent, b), []):
                    a = f"j{len(joins) + 1}"
                    joins.append(f"LEFT JOIN {tgt} {a} ON t.{b} = {a}.{tpk}")
                    sel.append(f"{a}.{tpk} AS {a}_id")
                    jmap.setdefault(c if c != b else "_" + b + "_value", []).append((a + "_id", tgt))
        where = []
        for f in filters or []:
            col = _base(f["column"]); op = (f.get("operator") or "eq").lower(); v = f.get("value")
            if op == "in" or isinstance(v, list):
                where.append(f"t.{col} IN ({', '.join(_q(x) for x in v)})")
            elif op in ("null", "eq-null"):
                where.append(f"t.{col} IS NULL")
            elif op in ("not-null", "ne-null"):
                where.append(f"t.{col} IS NOT NULL")
            elif op == "like":
                where.append(f"t.{col} LIKE {_q(v)}")
            else:
                where.append(f"t.{col} {OPS.get(op, '=')} {_val(f)}")
        order = ""
        if orderBy:
            parts = []
            for p in str(orderBy).split(","):
                w = p.strip().split()
                parts.append(f"t.{_base(w[0])}" + (" DESC" if len(w) > 1 and w[1].lower() == "desc" else ""))
            order = " ORDER BY " + ", ".join(parts)
        top = max(1, min(int(top or 50), 5000))
        st = f"SELECT TOP {top} {', '.join(sel)} FROM {ent} t {' '.join(joins)}".rstrip()
        if where: st += " WHERE " + " AND ".join(where)
        st += order
        out = []
        for r in sql(st):
            d = {}
            for c in cols:
                b = _base(c); raw = r.get(b)
                is_lookup = c != b or (ent, b) in LOOKUPS
                if is_lookup:
                    key = "_" + b + "_value"
                    rid, label, target = None, raw, None
                    if isinstance(raw, dict):
                        rid, label, target = raw.get("id"), raw.get("label"), raw.get("target")
                    for alias, tgt in jmap.get(key, []):
                        jv = r.get(alias)
                        if isinstance(jv, dict): jv = jv.get("id")
                        if jv and not rid: rid, target = jv, tgt
                        elif jv and rid and str(jv).lower() == str(rid).lower() and not target: target = tgt
                    d[key] = rid; d[key + FV] = label; d[key + LN] = target
                    continue
                if isinstance(raw, dict) and "amount" in raw:
                    d[b] = raw.get("amount"); continue
                if isinstance(raw, dict) and "code" in raw:
                    d[b] = raw.get("code"); d[b + FV] = raw.get("label"); continue
                if b in CHOICE_CODES and isinstance(raw, str):
                    d[b] = CHOICE_CODES[b].get(raw, _num(raw)); d[b + FV] = raw; continue
                if b in NUMERIC: raw = _num(raw)
                elif isinstance(raw, str) and b != pk:
                    # small results come back as plain text: a choice column is then just its label. Callers read
                    # labels from the FormattedValue key, so always provide it (harmless for ordinary text columns).
                    d[b + FV] = raw
                if b in STRINGS and raw is not None and not isinstance(raw, str):
                    raw = str(int(raw)) if isinstance(raw, float) and raw.is_integer() else str(raw)
                d[b] = raw
            out.append(d)
        if top >= 50 and len(out) >= top:   # the caller asked for at most `top` rows and got exactly that many: there may be more
            STATS.setdefault("capped", []).append(f"{ent} (top {top})")
        return _R({"value": out})

    def fetch(self, **kw):
        return self.read_query(**kw)

    def update_record(self, **kw):
        raise CrmWriteUnavailable("CRM writes are disabled by default; make this change in CRM and the app confirms it at the next sync")

    def create_record(self, **kw):
        raise CrmWriteUnavailable("CRM writes are disabled by default; make this change in CRM and the app confirms it at the next sync")

DV = _DV()
