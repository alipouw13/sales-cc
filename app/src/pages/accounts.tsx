import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, ReferenceDot, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { ArrowRight, BellRing, Check, ChevronDown, Copy, Flag, MessageSquarePlus, UserMinus, UserPlus, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { cn } from "@/lib/utils";
import { ME, TODAY, choice, names, usePagedList, useSave } from "@/data/live";
import {
  Accounts_6e94e684Service as AccountsSvc,
  Consumption_6e94e684Service as ConsumptionSvc,
  Spikes_6e94e684Service as SpikesSvc,
  Opportunities_6e94e684Service as OppsSvc,
  Milestones_6e94e684Service as MilestonesSvc,
  MilestoneComments_6e94e684Service as CommentsSvc,
  type Accounts_6e94e684Model,
  type Opportunities_6e94e684Model,
  type Milestones_6e94e684Model,
} from "../../generated";

type Account = Accounts_6e94e684Model.Accounts_6e94e684Read;
type Opportunity = Opportunities_6e94e684Model.Opportunities_6e94e684Read;
type Milestone = Milestones_6e94e684Model.Milestones_6e94e684Read;
import { SP, TONE, toneOf, SPIKE_TONE, MILESTONE_TONE, NEXT_SPIKE, money, ToneBadge, PagerControls } from "@/components/common";
import { WorkItemsFor, useOppWorkItems, type OppWorkItems } from "@/components/work-items";
import { CrmLink } from "@/components/crm-link";
import { crmUrl } from "@/data/crm";
import { CRM_LABEL, CRM_MILESTONE_ENTITY, SPECIALIST_LABEL, USAGE_LABEL } from "@/data/owner";
import { InfluencePanel } from "@/components/stakeholders";
import { NotebookPanel } from "@/components/notebook";
import { CallsPanel } from "@/components/calls";
import { useBook, type Book } from "@/data/book";
import { HandoffControl } from "@/components/handoff";
import { ArchitecturePanel } from "@/components/architecture";
import { MemoryPanel } from "@/components/memory";
import { AccountBrainPanel } from "@/components/account-brain";

// Shared list hooks - rail rows and panels use the same first-page keys, so they share cache.
const useConsumption = (accountId: number) =>
  usePagedList(["consumption", accountId], (o) => ConsumptionSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["WeekOrder desc"], top: 12 });
const useSpikes = (accountId: number) =>
  usePagedList(["spikes", accountId], (o) => SpikesSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID desc"], top: 20 });

const TABS = ["overview", "stakeholders", "architecture", "opps", "notes", "notebook", "memory", "brain"] as const;
type Tab = (typeof TABS)[number];

export function AccountsPage() {
  const { book } = useBook();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Record<Book, number | undefined>>({ "My book": undefined, "Customer demo": undefined });
  const [tab, setTab] = useState<Tab>(() => (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview");
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const inBookRows = accounts.rows.filter((a) => a.ID !== undefined && !a.MergedInto && choice(a.Book) === book);
  const handedOff = inBookRows.filter((a) => a.HandoffStatus === "Handed off");
  const visible = inBookRows.filter((a) => a.HandoffStatus !== "Handed off");
  const linked = Number(params.get("account") || 0);
  const linkedTab = params.get("tab") ?? "";
  // a search result (or any link) that names an account/tab wins over the last manual pick
  useEffect(() => {
    if (linked) setSelected((s) => (s[book] === linked ? s : { ...s, [book]: linked }));
  }, [linked, book]);
  useEffect(() => {
    if ((TABS as readonly string[]).includes(linkedTab)) setTab((t) => (t === linkedTab ? t : (linkedTab as Tab)));
  }, [linkedTab]);
  const account = inBookRows.find((a) => a.ID === (selected[book] ?? linked)) ?? visible[0];
  const pick = (id: string) => {
    setSelected((s) => ({ ...s, [book]: Number(id) }));
    setParams((p) => { p.set("account", id); return p; }, { replace: true });
  };
  const isDemo = account ? choice(account.Book) === "Customer demo" : false;
  const activeTab: Tab = isDemo && (tab === "notebook" || tab === "memory" || tab === "brain") ? "overview" : tab;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
        <h1 className="text-lg font-semibold tracking-tight">Accounts</h1>
        {accounts.query.isPending ? (
          <Skeleton className="h-9 w-80" />
        ) : accounts.query.isError ? (
          <ConnectorErrorState error={accounts.query.error} connector={SP} className="py-1" action={<Button size="sm" variant="outline" onClick={() => void accounts.query.refetch()}>Retry</Button>} />
        ) : inBookRows.length === 0 ? (
          <p className="flex items-center gap-2 text-sm"><Building2 className="size-4" aria-hidden="true" />No accounts in {book === "My book" ? "your book" : "the customer demo"} yet.</p>
        ) : (
          <Select value={account?.ID !== undefined ? String(account.ID) : undefined} onValueChange={pick}>
            <SelectTrigger className="w-full sm:w-96" aria-label="Account"><SelectValue placeholder="Choose an account" /></SelectTrigger>
            <SelectContent className="max-h-96">
              <SelectGroup>
                <SelectLabel>{book === "My book" ? `Your accounts (${visible.length})` : `Customer demo (${visible.length})`}</SelectLabel>
                {visible.map((a) => <SelectItem key={a.ID} value={String(a.ID)}>{a.Title}{a.HandoffStatus ? " · handoff in progress" : ""}</SelectItem>)}
              </SelectGroup>
              {handedOff.length > 0 && (
                <>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel>Handed off ({handedOff.length})</SelectLabel>
                    {handedOff.map((a) => <SelectItem key={a.ID} value={String(a.ID)}>{a.Title} · to {a.HandoffTo || "another SE"}</SelectItem>)}
                  </SelectGroup>
                </>
              )}
            </SelectContent>
          </Select>
        )}
        {(accounts.nextToken || accounts.hasPrevious) && <PagerControls pager={accounts} />}
      </div>

      <section id="workspace" tabIndex={-1} aria-labelledby="account-heading" className="min-w-0 flex-1 outline-none">
        {account?.ID !== undefined ? (
          <AccountWorkspace key={account.ID} account={account} accountId={account.ID} tab={activeTab} onTab={(t) => { setTab(t); setParams((p) => { p.set("tab", t); return p; }, { replace: true }); }} />
        ) : (
          <h2 id="account-heading" className="p-4 text-xl font-semibold tracking-tight md:p-6">{accounts.query.isPending ? "Loading accounts…" : "No account selected"}</h2>
        )}
      </section>
    </div>
  );
}

function AccountWorkspace({ account, accountId, tab, onTab }: { account: Account; accountId: number; tab: Tab; onTab: (t: Tab) => void }) {
  const demo = choice(account.Book) === "Customer demo";
  const consumption = useConsumption(accountId);
  const spikes = useSpikes(accountId);
  const latest = consumption.rows[0];
  const open = spikes.rows.filter((s) => choice(s.Status) !== "Customer contacted").length;
  return (
    <Tabs value={tab} onValueChange={(v) => onTab(v as Tab)} className="gap-0">
      <div className="space-y-3 px-4 pt-4 md:px-6">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id="account-heading" className="text-xl font-semibold tracking-tight">{account.Title}</h2>
          {account.HandoffStatus && <span className="text-sm text-muted-foreground">{account.HandoffStatus === "Handed off" ? `Handed off to ${account.HandoffTo || "another SE"}` : "Handoff in progress"}</span>}
          {account.Seller && <span className="text-sm text-muted-foreground">Account exec: <span className="text-foreground">{account.Seller}</span></span>}
          {account.Specialist && <span className="text-sm text-muted-foreground">{SPECIALIST_LABEL}: <span className="text-foreground">{account.Specialist}</span></span>}
          {latest?.UsageK !== undefined && <span className="text-sm text-muted-foreground">{USAGE_LABEL}: <span className="text-foreground">${latest.UsageK}K in {latest.Title}</span></span>}
          {open > 0 && <span className="inline-flex items-center gap-1 text-sm font-medium"><span className={cn("size-1.5 rounded-full", TONE.blue.dot)} aria-hidden="true" />{open} {open === 1 ? "spike" : "spikes"} to action</span>}
          {!demo && <div className="ml-auto"><HandoffControl account={account} /></div>}
        </div>
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList className="h-10 w-max">
            <TabsTrigger value="overview" className="px-3">Usage &amp; spikes</TabsTrigger>
            <TabsTrigger value="stakeholders" className="px-3">Stakeholder map</TabsTrigger>
            <TabsTrigger value="architecture" className="px-3">Tech stack</TabsTrigger>
            <TabsTrigger value="opps" className="px-3">Opportunities &amp; milestones</TabsTrigger>
            <TabsTrigger value="notes" className="px-3">Calls &amp; notes</TabsTrigger>
            {!demo && <TabsTrigger value="notebook" className="px-3">Notebook &amp; To Do</TabsTrigger>}
            {!demo && <TabsTrigger value="memory" className="px-3">Memory</TabsTrigger>}
            {!demo && <TabsTrigger value="brain" className="px-3">Ask Account Brain</TabsTrigger>}
          </TabsList>
        </div>
      </div>
      <div className="p-4 md:px-6">
        <TabsContent value="overview"><ConsumptionPanel account={account} accountId={accountId} /></TabsContent>
        <TabsContent value="stakeholders"><InfluencePanel accountId={accountId} /></TabsContent>
        <TabsContent value="architecture"><ArchitecturePanel accountId={accountId} /></TabsContent>
        <TabsContent value="opps"><OpportunitiesPanel accountId={accountId} /></TabsContent>
        <TabsContent value="notes"><CallsPanel accountId={accountId} /></TabsContent>
        {!demo && <TabsContent value="notebook"><NotebookPanel accountId={accountId} /></TabsContent>}
        {!demo && <TabsContent value="memory"><MemoryPanel accountId={accountId} accountName={account.Title} /></TabsContent>}
        {!demo && <TabsContent value="brain"><AccountBrainPanel accountId={accountId} accountName={account.Title} /></TabsContent>}
      </div>
    </Tabs>
  );
}

const chartConfig = { usage: { label: `${USAGE_LABEL} ($K)`, color: "var(--chart-1)" } } satisfies ChartConfig;

function ConsumptionPanel({ account, accountId }: { account: Account; accountId: number }) {
  const navigate = useNavigate();
  const openConsumption = () => navigate(`/consumption?account=${accountId}`);
  const consumption = useConsumption(accountId);
  const spikes = useSpikes(accountId);
  const weeks = [...consumption.rows].reverse().map((r) => ({ week: r.Title, usage: r.UsageK ?? 0 }));
  const spikeWeeks = new Set(spikes.rows.map((s) => s.Week ?? ""));
  const advance = useSave(
    ({ id, status }: { id: number; status: string; workload: string }) => SpikesSvc.update(String(id), { Status: { Value: status } }),
    ["spikes"],
    (a) => `${a.workload}: marked ${a.status.toLowerCase()}`,
  );

  const copyOutreach = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Outreach message copied");
    } catch {
      toast.error("Couldn't copy to the clipboard");
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{USAGE_LABEL} ($K)</h3>
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2" onClick={openConsumption}>Open in Usage<ArrowRight aria-hidden="true" /></Button>
        </div>
        {consumption.query.isPending ? (
          <Skeleton className="mt-3 h-52 w-full" />
        ) : consumption.query.isError ? (
          <ConnectorErrorState error={consumption.query.error} connector={SP} className="py-8" action={<Button size="sm" variant="outline" onClick={() => void consumption.query.refetch()}>Retry</Button>} />
        ) : weeks.length === 0 ? (
          <p className="py-10 text-sm">No usage data recorded for this account yet.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted-foreground">
              ${weeks[0].usage}K in {weeks[0].week} to ${weeks[weeks.length - 1].usage}K in {weeks[weeks.length - 1].week}; {weeks.filter((w) => spikeWeeks.has(w.week)).length} flagged {weeks.filter((w) => spikeWeeks.has(w.week)).length === 1 ? "spike" : "spikes"}.
            </p>
            <button
              type="button"
              aria-label={`Open ${account.Title} on the Usage page`}
              title="Open on the Usage page"
              onClick={openConsumption}
              className="mt-3 block w-full cursor-pointer rounded-md text-left outline-none transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ChartContainer config={chartConfig} className="h-52 w-full">
                <AreaChart data={weeks} accessibilityLayer={false} margin={{ left: 0, right: 12, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="week" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
                  <YAxis tickLine={false} axisLine={false} width={40} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Area dataKey="usage" type="monotone" stroke="var(--color-usage)" fill="var(--color-usage)" fillOpacity={0.15} strokeWidth={2} />
                  {weeks.filter((w) => spikeWeeks.has(w.week)).map((w) => (
                    <ReferenceDot key={w.week} x={w.week} y={w.usage} r={6} fill="#dc2626" stroke="var(--background)" strokeWidth={2} />
                  ))}
                </AreaChart>
              </ChartContainer>
            </button>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm" className="group gap-1 px-2">
                    View data <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <Table>
                    <TableHeader><TableRow><TableHead>Period</TableHead><TableHead className="text-right">$K</TableHead><TableHead>Spike</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {weeks.map((c) => (
                        <TableRow key={c.week}><TableCell>{c.week}</TableCell><TableCell className="text-right tabular-nums">{c.usage}</TableCell><TableCell>{spikeWeeks.has(c.week) ? "Yes" : ""}</TableCell></TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CollapsibleContent>
              </Collapsible>
              <PagerControls pager={consumption} prevLabel="Later weeks" nextLabel="Earlier weeks" />
            </div>
          </>
        )}
      </div>

      <div className="rounded-lg border bg-card p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><BellRing className="size-4" aria-hidden="true" />Spike alerts</h3>
        {spikes.query.isPending ? (
          <LoadingState rows={2} className="mt-3" />
        ) : spikes.query.isError ? (
          <ConnectorErrorState error={spikes.query.error} connector={SP} className="py-8" action={<Button size="sm" variant="outline" onClick={() => void spikes.query.refetch()}>Retry</Button>} />
        ) : spikes.rows.length === 0 && !spikes.hasPrevious ? (
          <div className="flex flex-col items-start gap-2 py-6 text-sm"><Check className="size-5" aria-hidden="true" />No consumption spikes on this account.</div>
        ) : (
          <>
            <ul className="mt-3 space-y-3">
              {spikes.rows.map((s) => {
                const status = choice(s.Status) || "New";
                const next = NEXT_SPIKE[status];
                const msg =
                  status === "New"
                    ? `Hi ${account.Specialist ?? "team"}, ${account.Title} usage on ${s.Title} rose ${s.ChangePct ?? 0}% in the week of ${s.Week}. Can we sync before I reach out to the customer?`
                    : `Hi team, we noticed ${s.Title} usage grew ${s.ChangePct ?? 0}% in the week of ${s.Week}. Happy to review what's driving it and make sure the architecture and capacity are set up for scale.`;
                return (
                  <li key={s.ID} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{s.Title}</div>
                        <div className="text-sm">+{s.ChangePct ?? 0}% · {s.Week}</div>
                      </div>
                      <ToneBadge tone={toneOf(SPIKE_TONE, status)}>{status}</ToneBadge>
                    </div>
                    {next && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => copyOutreach(msg)}>
                          <Copy aria-hidden="true" />{status === "New" ? `Copy note to ${SPECIALIST_LABEL}` : "Copy note to customer"}
                        </Button>
                        <Button size="sm" disabled={advance.isPending} onClick={() => advance.mutate({ id: s.ID!, status: next, workload: s.Title })}>
                          <Check aria-hidden="true" />{status === "New" ? `Mark ${SPECIALIST_LABEL} contacted` : "Mark customer contacted"}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="mt-3"><PagerControls pager={spikes} /></div>
          </>
        )}
      </div>
    </div>
  );
}

function OpportunitiesPanel({ accountId }: { accountId: number }) {
  const list = usePagedList(["opportunities", accountId], (o) => OppsSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["ID asc"], top: 20 });
  if (list.query.isPending) return <LoadingState rows={2} />;
  if (list.query.isError) return <ConnectorErrorState error={list.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void list.query.refetch()}>Retry</Button>} />;
  if (list.rows.length === 0 && !list.hasPrevious) return <div className="flex flex-col items-start gap-2 py-8 text-sm"><Flag className="size-5" aria-hidden="true" />No open opportunities on this account.</div>;
  return (
    <div className="space-y-4">
      {list.rows.filter((o) => o.ID !== undefined).map((o) => <OpportunityCard key={o.ID} opp={o} />)}
      <PagerControls pager={list} />
    </div>
  );
}

function OpportunityCard({ opp }: { opp: Opportunity }) {
  const work = useOppWorkItems(opp.ID!);
  const team = names(opp.Team);
  const milestones = usePagedList(["milestones", opp.ID], (o) => MilestonesSvc.getAll(o), { filter: `OpportunityRef eq ${opp.ID}`, orderBy: ["ID asc"], top: 50 });
  const join = useSave(() => OppsSvc.update(String(opp.ID), { JoinRequest: "Add" }), ["opportunities", "syncbar"], () => `Requested - you'll be added to the deal team in ${CRM_LABEL} at the next sync`);
  return (
    <article className="rounded-lg border bg-card" aria-labelledby={`opp-${opp.ID}`}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
        <div className="min-w-0">
          <h3 id={`opp-${opp.ID}`} className="font-semibold"><CrmLink entity="opportunity" id={opp.CrmGuid}>{opp.Title}</CrmLink></h3>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {opp.CrmId && <span><span className="text-muted-foreground">{CRM_LABEL} </span><span className="font-mono">{opp.CrmId}</span></span>}
            {opp.Stage && <span><span className="text-muted-foreground">Stage </span>{opp.Stage}</span>}
            {opp.DealValue !== undefined && String(opp.DealValue) !== "" && <span className="tabular-nums"><span className="text-muted-foreground">Value </span>{money(opp.DealValue)}</span>}
            {opp.CloseDate && <span><span className="text-muted-foreground">Close </span>{opp.CloseDate}</span>}
          </div>
          <div className="mt-1 text-sm"><span className="text-muted-foreground">Team </span>{team.length ? team.join(", ") : "none"}</div>
        </div>
        {!team.includes(ME) && (
          <div className="flex max-w-sm flex-col items-start gap-2 sm:items-end">
            {opp.JoinRequest === "Add" ? <ToneBadge tone="amber">Joining deal team at next sync</ToneBadge> : <Button size="sm" variant="outline" disabled={join.isPending} onClick={() => join.mutate(undefined)}><UserPlus aria-hidden="true" />Join opportunity team</Button>}
            <p role="note" className={cn("flex items-start gap-1.5 rounded-md border px-2 py-1 text-xs", TONE.amber.badge)}>
              <Flag className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              You're working on this deal but aren't on the {CRM_LABEL} deal team.
            </p>
          </div>
        )}
      </header>
      <div className="px-4 pt-3 empty:hidden"><WorkItemsFor items={work} /></div>
      {milestones.query.isPending ? (
        <LoadingState rows={2} className="p-4" />
      ) : milestones.query.isError ? (
        <ConnectorErrorState error={milestones.query.error} connector={SP} className="py-8" action={<Button size="sm" variant="outline" onClick={() => void milestones.query.refetch()}>Retry</Button>} />
      ) : milestones.rows.length === 0 && !milestones.hasPrevious ? (
        <p className="p-4 text-sm">No milestones on this opportunity.</p>
      ) : (
        <>
          <ul className="divide-y">{milestones.rows.filter((m) => m.ID !== undefined).map((m) => <MilestoneRow key={m.ID} m={m} work={work} />)}</ul>
          <div className="px-4 pb-4"><PagerControls pager={milestones} /></div>
        </>
      )}
    </article>
  );
}

function MilestoneRow({ m, work }: { m: Milestone; work: OppWorkItems }) {
  const owners = names(m.Owners);
  const mine = owners.includes(ME);
  const status = choice(m.Status);
  const msEntity = CRM_MILESTONE_ENTITY || undefined;
  const msHref = crmUrl(msEntity, m.CrmGuid);
  const [commenting, setCommenting] = useState(false);
  const [text, setText] = useState("");
  const comments = usePagedList(["comments", m.ID], (o) => CommentsSvc.getAll(o), { filter: `MilestoneRef eq ${m.ID}`, orderBy: ["ID asc"], top: 20 });
  const pending = m.AttachRequest === "Add" || m.AttachRequest === "Remove" ? m.AttachRequest : undefined;
  const attach = useSave(
    (req: string) => MilestonesSvc.update(String(m.ID), { AttachRequest: req, AttachState: req ? `Waiting for the next ${CRM_LABEL} sync` : "" }),
    ["milestones", "syncbar"],
    (req) => (req === "Add" ? `Milestone attach requested - confirmed at the next ${CRM_LABEL} sync.` : req === "Remove" ? `Milestone removal requested - confirmed at the next ${CRM_LABEL} sync.` : "Cancelled"),
  );
  const post = useSave(
    (body: string) => CommentsSvc.create({ Title: body.slice(0, 250), Body: body, CommentAuthor: ME, CommentDate: TODAY, MilestoneRef: m.ID }),
    ["comments"],
    () => "Milestone comment added",
  );
  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-medium"><CrmLink entity={msEntity} id={m.CrmGuid}>{m.Title}</CrmLink></div>
          <div className="text-sm text-muted-foreground">{[m.CrmNumber, m.Workload, m.Due && `due ${m.Due}`, `owners: ${owners.length ? owners.join(", ") : "none"}`].filter(Boolean).join(" · ")}</div>
        </div>
        {status && <ToneBadge tone={toneOf(MILESTONE_TONE, status)}>{status}</ToneBadge>}
      </div>
      <WorkItemsFor items={work} milestoneId={m.ID!} />
      {m.AttachSignal && !mine && (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <Flag className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span><strong>Flagged for you:</strong> {m.AttachSignal}</span>
        </div>
      )}
      {comments.query.isError ? (
        <ConnectorErrorState error={comments.query.error} connector={SP} className="py-4" action={<Button size="sm" variant="outline" onClick={() => void comments.query.refetch()}>Retry</Button>} />
      ) : comments.rows.length > 0 ? (
        <>
          <ul className="space-y-1 border-l-2 pl-3">
            {comments.rows.map((c) => <li key={c.ID} className="text-sm"><span className="font-medium">{c.CommentAuthor}</span> <span className="text-muted-foreground">{c.CommentDate}</span> - {c.Body ?? c.Title}</li>)}
          </ul>
          <PagerControls pager={comments} />
        </>
      ) : null}
      {commenting ? (
        <div className="space-y-2">
          <Label htmlFor={`c-${m.ID}`}>Milestone comment</Label>
          <Textarea id={`c-${m.ID}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
          <div className="flex gap-2">
            <Button size="sm" disabled={!text.trim() || post.isPending} onClick={() => post.mutate(text.trim(), { onSuccess: () => { setText(""); setCommenting(false); } })}>{post.isPending ? "Posting…" : "Post comment"}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setCommenting(false); setText(""); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <>
              {msHref && (
                <Button size="sm" asChild>
                  <a href={msHref} target="_blank" rel="noopener noreferrer">
                    <UserPlus aria-hidden="true" />{pending === "Add" ? `Add me on the Milestone Team in ${CRM_LABEL}` : `Remove me on the Milestone Team in ${CRM_LABEL}`}<span className="sr-only"> (opens {CRM_LABEL} in a new tab)</span>
                  </a>
                </Button>
              )}
              <ToneBadge tone="amber">{pending === "Add" ? `Not on the ${CRM_LABEL} team yet` : `Still on the ${CRM_LABEL} team`} · confirmed at next sync</ToneBadge>
              <Button size="sm" variant="ghost" disabled={attach.isPending} onClick={() => attach.mutate("")}>Cancel</Button>
            </>
          ) : (
            <Button size="sm" variant={mine ? "outline" : "default"} disabled={attach.isPending} onClick={() => { if (msHref) window.open(msHref, "_blank", "noopener,noreferrer"); attach.mutate(mine ? "Remove" : "Add"); }}>
              {mine ? <UserMinus aria-hidden="true" /> : <UserPlus aria-hidden="true" />}{mine ? "Remove me" : "Attach me"}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => setCommenting(true)}><MessageSquarePlus aria-hidden="true" />Add comment</Button>
        </div>
      )}
    </li>
  );
}
