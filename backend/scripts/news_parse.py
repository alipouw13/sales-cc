"""Parse a 'Morning Briefing - Tech & Account News' email (HTML) into a briefing dict + story items.
Handles the layouts the briefing has used since Oct 15, 2026. Email content is treated purely as data."""
import re, html, hashlib, datetime, urllib.parse
from bs4 import BeautifulSoup, Tag

_DASH_PUNCT = "-:" + chr(8211) + chr(8212)

BLOCKS = ("h1", "h2", "h3", "h4", "p", "ul", "ol")
CONTAINERS = ("div", "section", "article", "table", "tbody", "tr", "td", "center", "font", "body")

def _clean(s):
    s = html.unescape(s or "").replace("\xa0", " ")
    return re.sub(r"\s+", " ", s).strip()

def real_url(a):
    u = a.get("originalsrc") or a.get("href") or ""
    if "safelinks.protection.outlook.com" in u:
        q = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
        u = (q.get("url") or [u])[0]
    u = html.unescape(u).strip()
    return u if u.startswith("http") else ""

def blocks(node):
    for ch in node.children:
        if not isinstance(ch, Tag): continue
        if ch.name in BLOCKS: yield ch
        elif ch.name in CONTAINERS:
            if ch.find(BLOCKS): yield from blocks(ch)
            elif _clean(ch.get_text(" ")): yield ch          # text-only div acts like a paragraph
        elif ch.name == "span" and "Copilot Cowork" in ch.get_text(): continue

def classify(text):
    numbered = bool(re.match(r"^\d+\.\s", text)) or text.lower().startswith("top ")
    t = re.sub(r"^\d+\.\s*", "", text).lower()
    if "morning briefing" in t: return "_title"
    if "takeaway" in t: return "_takeaways"
    if re.search(r"by account|account news", t): return "Account"
    if re.search(r"notes (and|&) gaps|gaps (and|&) notes|coverage notes", t): return "_notes"
    if re.search(r"^(on deck|coming up|earnings on deck)", t): return "_notes"
    if numbered and "tech" in t and len(t) < 60: return "Tech & AI"
    if numbered and "financ" in t and len(t) < 80: return "Financial"
    # any other numbered "Top N ..." section is the industry section, whatever the industry is called; it keeps the
    # internal key "Financial" (the app shows it under INDUSTRY_LABEL from src/data/owner.ts)
    if re.match(r"^\d+\.\s", text) and t.startswith("top ") and len(t) < 80: return "Financial"
    return None

def fully_bold(el):
    b = el.find(["b", "strong"])
    return bool(b) and _clean(b.get_text(" ")) == _clean(el.get_text(" "))

def links_in(el):
    out, seen = [], set()
    for a in el.find_all("a"):
        url = real_url(a)
        if not url or url in seen: continue
        seen.add(url)
        title = _clean(a.get_text(" "))
        par = a.parent
        pre = ""
        if par is not None and par.name in ("li", "span"):
            pre = _clean(par.get_text(" ").replace(a.get_text(" "), ""))
            pre = re.sub(r"^Sources?:\s*", "", pre).strip(" ;," + _DASH_PUNCT)
            if len(pre) > 80: pre = ""
        label = f"{pre}: {title}" if pre and pre.lower() not in title.lower() else title
        out.append(f"{label.replace('|', '/')} | {url}")
    return out[:5]

def is_part_list(lst):
    """Variant B: a list whose items are the parts of ONE story (summary / why it matters / source)."""
    for li in lst.find_all("li", recursive=False):
        t = _clean(li.get_text(" ")).lower()
        if t.startswith("why it matters") or t.startswith("source"): return True
    return False

def split_why(text):
    m = re.search(r"Why it matters:?\s*", text, re.I)
    return (text[:m.start()].strip(), text[m.end():].strip()) if m else (text.strip(), "")

def story_from_li(li):
    links = links_in(li)
    for sub in li.find_all(["ul", "ol"]): sub.extract()
    for sp in li.find_all("span"):
        if re.match(r"\s*Sources?:", sp.get_text()): sp.extract()
    b = li.find(["b", "strong"])
    head = _clean(b.get_text(" ")) if b else ""
    if b: b.extract()
    text = _clean(li.get_text(" "))
    text = re.sub(r"\s*Sources?:\s*$", "", text).lstrip(" " + _DASH_PUNCT).strip()
    summ, why = split_why(text)
    return {"headline": re.sub(r"^\d+\.\s*", "", head).rstrip(":"), "summary": summ, "why": why, "links": links}

def story_from_parts(head, lst):
    links = links_in(lst)
    summ, why = [], ""
    for li in lst.find_all("li", recursive=False):
        t = _clean(li.get_text(" "))
        if t.lower().startswith("why it matters"): why = re.sub(r"^Why it matters:?\s*", "", t, flags=re.I)
        elif re.match(r"^Sources?:", t): continue
        else: summ.append(t)
    return {"headline": re.sub(r"^\d+\.\s*", "", head), "summary": " ".join(summ), "why": why, "links": links}

def _link(line):
    """'Source: Reuters - https://...' or a bare URL -> 'Reuters | https://...'"""
    m = re.search(r"https?://\S+", line)
    if not m: return None
    url = m.group(0).rstrip(").,;>")
    label = re.sub(r"^Sources?:\s*", "", line[:m.start()]).strip(" ;,<" + _DASH_PUNCT)
    return f"{(label or url).replace('|', '/')} | {url}"

def parse_text(subject, text):
    """Plain-text layout (Nov 16, 2026 on: the body arrives as text, bullets as '  *   ', sources nested deeper)."""
    m = re.search(r"(\w+day),\s+(\w+ \d{1,2}, \d{4})", subject or "")
    d = datetime.datetime.strptime(m.group(2), "%B %d, %Y").date() if m else None
    out = {"date": d.isoformat() if d else None,
           "day_label": (d.strftime("%a, %b ") + str(d.day) + d.strftime(", %Y")) if d else "",
           "intro": [], "takeaways": [], "no_news": "", "notes": [], "items": []}
    lines = [l.rstrip() for l in html.unescape(text or "").replace("\r", "").replace("\xa0", " ").split("\n")]
    lines = [l for l in lines if l.strip()]
    section, account, story, notes_mode = None, "", None, False
    def bullet(l):
        mm = re.match(r"^(\s*)[*\u2022\-]\s+(.*)$", l)
        return (len(mm.group(1)), mm.group(2).strip()) if mm else (None, None)
    for i, raw in enumerate(lines):
        t = _clean(raw)
        low = t.lower()
        if low.startswith("sent by copilot cowork") or low.startswith("classified as microsoft"): continue
        ind, bt = bullet(raw)
        if ind is None:
            c = classify(t) if (re.match(r"^\d+\.\s", t) or len(t) < 60) else None
            if c == "_title": continue
            if c:
                section, account, story, notes_mode = c, "", None, False; continue
            if low.startswith("no material news"):
                out["no_news"] = re.sub(r"^No material news( in the window)?:?\s*", "", t, flags=re.I); story = None; continue
            if re.match(r"^(just outside the window|on deck|coming up|earnings on deck|notes and gaps|notes & gaps)", low):
                out["notes"].append(t); notes_mode = True; story = None; continue
            if section is None:
                out["intro"].append(t); continue
            nb = bullet(lines[i + 1])[0] if i + 1 < len(lines) else None
            if section == "Account" and nb is not None and nb <= 2 and len(t) < 80 and not low.startswith("why it matters"):
                account = re.sub(r"\s*\(added[^)]*\)", "", t); notes_mode = False; story = None; continue
            if story is not None and not notes_mode:
                if low.startswith("why it matters"):
                    story["why"] = (story["why"] + " " + re.sub(r"^Why it matters:?\s*", "", t, flags=re.I)).strip()
                else:
                    story["summary"] = (story["summary"] + " " + t).strip()
                continue
            if section == "_notes" or notes_mode: out["notes"].append(t); continue
            out["notes"].append(t); continue
        # bullet line
        if section == "_takeaways":
            mm = re.match(r"^(.{10,140}?[.:])\s+(.*)$", bt)
            h, r = (mm.group(1).rstrip(".:"), mm.group(2)) if mm else ("", bt)
            out["takeaways"].append(f"{h.replace('|', '/')} | {r}"); continue
        if section == "_notes" or notes_mode or section is None:
            if bt.startswith("http") and out["notes"]:
                out["notes"][-1] = out["notes"][-1].rstrip(":") + " - " + bt; continue
            out["notes"].append(bt); continue
        if ind > 2 or re.match(r"^Sources?:", bt) or (bt.startswith("http") and story is not None):
            lk = _link(bt)
            if lk and story is not None and len(story["links"]) < 5 and lk not in story["links"]: story["links"].append(lk)
            continue
        story = {"headline": re.sub(r"^\d+\.\s*", "", bt).rstrip(":"), "summary": "", "why": "", "links": [],
                 "section": section, "account": account if section == "Account" else ""}
        out["items"].append(story)
    out["intro"] = " ".join(out["intro"])[:1500]
    for i, it in enumerate(out["items"]):
        it["position"] = i + 1
        key = (it["headline"] or it["summary"][:120]).lower()
        it["key"] = f"{out['date']}|{it['section']}|" + hashlib.sha1(re.sub(r"[^a-z0-9]", "", key).encode()).hexdigest()[:12]
    return out

def parse(subject, body_html):
    if body_html and not re.search(r"<(p|div|li|ul|ol|h[1-4]|table|br|span)\b", body_html, re.I):
        return parse_text(subject, body_html)
    soup = BeautifulSoup(body_html or "", "html.parser")
    root = soup.body or soup
    m = re.search(r"(\w+day),\s+(\w+ \d{1,2}, \d{4})", subject or "")
    d = datetime.datetime.strptime(m.group(2), "%B %d, %Y").date() if m else None
    out = {"date": d.isoformat() if d else None,
           "day_label": (d.strftime("%a, %b ") + str(d.day) + d.strftime(", %Y")) if d else "",
           "intro": [], "takeaways": [], "no_news": "", "notes": [], "items": []}
    bl = list(blocks(root))
    section, account, pending_head, notes_next, last_story = None, "", None, False, None
    for i, el in enumerate(bl):
        nxt = bl[i + 1] if i + 1 < len(bl) else None
        text = _clean(el.get_text(" "))
        if not text: continue
        if el.name in ("h1", "h2", "h3", "h4"):
            c = classify(text)
            if c == "_title": continue
            if c: section, account, pending_head = c, "", None; continue
            if section == "Account": account = re.sub(r"\s*\(added[^)]*\)", "", text); continue
            if section in ("_notes",): out["notes"].append(text); continue
            section, account = text[:60], ""; continue
        if el.name in ("p", "div"):
            low = text.lower()
            if low.startswith("no material news"):
                out["no_news"] = re.sub(r"^No material news( in the window)?:?\s*", "", text, flags=re.I); continue
            if re.match(r"^(notes and gaps|notes & gaps|account list|tracked accounts)", low):
                out["notes"].append(text); continue
            if re.match(r"^(on deck|coming up|earnings on deck)", low):
                out["notes"].append(text); notes_next = True; continue
            if section is None:
                if fully_bold(el) and classify(text): section = classify(text); continue
                out["intro"].append(text); continue
            c = classify(text) if fully_bold(el) and len(text) < 60 else None
            if c and c != "_title": section, account, pending_head = c, "", None; continue
            if section in ("Tech & AI", "Financial", "Account") or not section.startswith("_"):
                if el.name == "p" and el.find(["b", "strong"]) and not fully_bold(el) and re.search(r"why it matters", low):
                    s = story_from_li(el)
                    s["section"] = section; s["account"] = account if section == "Account" else ""
                    out["items"].append(s); last_story = s; continue
                if fully_bold(el):
                    if section == "Account" and (nxt is None or nxt.name in ("p", "div", "h3") or (nxt.name in ("ul", "ol") and not is_part_list(nxt))) and len(text) < 70:
                        account = re.sub(r"\s*\(added[^)]*\)", "", text); continue
                    pending_head = text; continue
                out["notes"].append(text); continue
            if section == "_notes": out["notes"].append(text)
            continue
        if el.name in ("ul", "ol"):
            lis = el.find_all("li", recursive=False)
            if notes_next or section == "_notes":
                out["notes"] += [_clean(li.get_text(" ")) for li in lis]; notes_next = False; continue
            if section == "_takeaways":
                for li in lis:
                    b = li.find(["b", "strong"]); h = _clean(b.get_text(" ")) if b else ""
                    if b: b.extract()
                    out["takeaways"].append(f"{h.rstrip('.:').replace('|', '/')} | {_clean(li.get_text(' '))}")
                continue
            if section is None: continue
            if last_story is not None and lis and all(li.find("a") and not li.find("br") and len(_clean(li.get_text(" "))) < 300 for li in lis):
                last_story["links"] = (last_story["links"] + links_in(el))[:5]; last_story = None; continue
            last_story = None
            if pending_head and is_part_list(el):
                st = [story_from_parts(pending_head, el)]
            else:
                st = [story_from_li(li) for li in lis]
            pending_head = None
            for s in st:
                if not s["headline"] and not s["summary"]: continue
                s["section"] = section; s["account"] = account if section == "Account" else ""
                out["items"].append(s)
    out["intro"] = " ".join(out["intro"])[:1500]
    for i, it in enumerate(out["items"]):
        it["position"] = i + 1
        key = (it["headline"] or it["summary"][:120]).lower()
        it["key"] = f"{out['date']}|{it['section']}|" + hashlib.sha1(re.sub(r"[^a-z0-9]", "", key).encode()).hexdigest()[:12]
    return out
