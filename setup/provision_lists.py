"""Create (or top up) the Command Center lists and folders on YOUR SharePoint site and write their IDs into
.aether/scripts/cc_config.json.
args: {"site_url": "https://<tenant>.sharepoint.com/sites/<your-site>", "repo_dir": "working/account-command-center",
       "dry": true}   # dry = report what would be created; nothing is changed
Safe to re-run at any time (also after an update): lists and folders that exist are reused, columns a newer version
added are appended, the columns the app filters on are indexed (so pages keep loading when a list passes 5,000 rows),
and nothing is ever renamed, retyped or deleted. It reads the site through Microsoft Graph only and
does not need a completed settings file (it fills in site.id, the drive, the two folders and the list IDs itself)."""
import json, os, re, sys, time
from urllib.parse import urlparse, parse_qsl
from aether_tools import tools, set_result, args, log

A = args() or {}
site = (A.get("site_url") or "").rstrip("/")
if not re.fullmatch(r"https://[A-Za-z0-9.-]+\.sharepoint\.com/(sites|teams)/[^/?#]+", site):
    raise SystemExit('Pass {"site_url": "https://<tenant>.sharepoint.com/sites/<site>"} (the site root, nothing after the site name).')
REPO = A.get("repo_dir") or ("working/account-command-center" if os.path.exists("working/account-command-center") else "working/se-command-center")
DRY = bool(A.get("dry"))
schema = json.load(open(f"{REPO}/config/lists_schema.json"))
cfg_path = A.get("config_path") or ".aether/scripts/cc_config.json"
if not os.path.exists(cfg_path): raise SystemExit(f"{cfg_path} not found: create it from config/cc_config.template.json first.")
cfg = json.load(open(cfg_path))
SP = tools.sharepoint_onedrive_deferred

def graph(path, params=None):
    p = tools.graph.QueryGraph(path=path, query_params=params or {}, description="Reading the Command Center site").payload
    if isinstance(p, dict) and "value" not in p and "id" not in p and p.get("file_path"):
        fp = p["file_path"]
        if not os.path.exists(fp) and os.path.exists(os.path.join("/mnt/workspace", fp)): fp = os.path.join("/mnt/workspace", fp)
        p = json.load(open(fp))
    return p
def graph_all(path, params):
    out = []
    for _ in range(20):
        p = graph(path, params)
        if not isinstance(p, dict) or "value" not in p: raise RuntimeError(f"SharePoint read failed: {str(p)[:200]}")
        out += p["value"]
        link = p.get("@odata.nextLink")
        if not link: break
        u = urlparse(link); path = u.path.split("/v1.0", 1)[-1]; params = dict(parse_qsl(u.query))
    return out

try:
    g = SP.GetSite(hostname=site.split("/")[2], site_path="/".join(site.split("/")[3:])).payload
except Exception as e:
    g = {"error": str(e)[:200]}
gid = (g.get("id") if isinstance(g, dict) else "") or ""
if not gid: raise SystemExit(f"The site {site} could not be opened ({str(g)[:150]}). Check the URL and that you own the site.")
site_id = ",".join(gid.split(",")[:2])

have = {x["displayName"]: x["id"] for x in graph_all(f"/sites/{site_id}/lists", {"$select": "id,displayName", "$top": "200"})}
todo = [l for l in schema["lists"] if l["name"] not in have]
created, topped_up, col_errors, to_index, indexed_now = [], {}, {}, {}, {}
if not DRY:
    for i in range(0, len(todo), 10):
        batch = [{"name": l["name"], "description": l.get("description", "")[:250],
                  "columns": [{k: v for k, v in c.items() if k in ("name", "type", "choices")} for c in l["columns"]]} for l in todo[i:i + 10]]
        r = SP.CreateLists(site_url=site, lists=batch).payload
        for x in (r.get("lists") or []):
            if x.get("id"): have[x["name"]] = x["id"]; created.append(x["name"])
    if todo:   # read back: only what SharePoint now shows counts as created
        have = {x["displayName"]: x["id"] for x in graph_all(f"/sites/{site_id}/lists", {"$select": "id,displayName", "$top": "200"})}
missing = [l["name"] for l in schema["lists"] if l["name"] not in have]
if missing and not DRY: raise RuntimeError(f"Lists not created: {missing}")

# columns a newer version added to lists that already existed (append only)
new_names = {l["name"] for l in todo}
for l in schema["lists"]:
    if l["name"] in new_names or l["name"] not in have: continue
    cols = {c.get("name") for c in graph_all(f"/sites/{site_id}/lists/{have[l['name']]}/columns", {"$select": "name,indexed", "$top": "200"})}
    add = [c for c in l["columns"] if c["name"] not in cols]
    if not add: continue
    topped_up[l["name"]] = [c["name"] for c in add]
    if DRY: continue
    for c in add:
        try:
            SP.UpdateListSchema(site_url=site, list_id=have[l["name"]], column_changes=[{"operation": "add", "definition": {k: v for k, v in c.items() if k in ("name", "type", "choices")}}])
            time.sleep(1)
        except Exception as e:
            col_errors[f"{l['name']}.{c['name']}"] = str(e)[:200]

# indexes on the columns the app filters on (marked "indexed" in lists_schema.json). SharePoint refuses a filtered read on a
# list of more than 5,000 rows unless the filter column is indexed, so they are set up front, on new and existing lists alike.
for l in schema["lists"]:
    want = [c["name"] for c in l["columns"] if c.get("indexed")]
    if not want or l["name"] not in have: continue
    try:
        cur = {c.get("name"): bool(c.get("indexed")) for c in graph_all(f"/sites/{site_id}/lists/{have[l['name']]}/columns", {"$select": "name,indexed", "$top": "200"})}
    except Exception as e:
        col_errors[f"{l['name']} (index check)"] = str(e)[:200]; continue
    need = [n for n in want if n in cur and not cur[n]]
    if not need: continue
    to_index[l["name"]] = need
    if DRY: continue
    try:
        guids = {f.get("internalName"): f.get("id") for f in (SP.GetListSchema(site_url=site, list_id=have[l["name"]]).payload.get("fields") or [])}
    except Exception as e:
        col_errors[f"{l['name']} (index)"] = str(e)[:200]; continue
    for n in need:
        try:
            r = SP.UpdateListSchema(site_url=site, list_id=have[l["name"]], column_changes=[{"operation": "update", "column_id": guids[n], "indexed": True}]).payload
            if isinstance(r, dict) and r.get("success"): indexed_now.setdefault(l["name"], []).append(n)
            else: col_errors[f"{l['name']}.{n} (index)"] = str(r)[:200]
            time.sleep(1)
        except Exception as e:
            col_errors[f"{l['name']}.{n} (index)"] = str(e)[:200]

# Documents library + the two folders
drives = graph_all(f"/sites/{site_id}/drives", {"$select": "id,name"})
drive = next((d for d in drives if d.get("name") in ("Documents", "Shared Documents")), drives[0] if drives else None)
if not drive: raise RuntimeError("No document library found on the site")
FOLDERS = (("backend_folder_id", cfg.get("site", {}).get("backend_folder") or "Command Center Backend"),
           ("handoff_folder_id", cfg.get("site", {}).get("handoff_folder") or "Account Handoffs"))
kids = {x.get("name"): x.get("id") for x in graph_all(f"/drives/{drive['id']}/root/children", {"$select": "id,name", "$top": "200"})}
folders = {}
for key, name in FOLDERS:
    if name not in kids and not DRY:
        SP.CreateFolder(drive_id=drive["id"], parent_id="root", folder_name=name)
        kids = {x.get("name"): x.get("id") for x in graph_all(f"/drives/{drive['id']}/root/children", {"$select": "id,name", "$top": "200"})}
    folders[key] = kids.get(name, "")

result = {"dry": DRY, "site_id": site_id, "site": g.get("displayName"), "lists_to_create" if DRY else "lists_created": [l["name"] for l in todo] if DRY else created,
          "lists_reused": len(schema["lists"]) - len(todo), "columns_to_add" if DRY else "columns_added": topped_up, "indexes_to_add" if DRY else "indexes_added": to_index if DRY else indexed_now, "column_errors": col_errors,
          "drive": drive.get("name"), "folders": folders}
if not DRY:
    cfg.setdefault("site", {}).update({"url": site, "id": site_id, "documents_drive_id": drive["id"], "list_suffix": schema.get("list_suffix", "6e94e684"), **folders})
    cfg["site"].setdefault("backend_folder", FOLDERS[0][1]); cfg["site"].setdefault("handoff_folder", FOLDERS[1][1])
    cfg["lists"] = {l["key"]: have[l["name"]] for l in schema["lists"]}
    tmp = cfg_path + ".tmp"
    json.dump(cfg, open(tmp, "w"), indent=2); os.replace(tmp, cfg_path)
    result["settings_updated"] = cfg_path
set_result(result)
