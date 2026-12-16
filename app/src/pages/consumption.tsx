import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronsUpDown, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { PagerControls, SP, ToneBadge } from "@/components/common";
import { choice, usePagedList } from "@/data/live";
import { ACCOUNT_ID_LABEL, USAGE_LABEL } from "@/data/owner";
import { useBook } from "@/data/book";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  Accounts_6e94e684Service as AccountsSvc,
  Consumption_6e94e684Service as ConsumptionSvc,
  ServiceUsage_6e94e684Service as ServiceSvc,
} from "../../generated";

interface Point { key: number; label: string; k: number }
interface Row { id: string; refs: number[]; name: string; externalId?: number; points: Point[]; last?: Point; prev?: Point; deltaK?: number; pct?: number }

const fmtK = (k: number) => (Math.abs(k) >= 1000 ? `$${(k / 1000).toFixed(2)}M` : `$${k.toFixed(1)}K`);
const signedK = (v: number) => `${v >= 0 ? "+" : "−"}${fmtK(Math.abs(v))}`;
interface Driver { name: string; delta: number }

/** Service rows for the months being compared, to explain month-over-month moves. One month per request: SharePoint
 *  refuses a filtered read that matches more than 5,000 rows, and a single month stays well below that. */
function useRecentServices(keys: number[]) {
  return useQuery({
    queryKey: ["serviceusage", "recent", keys],
    enabled: keys.length > 0,
    queryFn: async () => {
      const all: { Title: string; MonthKey?: number; UsageK?: number; AccountRef?: number }[] = [];
      for (const k of keys) {
        let skipToken: string | undefined;
        for (let i = 0; i < 10; i++) {
          const r = await ServiceSvc.getAll({ filter: `MonthKey eq ${k}`, orderBy: ["ID asc"], top: 1000, skipToken });
          if (!r.success) {
            console.error("connector error", r.error);
            throw r.error;
          }
          all.push(...(r.data ?? []));
          skipToken = r.skipToken?.trim() || undefined;
          if (!skipToken) break;
        }
      }
      return all;
    },
  });
}

/** Top services behind an account's change between two months, in the direction of the change. */
function driversFor(rows: { Title: string; MonthKey?: number; UsageK?: number; AccountRef?: number }[], ref: number, k1: number, k0: number, up: boolean): Driver[] {
  const d = new Map<string, number>();
  rows.forEach((r) => {
    if (r.AccountRef !== ref) return;
    if (r.MonthKey === k1) d.set(r.Title, (d.get(r.Title) ?? 0) + (r.UsageK ?? 0));
    else if (r.MonthKey === k0) d.set(r.Title, (d.get(r.Title) ?? 0) - (r.UsageK ?? 0));
  });
  return [...d.entries()]
    .map(([name, delta]) => ({ name, delta }))
    .filter((x) => (up ? x.delta > 0 : x.delta < 0))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 3);
}

const totalConfig = { k: { label: `${USAGE_LABEL} ($K)`, color: "var(--chart-1)" } } satisfies ChartConfig;

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const min = Math.min(...values), max = Math.max(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 72},${20 - ((v - min) / (max - min || 1)) * 18}`).join(" ");
  return <svg viewBox="0 0 72 22" className="h-5 w-18 shrink-0" aria-hidden="true"><polyline points={pts} fill="none" strokeWidth="1.5" className="stroke-primary fc-line" /></svg>;
}

function AccountFilter({ rows, picked, onChange }: { rows: Row[]; picked: Set<string>; onChange: (next: Set<string>) => void }) {
  const [q, setQ] = useState("");
  const all = picked.size === 0;
  const label = all ? "All accounts" : picked.size === 1 ? rows.find((r) => picked.has(r.id))?.name ?? "1 account" : `${picked.size} accounts`;
  const shown = rows.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id); else next.delete(id);
    onChange(next.size === rows.length ? new Set() : next);
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="w-60 justify-between" aria-label={`Accounts: ${label}`}>
          <span className="truncate">{label}</span>
          <ChevronsUpDown className="size-4 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b p-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an account" aria-label="Find an account" className="h-8" />
        </div>
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex items-center gap-2">
            <Checkbox id="acct-all" checked={all} onCheckedChange={() => onChange(new Set())} />
            <label htmlFor="acct-all" className="text-sm font-medium">All accounts ({rows.length})</label>
          </div>
          {!all && <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => onChange(new Set())}>Clear</Button>}
        </div>
        <ul className="max-h-72 overflow-y-auto p-1" aria-label="Accounts">
          {shown.map((r) => (
            <li key={r.id} className="flex items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-muted">
              <Checkbox id={`acct-${r.id}`} checked={picked.has(r.id)} onCheckedChange={(v) => toggle(r.id, v === true)} />
              <label htmlFor={`acct-${r.id}`} className="flex-1 text-sm">{r.name}</label>
              <span className="text-xs tabular-nums text-muted-foreground">{r.last ? fmtK(r.last.k) : ""}</span>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2 py-3 text-sm">No matching accounts</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function ConsumptionPage() {
  const { book } = useBook();
  return <ConsumptionView key={book} book={book} />;
}

function ConsumptionView({ book }: { book: string }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [threshold, setThreshold] = useState("10");
  const [selected, setSelected] = useState<string | undefined>();
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const cons = usePagedList(["consumption", "all"], (o) => ConsumptionSvc.getAll(o), { orderBy: ["WeekOrder asc"], top: 1000 });

  const { rows: allRows, noData } = useMemo(() => {
    const inBook = accounts.rows.filter((a) => a.ID !== undefined && !a.MergedInto && choice(a.Book) === book);
    const byRef = new Map<number, Point[]>();
    cons.rows.forEach((c) => {
      if (!c.AccountRef || c.UsageK === undefined || c.WeekOrder === undefined) return;
      const list = byRef.get(c.AccountRef) ?? [];
      list.push({ key: c.WeekOrder, label: c.Title, k: c.UsageK });
      byRef.set(c.AccountRef, list);
    });
    // accounts that share an ExternalAccountId (same customer recorded twice in CRM) show once
    const groups = new Map<string, { refs: number[]; names: string[]; externalId?: number }>();
    inBook.forEach((a) => {
      const id = a.ConsumptionKey ? `k${a.ConsumptionKey}` : a.ExternalAccountId ? `t${a.ExternalAccountId}` : `a${a.ID}`;
      const g = groups.get(id) ?? { refs: [], names: [], externalId: a.ExternalAccountId };
      g.refs.push(a.ID!);
      if (!g.names.includes(a.Title)) g.names.push(a.Title);
      groups.set(id, g);
    });
    const out: Row[] = [];
    const empty: string[] = [];
    groups.forEach((g, id) => {
      const pts = (g.refs.map((r) => byRef.get(r)).find((p) => p && p.length) ?? []).slice().sort((a, b) => a.key - b.key);
      if (!pts.length) { empty.push(g.names.join(" / ")); return; }
      const last = pts[pts.length - 1], prev = pts[pts.length - 2];
      out.push({ id, refs: g.refs, name: g.names.join(" / "), externalId: g.externalId, points: pts, last, prev,
        deltaK: prev ? last.k - prev.k : undefined, pct: prev && prev.k > 0 ? ((last.k - prev.k) / prev.k) * 100 : undefined });
    });
    out.sort((a, b) => (b.last?.k ?? 0) - (a.last?.k ?? 0));
    return { rows: out, noData: empty.sort() };
  }, [accounts.rows, cons.rows, book]);
  // Deep link from the Accounts page: /consumption?account=<account id> opens with that account picked.
  const [params, setParams] = useSearchParams();
  const linked = Number(params.get("account") || 0);
  useEffect(() => {
    if (!linked || allRows.length === 0) return;
    const hit = allRows.find((r) => r.refs.includes(linked));
    if (hit) { setPicked(new Set([hit.id])); setSelected(hit.id); }
    setParams((p) => { p.delete("account"); return p; }, { replace: true });
  }, [linked, allRows, setParams]);
  const rows = useMemo(() => (picked.size ? allRows.filter((r) => picked.has(r.id)) : allRows), [allRows, picked]);
  // Only chart months every selected account has data for, so accounts whose history starts later don't look like a spike.
  const { months, commonStart, partial } = useMemo(() => {
    const firsts = rows.map((r) => r.points[0]?.key).filter((k): k is number => k !== undefined);
    const start = firsts.length ? Math.max(...firsts) : 0;
    const monthMap = new Map<number, Point>();
    rows.forEach((r) => r.points.forEach((p) => {
      if (p.key < start) return;
      const m = monthMap.get(p.key);
      monthMap.set(p.key, { key: p.key, label: p.label, k: (m?.k ?? 0) + p.k });
    }));
    const list = [...monthMap.values()].sort((a, b) => a.key - b.key).map((m) => ({ ...m, k: Math.round(m.k * 10) / 10 }));
    return { months: list, commonStart: list[0]?.label, partial: firsts.some((k) => k < start) };
  }, [rows]);

  const t = Number(threshold);
  const flagged = rows.filter((r) => r.pct !== undefined && Math.abs(r.pct) >= t);
  const current = rows.find((r) => r.id === selected) ?? rows[0];
  const monthKeys = useMemo(() => {
    const keys = new Set<number>();
    allRows.forEach((r) => {
      if (r.last && r.prev) { keys.add(r.last.key); keys.add(r.prev.key); }
    });
    return [...keys].sort((a, b) => b - a).slice(0, 4); // the newest months in play
  }, [allRows]);
  const recent = useRecentServices(monthKeys);
  const drivers = useMemo(() => {
    const m = new Map<string, Driver[]>();
    if (!recent.data) return m;
    rows.forEach((r) => {
      if (!r.last || !r.prev) return;
      m.set(r.id, driversFor(recent.data, Math.min(...r.refs), r.last.key, r.prev.key, (r.deltaK ?? 0) >= 0));
    });
    return m;
  }, [recent.data, rows]);
  const driverText = (r: Row) => {
    const d = drivers.get(r.id);
    if (recent.isPending) return "Checking which services moved…";
    if (recent.isError) return "Couldn't load the service breakdown";
    if (!d || d.length === 0) return "No service-level breakdown for this account";
    return d.map((x) => `${x.name} ${signedK(x.delta)}`).join(" · ");
  };
  const lastMonth = months[months.length - 1], prevMonth = months[months.length - 2];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Usage &amp; consumption</h1>
        <div className="flex flex-wrap items-center gap-2">
          <AccountFilter rows={allRows} picked={picked} onChange={(n) => { setPicked(n); setSelected(undefined); }} />
          <Select value={threshold} onValueChange={setThreshold}>
            <SelectTrigger className="w-52" aria-label="Flag period-over-period change of at least"><SelectValue /></SelectTrigger>
            <SelectContent>
              {["5", "10", "20", "30"].map((v) => <SelectItem key={v} value={v}>Flag changes of ±{v}% or more</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {accounts.query.isPending || cons.query.isPending ? (
        <LoadingState rows={3} />
      ) : accounts.query.isError ? (
        <ConnectorErrorState error={accounts.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void accounts.query.refetch()}>Retry</Button>} />
      ) : cons.query.isError ? (
        <ConnectorErrorState error={cons.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void cons.query.refetch()}>Retry</Button>} />
      ) : rows.length === 0 ? (
        <p className="py-10 text-sm">No consumption data for these accounts yet.</p>
      ) : (
        <>
          <section aria-labelledby="total-heading" className="rounded-xl border bg-card p-4">
            <h2 id="total-heading" className="text-base font-semibold">
              {picked.size === 0 ? `Total consumed revenue, all ${rows.length} accounts ($K)` : rows.length === 1 ? `${rows[0].name} consumed revenue ($K)` : `Total consumed revenue, ${rows.length} selected accounts ($K)`}
            </h2>
            {lastMonth && (
              <p className="mt-1 text-sm text-muted-foreground">
                {lastMonth.label}: {fmtK(lastMonth.k)}{prevMonth ? `, ${lastMonth.k >= prevMonth.k ? "up" : "down"} ${fmtK(Math.abs(lastMonth.k - prevMonth.k))} from ${prevMonth.label}` : ""}; {flagged.length} {flagged.length === 1 ? "account" : "accounts"} moved ±{t}% or more.
                {partial && commonStart ? ` Chart starts ${commonStart}, the first month every selected account has data; pick fewer accounts to see more history.` : ""}
              </p>
            )}
            <div aria-hidden="true" className="mt-3">
              <ChartContainer config={totalConfig} className="h-52 w-full">
                <AreaChart data={months} accessibilityLayer={false} margin={{ left: 0, right: 12, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
                  <YAxis tickLine={false} axisLine={false} width={56} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Area dataKey="k" type="monotone" stroke="var(--color-k)" fill="var(--color-k)" fillOpacity={0.15} strokeWidth={2} />
                </AreaChart>
              </ChartContainer>
            </div>
            <Collapsible>
              <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group gap-1 px-2">View data<ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" /></Button></CollapsibleTrigger>
              <CollapsibleContent>
                <Table>
                  <TableHeader><TableRow><TableHead>Period</TableHead><TableHead className="text-right">Total ($K)</TableHead></TableRow></TableHeader>
                  <TableBody>{months.map((m) => <TableRow key={m.key}><TableCell>{m.label}</TableCell><TableCell className="text-right tabular-nums">{m.k.toLocaleString()}</TableCell></TableRow>)}</TableBody>
                </Table>
              </CollapsibleContent>
            </Collapsible>
          </section>

          {flagged.length > 0 && (
            <section aria-labelledby="moves-heading" className="rounded-xl border bg-card p-4">
              <h2 id="moves-heading" className="flex items-center gap-2 text-base font-semibold"><Zap className="size-4" aria-hidden="true" />What's behind the spikes and drops</h2>
              <p className="mt-1 text-sm text-muted-foreground">Accounts that moved ±{t}% or more in their latest closed month, with the services that changed most.</p>
              <ul className="mt-2 divide-y">
                {[...flagged].sort((a, b) => Math.abs(b.deltaK ?? 0) - Math.abs(a.deltaK ?? 0)).map((r) => {
                  const up = (r.deltaK ?? 0) >= 0;
                  return (
                    <li key={r.id}>
                      <button type="button" onClick={() => setSelected(r.id)} className="flex w-full flex-wrap items-start gap-x-4 gap-y-1 rounded-md px-2 py-2.5 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            {r.name}
                            <ToneBadge tone={up ? "blue" : "amber"}>{up ? "Spike" : "Drop"} {up ? "+" : ""}{r.pct?.toFixed(1)}%</ToneBadge>
                          </span>
                          <span className="block text-sm">
                            {r.prev?.label} → {r.last?.label}: {r.prev ? fmtK(r.prev.k) : "-"} → {r.last ? fmtK(r.last.k) : "-"} ({signedK(r.deltaK ?? 0)})
                          </span>
                          <span className="block text-sm text-muted-foreground"><span className="font-medium text-foreground">{up ? "Driven by" : "Biggest declines"}:</span> {driverText(r)}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <section aria-labelledby="acct-heading" className="rounded-xl border bg-card p-4">
              <h2 id="acct-heading" className="text-base font-semibold">By account, latest period</h2>
              <ul className="mt-2 divide-y">
                {rows.map((r) => {
                  const up = (r.pct ?? 0) >= 0;
                  const hit = r.pct !== undefined && Math.abs(r.pct) >= t;
                  const active = r.id === current?.id;
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelected(r.id)}
                        className={cn("flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-2 py-2.5 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", active && "bg-muted ring-1 ring-primary")}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{r.name}</span>
                          <span className="block text-xs text-muted-foreground">{r.externalId ? `${ACCOUNT_ID_LABEL} ${r.externalId} · ` : ""}{r.last?.label}</span>
                        </span>
                        <Spark values={r.points.slice(-6).map((p) => p.k)} />
                        <span className="w-24 text-right text-sm font-medium tabular-nums">{r.last ? fmtK(r.last.k) : "-"}</span>
                        <span className="flex w-28 items-center justify-end gap-1 text-sm tabular-nums">
                          {r.pct === undefined ? "-" : (
                            <>
                              {up ? <ArrowUpRight className="size-4" aria-hidden="true" /> : <ArrowDownRight className="size-4" aria-hidden="true" />}
                              {up ? "+" : ""}{r.pct.toFixed(1)}%
                            </>
                          )}
                        </span>
                        <span className="w-24 text-right">{hit && <ToneBadge tone={up ? "blue" : "amber"}>{up ? "Spike" : "Drop"}</ToneBadge>}</span>
                        {hit && <span className="basis-full text-xs text-muted-foreground">{up ? "Driven by" : "Biggest declines"}: {driverText(r)}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="pt-2"><PagerControls pager={cons} prevLabel="Previous rows" nextLabel="More rows" /></div>
              {noData.length > 0 && (
                <Collapsible className="mt-3 border-t pt-3">
                  <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group gap-1 px-2">{noData.length} accounts without consumption data<ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" /></Button></CollapsibleTrigger>
                  <CollapsibleContent><ul className="mt-1 columns-1 space-y-0.5 pl-2 text-sm sm:columns-2">{noData.map((n) => <li key={n}>{n}</li>)}</ul></CollapsibleContent>
                </Collapsible>
              )}
            </section>
            {current && <ServicePanel key={current.id} row={current} />}
          </div>
        </>
      )}
    </div>
  );
}

const FAMILIES = ["AI services", "Databricks", "Databases", "Fabric & analytics", "Developer & GitHub", "Security", "Infrastructure & apps"] as const;
type Family = (typeof FAMILIES)[number];
// Families group the model's own service groupings (ServiceCompGrouping / StrategicPillar) for scanning.
function familyOf(group: string, pillar: string): Family {
  const g = group.toLowerCase(), p = pillar.toLowerCase();
  if (p === "databricks") return "Databricks";
  if (g === "foundry" || g === "copilot studio" || g.includes("ai consumed revenue") || g === "gpu iaas" || p.startsWith("foundry") || p.startsWith("copilot studio")) return "AI services";
  if (g === "databases") return "Databases";
  if (g === "fabric" || g === "rest of analytics" || g.includes("power bi")) return "Fabric & analytics";
  if (g.includes("github") || g.includes("developer")) return "Developer & GitHub";
  if (g.includes("defender") || g === "sentinel" || g.includes("security")) return "Security";
  return "Infrastructure & apps";
}
const familyConfig = { k: { label: `${USAGE_LABEL} ($K)`, color: "var(--chart-1)" } } satisfies ChartConfig;

function ServicePanel({ row }: { row: Row }) {
  const ref = Math.min(...row.refs);
  const svc = usePagedList(["serviceusage", ref], (o) => ServiceSvc.getAll(o), { filter: `AccountRef eq ${ref}`, orderBy: ["MonthKey desc"], top: 1000 });
  const months = useMemo(() => {
    const m = new Map<number, string>();
    svc.rows.forEach((r) => r.MonthKey && m.set(r.MonthKey, r.Month ?? String(r.MonthKey)));
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [svc.rows]);
  const [monthKey, setMonthKey] = useState<string | undefined>();
  const [family, setFamily] = useState<string>("all");
  const k1 = monthKey ? Number(monthKey) : months[0]?.[0];
  const k0 = months.find(([k]) => k < (k1 ?? 0))?.[0];
  const data = useMemo(() => {
    const keyOf = (r: { Title: string; ServiceGroup?: string; Pillar?: string }) => `${r.ServiceGroup}|${r.Pillar}|${r.Title}`;
    const prev = new Map<string, number>();
    svc.rows.filter((r) => r.MonthKey === k0).forEach((r) => prev.set(keyOf(r), (prev.get(keyOf(r)) ?? 0) + (r.UsageK ?? 0)));
    const cur = new Map<string, { name: string; group: string; fam: Family; k: number; delta: number }>();
    svc.rows.filter((r) => r.MonthKey === k1).forEach((r) => {
      const key = keyOf(r);
      const e = cur.get(key) ?? { name: r.Title, group: r.ServiceGroup ?? "Other", fam: familyOf(r.ServiceGroup ?? "", r.Pillar ?? ""), k: 0, delta: 0 };
      e.k += r.UsageK ?? 0;
      cur.set(key, e);
    });
    cur.forEach((e, key) => { e.delta = e.k - (prev.get(key) ?? 0); });
    const services = [...cur.values()].sort((a, b) => b.k - a.k);
    const fams = FAMILIES.map((f) => {
      const list = services.filter((s) => s.fam === f);
      return { name: f, k: Math.round(list.reduce((n, s) => n + s.k, 0) * 10) / 10, delta: Math.round(list.reduce((n, s) => n + s.delta, 0) * 10) / 10 };
    }).filter((f) => f.k > 0);
    const movers = [...services].filter((x) => Math.abs(x.delta) >= 0.05).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 4);
    return { services, fams, movers };
  }, [svc.rows, k1, k0]);
  const monthLabel = months.find(([k]) => k === k1)?.[1];
  const prevLabel = months.find(([k]) => k === k0)?.[1];
  const shown = data.services.filter((s) => family === "all" || s.fam === family);
  const fam = (n: string) => data.fams.find((f) => f.name === n);
  const signed = (v: number) => `${v >= 0 ? "+" : "−"}${fmtK(Math.abs(v))}`;

  return (
    <section aria-labelledby="svc-heading" className="self-start rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="svc-heading" className="text-base font-semibold">{row.name} by service</h2>
        {months.length > 0 && (
          <Select value={String(k1)} onValueChange={setMonthKey}>
            <SelectTrigger className="w-36" aria-label="Month"><SelectValue /></SelectTrigger>
            <SelectContent>{months.map(([k, l]) => <SelectItem key={k} value={String(k)}>{l}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      {svc.query.isPending ? (
        <LoadingState rows={3} className="mt-3" />
      ) : svc.query.isError ? (
        <ConnectorErrorState error={svc.query.error} connector={SP} className="py-6" action={<Button size="sm" variant="outline" onClick={() => void svc.query.refetch()}>Retry</Button>} />
      ) : data.services.length === 0 ? (
        <p className="mt-2 text-sm">No service-level consumption for this account.</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted-foreground">
            {monthLabel}{prevLabel ? ` vs ${prevLabel}` : ""}: {(["AI services", "Databricks", "Databases"] as const).map((n) => {
              const f = fam(n);
              return f ? `${n} ${fmtK(f.k)}${prevLabel ? ` (${signed(f.delta)})` : ""}` : `${n} none`;
            }).join("; ")}.
          </p>
          {prevLabel && data.movers.length > 0 && (
            <p className="mt-1 text-sm"><span className="font-medium">Biggest changes vs {prevLabel}:</span> {data.movers.map((x) => `${x.name} ${signed(x.delta)}`).join(" · ")}</p>
          )}
          <div aria-hidden="true" className="mt-3">
            <ChartContainer config={familyConfig} className="h-56 w-full">
              <BarChart data={data.fams} layout="vertical" accessibilityLayer={false} margin={{ left: 4, right: 12 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} width={132} fontSize={11} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="k" fill="var(--color-k)" radius={4} />
              </BarChart>
            </ChartContainer>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Services</h3>
            <Select value={family} onValueChange={setFamily}>
              <SelectTrigger className="w-52" aria-label="Service family"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All services</SelectItem>
                {data.fams.map((f) => <SelectItem key={f.name} value={f.name}>{f.name} ({fmtK(f.k)})</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="mt-2 max-h-[28rem] overflow-y-auto rounded-md border" role="region" aria-label="Service table" tabIndex={0}>
            <Table>
              <TableHeader><TableRow>
                <TableHead className="whitespace-normal">Service</TableHead>
                <TableHead className="whitespace-normal">Service group</TableHead>
                <TableHead className="text-right">{monthLabel}</TableHead>
                <TableHead className="text-right">vs {prevLabel ?? "prior"}</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {shown.map((s) => (
                  <TableRow key={`${s.group}|${s.name}`}>
                    <TableCell className="whitespace-normal">{s.name}<span className="block text-xs text-muted-foreground">{s.fam}</span></TableCell>
                    <TableCell className="whitespace-normal">{s.group}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtK(s.k)}</TableCell>
                    <TableCell className="text-right tabular-nums">{prevLabel ? signed(s.delta) : "-"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="pt-2"><PagerControls pager={svc} prevLabel="Previous rows" nextLabel="More rows" /></div>
        </>
      )}
    </section>
  );
}
