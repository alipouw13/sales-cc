import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronLeft, ChevronRight, Cpu, Gauge, Landmark, Lightbulb, Mail, Newspaper, Rocket, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConnectorErrorState, EmptyState, LoadingState } from "@/components/states";
import { SP } from "@/components/common";
import { LinkList } from "@/components/calls";
import { choice, usePagedList } from "@/data/live";
import { useBook } from "@/data/book";
import { INDUSTRY_LABEL, NEWS_SEARCH_HINT } from "@/data/owner";
import { safeUrl } from "@/lib/safe-url";
import { NewsEmailButton, SuggestedEmails, requestFor, useNewsRequests } from "@/components/news-email";
import { StoryAccountConnections, StoryActionButtons, isStoryDismissed, useNewsGrounding, type NewsGroundingData } from "@/components/news-actions";
import { cn } from "@/lib/utils";
import {
  Accounts_6e94e684Service as AccountsSvc,
  NewsBriefings_6e94e684Service as BriefSvc,
  NewsItems_6e94e684Service as ItemSvc,
} from "../../generated";
import type { NewsBriefings_6e94e684Read as Briefing } from "../../generated/models/NewsBriefings_6e94e684Model";
import type { NewsItems_6e94e684Read as Item } from "../../generated/models/NewsItems_6e94e684Model";

/** A briefing date as yyyy-mm-dd, or "" when the stored value is not a plain date (it is used inside a list filter). */
const isoDay = (v?: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v ?? "") ? (v as string) : "");
type SectionKey = "all" | "Tech & AI" | "Product updates" | "Financial" | "Account";
const SECTIONS: { key: Exclude<SectionKey, "all">; label: string; icon: typeof Cpu }[] = [
  { key: "Tech & AI", label: "Tech & AI", icon: Cpu },
  { key: "Product updates", label: "Product updates", icon: Rocket },
  { key: "Financial", label: INDUSTRY_LABEL, icon: Landmark },
  { key: "Account", label: "Your accounts", icon: Building2 },
];
const ALL_ACCOUNTS = "__all";

const lines = (s?: string) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const sectionOf = (it: Item): Exclude<SectionKey, "all"> | "Other" =>
  it.Section === "Tech & AI" || it.Section === "Product updates" || it.Section === "Financial" || it.Section === "Account" ? it.Section : "Other";

function dateLabel(iso?: string, long = false) {
  if (!iso) return "";
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString("en-US", long ? { weekday: "long", month: "long", day: "numeric", year: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
}
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

async function getAllRows<T>(fetchPage: (skipToken?: string) => Promise<{ success: boolean; data?: T[]; skipToken?: string; error?: unknown }>, max = 5000) {
  const rows: T[] = [];
  let token: string | undefined;
  do {
    const r = await fetchPage(token);
    if (!r.success) throw r.error ?? new Error("SharePoint read failed");
    rows.push(...(r.data ?? []));
    token = r.skipToken?.trim() || undefined;
  } while (token && rows.length < max);
  return rows;
}

/** Relevance as a labelled level plus the score, so the number is never the only cue. */
const relevanceLevel = (n?: number | null) => (n === undefined || n === null ? undefined : n >= 70 ? "High" : n >= 45 ? "Medium" : "Low");
const REL_STYLE: Record<string, string> = {
  High: "border-green-700 text-green-800 dark:border-green-400 dark:text-green-300",
  Medium: "border-amber-700 text-amber-800 dark:border-amber-400 dark:text-amber-300",
  Low: "border-border text-muted-foreground",
};
const STATUS_STYLE: Record<string, string> = {
  GA: "bg-green-700 text-white dark:bg-green-800",
  Preview: "bg-sky-700 text-white dark:bg-sky-800",
  Retiring: "bg-red-700 text-white dark:bg-red-800",
  Retired: "bg-red-900 text-white",
  Announcement: "bg-secondary text-secondary-foreground",
  Update: "bg-secondary text-secondary-foreground",
};
const STATUS_LABEL: Record<string, string> = { GA: "Generally available", Preview: "Preview", Retiring: "Retiring", Retired: "Retired", Announcement: "Announcement", Update: "Update" };

function StoryMeta({ it }: { it: Item }) {
  const lvl = relevanceLevel(it.Relevance);
  const st = it.ReleaseStatus || "";
  if (!lvl && !st && !it.Source) return null;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
      {st && <span className={cn("rounded-full px-2 py-0.5 font-medium", STATUS_STYLE[st] ?? STATUS_STYLE.Update)}>{STATUS_LABEL[st] ?? st}</span>}
      {lvl && (
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium", REL_STYLE[lvl])} title={it.RelevanceWhy || undefined}>
          <Gauge className="size-3" aria-hidden="true" />{lvl} relevance · {Math.round(it.Relevance!)}%
        </span>
      )}
      {it.Category && <span className="text-muted-foreground">{it.Category}</span>}
      {it.Source && <span className="text-muted-foreground">· {it.Source}</span>}
    </div>
  );
}

function StoryCard({ it, showContext, grounding }: { it: Item; showContext?: boolean; grounding: NewsGroundingData }) {
  const sec = sectionOf(it);
  const requests = useNewsRequests();
  return (
    <article className="flex flex-col justify-between rounded-xl border bg-card p-4">
      <div>
        {showContext && (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{dateLabel(it.BriefingDate)}</span>
            <Badge variant="secondary" className="font-normal">{sec === "Account" ? it.AccountName || "Account" : sec === "Financial" ? INDUSTRY_LABEL : sec}</Badge>
          </div>
        )}
        <StoryMeta it={it} />
        <h3 className="leading-snug font-semibold">{it.Title}</h3>
        {it.RelevanceWhy && !isStoryDismissed(it) && relevanceLevel(it.Relevance) !== "Low" && <p className="mt-1 text-xs text-muted-foreground">Why it's relevant: {it.RelevanceWhy}</p>}
        {it.Summary && <p className="mt-1.5 text-sm text-muted-foreground">{it.Summary}</p>}
        <StoryAccountConnections story={it} grounding={grounding} />
        {it.WhyItMatters && (
          <div className="mt-3 flex gap-2 rounded-lg bg-primary/5 px-3 py-2 text-sm">
            <Lightbulb className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <p><span className="font-medium">Play: </span>{it.WhyItMatters}</p>
          </div>
        )}
        {it.Links && <div className="mt-2"><LinkList text={it.Links} /></div>}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-1">
        <StoryActionButtons story={it} grounding={grounding} />
        <NewsEmailButton story={it} requested={requestFor(requests.data, it)} />
      </div>
    </article>
  );
}

function BriefingView({ b, items, filter, minLevel, updates, grounding }: { b: Briefing; items: Item[]; filter: SectionKey; minLevel: number; updates: Item[]; grounding: NewsGroundingData }) {
  const takeaways = lines(b.Takeaways).map((l) => {
    const i = l.indexOf(" | ");
    return i > 0 ? { head: l.slice(0, i), text: l.slice(i + 3) } : { head: "", text: l };
  });
  const notes = lines(b.NotesGaps);
  const shown = SECTIONS.filter((s) => filter === "all" || filter === s.key);
  items = [...items, ...updates.filter((u) => !items.some((i) => i.ID === u.ID))];
  const other = items.filter((it) => sectionOf(it) === "Other");
  return (
    <div className="space-y-8">
      {b.Intro && <p className="text-sm text-muted-foreground">{b.Intro}</p>}
      {filter === "all" && takeaways.length > 0 && (
        <section aria-labelledby="takeaways-h">
          <h2 id="takeaways-h" className="mb-3 text-lg font-semibold">Top takeaways</h2>
          <ol className="grid gap-3 md:grid-cols-3">
            {takeaways.map((t, i) => (
              <li key={i} className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                {t.head && <p className="font-semibold leading-snug">{t.head}</p>}
                <p className="mt-1 text-sm text-muted-foreground">{t.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
      {(filter === "all" || filter === "Account") && <SuggestedEmails items={items} />}
      {shown.map((s) => {
        const rows = items.filter((it) => sectionOf(it) === s.key && (!minLevel || (it.Relevance ?? 100) >= minLevel)).sort((a, b) => (b.Relevance ?? -1) - (a.Relevance ?? -1) || (a.Position ?? 0) - (b.Position ?? 0));
        const Icon = s.icon;
        const groups = s.key === "Account" ? [...new Set(rows.map((r) => r.AccountName || "Other"))] : [""];
        return (
          <section key={s.key} aria-labelledby={`sec-${s.key}`}>
            <h2 id={`sec-${s.key}`} className="mb-3 flex items-center gap-2 text-lg font-semibold">
              <Icon className="size-5 text-primary" aria-hidden="true" />{s.label}
              <span className="text-sm font-normal text-muted-foreground">({rows.length})</span>
            </h2>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No stories in this section.</p>
            ) : (
              <div className="space-y-5">
                {groups.map((g) => (
                  <div key={g || "all"} className="space-y-3">
                    {g && <h3 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">{g}</h3>}
                    <div className="grid gap-3 lg:grid-cols-2">
                      {rows.filter((r) => !g || (r.AccountName || "Other") === g).map((it) => <StoryCard key={it.ID} it={it} grounding={grounding} />)}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {s.key === "Account" && b.NoMaterialNews && (
              <p className="mt-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">No material news: </span>{b.NoMaterialNews}</p>
            )}
          </section>
        );
      })}
      {filter === "all" && other.length > 0 && (
        <section aria-labelledby="sec-other">
          <h2 id="sec-other" className="mb-3 text-lg font-semibold">More</h2>
          <div className="grid gap-3 lg:grid-cols-2">{other.map((it) => <StoryCard key={it.ID} it={it} grounding={grounding} />)}</div>
        </section>
      )}
      {filter === "all" && notes.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="px-0 text-muted-foreground">Coverage notes and gaps ({notes.length})</Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

export function NewsPage() {
  const { book } = useBook();
  const [picked, setPicked] = useState<string | undefined>();
  const [filter, setFilter] = useState<SectionKey>("all");
  const [q, setQ] = useState("");
  const [account, setAccount] = useState(ALL_ACCOUNTS);
  const [minLevel, setMinLevel] = useState(0);

  const acctList = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const { myAcctById, myAcctNames } = useMemo(() => {
    const byId = new Map<number, string>();
    const byNorm = new Map<string, string>();
    for (const a of acctList.rows) {
      if (a.ID === undefined || a.MergedInto || a.HandoffStatus === "Handed off" || choice(a.Book) !== book) continue;
      byId.set(a.ID, a.Title);
      byNorm.set(a.Title.trim().toLowerCase(), a.Title);
    }
    return { myAcctById: byId, myAcctNames: byNorm };
  }, [acctList.rows, book]);

  const resolveAccountName = useMemo(
    () => (it: Item): string | undefined => {
      if (it.AccountRef !== undefined && myAcctById.has(it.AccountRef)) return myAcctById.get(it.AccountRef);
      const raw = (it.AccountName ?? "").trim();
      if (!raw) return undefined;
      if (myAcctNames.has(raw.toLowerCase())) return myAcctNames.get(raw.toLowerCase());
      for (const [norm, title] of myAcctNames.entries()) {
        if (norm.startsWith(raw.toLowerCase()) || raw.toLowerCase().startsWith(norm)) return title;
      }
      return acctList.query.isSuccess ? undefined : raw;
    },
    [myAcctById, myAcctNames, acctList.query.isSuccess],
  );

  const normalizeItems = useMemo(
    () => (items: Item[]): Item[] =>
      items
        .filter((i) => (i.Book || "My book") === book && !isStoryDismissed(i))
        .map((i) => (sectionOf(i) === "Account" ? { ...i, AccountName: resolveAccountName(i) } : i))
        .filter((i) => sectionOf(i) !== "Account" || !!i.AccountName),
    [book, resolveAccountName],
  );
  const grounding = useNewsGrounding();

  const briefings = useQuery({
    queryKey: ["newsbriefings"],
    queryFn: () => getAllRows<Briefing>((t) => BriefSvc.getAll({ orderBy: ["ID desc"], maxPageSize: 200, skipToken: t }), 1000),
  });
  const list = useMemo(
    () => (briefings.data ?? []).filter((b) => (b.Book || "My book") === book && b.BriefingDate).sort((a, b) => (b.BriefingDate! < a.BriefingDate! ? -1 : 1)),
    [briefings.data, book],
  );
  const current = list.find((b) => b.BriefingDate === picked) ?? list[0];
  const idx = current ? list.indexOf(current) : -1;

  const searching = q.trim().length > 1 || account !== ALL_ACCOUNTS;
  const dayItems = useQuery({
    queryKey: ["newsitems", "day", current?.BriefingDate],
    enabled: !!current?.BriefingDate,
    queryFn: () => getAllRows<Item>((t) => ItemSvc.getAll({ filter: `BriefingDate eq '${isoDay(current!.BriefingDate)}'`, orderBy: ["Position asc"], maxPageSize: 200, skipToken: t }), 400),
  });
  const allItems = useQuery({
    queryKey: ["newsitems", "all"],
    queryFn: () => getAllRows<Item>((t) => ItemSvc.getAll({ orderBy: ["ID desc"], maxPageSize: 500, skipToken: t }), 6000),
  });

  const scopedAllItems = useMemo(() => normalizeItems(allItems.data ?? []), [allItems.data, normalizeItems]);
  const scopedDayItems = useMemo(() => normalizeItems(dayItems.data ?? []), [dayItems.data, normalizeItems]);

  const accounts = useMemo(
    () => [...new Set([...myAcctById.values(), ...scopedAllItems.filter((i) => i.AccountName).map((i) => i.AccountName!)])].sort((a, b) => a.localeCompare(b)),
    [myAcctById, scopedAllItems],
  );

  const results = useMemo(() => {
    if (!searching) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    return scopedAllItems
      .filter((i) => account === ALL_ACCOUNTS || i.AccountName === account)
      .filter((i) => filter === "all" || sectionOf(i) === filter)
      .filter((i) => !minLevel || (i.Relevance ?? 100) >= minLevel)
      .filter((i) => {
        if (!words.length) return true;
        const hay = `${i.Title} ${i.Summary ?? ""} ${i.WhyItMatters ?? ""} ${i.AccountName ?? ""} ${i.ReleaseStatus ?? ""} ${i.Source ?? ""} ${i.MatchedAccounts ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => ((b.BriefingDate ?? "") + String(1000 - (b.Position ?? 0))).localeCompare((a.BriefingDate ?? "") + String(1000 - (a.Position ?? 0))))
      .slice(0, 150);
  }, [searching, scopedAllItems, account, filter, q, minLevel]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of scopedAllItems) if (i.BriefingDate) m.set(i.BriefingDate, (m.get(i.BriefingDate) ?? 0) + 1);
    return m;
  }, [scopedAllItems]);

  // Product updates come from weekly newsletters: show the ones from the 7 days up to this briefing.
  const updates = useMemo(() => {
    const d = current?.BriefingDate;
    if (!d) return [];
    const from = new Date(`${d}T12:00:00`);
    from.setDate(from.getDate() - 7);
    const fromIso = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
    return scopedAllItems.filter((i) => i.Section === "Product updates" && (i.BriefingDate ?? "") > fromIso && (i.BriefingDate ?? "") <= d);
  }, [scopedAllItems, current?.BriefingDate]);

  const emailLink = safeUrl(current?.WebLink);
  const isToday = current?.BriefingDate === todayIso();

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">News</h1>
          <p className="text-sm text-muted-foreground">Your morning briefing on tech and AI, product updates, financial services and your accounts, with every past edition.</p>
        </div>
        {current && !searching && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="icon" variant="outline" aria-label="Older briefing" disabled={idx >= list.length - 1} onClick={() => setPicked(list[idx + 1]?.BriefingDate)}><ChevronLeft className="size-4" aria-hidden="true" /></Button>
            <Select value={current.BriefingDate} onValueChange={setPicked}>
              <SelectTrigger className="w-56" aria-label="Briefing date"><SelectValue /></SelectTrigger>
              <SelectContent>
                {list.map((b) => <SelectItem key={b.ID} value={b.BriefingDate!}>{dateLabel(b.BriefingDate)}{b.BriefingDate === todayIso() ? " (today)" : ""}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button size="icon" variant="outline" aria-label="Newer briefing" disabled={idx <= 0} onClick={() => setPicked(list[idx - 1]?.BriefingDate)}><ChevronRight className="size-4" aria-hidden="true" /></Button>
            {emailLink && (
              <Button asChild size="sm" variant="ghost">
                <a href={emailLink} target="_blank" rel="noopener noreferrer"><Mail className="size-4" aria-hidden="true" />Open email<span className="sr-only">(opens in a new tab)</span></a>
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search all briefings (${NEWS_SEARCH_HINT})`} aria-label="Search all briefings" className="pl-8" />
        </div>
        <Select value={account} onValueChange={setAccount}>
          <SelectTrigger className="w-52" aria-label="Account"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_ACCOUNTS}>All accounts</SelectItem>
            {accounts.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
          </SelectContent>
        </Select>
        <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={(v) => v && setFilter(v as SectionKey)} aria-label="Section">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          {SECTIONS.map((s) => <ToggleGroupItem key={s.key} value={s.key}>{s.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <Select value={String(minLevel)} onValueChange={(v) => setMinLevel(Number(v))}>
          <SelectTrigger className="w-48" aria-label="Relevance"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="0">Any relevance</SelectItem>
            <SelectItem value="45">Medium relevance and up</SelectItem>
            <SelectItem value="70">High relevance only</SelectItem>
          </SelectContent>
        </Select>
        {searching && (
          <Button size="sm" variant="ghost" onClick={() => { setQ(""); setAccount(ALL_ACCOUNTS); }}><X className="size-4" aria-hidden="true" />Back to the briefing</Button>
        )}
      </div>

      {briefings.isPending ? (
        <LoadingState rows={4} />
      ) : briefings.isError ? (
        <ConnectorErrorState error={briefings.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void briefings.refetch()}>Retry</Button>} />
      ) : !current ? (
        <EmptyState icon={Newspaper} title={book === "Customer demo" ? "No news in the customer demo" : "No briefings yet"} description={book === "Customer demo" ? "News comes from your own morning briefing, so it only shows in My book." : "Your morning briefing appears here each weekday after it arrives in your inbox."} />
      ) : searching ? (
        <section aria-live="polite" className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {allItems.isPending ? "Searching every briefing…" : `${results.length}${results.length === 150 ? "+" : ""} ${results.length === 1 ? "story" : "stories"} across ${list.length} briefings`}
          </p>
          {allItems.isError ? (
            <ConnectorErrorState error={allItems.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void allItems.refetch()}>Retry</Button>} />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">{results.map((it) => <StoryCard key={it.ID} it={it} showContext grounding={grounding} />)}</div>
          )}
        </section>
      ) : (
        <div className="grid gap-8 lg:grid-cols-[1fr_15rem]">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold">{dateLabel(current.BriefingDate, true)}</h2>
              {isToday && <Badge>Today</Badge>}
              {!isToday && idx === 0 && <Badge variant="secondary">Latest</Badge>}
            </div>
            {dayItems.isPending ? (
              <LoadingState rows={4} />
            ) : dayItems.isError ? (
              <ConnectorErrorState error={dayItems.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void dayItems.refetch()}>Retry</Button>} />
            ) : (
              <BriefingView b={current} items={scopedDayItems} filter={filter} minLevel={minLevel} updates={updates} grounding={grounding} />
            )}
          </div>
          <aside aria-label="Past briefings" className="hidden lg:block">
            <h2 className="mb-2 text-sm font-semibold">Past briefings</h2>
            <ul className="max-h-[70vh] space-y-1 overflow-y-auto pr-1">
              {list.map((b) => (
                <li key={b.ID}>
                  <button
                    type="button"
                    onClick={() => setPicked(b.BriefingDate)}
                    aria-current={b.BriefingDate === current.BriefingDate ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
                      b.BriefingDate === current.BriefingDate && "bg-muted font-medium",
                    )}
                  >
                    <span>{dateLabel(b.BriefingDate)}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{counts.get(b.BriefingDate!) ?? b.ItemCount ?? ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}
    </div>
  );
}

export default NewsPage;
