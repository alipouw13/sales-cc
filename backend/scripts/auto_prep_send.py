"""Save prep briefs to MeetingPrep-<suffix> and email each one to the OWNER ONLY (one email per meeting).
args: {"file": "working/autoprep/briefs_<day>.json"}  -> a JSON list of briefs:
  {"mode": "auto"|"refine", "calendar_id", "MeetingKey", "Title", "MeetingDate": "Nov 11, 2026", "MeetingTime": "9:00 AM",
   "when": "Wed Nov 11, 9:00 AM", "Attendees": "one per line", "Brief": "markdown-ish text (CAPS headings, - bullets)",
   "Links": "Title | URL per line", "ContextNeeded": ["question", ...], "AccountRef", "OpportunityRef",
   "prep_id" (existing MeetingPrep row, optional), "revision" (existing, optional),
   refine only: "request_id", "focus", "summary"}
Never emails anyone but the owner; skips a send when Sent Items already has the same subject in the last 12 hours."""
import sys, json, os, re, datetime as dt
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args, log
from zoneinfo import ZoneInfo
from sp_shim import SP
from cc_config import *
from mail_html import convert, md_escape
from guard import owner_mailbox_problem
A = args() or {}
items = json.load(open(A["file"]))
TZ = ZoneInfo(OWNER.get("timezone", "America/New_York"))
now = dt.datetime.now(TZ)
stamp = now.strftime("%b %-d, %Y %-I:%M %p")
today = now.strftime("%b %-d, %Y")
TO = [ME_EMAIL]  # hard rule: the owner only (never taken from the briefs file)
MAILBOX_PROBLEM = None if A.get("dry") else owner_mailbox_problem()   # refuse to send unless owner.email is the signed-in mailbox
CTX_HEAD = "NEEDS MORE CONTEXT"

def md_brief(text):
    out = []
    for ln in (text or "").splitlines():
        s = ln.rstrip()
        head, _, rest = s.partition("(")
        if s and head.strip() and head.upper() == head and re.search(r"[A-Z]{3}", head) and not s.startswith("-") and len(s) < 80:
            out += ["", f"**{s.strip()}**", ""]
        else:
            out.append(s)
    return "\n".join(out)

def md_links(text):
    res = []
    for ln in (text or "").splitlines():
        if "|" in ln:
            t, u = ln.rsplit("|", 1); t, u = t.strip(), u.strip()
            if re.fullmatch(r"https://[^\s\"'<>()]+", u): res.append(f"- [{md_escape(t)}]({u})")
    return res

def sent_recently(subject):
    """Already in Sent Items in the last 12 hours? (Graph, so the SQL allowance is kept for CRM reads.)"""
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        p = tools.graph.QueryGraph(path="/me/mailFolders/sentitems/messages", description="Checking Sent Items for a duplicate",
            query_params={"$filter": f"sentDateTime ge {since} and subject eq '{subject.replace(chr(39), chr(39) * 2)}'", "$top": "1", "$select": "id"}).payload
        return bool(isinstance(p, dict) and p.get("value"))
    except Exception as e:
        log(f"sent check failed: {e}"); return False

results = []
os.makedirs("working/autoprep/mail", exist_ok=True)
for i, b in enumerate(items):
    mode = b.get("mode", "auto")
    qs = [q for q in (b.get("ContextNeeded") or []) if q.strip()][:4]
    brief_core = re.sub(r"^\s*" + CTX_HEAD + r".*?(\n\s*\n|$)", "", b.get("Brief") or "", flags=re.S).strip()
    stored = (CTX_HEAD + "\n" + "\n".join(f"- {q}" for q in qs) + "\n\n" if qs else "") + brief_core
    rev = int(float(b.get("revision") or 0)) + 1 if mode == "refine" else max(1, int(float(b.get("revision") or 0)) or 1)
    fields = {"Title": (b["Title"] or "Meeting")[:250], "MeetingDate": b.get("MeetingDate"), "MeetingTime": b.get("MeetingTime"),
              "Attendees": b.get("Attendees") or "", "Brief": stored, "Links": b.get("Links") or "", "PreparedOn": today,
              "MeetingKey": b.get("MeetingKey"), "ContextNeeded": "\n".join(qs), "Revision": rev,
              "PrepSource": "Refined" if mode == "refine" else ("Auto" if not b.get("prep_id") else "Auto (reused brief)"),
              "CalendarRef": b.get("calendar_id")}
    if mode == "refine": fields["LastAsk"] = (b.get("focus") or "")[:2000]
    for k in ("AccountRef", "OpportunityRef"):
        if b.get(k): fields[k] = int(float(b[k]))
    subject = f"Prep{' (updated)' if mode == 'refine' else ''}: {b['Title']} – {b['when']}"
    r = {"title": b["Title"], "subject": subject, "context_questions": len(qs)}
    # 1) email (owner only)
    lines = []
    if mode == "refine":
        lines.append(f"Updated brief for your ask: “{(b.get('focus') or '').strip()[:300]}”" if (b.get("focus") or "").strip() else "Updated brief, as you asked.")
    else:
        lines.append("Your prep brief for this meeting, sent automatically.")
    lines.append("")
    if qs:
        lines += ["**I need more context for this one**", ""] + [f"- {q}" for q in qs] + ["",
                  "Answer these in the app: Calendar page, open this meeting, type your answers or a specific ask in the prep box and choose Update the brief. I'll refresh it and email you again.", ""]
    else:
        lines += ["Want it sharper? On the app's Calendar page, open this meeting and add a specific ask or more context. I'll update the brief and email you again.", ""]
    if b.get("Attendees"):
        lines += ["**Who's attending**", ""] + [f"- {a}" for a in (b["Attendees"] or "").splitlines() if a.strip()] + [""]
    lines += [md_brief(brief_core), ""]
    lk = md_links(b.get("Links"))
    if lk: lines += ["**References**", ""] + lk + [""]
    lines += ["Links:", "", f"- [SE Account Command Center]({APP_URL})"]
    html = convert("\n".join(lines))
    fp = f"working/autoprep/mail/{now.strftime('%Y%m%d%H%M')}_{i}.html"
    open(fp, "w").write(html)
    if A.get("dry"):
        r["email"] = "dry run – not sent"; r["html"] = fp; results.append(r); continue
    if MAILBOX_PROBLEM:
        r["email"] = f"FAILED: not sent – {MAILBOX_PROBLEM}"
    elif sent_recently(subject):
        r["email"] = "skipped – already sent in the last 12 hours"
    else:
        try:
            tools.outlook.SendEmailWithAttachments(to=TO, subject=subject, body_file_path=fp, content_type="HTML")
            r["email"] = "sent"; fields["EmailedOn"] = stamp
        except Exception as e:
            r["email"] = f"FAILED: {str(e)[:200]}"
    # 2) save the brief
    try:
        if b.get("prep_id"):
            SP.UpdateListItem(site_id=SITE_ID, list_id=L["MeetingPrep"], item_id=str(int(b["prep_id"])), fields=fields); r["prep_id"] = int(b["prep_id"])
        else:
            import time as _t
            for _a in range(3):
                res = SP.CreateListItems(site_url=SITE, operation_id=f"autoprep-{(b.get('MeetingKey') or b['Title'])[-60:]}-{rev}-{_a}", items=[{"list_id": L["MeetingPrep"], "fields": fields}])
                p = getattr(res, "payload", res)
                x = (p.get("results") or [{}])[0] if isinstance(p, dict) else {}
                r["prep_id"] = int(x.get("itemId") or 0)
                if r["prep_id"]: break
                r["save"] = f"retrying: {str(x)[:150]}"
                _t.sleep(int(x.get("retryAfter") or 60) + 3)
            if r["prep_id"]: r.pop("save", None)
    except Exception as e:
        r["save"] = f"FAILED: {str(e)[:200]}"
    # 3) close the app request (refine / Help me prep)
    if b.get("request_id"):
        ok = r.get("email") == "sent" or r["email"].startswith("skipped")
        upd = {"RequestStatus": "Sent" if ok else "Failed", "Summary": (b.get("summary") or "")[:500] if ok else f"The brief was saved but the email could not be sent: {r['email']}"}
        if ok: upd["SentOn"] = stamp
        if r.get("prep_id"): upd["PrepRef"] = r["prep_id"]
        try: SP.UpdateListItem(site_id=SITE_ID, list_id=L["PrepRequests"], item_id=str(int(b["request_id"])), fields=upd)
        except Exception as e: r["request"] = f"FAILED: {str(e)[:200]}"
    results.append(r)
set_result(results)
