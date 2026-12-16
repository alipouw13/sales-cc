"""Copy Morning Briefing emails into NewsBriefings / NewsItems lists for the app's News page.
args: {"message_id": "<id>"} for one email, or {"days": N} to pick up every briefing in the Inbox from the last N days
(default 3), plus optional {"dry": true}. Never sends, moves or deletes mail. Idempotent: skips dates/items already stored."""
import sys, json, re, time, datetime; sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args
from sp_shim import SP
from cc_config import *
from news_parse import parse
import news_score as NS
_ctx = []
def score_fields(f):
    """Relevance and release status for a new story (skipped quietly if the scoring data cannot be read)."""
    try:
        if not _ctx: _ctx.append(NS.build_ctx(SP, SITE_ID, L, CFG))
        return NS.score(f, _ctx[0])
    except Exception as e:
        out.setdefault("score_errors", []).append(str(e)[:150]); return {}

SUBJ = CFG.get("news_subject", "Morning Briefing - Tech & Account News")  # subject of the daily briefing email
INBOX_SUFFIX = "AAAAAAEMAAA="
a = args() or {}
OPTAG = ("-" + str(a["op_tag"])) if a.get("op_tag") else ""  # retry tag after an interrupted save
out = {"briefings_added": [], "briefings_updated": [], "items_added": 0, "skipped": [], "errors": [], "warnings": []}

def sender_of(m):
    """The sender's address, lower-case ("" when it cannot be read). Display names are ignored."""
    f = m.get("from") or m.get("sender") or ""
    if isinstance(f, dict):
        e = f.get("emailAddress") if isinstance(f.get("emailAddress"), dict) else f
        f = e.get("address") or e.get("email") or ""
    f = str(f).strip()
    mm = re.search(r"<([^<>\s]+@[^<>\s]+)>\s*$", f)
    f = mm.group(1) if mm else f
    return f.lower() if re.fullmatch(r"[^@\s<>]+@[^@\s<>]+", f) else ""

def payload(r):
    p = getattr(r, "payload", r)
    if isinstance(p, str):
        try: p = json.loads(p)
        except Exception: pass
    return p

# 1. which emails
ids = []
if a.get("message_id"):
    ids = [a["message_id"]]
else:
    since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=int(a.get("days", 3)))).strftime("%Y-%m-%dT%H:%M:%SZ")
    r = tools.ExecuteSql.ExecuteSql(sql=f"SELECT TOP 200 id, subject, receivedDateTime, parentFolderId FROM messages WHERE sender = '{ME_EMAIL}' AND receivedDateTime >= '{since}' AND subject LIKE '%Morning Briefing%'")
    txt = str(payload(r))
    # The SQL answer is tab-separated with a header row; a column whose value is the same on every row is left out of
    # the table and reported once as "constant across all N rows: col=value" (so read columns by name, never position).
    cols, const, rows = None, {}, []
    for line in txt.splitlines():
        m = re.match(r"\s*constant across all \d+ rows?:\s*(.*)$", line)
        if m:
            for part in re.split(r",\s*(?=[A-Za-z]+=)", m.group(1)):
                if "=" in part:
                    k, v = part.split("=", 1); const[k.strip()] = v.strip()
            continue
        parts = line.split("\t")
        if cols is None and parts and parts[0].strip() == "id":
            cols = [c.strip() for c in parts]; continue
        if cols and len(parts) == len(cols) and parts[0].startswith("AAMk"):
            rows.append(dict(zip(cols, parts)))
    for row in rows:
        row = {**const, **row}
        subj_txt = row.get("subject") or ""
        if SUBJ in subj_txt or "Morning Briefing" in subj_txt:
            ids.append((row["id"], subj_txt, row.get("parentFolderId") or ""))
    # prefer the Inbox copy, one per subject
    best = {}
    for i, s, f in ids:
        if s not in best or f.strip().endswith(INBOX_SUFFIX): best[s] = i
    ids = list(best.values())
out["emails_found"] = len(ids)
if not ids: out["warnings"].append("No morning briefing email found in the window - check that the briefing is still being sent.")

# 2. existing rows
B = SP.ListListItems(site_id=SITE_ID, list_id=L["NewsBriefings"]).payload["value"]
I = SP.ListListItems(site_id=SITE_ID, list_id=L["NewsItems"]).payload["value"]
by_date = {x["fields"].get("BriefingDate"): x for x in B}
have_keys = {x["fields"].get("ItemKey") for x in I}
acc = [x for x in SP.ListListItems(site_id=SITE_ID, list_id=L["Accounts"]).payload["value"]
       if (x["fields"].get("Book") or "My book") == "My book"
       and not x["fields"].get("MergedInto")
       and (x["fields"].get("HandoffStatus") or "") != "Handed off"]

# short names the briefing uses for an account -> the account's name with spaces and punctuation removed, lower case
# (settings: news.account_aliases, e.g. {"acme": "acmeinsurancegroup"}). No customer names live in this script.
ALIASES = {str(k).lower(): str(v).lower() for k, v in ((CFG.get("news") or {}).get("account_aliases") or {}).items()}
STOP = {"the", "of", "and", "inc", "group", "company", "corp", "corporation", "holdings", "co", "ltd", "llc", "plc", "na", "us", "usa"}
def _col(s): return re.sub(r"[^a-z0-9]", "", (s or "").lower())
ACC_TITLE = {int(x["id"]): (x["fields"].get("Title") or "").strip() for x in acc}
ACC = [(int(x["id"]), _col(x["fields"].get("Title"))) for x in acc]
def account_ref(name):
    if not name: return None
    base = re.sub(r"\s*\(.*?\)", "", name)
    words = [w for w in re.sub(r"[^a-z0-9 ]", " ", base.lower()).split() if w not in STOP]
    cands = [_col(base)] + ([words[0]] if words and len(words[0]) >= 3 else []) + [ALIASES[k] for k in ALIASES if k == _col(base) or (words and k == words[0])]
    for c in cands:
        hits = sorted({i for i, t in ACC if c and (t == c or (len(c) >= 3 and t.startswith(c)) or (len(c) >= 5 and c in t))})
        if len(hits) == 1: return hits[0]
    return None

# 3. parse + write
def _cap(v, n=3900):
    v = v or ""
    return v if len(v) <= n else v[:n - 20].rstrip() + "\n[... shortened]"
for mid in ids:
    try:
        m = payload(tools.outlook_deferred.GetMessage(message_id=mid))
        subj = m.get("subject") or ""
        if (SUBJ not in subj and "Morning Briefing" not in subj) or sender_of(m) != ME_EMAIL:   # exact address match; a missing sender fails closed
            out["skipped"].append(subj[:80] + " (not a briefing from the owner)"); continue
        p = parse(subj, (m.get("body") or {}).get("content") or "")
        if not p["date"]: out["skipped"].append(subj[:80] + " (no date)"); continue
        if not p["items"] and not p["no_news"]:
            # layout not recognised: store nothing so the next run (or the 5 PM backstop) retries, and say so loudly
            out["errors"].append(f"{p['date']}: no stories found in the email (layout not recognised); nothing stored, will retry"); continue
        bf = {"Title": "Morning Briefing - " + p["day_label"], "BriefingDate": p["date"], "DayLabel": p["day_label"],
              "Intro": p["intro"][:2000], "Takeaways": _cap("\n".join(p["takeaways"])), "NoMaterialNews": p["no_news"],
              "NotesGaps": _cap("\n".join(p["notes"])), "ItemCount": len(p["items"]), "MessageId": mid,
              "WebLink": m.get("webLink") or "", "Book": "My book"}
        if a.get("dry"):
            out["briefings_added"].append({"date": p["date"], "items": len(p["items"]), "takeaways": len(p["takeaways"]),
                                           "sections": sorted({i["section"] for i in p["items"]}),
                                           "accounts": sorted({f"{i['account']}->{account_ref(i['account'])}" for i in p["items"] if i["account"]})})
            continue
        ex = by_date.get(p["date"])
        if ex:
            bid = int(ex["id"])
            ch = {k: v for k, v in bf.items() if k not in ("MessageId", "WebLink") and (ex["fields"].get(k) or "") != v and v not in ("", None)}
            if ch:
                SP.UpdateListItem(site_id=SITE_ID, list_id=L["NewsBriefings"], item_id=str(bid), fields=ch); out["briefings_updated"].append(p["date"])
        else:
            r = payload(SP.CreateListItems(site_url=SITE, operation_id=f"news-b-{p['date']}{OPTAG}", items=[{"list_id": L["NewsBriefings"], "fields": bf}]))
            bid = int(r["results"][0]["itemId"]); out["briefings_added"].append(p["date"])
        new = []
        for it in p["items"]:
            if it["key"] in have_keys: continue
            ar = account_ref(it["account"])
            if it["section"] == "Account" and not ar:
                continue
            acct_label = ACC_TITLE.get(ar, it["account"]) if ar else it["account"]
            f = {"Title": (it["headline"] or it["summary"][:120])[:250], "BriefingDate": p["date"], "Section": it["section"],
                 "AccountName": acct_label, "Summary": _cap(it["summary"]), "WhyItMatters": _cap(it["why"]), "Links": _cap("\n".join(it["links"])),
                 "Position": it["position"], "ItemKey": it["key"], "BriefingRef": bid, "Book": "My book"}
            if ar: f["AccountRef"] = ar
            f.update(score_fields(f))
            new.append({"list_id": L["NewsItems"], "fields": f}); have_keys.add(it["key"])
        for k in range(0, len(new), 20):
            SP.CreateListItems(site_url=SITE, operation_id=f"news-i-{p['date']}-{k}{OPTAG}", items=new[k:k + 20])
        out["items_added"] += len(new)
    except Exception as e:
        out["errors"].append(f"{mid[-20:]}: {str(e)[:300]}")
out["stats"] = SP.stats
set_result(out)
