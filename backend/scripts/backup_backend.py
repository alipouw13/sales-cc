"""Snapshot the backend (scripts, settings, runbooks, schedule + trigger prompts, list schemas) into a dated folder
under 'Command Center Backend' on the SharePoint site. Read-only on everything except that upload. args: none.
The snapshot holds your settings (site and list IDs, account rules) and the automation instructions, so it belongs on a
site only you can open: keep the Command Center site private (docs/SECURITY.md)."""
import datetime, json, os, re, shutil, sys
sys.path.insert(0, ".aether/scripts")
from aether_tools import tools, set_result, log
from cc_config import CFG, SITE, L, LIST_NAMES, DRIVE_ID, OWNER
from zoneinfo import ZoneInfo

now = datetime.datetime.now(ZoneInfo(OWNER["timezone"]))
stamp = now.strftime("%Y-%m-%d %H%M")
out = f"working/backend/snapshots/{stamp}"
os.makedirs(out, exist_ok=True)
# cc_config.json as its own file (the one thing you need to restore), plus scripts.zip holding the WHOLE scripts folder
# (every .py and .json, so scripts added later are always backed up); run logs and .bak copies are left out
import zipfile
if os.path.exists(".aether/scripts/cc_config.json"): shutil.copy(".aether/scripts/cc_config.json", f"{out}/cc_config.json")
with zipfile.ZipFile(f"{out}/scripts.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(os.listdir(".aether/scripts")):
        if f.endswith((".py", ".json")) and os.path.isfile(f".aether/scripts/{f}"): z.write(f".aether/scripts/{f}", f"scripts/{f}")
# runbooks and prompts: the package layout (working/runbooks, working/se-command-center) first, then the older layout
for dst, cands in [("REPLY_RUNBOOK.md", ["working/runbooks/REPLY_RUNBOOK.md", "working/replies/RUNBOOK.md"]),
                   ("PREP_RUNBOOK.md", ["working/runbooks/PREP_RUNBOOK.md", "working/prep/PREP_RUNBOOK.md"]),
                   ("MEMORY_RUNBOOK.md", ["working/runbooks/MEMORY_RUNBOOK.md", "working/account-command-center/backend/runbooks/MEMORY_RUNBOOK.md", "working/se-command-center/backend/runbooks/MEMORY_RUNBOOK.md"]),
                   ("BRAIN_RUNBOOK.md", ["working/runbooks/BRAIN_RUNBOOK.md", "working/account-command-center/backend/runbooks/BRAIN_RUNBOOK.md", "working/se-command-center/backend/runbooks/BRAIN_RUNBOOK.md"]),
                   ("triggers.md", ["working/runbooks/triggers.md", "working/account-command-center/backend/prompts/triggers.md", "working/se-command-center/backend/prompts/triggers.md", "working/backend/triggers.md"]),
                   ("news_briefing.md", ["working/runbooks/news_briefing.md", "working/account-command-center/backend/prompts/news_briefing.md", "working/se-command-center/backend/prompts/news_briefing.md"]),
                   ("README.md", ["working/account-command-center/README.md", "working/se-command-center/README.md", "working/backend/README.md"])]:
    src = next((c for c in cands if os.path.exists(c)), None)
    if src: shutil.copy(src, f"{out}/{dst}")
missing_docs = [dst for dst in ("REPLY_RUNBOOK.md", "PREP_RUNBOOK.md") if not os.path.exists(f"{out}/{dst}")]

# schedule prompt
sp_txt = ""
try:
    r = tools.host.GetScheduledPrompts().payload
    t = [x for x in r.get("scheduled_tasks", []) if x.get("this_task")]
    if t:
        t = t[0]
        sp_txt = f"# Scheduled task: {t.get('name')}\n\nSchedule: {json.dumps(t.get('recurrence'))}\nVersion: {t.get('version')}\n\n---\n\n{t.get('description')}\n"
except Exception as e:
    sp_txt = f"Could not read the scheduled task: {e}"
open(f"{out}/schedule_prompt.md", "w").write(sp_txt)

# list schemas (+ choice values seen in the data)
BUILTIN = {"Title", "ID", "ContentType", "Modified", "Created", "Author", "Editor", "_UIVersionString", "Attachments", "Edit", "LinkTitleNoMenu",
           "LinkTitle", "DocIcon", "ItemChildCount", "FolderChildCount", "_ComplianceFlags", "_ComplianceTag", "_ComplianceTagWrittenTime",
           "_ComplianceTagUserId", "_IsRecord", "AppAuthor", "AppEditor", "_ColorTag", "ComplianceAssetId"}
TYPE = {"Text": "text", "Note": "multiline text", "Number": "number", "Boolean": "boolean", "Choice": "choice", "DateTime": "datetime"}
from cc_config import SITE_ID
import time
def patient(fn, **kw):
    """Call a SharePoint/Graph tool; when it is throttled, wait the time it asks for (at most 90 s) and try again, up to 3 times."""
    for attempt in range(3):
        try:
            return fn(**kw)
        except Exception as e:
            txt = str(e)
            if attempt == 2 or not re.search(r"\b429\b|throttl|too many requests", txt, re.I): raise
            m = re.search(r"(?:[Rr]etry[ -][Aa]fter|[Ww]ait)\D{0,10}(\d+)", txt)
            time.sleep(min(90, int(m.group(1)) if m else 30) + 2)
TYPE.update({"DateTime": "date/time", "URL": "url", "Currency": "currency"})
def real_choices(lid):
    """Choice values as defined on the list (Graph), keyed by column name."""
    try:
        p = patient(tools.graph.QueryGraph, path=f"/sites/{SITE_ID}/lists/{lid}/columns", query_params={"$select": "name,choice", "$top": "200"}, description="Reading list columns").payload
        if isinstance(p, dict) and "value" not in p and p.get("file_path"):
            fp = p["file_path"]
            if not os.path.exists(fp): fp = os.path.join("/mnt/workspace", fp)
            p = json.load(open(fp))
        return {x.get("name"): ((x.get("choice") or {}).get("choices") or []) for x in (p.get("value") or [])}
    except Exception as e:
        log(f"choices {lid}: {e}"); return {}
schema = {"_readme": "Same shape as config/lists_schema.json in the package: setup/provision_lists.py can rebuild the lists from it.",
          "list_suffix": CFG["site"]["list_suffix"], "lists": []}
for key, lid in L.items():
    try:
        s = patient(tools.sharepoint_onedrive_deferred.GetListSchema, site_url=SITE, list_id=lid).payload
        cols, ch = [], None
        for f in s.get("fields", []):
            if f.get("readOnly") or f.get("hidden") or f.get("internalName") in BUILTIN: continue
            c = {"name": f["internalName"], "type": TYPE.get(f.get("type"), "text")}
            if c["type"] == "choice":
                if ch is None: ch = real_choices(lid)
                c["choices"] = list(f.get("choices") or ch.get(c["name"]) or [])
            cols.append(c)
        schema["lists"].append({"key": key, "name": LIST_NAMES[lid], "description": (s.get("list") or {}).get("description", ""), "columns": cols})
    except Exception as e:
        log(f"schema {key}: {e}")
        schema["lists"].append({"key": key, "name": LIST_NAMES[lid], "error": str(e)[:200]})
json.dump(schema, open(f"{out}/lists_schema.json", "w"), indent=2)

# upload to SharePoint: Command Center Backend/<stamp>/
fr = tools.sharepoint_onedrive_deferred.CreateFolder(drive_id=DRIVE_ID, parent_id=CFG["site"]["backend_folder_id"], folder_name=stamp).payload
m = re.search(r"\*\*ID:\*\*\s*(\S+)", str(fr)) or re.search(r"'id':\s*'([^']+)'", str(fr))
if not m: raise RuntimeError("Could not create the snapshot folder: " + str(fr)[:200])
fid = m.group(1)
done, failed = [], []
for f in sorted(os.listdir(out)):
    try:
        tools.sharepoint_onedrive_deferred.UploadFileContent(source_workspace_path=f"{out}/{f}", file_name=f, drive_id=DRIVE_ID, parent_id=fid); done.append(f)
    except Exception as e:
        failed.append([f, str(e)[:150]])
schema_gaps = [l["key"] for l in schema["lists"] if l.get("error")]
set_result({"list_definitions_incomplete": schema_gaps, "snapshot": stamp, "uploaded": len(done), "failed": failed, "runbooks_not_found": missing_docs,
            "folder": f"{SITE}/Shared%20Documents/{CFG['site']['backend_folder'].replace(' ', '%20')}/{stamp.replace(' ', '%20')}"})
