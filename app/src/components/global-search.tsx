import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { APP_SHORTCUTS, useAppShortcut } from "@/components/shortcut-provider";
import { choice } from "@/data/live";
import { ACCOUNT_ID_LABEL, ACTIVITY_LABEL } from "@/data/owner";
import { routes } from "@/routes";
import {
  Accounts_6e94e684Service as AccountsSvc,
  Opportunities_6e94e684Service as OppsSvc,
  Milestones_6e94e684Service as MilestonesSvc,
  FollowUps_6e94e684Service as FollowSvc,
  AccountMemory_6e94e684Service as MemorySvc,
  Notes_6e94e684Service as NotesSvc,
  People_6e94e684Service as PeopleSvc,
  NotebookPages_6e94e684Service as PagesSvc,
  TodoItems_6e94e684Service as TodoSvc,
  Activities_6e94e684Service as TasksSvc,
  MeetingPrep_6e94e684Service as PrepSvc,
  ReplyRequests_6e94e684Service as RepliesSvc,
  Suggestions_6e94e684Service as SuggSvc,
} from "../../generated";

/** One searchable entry. `to` is an in-app link. */
interface Hit { group: string; title: string; detail: string; to: string; key: string; text: string }

type Row = Record<string, unknown> & { ID?: number; Title?: string; AccountRef?: number; OpportunityRef?: number };
type AnyGetAll = (o: { top: number }) => Promise<{ success: boolean; data?: unknown[]; error?: unknown }>;

async function all(getAll: AnyGetAll): Promise<Row[]> {
  const r = await getAll({ top: 1000 });
  if (!r.success) throw r.error;
  return (r.data ?? []) as Row[];
}
const s = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : choice(v as never) || "");
const clip = (t: string, n = 90) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Loads the app's lists once, only after the search is first opened (keeps the SharePoint allowance for the syncs). */
function useSearchIndex(enabled: boolean) {
  return useQuery({
    queryKey: ["global-search-index"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [accounts, opps, ms, follow, mem, notes, people, pages, todo, tasks, prep, replies, sugg] = await Promise.all(
        [AccountsSvc, OppsSvc, MilestonesSvc, FollowSvc, MemorySvc, NotesSvc, PeopleSvc, PagesSvc, TodoSvc, TasksSvc, PrepSvc, RepliesSvc, SuggSvc].map((svc) =>
          all((o) => (svc as unknown as { getAll: AnyGetAll }).getAll(o)).catch(() => [] as Row[]),
        ),
      );
      // My book only: no demo accounts, no handed-off or merged ones
      const mine = new Map<number, string>();
      accounts.forEach((a) => {
        if (a.ID !== undefined && s(a.Book) !== "Customer demo" && !a.MergedInto && a.HandoffStatus !== "Handed off") mine.set(a.ID, s(a.Title));
      });
      const oppAcct = new Map<number, number>();
      opps.forEach((o) => { if (o.ID !== undefined && o.AccountRef != null) oppAcct.set(o.ID, o.AccountRef); });
      const acctOf = (r: Row) => r.AccountRef ?? (r.OpportunityRef != null ? oppAcct.get(r.OpportunityRef) : undefined);
      const hits: Hit[] = [];
      const add = (group: string, rows: Row[], to: (r: Row, acct: number) => string, detail: (r: Row) => string, body: (r: Row) => string = () => "", needAcct = true) => {
        rows.forEach((r) => {
          const acct = acctOf(r);
          if (needAcct && (acct == null || !mine.has(acct))) return;
          if (!needAcct && acct != null && !mine.has(acct)) return;
          const title = s(r.Title) || "(untitled)";
          const name = acct != null ? mine.get(acct) ?? "" : "";
          const d = [name, detail(r)].filter(Boolean).join(" · ");
          hits.push({ group, title, detail: d, to: to(r, acct ?? 0), key: `${group}-${r.ID}`, text: `${title} ${d} ${body(r)}`.toLowerCase() });
        });
      };
      const acctLink = (tab: string) => (_r: Row, a: number) => `/accounts?account=${a}&tab=${tab}`;
      accounts.forEach((a) => { if (a.ID !== undefined && mine.has(a.ID)) hits.push({ group: "Accounts", title: s(a.Title), detail: s(a.ExternalAccountId) ? `${ACCOUNT_ID_LABEL} ${s(a.ExternalAccountId)}` : "", to: `/accounts?account=${a.ID}&tab=overview`, key: `acct-${a.ID}`, text: s(a.Title).toLowerCase() }); });
      add("Opportunities", opps, acctLink("opps"), (r) => [s(r.Stage), s(r.CloseDate)].filter(Boolean).join(" · "));
      add("Milestones", ms, acctLink("opps"), (r) => [s(r.Status), s(r.Due)].filter(Boolean).join(" · "));
      add("Follow-ups", follow.filter((f) => !s(f.ItemKey).startsWith("dissolved|")), () => "/follow-ups", (r) => [s(r.ItemKey).startsWith("group|") ? "Group" : s(r.Kind), s(r.FollowStatus), s(r.Due)].filter(Boolean).join(" · "), (r) => s(r.Research));
      add("Account memory", mem.filter((m) => (s(m.Status) || "Active") === "Active"), acctLink("memory"), (r) => s(r.Kind), (r) => s(r.Detail));
      add("Call notes", notes, acctLink("notes"), (r) => s(r.NoteDate), (r) => `${s(r.Body)} ${s(r.Takeaways)}`);
      add("People", people, acctLink("stakeholders"), (r) => [s(r.JobTitle), s(r.BuyingRole)].filter(Boolean).join(" · "));
      add("Notebook pages", pages, acctLink("notebook"), (r) => s(r.PageDate), (r) => s(r.Summary));
      add("To Do", todo.filter((t) => !/complete/i.test(s(t.TodoStatus))), acctLink("notebook"), (r) => s(r.Due), (r) => s(r.Body));
      add(ACTIVITY_LABEL, tasks, () => "/tasks", (r) => [s(r.TaskCategory), s(r.TaskStatus), s(r.Due)].filter(Boolean).join(" · "), () => "", false);
      add("Meeting prep", prep, () => "/calendar", (r) => [s(r.MeetingDate), s(r.MeetingTime)].filter(Boolean).join(" "), () => "", false);
      add("Reply drafts", replies.filter((r) => !["Sent", "Not needed"].includes(s(r.ReplyStatus))), () => "/replies", (r) => s(r.ReplyStatus), (r) => s(r.Thread), false);
      add("Suggestions", sugg.filter((r) => ["New", "Approved"].includes(s(r.SuggestionStatus))), () => "/suggestions", (r) => [s(r.Kind), s(r.SuggestionStatus)].filter(Boolean).join(" · "), (r) => s(r.Body), false);
      return hits;
    },
  });
}

const GROUP_ORDER = ["Pages", "Accounts", "Opportunities", "Milestones", "People", "Follow-ups", "Account memory", "Call notes", "Notebook pages", "To Do", ACTIVITY_LABEL, "Meeting prep", "Reply drafts", "Suggestions"];

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const navigate = useNavigate();
  const index = useSearchIndex(open);
  useAppShortcut(APP_SHORTCUTS.commandPalette, () => setOpen((o) => !o), { description: "Search the app", enableOnFormTags: true });

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pages: Hit[] = routes.filter((r) => r.label).map((r) => ({ group: "Pages", title: r.label!, detail: "", to: r.path, key: `page-${r.path}`, text: r.label!.toLowerCase() }));
    if (!term) return { Pages: pages } as Record<string, Hit[]>;
    const words = term.split(/\s+/).filter(Boolean);
    const match = (h: Hit) => words.every((w) => h.text.includes(w));
    const titleFirst = (a: Hit, b: Hit) => Number(!a.title.toLowerCase().includes(term)) - Number(!b.title.toLowerCase().includes(term));
    const out: Record<string, Hit[]> = {};
    [...pages, ...(index.data ?? [])].filter(match).forEach((h) => { (out[h.group] ??= []).push(h); });
    Object.keys(out).forEach((g) => { out[g] = out[g].sort(titleFirst).slice(0, 8); });
    return out;
  }, [q, index.data]);

  const go = (to: string) => { setOpen(false); setQ(""); navigate(to); };
  const groups = GROUP_ORDER.filter((g) => results[g]?.length);

  return (
    <>
      <Button variant="outline" size="sm" className="w-full justify-start gap-2 text-muted-foreground" onClick={() => setOpen(true)}>
        <Search className="size-4" aria-hidden="true" />
        <span className="flex-1 text-left">Search</span>
        <Kbd>Ctrl K</Kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogHeader className="sr-only">
          <DialogTitle>Search the app</DialogTitle>
          <DialogDescription>Accounts, opportunities, people, follow-ups, notes and more in My book</DialogDescription>
        </DialogHeader>
        <DialogContent className="overflow-hidden p-0">
        <Command shouldFilter={false} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-2">
        <CommandInput placeholder="Search accounts, deals, people, notes…" value={q} onValueChange={setQ} />
        <CommandList>
          {index.isFetching && !index.data && q.trim() && <div className="px-4 py-3 text-sm text-muted-foreground" role="status">Loading your data…</div>}
          {index.isError && <div className="px-4 py-3 text-sm text-destructive" role="alert">Couldn't load everything to search. Pages are still searchable.</div>}
          <CommandEmpty>No matches in My book.</CommandEmpty>
          {groups.map((g) => (
            <CommandGroup key={g} heading={g}>
              {results[g].map((h) => (
                <CommandItem key={h.key} value={h.key} onSelect={() => go(h.to)}>
                  <span className="min-w-0">
                    <span className="block truncate">{clip(h.title)}</span>
                    {h.detail && <span className="block truncate text-xs text-muted-foreground">{clip(h.detail, 110)}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
        </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
