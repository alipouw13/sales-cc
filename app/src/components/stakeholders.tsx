import { useMemo, useState } from "react";
import { ExternalLink, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, ToneBadge, type Tone } from "@/components/common";
import { CrmLink } from "@/components/crm-link";
import { choice, usePagedList, useSave } from "@/data/live";
import { CRM_LABEL } from "@/data/owner";
import { safeUrl } from "@/lib/safe-url";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  People_6e94e684Service as PeopleSvc,
  OppRoles_6e94e684Service as OppRolesSvc,
  InfluenceLinks_6e94e684Service as LinksSvc,
  Opportunities_6e94e684Service as OppsSvc,
  type People_6e94e684Model,
} from "../../generated";

type Person = People_6e94e684Model.People_6e94e684Read;
const ROLES = ["Economic Buyer", "Champion", "Technical Decision Maker", "Influencer", "Coach", "End User", "Blocker", "Unknown"] as const;
const TIER: Record<string, number> = { "Economic Buyer": 0, Champion: 1, Blocker: 1, "Technical Decision Maker": 2, Influencer: 3, Coach: 3, "End User": 3, Unknown: 4 };
const TIER_LABEL = ["Economic buyers", "Champions & blockers", "Technical decision makers", "Influencers, coaches & end users", "Role not yet known"];
const ROLE_TONE: Record<string, Tone> = { "Economic Buyer": "green", Champion: "blue", Blocker: "red", "Technical Decision Maker": "amber", Influencer: "gray", Coach: "gray", "End User": "gray", Unknown: "gray" };
const ROLE_FILL: Record<string, string> = { "Economic Buyer": "#15803d", Champion: "#1d4ed8", Blocker: "#b91c1c", "Technical Decision Maker": "#b45309", Influencer: "#64748b", Coach: "#64748b", "End User": "#64748b", Unknown: "#94a3b8" };

const touches = (p: Person) => (p.Emails ?? 0) + (p.Chats ?? 0) + (p.Meetings ?? 0);
/** Met = at least one meeting together, or the sync's Sources text records "Met". */
const hasMet = (p: Person) => (p.Meetings ?? 0) > 0 || /\bmet\b/i.test(p.Sources ?? "");
const MET_DEFAULT_ABOVE = 25;
const touchLabel = (p: Person) => `${touches(p)}${p.EmailsCapped ? "+" : ""}`;
const fmtDate = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "-");
const linkedIn = (u?: string) => {
  const s = safeUrl(u);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && (h === "linkedin.com" || h.endsWith(".linkedin.com")) ? s : undefined;
  } catch { return undefined; }
};

interface Edge { from: number; to: number; kind: "Reports to" | "Influences"; basis: string }

const W = 760, NODE_W = 172, NODE_H = 66, PER_ROW = 4, ROW_GAP = 34, TIER_GAP = 30, LABEL_H = 20;

function InfluenceGraph({ people, roleOf, edges, selected, onSelect }: { people: Person[]; roleOf: (p: Person) => string; edges: Edge[]; selected?: number; onSelect: (id: number) => void }) {
  const layout = useMemo(() => {
    const tiers: Person[][] = [[], [], [], [], []];
    people.forEach((p) => tiers[TIER[roleOf(p)] ?? 4].push(p));
    tiers.forEach((t) => t.sort((a, b) => touches(b) - touches(a)));
    const pos = new Map<number, { x: number; y: number }>();
    const labels: { y: number; text: string }[] = [];
    let y = 8;
    tiers.forEach((t, ti) => {
      if (!t.length) return;
      labels.push({ y, text: TIER_LABEL[ti] });
      y += LABEL_H;
      for (let r = 0; r < t.length; r += PER_ROW) {
        const row = t.slice(r, r + PER_ROW);
        row.forEach((p, i) => pos.set(p.ID!, { x: ((i + 0.5) * W) / row.length - NODE_W / 2, y }));
        y += NODE_H + ROW_GAP;
      }
      y += TIER_GAP - ROW_GAP;
    });
    return { pos, labels, height: y + 8 };
  }, [people, roleOf]);
  const visibleEdges = edges.filter((e) => layout.pos.has(e.from) && layout.pos.has(e.to));
  const name = (id: number) => people.find((p) => p.ID === id)?.Title ?? "";
  const desc = visibleEdges.map((e) => `${name(e.from)} ${e.kind === "Reports to" ? "reports to" : "influences"} ${name(e.to)}`).join("; ") || "No influence paths recorded.";
  const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return (
    <figure className="min-w-0">
      <svg viewBox={`0 0 ${W} ${layout.height}`} className="w-full" role="img" aria-labelledby="ig-title ig-desc">
        <title id="ig-title">Influence map</title>
        <desc id="ig-desc">{desc}</desc>
        <defs>
          <marker id="arrow-inf" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="fill-primary fc-mark" /></marker>
          <marker id="arrow-rep" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="fill-muted-foreground fc-mark" /></marker>
        </defs>
        {layout.labels.map((l) => <text key={l.text} x={4} y={l.y + 13} fontSize="12" fontWeight="600" className="fill-muted-foreground fc-text">{l.text}</text>)}
        {visibleEdges.map((e, i) => {
          const a = layout.pos.get(e.from)!, b = layout.pos.get(e.to)!;
          const up = b.y < a.y;
          const x1 = a.x + NODE_W / 2, y1 = up ? a.y : a.y + NODE_H, x2 = b.x + NODE_W / 2, y2 = up ? b.y + NODE_H : b.y;
          const same = Math.abs(a.y - b.y) < 1;
          const d = same ? `M${a.x + NODE_W},${a.y + NODE_H / 2} C${a.x + NODE_W + 30},${a.y - 20} ${b.x - 30},${b.y - 20} ${b.x},${b.y + NODE_H / 2}` : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
          const hot = selected !== undefined && (e.from === selected || e.to === selected);
          return (
            <path key={i} d={d} fill="none" strokeWidth={hot ? 2.5 : 1.4} strokeDasharray={e.kind === "Reports to" ? "5 4" : undefined}
              markerEnd={`url(#${e.kind === "Reports to" ? "arrow-rep" : "arrow-inf"})`}
              className={cn(e.kind === "Reports to" ? "stroke-muted-foreground" : "stroke-primary", "fc-line", selected !== undefined && !hot && "opacity-25")} />
          );
        })}
        {people.filter((p) => layout.pos.has(p.ID!)).map((p) => {
          const { x, y } = layout.pos.get(p.ID!)!;
          const role = roleOf(p);
          const sel = p.ID === selected;
          return (
            <g key={p.ID} transform={`translate(${x},${y})`} className="cursor-pointer" onClick={() => onSelect(p.ID!)} aria-hidden="true">
              <rect width={NODE_W} height={NODE_H} rx="7" strokeWidth={sel ? 2.5 : 1} className={cn("fill-card", sel ? "stroke-primary fc-selected" : "stroke-border fc-line")} />
              <rect width="5" height={NODE_H} rx="2" fill={ROLE_FILL[role]} className="fc-mark" />
              <text x="13" y="18" fontSize="13" fontWeight="600" className="fill-foreground fc-text">{short(p.Title, 22)}</text>
              <text x="13" y="34" fontSize="11" className="fill-muted-foreground fc-text">{short(p.JobTitle ?? "-", 28)}</text>
              <text x="13" y="54" fontSize="11" className="fill-foreground fc-text">{role === "Unknown" ? "Role unknown" : role}</text>
              <text x={NODE_W - 8} y="54" fontSize="11" textAnchor="end" className="fill-foreground fc-text">{touchLabel(p)} touches</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1.5"><svg width="26" height="8" aria-hidden="true"><line x1="0" y1="4" x2="26" y2="4" strokeWidth="2" className="stroke-primary fc-line" /></svg>Influences (buying roles on shared opportunities)</span>
        <span className="inline-flex items-center gap-1.5"><svg width="26" height="8" aria-hidden="true"><line x1="0" y1="4" x2="26" y2="4" strokeWidth="2" strokeDasharray="5 4" className="stroke-muted-foreground fc-line" /></svg>Reports to ({CRM_LABEL} manager field)</span>
        <span>Touches = your emails, Teams messages and meetings counted by the sync (+ means 25 or more emails).</span>
      </figcaption>
    </figure>
  );
}

export function InfluencePanel({ accountId }: { accountId: number }) {
  const people = usePagedList(["people", accountId], (o) => PeopleSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID asc"], top: 500 });
  const roles = usePagedList(["opproles", accountId], (o) => OppRolesSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID asc"], top: 1000 });
  const links = usePagedList(["influencelinks", accountId], (o) => LinksSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID asc"], top: 1000 });
  const opps = usePagedList(["opportunities", accountId], (o) => OppsSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID asc"], top: 100 });
  const [scope, setScope] = useState("account");
  const [showUnknown, setShowUnknown] = useState(false);
  const [selectedId, setSelectedId] = useState<number | undefined>();
  const savedMetOnly = useAppStore((s) => s.metOnly[accountId]);
  const setMetOnly = useAppStore((s) => s.setMetOnly);
  const metOnly = savedMetOnly ?? people.rows.length > MET_DEFAULT_ABOVE;
  const chooseMetOnly = (on: boolean) => setMetOnly(accountId, on);
  const save = useSave(
    ({ id, role }: { id: number; role: string; name: string }) => PeopleSvc.update(String(id), { BuyingRole: { Value: role } }),
    ["people"],
    (a) => `${a.name} is now ${a.role}`,
  );

  const saveTitle = useSave(
    ({ id, title, sources }: { id: number; title: string; sources: string; name: string }) => {
      const src = sources.split(",").map((x) => x.trim()).filter(Boolean);
      if (!src.includes("My title")) src.push("My title");
      return PeopleSvc.update(String(id), { JobTitle: title, Sources: src.join(", "), TitleChanged: false });
    },
    ["people"],
    (a) => `Saved ${a.name}'s title. The ${CRM_LABEL} sync won't overwrite it.`,
  );
  const [titleDraft, setTitleDraft] = useState<{ id?: number; value: string }>({ value: "" });

  const oppId = scope === "account" ? undefined : Number(scope);
  const accountRole = (p: Person) => choice(p.BuyingRole) || "Unknown";
  const oppRole = useMemo(() => {
    const m = new Map<number, string>();
    if (oppId !== undefined) roles.rows.filter((r) => r.OpportunityRef === oppId && r.PersonRef).forEach((r) => m.set(r.PersonRef!, choice(r.Role) || "Unknown"));
    return m;
  }, [roles.rows, oppId]);
  const roleOf = useMemo(() => (p: Person) => {
    if (oppId === undefined) return accountRole(p);
    const r = oppRole.get(p.ID!) ?? "Unknown";
    return r === "Unknown" ? accountRole(p) : r;
  }, [oppId, oppRole]);
  const inScope = people.rows.filter((p) => p.ID !== undefined && (oppId === undefined || oppRole.has(p.ID)));
  const eligible = inScope.filter((p) => showUnknown || roleOf(p) !== "Unknown");
  const shown = metOnly ? eligible.filter(hasMet) : eligible;
  const edges = useMemo<Edge[]>(() => {
    const seen = new Set<string>();
    const out: Edge[] = [];
    links.rows.forEach((l) => {
      const kind = (choice(l.Kind) || "Influences") as Edge["kind"];
      if (!l.FromRef || !l.ToRef) return;
      if (oppId !== undefined && kind === "Influences" && l.OpportunityRef !== oppId) return;
      const k = `${l.FromRef}>${l.ToRef}>${kind}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ from: l.FromRef, to: l.ToRef, kind, basis: l.Basis ?? "" });
    });
    return out;
  }, [links.rows, oppId]);

  const pick = (role: string) => inScope.filter((p) => roleOf(p) === role);
  const ebs = pick("Economic Buyer"), champs = pick("Champion");
  const acctEbs = people.rows.filter((p) => accountRole(p) === "Economic Buyer"), acctChamps = people.rows.filter((p) => accountRole(p) === "Champion");
  const sel = shown.find((p) => p.ID === selectedId) ?? [...shown].sort((a, b) => (TIER[roleOf(a)] - TIER[roleOf(b)]) || touches(b) - touches(a))[0];
  const ranked = [...shown].sort((a, b) => touches(b) - touches(a));
  const nameList = (list: Person[]) => list.map((p) => p.Title).join(", ");

  if (people.query.isPending || roles.query.isPending || links.query.isPending) return <LoadingState rows={3} />;
  for (const q of [people, roles, links]) {
    if (q.query.isError) return <ConnectorErrorState error={q.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void q.query.refetch()}>Retry</Button>} />;
  }
  if (people.rows.length === 0) return <div className="flex flex-col items-start gap-2 py-8 text-sm"><Users className="size-5" aria-hidden="true" />No stakeholders mapped for this account yet.</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <div className="grid gap-1.5">
          <Label htmlFor="sh-scope">Scope</Label>
          <Select value={scope} onValueChange={(v) => { setScope(v); setSelectedId(undefined); }}>
            <SelectTrigger id="sh-scope" className="w-80 max-w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="account">Whole account</SelectItem>
              {opps.rows.filter((o) => o.ID !== undefined).map((o) => <SelectItem key={o.ID} value={String(o.ID)}>{o.Title}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2 pb-2">
          <Switch id="sh-unknown" checked={showUnknown} onCheckedChange={setShowUnknown} />
          <Label htmlFor="sh-unknown">Show people whose role isn't known ({inScope.filter((p) => roleOf(p) === "Unknown").length})</Label>
        </div>
        <div className="flex items-center gap-2 pb-2">
          <Switch id="sh-met" checked={metOnly} onCheckedChange={chooseMetOnly} />
          <Label htmlFor="sh-met">Only people I've met</Label>
        </div>
      </div>
      {metOnly && eligible.length > 0 && (
        <p className="text-sm" aria-live="polite">
          Showing {shown.length} of {eligible.length} people ·{" "}
          <Button variant="link" size="sm" className="h-auto p-0 align-baseline" onClick={() => chooseMetOnly(false)}>Show everyone</Button>
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs font-semibold tracking-wide uppercase">Economic buyer{ebs.length === 1 ? "" : "s"}</div>
          <div className="mt-1 text-sm">
            {ebs.length ? nameList(ebs) : oppId !== undefined && acctEbs.length ? <>{nameList(acctEbs)} <span className="text-muted-foreground">(account level; none named on this opportunity)</span></> : <span className="text-muted-foreground">Not identified yet</span>}
          </div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs font-semibold tracking-wide uppercase">Champion{champs.length === 1 ? "" : "s"}</div>
          <div className="mt-1 text-sm">
            {champs.length ? nameList(champs) : oppId !== undefined && acctChamps.length ? <>{nameList(acctChamps)} <span className="text-muted-foreground">(account level; none named on this opportunity)</span></> : <span className="text-muted-foreground">Not identified yet</span>}
          </div>
        </div>
      </div>

      {metOnly && eligible.length > 0 && shown.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border bg-card p-6 text-sm">
          <Users className="size-5" aria-hidden="true" />
          <p>You haven't met anyone in this view yet.</p>
          <Button size="sm" variant="outline" onClick={() => chooseMetOnly(false)}>Show everyone</Button>
        </div>
      ) : (
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="self-start rounded-lg border bg-card p-4">
          {shown.length ? <InfluenceGraph people={shown} roleOf={roleOf} edges={edges} selected={sel?.ID} onSelect={setSelectedId} /> : <p className="py-8 text-sm">No one with a known role in this scope. Turn on "Show people whose role isn't known" to see everyone.</p>}
        </div>
        <div className="space-y-4">
          {sel && (
            <section aria-labelledby="sh-detail" className="space-y-3 rounded-lg border bg-card p-4">
              <div>
                <h3 id="sh-detail" className="font-semibold">{sel.CrmContactGuid ? <CrmLink entity="contact" id={sel.CrmContactGuid}>{sel.Title}</CrmLink> : sel.Title}</h3>
                <div className="text-sm text-muted-foreground">{[sel.JobTitle, sel.BusinessUnit].filter(Boolean).join(" · ") || "-"}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <ToneBadge tone={ROLE_TONE[roleOf(sel)] ?? "gray"}>{roleOf(sel)}{oppId !== undefined && oppRole.get(sel.ID!) && oppRole.get(sel.ID!) !== "Unknown" ? " on this opportunity" : ""}</ToneBadge>
                {sel.RoleConfidence && <Badge variant="outline" className="h-auto whitespace-normal">Confidence: {sel.RoleConfidence}</Badge>}
                {sel.CrmAttitude && <Badge variant="outline" className="h-auto whitespace-normal">{CRM_LABEL}: {sel.CrmAttitude}</Badge>}
              </div>
              <dl className="grid grid-cols-3 gap-2 text-center">
                {([["Emails", `${sel.Emails ?? 0}${sel.EmailsCapped ? "+" : ""}`], ["Teams", String(sel.Chats ?? 0)], ["Meetings", String(sel.Meetings ?? 0)]] as const).map(([k, v]) => (
                  <div key={k} className="rounded-md bg-muted px-2 py-1.5"><dt className="text-xs">{k}</dt><dd className="text-base font-semibold tabular-nums">{v}</dd></div>
                ))}
              </dl>
              <div className="text-sm">Last interaction: <span className="font-medium">{fmtDate(sel.LastInteraction)}</span>{sel.Warmth !== undefined && sel.Warmth !== null ? ` · warmth ${sel.Warmth}` : ""}</div>
              {sel.RoleEvidence && <p className="text-sm whitespace-pre-wrap">{sel.RoleEvidence}</p>}
              <div className="space-y-1 text-sm">
                {linkedIn(sel.LinkedInUrl) ? (
                  <a href={linkedIn(sel.LinkedInUrl)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                    LinkedIn profile<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
                  </a>
                ) : <div className="text-muted-foreground">No LinkedIn profile matched</div>}
                {sel.LinkedInTitle && <div>Public title: {sel.LinkedInTitle}</div>}
                {sel.TitleChanged && <ToneBadge tone="amber">Title differs from {CRM_LABEL} - check before outreach</ToneBadge>}
                {sel.Notes && <p className="whitespace-pre-wrap text-muted-foreground">{sel.Notes}</p>}
                <div className="text-xs text-muted-foreground">Sources: {sel.Sources}</div>
              </div>
              <form
                className="grid gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = (titleDraft.id === sel.ID ? titleDraft.value : sel.JobTitle ?? "").trim();
                  if (!v || v === (sel.JobTitle ?? "")) return;
                  saveTitle.mutate({ id: sel.ID!, title: v.slice(0, 255), sources: sel.Sources ?? "", name: sel.Title ?? "" });
                }}
              >
                <Label htmlFor="sh-title">Job title {/\bMy title\b/.test(sel.Sources ?? "") && <span className="font-normal text-muted-foreground">(yours - kept on sync)</span>}</Label>
                <div className="flex gap-2">
                  <Input id="sh-title" value={titleDraft.id === sel.ID ? titleDraft.value : sel.JobTitle ?? ""} maxLength={255}
                    onChange={(e) => setTitleDraft({ id: sel.ID, value: e.target.value })} />
                  <Button type="submit" size="sm" variant="outline" disabled={saveTitle.isPending}>Save</Button>
                </div>
              </form>
              <div className="grid gap-1.5">
                <Label htmlFor="sh-role">Account-level role</Label>
                <Select value={accountRole(sel)} onValueChange={(v) => save.mutate({ id: sel.ID!, role: v, name: sel.Title })}>
                  <SelectTrigger id="sh-role" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{ROLES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </section>
          )}
          <section aria-labelledby="sh-list" className="rounded-lg border bg-card p-4">
            <h3 id="sh-list" className="text-sm font-semibold">By how often you're in touch</h3>
            <ul className="mt-2 max-h-96 space-y-1 overflow-y-auto">
              {ranked.map((p) => (
                <li key={p.ID}>
                  <button type="button" aria-pressed={p.ID === sel?.ID} onClick={() => setSelectedId(p.ID)}
                    className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", p.ID === sel?.ID && "bg-muted ring-1 ring-primary")}>
                    <span className="min-w-0"><span className="block font-medium">{p.Title}</span><span className="block text-xs text-muted-foreground">{roleOf(p)}</span></span>
                    <span className="shrink-0 tabular-nums">{touchLabel(p)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
      )}
    </div>
  );
}
