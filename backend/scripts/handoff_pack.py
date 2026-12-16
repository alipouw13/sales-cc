"""Account handoff. args {"row": <HandoffRequests item ID>}   (test without side effects: {"dry_run": true, "account": <Accounts item ID>})
Kind "Handoff": builds two files from the app lists and saves them to the site's Account Handoffs folder:
  - a Word brief for a person to read (deal status, stakeholders, open follow-ups, recent calls, usage, CRM checklist);
  - a data pack (JSON) the new owner's own Command Center imports with handoff_import.py, so stakeholders and their buying
    roles, call notes and open follow-ups arrive in their app instead of being retyped.
It then creates an Outlook DRAFT to the new owner with both files attached (never sent: the owner reviews and sends it) and
marks the account Handed off so the backend stops syncing it. Kind "Take back": clears the handoff so the account syncs
again. Never writes to CRM. The request must have been created by the owner, and the new owner must be a colleague
(same email domain) unless handoff.allow_external_recipients is true in the settings."""
import datetime, json, os, re, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, args
from sp_shim import SP as sp
from cc_config import CFG, ME, ME_EMAIL, OWNER_DOMAIN, SITE, SITE_ID, L, DRIVE_ID, APP_URL, OWNER, DEMO_BOOK, CRM_LABEL, ACTIVITY_LABEL, APP_TITLE, crm_link
from guard import created_by_owner, is_email, who
from zoneinfo import ZoneInfo
import mail_html
from mail_html import md_escape

A = args() or {}
DRY = bool(A.get("dry_run"))
ROW = int(A.get("row") or 0)
now = datetime.datetime.now(ZoneInfo(OWNER["timezone"]))
TODAY = f"{now.strftime('%b')} {now.day}, {now.year}"

def items(name):
    return [dict(x["fields"], _id=int(x["id"])) for x in sp.ListListItems(site_id=SITE_ID, list_id=L[name])["value"]]
def num(v):
    try: return int(float(v))
    except Exception: return None
def upd(name, iid, f): sp.UpdateListItem(site_id=SITE_ID, list_id=L[name], item_id=str(iid), fields=f)
def money(v):
    try: v = float(v)
    except Exception: return "value not set"
    if v <= 0: return "value not set"
    return f"${v/1e6:.2f}M" if v >= 1e6 else f"${v/1e3:.0f}K"
def dval(s):
    for fmt in ("%b %d, %Y", "%b %d %Y"):
        try: return datetime.datetime.strptime(str(s).strip(), fmt)
        except Exception: pass
    return datetime.datetime.min

req = ({"_id": 0, "AccountRef": A.get("account"), "Kind": "Handoff", "ToName": "Test Recipient", "ToEmail": "", "RequestStatus": "Requested"} if DRY
       else next((r for r in items("HandoffRequests") if r["_id"] == ROW), None))
if DRY: upd = lambda *a, **k: None
if not req: raise SystemExit(f"Handoff request {ROW} not found")
if (req.get("RequestStatus") or "") not in ("Requested", "Building"):
    set_result({"skipped": f"request {ROW} is {req.get('RequestStatus')}"}); raise SystemExit(0)
if not DRY and not created_by_owner(req):
    upd("HandoffRequests", ROW, {"RequestStatus": "Failed", "Summary": f"Ignored: this handoff request was not created by you ({who(req)}). Nothing was built, drafted or changed."[:250]})
    set_result({"error": "handoff request not created by the owner", "row": ROW}); raise SystemExit(0)
acct_id = num(req.get("AccountRef"))
accts = items("Accounts")
acct = next((a for a in accts if a["_id"] == acct_id), None)
if not acct:
    upd("HandoffRequests", ROW, {"RequestStatus": "Failed", "Summary": "Account not found in the app"}); raise SystemExit(0)
if (acct.get("Book") or "") == DEMO_BOOK and not DRY:
    upd("HandoffRequests", ROW, {"RequestStatus": "Failed", "Summary": "Demo accounts can't be handed off"}); raise SystemExit(0)
upd("HandoffRequests", ROW, {"RequestStatus": "Building"})
# If anything below stops the script, the request is marked Failed (with the reason) and the account's interim
# "Handing off" label is cleared, so nothing is left half-done and the app offers Hand off again.
import atexit
_state = {"done": False, "err": ""}
_old_hook = sys.excepthook
def _hook(t, v, tb):
    _state["err"] = f"{t.__name__}: {str(v)[:200]}"; _old_hook(t, v, tb)
sys.excepthook = _hook
def _reset_account():
    try:
        if (acct.get("HandoffStatus") or "") == "Handing off": upd("Accounts", acct_id, {"HandoffStatus": "", "HandoffTo": ""})
    except Exception: pass
@atexit.register
def _fail_if_unfinished():
    if _state["done"] or DRY: return
    try:
        upd("HandoffRequests", ROW, {"RequestStatus": "Failed", "Summary": ("The handoff stopped part-way" + (f" ({_state['err']})" if _state["err"] else "") + ". The account was NOT marked handed off. Click Hand off account to try again.")[:500]})
    except Exception: pass
    _reset_account()
def finish(fields):
    """Close the request row and remember that this run ended deliberately."""
    upd("HandoffRequests", ROW, fields); _state["done"] = True
ids = {acct_id} | {a["_id"] for a in accts if num(a.get("MergedInto")) == acct_id}
name = acct.get("Title") or "Account"

if (req.get("Kind") or "Handoff") == "Take back":
    upd("Accounts", acct_id, {"HandoffStatus": "", "HandoffTo": "", "HandoffOn": ""})
    finish({"RequestStatus": "Done", "CompletedOn": TODAY, "Summary": f"{name} is back in your book; it syncs again from the next run."})
    set_result({"summary": f"{name} taken back"}); raise SystemExit(0)

to_name, to_email = re.sub(r"\s+", " ", (req.get("ToName") or "")).strip()[:120], (req.get("ToEmail") or "").strip().lower()
if to_email and not DRY:
    external_ok = (CFG.get("handoff") or {}).get("allow_external_recipients") is True
    if not is_email(to_email) or (to_email.split("@")[-1] != OWNER_DOMAIN and not external_ok):
        finish({"RequestStatus": "Failed", "Summary": f"The new owner's email must be a valid @{OWNER_DOMAIN} address (handoffs go to colleagues only). Nothing was built or drafted; correct it in the app and try again."})
        _reset_account()
        set_result({"error": "recipient is not a colleague address", "row": ROW}); raise SystemExit(0)
in_acct = lambda r: num(r.get("AccountRef")) in ids
opps = [o for o in items("Opportunities") if in_acct(o)]
opp_ids = {o["_id"] for o in opps}
mss = [m for m in items("Milestones") if num(m.get("OpportunityRef")) in opp_ids and (m.get("Status") or "") not in ("Completed", "Cancelled")]
tasks = [t for t in items("Activities") if in_acct(t)]
people = [p for p in items("People") if in_acct(p)]
notes = sorted([n for n in items("Notes") if in_acct(n)], key=lambda n: dval(n.get("NoteDate")), reverse=True)
follow = [f for f in items("FollowUps") if in_acct(f) and (f.get("FollowStatus") or "Open") != "Done" and not str(f.get("ItemKey") or "").startswith(("group|", "dissolved|"))]
cons = sorted([c for c in items("Consumption") if in_acct(c)], key=lambda c: num(c.get("WeekOrder")) or 0)
spikes = [s for s in items("Spikes") if in_acct(s) and (s.get("Status") or "") != "Customer contacted"]
sugg = [s for s in items("Suggestions") if in_acct(s) and (s.get("SuggestionStatus") or "") in ("New", "Approved")]
try:   # account memory: only facts marked handoff-safe and not private
    mems = [m for m in items("AccountMemory") if in_acct(m) and (m.get("Status") or "Active") == "Active"
            and m.get("HandoffSafe") and not m.get("Private")] if "AccountMemory" in L else []
except Exception:
    mems = []
mems.sort(key=lambda m: (not m.get("Pinned"), -(num(m.get("LastSeenKey")) or 0)))

ROLE_ORDER = {"Economic Buyer": 0, "Champion": 1, "Technical Decision Maker": 2, "Influencer": 3, "Coach": 4, "Blocker": 5, "End User": 6}
people.sort(key=lambda p: (ROLE_ORDER.get(p.get("BuyingRole") or "", 9), p.get("Title") or ""))
open_tasks = [t for t in tasks if (t.get("TaskStatus") or "") == "Open"]
mine_ms = [m for m in mss if ME in (m.get("Owners") or "")]
mine_opps = [o for o in opps if ME in (o.get("Team") or "")]
pipe = sum(float(o.get("DealValue") or 0) for o in opps)

# ---------- Word brief
from docx import Document
from docx.shared import Pt
doc = Document()
st = doc.styles["Normal"]; st.font.name = "Calibri"; st.font.size = Pt(11)
doc.add_heading(f"Account handoff: {name}", 0)
doc.add_paragraph(f"From {ME} to {to_name or '[new owner]'}{f' ({to_email})' if to_email else ''} · prepared {TODAY}")
if req.get("Notes"): doc.add_paragraph(f"Note from {ME.split()[0]}: {req['Notes']}")
doc.add_heading("At a glance", 1)
for line in [f"{len(opps)} open opportunities" + (f", {money(pipe)} total value" if pipe > 0 else f" (deal values not set in {CRM_LABEL})"), f"{len(mss)} open milestones ({len(mine_ms)} with {ME} on the team)",
             f"{len(people)} mapped stakeholders", f"{len(follow)} open follow-ups and next steps", f"{len(open_tasks)} open {ACTIVITY_LABEL}",
             (f"Latest usage: {cons[-1].get('Title')} ${float(cons[-1].get('UsageK') or 0):,.1f}K" if cons else "No usage data in the app")]:
    doc.add_paragraph(line, style="List Bullet")
if mems:
    doc.add_heading("What to know (account memory)", 1)
    for m in mems[:30]:
        p = doc.add_paragraph(style="List Bullet")
        p.add_run(f"{m.get('Kind') or 'Context'}: ").bold = True
        p.add_run(f"{m.get('Detail') or m.get('Title')}" + (f" (last seen {m.get('LastSeen')})" if m.get("LastSeen") else ""))
doc.add_heading("Opportunities and milestones", 1)
for o in sorted(opps, key=lambda o: -float(o.get("DealValue") or 0)):
    p = doc.add_paragraph(style="List Bullet")
    p.add_run(o.get("Title") or "").bold = True
    lnk = crm_link("opportunity", o["CrmGuid"]) if o.get("CrmGuid") else ""
    p.add_run(f" - {o.get('Stage') or 'stage n/a'}, {money(o.get('DealValue'))}, close {o.get('CloseDate') or 'n/a'}" + (f" · {CRM_LABEL} {lnk}" if lnk else ""))
    for m in [m for m in mss if num(m.get("OpportunityRef")) == o["_id"]]:
        doc.add_paragraph(f"{m.get('Title')} - {m.get('Status')}, due {m.get('Due') or 'n/a'}, {m.get('Workload') or ''}; team: {m.get('Owners') or 'n/a'}", style="List Bullet 2")
doc.add_heading("Stakeholders", 1)
if people:
    t = doc.add_table(rows=1, cols=5); t.style = "Light List Accent 1"
    for i, h in enumerate(["Name", "Title", "Email", "Buying role", "Last interaction"]): t.rows[0].cells[i].text = h
    for p in people:
        c = t.add_row().cells
        c[0].text = p.get("Title") or ""; c[1].text = p.get("JobTitle") or ""; c[2].text = p.get("Email") or ""; c[3].text = p.get("BuyingRole") or "Unknown"; c[4].text = str(p.get("LastInteraction") or "")
else:
    doc.add_paragraph("No stakeholders mapped yet.")
doc.add_heading("Open follow-ups and next steps", 1)
for f in sorted(follow, key=lambda f: dval(f.get("Due"))) or []:
    doc.add_paragraph(f"{f.get('Title')} ({f.get('Kind') or 'item'}{', due ' + f['Due'] if f.get('Due') else ''})", style="List Bullet")
if not follow: doc.add_paragraph("None open.")
doc.add_heading(f"Open {ACTIVITY_LABEL}", 1)
for t_ in open_tasks: doc.add_paragraph(f"{t_.get('Title')} - {t_.get('TaskCategory') or ''}, due {t_.get('Due') or 'n/a'}", style="List Bullet")
if not open_tasks: doc.add_paragraph("None open.")
doc.add_heading("Recent calls", 1)
for n in notes[:5]:
    p = doc.add_paragraph(style="List Bullet"); p.add_run(f"{n.get('NoteDate') or ''} - {n.get('Title')}").bold = True
    if n.get("Body"): p.add_run(f": {n['Body']}")
    for tk in [x.strip() for x in (n.get("Takeaways") or "").split("\n") if x.strip()][:4]:
        doc.add_paragraph(tk, style="List Bullet 2")
if not notes: doc.add_paragraph("No call notes in the app.")
doc.add_heading("Usage & revenue", 1)
if cons:
    for c in cons[-6:]: doc.add_paragraph(f"{c.get('Title')}: ${float(c.get('UsageK') or 0):,.1f}K", style="List Bullet")
    for s in spikes: doc.add_paragraph(f"Open spike: {s.get('Week')} {s.get('Title')} (+{s.get('ChangePct')}%) - {s.get('Status')}", style="List Bullet")
else:
    doc.add_paragraph("No usage data in the app for this account.")
if sugg:
    doc.add_heading(f"Suggested {CRM_LABEL} updates not yet applied", 1)
    for s in sugg: doc.add_paragraph(f"{s.get('Kind')}: {s.get('Title')}" + (f" (approved, waiting to be made in {CRM_LABEL})" if s.get("SuggestionStatus") == "Approved" else " (not reviewed)"), style="List Bullet")
doc.add_heading(f"{CRM_LABEL} handoff checklist (manual)", 1)
doc.add_paragraph(f"The app does not change {CRM_LABEL} ownership. Do these in {CRM_LABEL}:")
for o in mine_opps: doc.add_paragraph(f"Add {to_name or 'the new owner'} to the deal team on {o.get('Title')}, then remove {ME} when ready", style="List Bullet")
for m in mine_ms: doc.add_paragraph(f"Add {to_name or 'the new owner'} to the milestone team on {m.get('Title')}, then remove {ME}", style="List Bullet")
for t_ in open_tasks: doc.add_paragraph(f"Reassign or close the activity {t_.get('Title')}", style="List Bullet")
doc.add_paragraph(f"Introduce the new owner to the champion and economic buyer, and update the account team in {CRM_LABEL}.", style="List Bullet")
pages = sorted([g for g in (items("NotebookPages") if "NotebookPages" in L else []) if in_acct(g) and str(g.get("UseInPrep")).lower() in ("true", "1", "yes")],
               key=lambda g: num(g.get("PageDateKey")) or 0, reverse=True)[:15]
if pages:
    # handoff audience rule (Dec 7 2026): the owner's own notebook text stays private; list the pages so the new owner can ask
    doc.add_heading("Notebook pages (ask the owner for the notes)", 1)
    for g in pages: doc.add_paragraph(f"{g.get('PageDate') or ''} - {g.get('Title')}", style="List Bullet")
try:   # what the customer has already been sent, so the new owner does not repeat it
    shared = [r for r in items("ReplyRequests") if in_acct(r) and (r.get("ReplyStatus") or "") == "Sent"]
except Exception:
    shared = []
if shared:
    doc.add_heading("Already shared with the customer", 1)
    for r in shared[-15:]: doc.add_paragraph(f"{r.get('SentOn') or r.get('DraftedOn') or ''} - {r.get('Thread') or r.get('Title')}", style="List Bullet")
os.makedirs("working/handoffs", exist_ok=True)
safe = re.sub(r"[^A-Za-z0-9]+", "-", name).strip("-")[:60] or "account"
stamp_ = now.strftime("%Y-%m-%d %H%M")
fname = f"Handoff - {safe} - {stamp_}.docx"
path = f"working/handoffs/{fname}"
doc.save(path)

# ---------- data pack for the new owner's own Command Center (handoff_import.py reads it)
def keep(row, keys): return {k: row.get(k) for k in keys if row.get(k) not in (None, "")}
people_all = [p_ for p_ in items("People") if in_acct(p_)]
pid = {p_["_id"] for p_ in people_all}
links = [l_ for l_ in items("InfluenceLinks") if in_acct(l_) and num(l_.get("FromRef")) in pid and num(l_.get("ToRef")) in pid]
call_ids = {n["_id"] for n in notes[:60]}
ext_id = num(acct.get("ExternalAccountId"))
pack = {
    "format": "account-command-center-handoff", "version": 1, "exported_on": now.strftime("%Y-%m-%d"),
    "from": {"name": ME, "email": ME_EMAIL}, "to": {"name": to_name, "email": to_email},
    "note": (req.get("Notes") or "")[:4000],
    "account": {"name": name, "external_id": ext_id, **keep(acct, ["Segment", "Seller", "Specialist"])},
    "people": [{"key": p_["_id"], "name": p_.get("Title"), "reports_to": num(p_.get("ReportsToRef")),
                **keep(p_, ["JobTitle", "Email", "BusinessUnit", "BuyingRole", "RoleConfidence", "RoleEvidence", "CrmContactGuid", "LinkedInUrl", "LastInteraction", "CrmAttitude", "Notes"])} for p_ in people_all],
    "influence_links": [{"from": num(l_.get("FromRef")), "to": num(l_.get("ToRef")), **keep(l_, ["Kind", "Basis"])} for l_ in links],
    "calls": [{"key": n["_id"], "title": n.get("Title"), **keep(n, ["Kind", "NoteDate", "CallTime", "Body", "Takeaways", "Attendees", "Source", "MeetingKey"])} for n in notes[:60]],
    "follow_ups": [{"title": f.get("Title"), "call": num(f.get("CallRef")) if num(f.get("CallRef")) in call_ids else None,
                    **keep(f, ["Kind", "Due", "Research", "Links", "ResearchedOn", "StatusEvidence"])} for f in follow],
    "opportunities": [{"title": o.get("Title"), **keep(o, ["CrmId", "CrmGuid", "Stage", "DealValue", "CloseDate", "Team"])} for o in opps],
    "milestones": [{"title": m.get("Title"), **keep(m, ["CrmNumber", "CrmGuid", "Status", "Due", "Workload", "Owners"])} for m in mss],
    "open_activities": [{"title": t_.get("Title"), **keep(t_, ["TaskCategory", "Due", "CrmActivityId"])} for t_ in open_tasks],
    "notebook_pages": [{"title": g.get("Title"), **keep(g, ["Section", "PageDate", "Summary"])} for g in pages],
    "memories": [{**keep(m, ["Kind", "Detail", "People", "Topics", "Confidence", "LastSeen", "Sources"]), "customer_safe": bool(m.get("CustomerSafe"))} for m in mems],
}
pack_name = f"Handoff pack - {safe} - {stamp_}.json"
pack_path = f"working/handoffs/{pack_name}"
json.dump(pack, open(pack_path, "w"), indent=1, default=str)
counts = {"opps": len(opps), "milestones": len(mss), "people": len(people_all), "calls": len(pack["calls"]), "follow": len(follow), "tasks": len(open_tasks), "links": len(links)}
if DRY:
    set_result({"dry_run": path, "data_pack": pack_path, **counts, "cons": len(cons)}); raise SystemExit(0)

def upload(src, fn):
    try:
        up = tools.sharepoint_onedrive_deferred.UploadFileContent(source_workspace_path=src, file_name=fn, drive_id=DRIVE_ID, parent_id=CFG["site"]["handoff_folder_id"]).payload
        m = re.search(r"https://[^\s'\"\)]+", str(up))
        return m.group(0) if m else "saved"
    except Exception as e:
        return "ERROR " + str(e)[:150]
brief_url, pack_url = upload(path, fname), upload(pack_path, pack_name)
saved_ok = not brief_url.startswith("ERROR")
brief_link = brief_url if brief_url.startswith("https://") else ""

# ---------- Outlook DRAFT to the new owner (never sent) with both files attached
draft_link, attached = "", False
if to_email:
    first = md_escape(to_name.split()[0]) if to_name else "there"
    roles = "; ".join(f"{md_escape(p_.get('Title'))} ({md_escape(p_.get('BuyingRole'))})" for p_ in people if (p_.get("BuyingRole") or "Unknown") != "Unknown")[:600]
    md = "\n".join([
        f"Hi {first},", "",
        f"I'm handing {md_escape(name)} over to you. Here's where things stand:", "",
        f"- {len(opps)} open opportunities" + (f" ({money(pipe)})" if pipe > 0 else "") + f", {len(mss)} open milestones",
        "- Key people: " + (roles or "not yet mapped"),
        f"- {len(follow)} open follow-ups - top ones: " + ("; ".join(md_escape(f.get("Title")) for f in follow[:3]) or "none"),
        (f"- Last call: {md_escape(notes[0].get('NoteDate'))} - {md_escape(notes[0].get('Title'))}" if notes else "- No recent call notes"),
        "", md_escape(req.get("Notes")), "",
        "Two files are attached:", "",
        "- The handoff brief (Word): stakeholders, deal status, recent calls, usage and the CRM checklist.",
        f"- The handoff data pack (JSON): if you run your own {APP_TITLE}, attach it to your Command Center task and ask Copilot to import it. Stakeholders with their buying roles, call notes and open follow-ups then appear in your app.",
        "", "Happy to do a walkthrough call this week.", "", md_escape(ME.split()[0])])
    html_path = path.replace(".docx", ".html")
    open(html_path, "w").write(mail_html.convert(md))
    try:
        d = str(tools.outlook.CreateDraftMessage(to=[to_email], subject=f"Handoff: {name}"[:200], body_file_path=html_path).payload)
        dm = re.search(r"https://outlook[^\s'\"\)]+", d)
        draft_link = dm.group(0) if dm else ""
        mid = re.search(r"\(id:\s*([^)\s]+)\)", d)
        if mid:
            try:
                tools.outlook_deferred.AddDraftAttachments(message_id=mid.group(1), direct_attachment_file_paths=[path, pack_path]); attached = True
            except Exception as e:
                attached = False
        drafted = True
    except Exception as e:
        drafted = False
else:
    drafted = False

if not saved_ok and not drafted:
    finish({"RequestStatus": "Failed", "Summary": f"The brief could not be saved ({brief_url[:150]}) and no draft was created. The account was NOT marked handed off; click Hand off again."})
    _reset_account()
    set_result({"error": "brief not saved", "detail": brief_url}); raise SystemExit(0)
upd("Accounts", acct_id, {"HandoffStatus": "Handed off", "HandoffTo": f"{to_name}{f' <{to_email}>' if to_email else ''}"[:250], "HandoffOn": TODAY})
summary = (f"Brief and data pack {'saved to Account Handoffs' if saved_ok else 'built (saving to the site failed: attach them from the draft)'} "
           f"({len(opps)} opportunities, {len(mss)} milestones, {len(people_all)} people, {len(pack['calls'])} calls, {len(follow)} open follow-ups). "
           + ((f"Draft email to {to_name or to_email} is in your Outlook Drafts with " + ("both files attached" if attached else "NO attachments (attach the two files from Account Handoffs before sending)") + " - not sent. ") if drafted
              else ("The draft email could not be created; send the two files from Account Handoffs yourself. " if to_email else "No email given, so no draft was created. "))
           + f"{CRM_LABEL} checklist: {len(mine_opps)} deal teams, {len(mine_ms)} milestone teams, {len(open_tasks)} activities to reassign by hand.")
finish({"RequestStatus": "Done", "CompletedOn": TODAY, "BriefLink": brief_link, "DraftLink": draft_link, "Summary": summary})
set_result({"account": name, "summary": summary, "brief": brief_link or "saved", "data_pack": pack_name, "draft": drafted, "attached": attached, **counts})
