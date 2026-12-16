"""The ONE way the automations send email: to the owner's own mailbox, nobody else.
args: {"subject": "SE end of day – Mon Nov 16", "md_file": "working/eod/2026-11-16/eod.md"}
      optional: "dedupe_hours": 12 (skip when Sent Items already has this subject in that window), "dry": true
The recipient is never an argument: it is owner.email from the settings, and the send is refused unless that address is
the mailbox this session is signed in to. Passing "to", "cc" or "bcc" is refused. The body is the markdown file rendered
as Calibri 11pt with every link on its own bullet. Customer and colleague emails never go through here: those are
Outlook drafts created by the reply runbook and the handoff script, and the owner sends them."""
import datetime as dt, os, re, sys, time
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args, log
from cc_config import ME_EMAIL
from guard import owner_mailbox_problem
from mail_html import convert

A = args() or {}
if any(A.get(k) for k in ("to", "cc", "bcc", "recipients")):
    set_result({"email": "refused", "reason": "This script only ever emails the owner; it takes no recipients."}); raise SystemExit(0)
subject = re.sub(r"[\r\n]+", " ", str(A.get("subject") or "")).strip()[:250]
src = A.get("md_file") or ""
if not subject or not src or not os.path.isfile(src) or not src.endswith((".md", ".markdown", ".txt")):
    set_result({"email": "refused", "reason": 'Pass {"subject": ..., "md_file": "<markdown file in the workspace>"}.'}); raise SystemExit(0)
problem = owner_mailbox_problem()
if problem:
    set_result({"email": "refused", "reason": f"Not sent: {problem}. Fix owner.email in cc_config.json."}); raise SystemExit(0)

def sent_recently(hours):
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        p = tools.graph.QueryGraph(path="/me/mailFolders/sentitems/messages", description="Checking Sent Items for a duplicate",
            query_params={"$filter": f"sentDateTime ge {since} and subject eq '{subject.replace(chr(39), chr(39) * 2)}'", "$top": "1", "$select": "id"}).payload
        return bool(isinstance(p, dict) and p.get("value"))
    except Exception as e:
        log(f"duplicate check failed (sending anyway): {str(e)[:150]}"); return False

os.makedirs("working/mail", exist_ok=True)
html_path = f"working/mail/{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d%H%M%S')}.html"
open(html_path, "w").write(convert(open(src).read()))
if A.get("dry"):
    set_result({"email": "dry run – not sent", "to": ME_EMAIL, "subject": subject, "html": html_path}); raise SystemExit(0)
hours = float(A.get("dedupe_hours", 12))
if hours > 0 and sent_recently(hours):
    set_result({"email": "skipped – already sent", "subject": subject}); raise SystemExit(0)
err = ""
for attempt in range(3):
    try:
        tools.outlook.SendEmailWithAttachments(to=[ME_EMAIL], subject=subject, body_file_path=html_path, content_type="HTML")
        set_result({"email": "sent", "to": ME_EMAIL, "subject": subject}); raise SystemExit(0)
    except SystemExit:
        raise
    except Exception as e:
        err = str(e)[:300]
        if "label" not in err.lower() and "429" not in err and "throttl" not in err.lower() and "503" not in err: break
        time.sleep(25)   # "sensitivity label still updating" and throttling clear on their own
set_result({"email": "failed", "subject": subject, "error": err, "next": "Nothing was sent. Run this again later; the duplicate check prevents a double send."})
