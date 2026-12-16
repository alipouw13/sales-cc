"""Markdown -> Outlook HTML: Calibri 11pt everywhere; every link on its own bullet (never side by side)."""
import re, sys, html
FONT = "font-family:Calibri,sans-serif;font-size:11pt;"
URL = r"https?://[^)\s\"'<>]+"      # no quotes or angle brackets: a link can never break out of its href
LINK = re.compile(r"\[([^\]]+)\]\((" + URL + r")\)")
TRAIL = re.compile(r"^(.*?)((?: ?(?:·|\||,)? ?\[[^\]]+\]\(" + URL + r"\))+) ?$")

def md_escape(text):
    """Make text taken from data (list rows, emails, notes) inert as markdown: no links, emphasis or list markers."""
    t = re.sub(r"\s+", " ", str(text or "")).strip()
    return re.sub(r"([\[\]()*_`])", lambda m: {"[": "(", "]": ")", "(": "(", ")": ")"}.get(m.group(1), ""), t)

def split_links(lines):
    out = []
    for ln in lines:
        m = re.match(r"^(\s*)(- |\d+\. )?(.*)$", ln)
        ind, mark, rest = m.group(1), m.group(2) or "", m.group(3)
        links = LINK.findall(rest) if len(rest) <= 4000 else []
        # whitespace is collapsed first so the trailing-links match stays linear on long or padded lines
        tm = TRAIL.match(re.sub(r"\s+", " ", rest)) if links else None
        if not links or not tm:
            out.append(ln); continue
        head = tm.group(1).rstrip(" ·:|-")
        tail_links = LINK.findall(tm.group(2))
        only_links = head.strip().lower() in ("", "links", "**links**")
        # a list item whose whole text is a single link with a description stays as is
        if len(tail_links) == 1 and not head.strip() and mark:
            out.append(ln); continue
        lvl = ind
        if mark:
            if only_links:
                out.append(f"{ind}{mark}Links:")
            else:
                out.append(f"{ind}{mark}{head.strip()}" + ("" if head.strip().endswith((".", ":")) else ""))
                out.append(f"{ind}  - Links:")
                lvl = ind + "  "
            for t, u in tail_links:
                out.append(f"{lvl}  - [{t}]({u})")
        else:
            out.append(head.strip() + ":" if only_links else head.strip())
            if not only_links: out.append("Links:")
            for t, u in tail_links:
                out.append(f"- [{t}]({u})")
    return out

def inline(s):
    s = html.escape(s, quote=True)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^)\s&]*(?:&amp;[^)\s&]*)*)\)",
               lambda m: f'<a href="{m.group(2)}" style="{FONT}">{m.group(1)}</a>' if not re.search(r"&(quot|#x27|lt|gt);", m.group(2)) else m.group(1), s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", s)
    return s

def convert(md):
    lines = split_links(md.splitlines())
    out, stack, para = [], [], []
    def flush_para():
        if para:
            out.append(f'<p style="{FONT}margin:0 0 8pt 0;">' + "<br>".join(inline(p) for p in para) + "</p>"); para.clear()
    def close_to(level):
        while len(stack) > level:
            out.append("</li></%s>" % stack.pop())
    for ln in lines:
        if not ln.strip():
            flush_para(); close_to(0); continue
        if ln.strip() == "---":
            flush_para(); close_to(0); out.append('<hr style="border:none;border-top:1px solid #B5C4DF;">'); continue
        m = re.match(r"^(\s*)(- |\d+\. )(.*)$", ln)
        if m:
            flush_para()
            level = len(m.group(1)) // 2 + 1
            tag = "ul" if m.group(2) == "- " else "ol"
            if len(stack) >= level:
                close_to(level)
                out.append(f'</li><li style="{FONT}">{inline(m.group(3))}')
            else:
                while len(stack) < level:
                    stack.append(tag); out.append(f'<{tag} style="{FONT}margin:0 0 4pt 0;">')
                    if len(stack) < level: out.append(f'<li style="{FONT}list-style:none;">')
                out.append(f'<li style="{FONT}">{inline(m.group(3))}')
            continue
        close_to(0); para.append(ln.strip())
    flush_para(); close_to(0)
    return f'<div style="{FONT}">' + "\n".join(out) + "</div>"

if __name__ == "__main__":
    src, dst = sys.argv[1], sys.argv[2]
    open(dst, "w").write(convert(open(src).read()))
