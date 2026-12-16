import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ArrowRight, ClipboardCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP } from "@/components/common";
import { choice } from "@/data/live";
import { ACTIVITY_LABEL, FISCAL_YEAR_START_LABEL } from "@/data/owner";
import { useBookScope } from "@/data/book";
import { SuggestionItem, TaskItem, dueTime, isOverdue, useAccountNames, useSuggestions, useTasks } from "@/components/work-items";
import { FollowUpItem, PrepCard, dateVal } from "@/components/calls";
import { usePagedList } from "@/data/live";
import { FollowUps_6e94e684Service as FollowSvc, MeetingPrep_6e94e684Service as PrepSvc } from "../../generated";
import { CalendarClock } from "lucide-react";

const CATEGORIES = ["Assessment", "RFP/RFI", "Technical Workshop", "Workshop", "Solution Whiteboarding", "Architecture Design Session", "Demo", "Deep-Dive Demo", "Rapid Prototyping", "PoC/Pilot", "Technical Close/Win Plan", "Blocker Escalation", "Adoption Plan", "Briefing"];
const SHORT: Record<string, string> = { "Architecture Design Session": "ADS", "Technical Close/Win Plan": "Tech close", "Blocker Escalation": "Escalation", "Adoption Plan": "Adoption", "Technical Workshop": "Tech WS", "Solution Whiteboarding": "Whiteboard", "Rapid Prototyping": "Prototype", "Deep-Dive Demo": "Deep-dive" };
const chartConfig = { open: { label: "Open", color: "var(--chart-1)" }, completed: { label: "Completed", color: "var(--chart-2)" } } satisfies ChartConfig;

function Stat({ label, value, more }: { label: string; value: number; more?: boolean }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums">{value}{more ? "+" : ""}</div>
      <div className="text-sm text-muted-foreground">{label}</div>
    </div>
  );
}

export function HomePage() {
  const { inBook } = useBookScope();
  const taskList = useTasks("dashboard");
  const suggList = useSuggestions("dashboard");
  const tasks = { ...taskList, rows: taskList.rows.filter((t) => inBook(t.AccountRef)) };
  const sugg = { ...suggList, rows: suggList.rows.filter((s) => inBook(s.AccountRef)) };
  const accounts = useAccountNames();

  const loading = tasks.query.isPending || sugg.query.isPending;
  const open = tasks.rows.filter((t) => choice(t.TaskStatus) === "Open");
  const overdue = open.filter(isOverdue);
  const closing = open.filter((t) => t.CloseRequested);
  const review = sugg.rows.filter((s) => (choice(s.SuggestionStatus) || "New") === "New");
  const upcoming = [...open].sort((a, b) => dueTime(a.Due) - dueTime(b.Due)).slice(0, 8);
  const byCat = CATEGORIES.map((c) => ({
    category: SHORT[c] ?? c,
    full: c,
    open: tasks.rows.filter((t) => choice(t.TaskCategory) === c && choice(t.TaskStatus) === "Open").length,
    completed: tasks.rows.filter((t) => choice(t.TaskCategory) === c && choice(t.TaskStatus) === "Completed").length,
  }));
  const completedTotal = byCat.reduce((n, c) => n + c.completed, 0);
  const top = [...byCat].sort((a, b) => b.open + b.completed - (a.open + a.completed))[0];
  const ctx = (ref?: number) => (ref ? accounts.get(ref) : undefined);
  const prepList = usePagedList(["meetingprep", "dash"], (o) => PrepSvc.getAll(o), { orderBy: ["ID desc"], top: 50 });
  const followList = usePagedList(["followups", "dash"], (o) => FollowSvc.getAll(o), { orderBy: ["ID desc"], top: 1000 });
  const day0 = new Date().setHours(0, 0, 0, 0);
  const nextWork = (() => { const d = new Date(day0); do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); return d.getTime(); })();
  const prepNext = prepList.rows.filter((p) => inBook(p.AccountRef) && dateVal(p.MeetingDate) === nextWork);
  const dueToday = [
    ...open.filter((t) => dueTime(t.Due) <= day0 + 86_399_999 && dueTime(t.Due) >= day0).map((t) => ({ kind: "task" as const, t })),
  ];
  const stepsToday = followList.rows.filter((f) => inBook(f.AccountRef) && choice(f.FollowStatus) !== "Done" && f.Due && dateVal(f.Due) >= day0 && dateVal(f.Due) <= day0 + 86_399_999);
  const nextLabel = new Date(nextWork).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>

      {loading ? (
        <LoadingState rows={2} />
      ) : tasks.query.isError ? (
        <ConnectorErrorState error={tasks.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void tasks.query.refetch()}>Retry</Button>} />
      ) : sugg.query.isError ? (
        <ConnectorErrorState error={sugg.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void sugg.query.refetch()}>Retry</Button>} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Suggestions to review" value={review.length} more={!!sugg.nextToken} />
            <Stat label={`Open ${ACTIVITY_LABEL.toLowerCase()}`} value={open.length} more={!!tasks.nextToken} />
            <Stat label={`Overdue ${ACTIVITY_LABEL.toLowerCase()}`} value={overdue.length} more={!!tasks.nextToken} />
            <Stat label="Closing at next sync" value={closing.length} more={!!tasks.nextToken} />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-labelledby="today-heading" className="rounded-xl border bg-card p-4">
              <h2 id="today-heading" className="text-base font-semibold">Due today</h2>
              {dueToday.length === 0 && stepsToday.length === 0 ? (
                <p className="py-6 text-sm">Nothing due today.</p>
              ) : (
                <ul className="divide-y">
                  {dueToday.map(({ t }) => <TaskItem key={`t${t.ID}`} task={t} context={ctx(t.AccountRef)} />)}
                  {stepsToday.map((f) => <FollowUpItem key={`f${f.ID}`} f={f} context={ctx(f.AccountRef)} />)}
                </ul>
              )}
            </section>
            <section aria-labelledby="prep-heading" className="rounded-xl border bg-card p-4">
              <h2 id="prep-heading" className="flex items-center gap-2 text-base font-semibold"><CalendarClock className="size-4" aria-hidden="true" />Prep for {nextLabel}</h2>
              {prepList.query.isPending ? (
                <LoadingState rows={1} />
              ) : prepNext.length === 0 ? (
                <p className="py-6 text-sm">No customer calls to prep for yet. Briefs appear here after the end-of-day run.</p>
              ) : (
                <ul className="mt-2 space-y-3">{prepNext.map((p) => <PrepCard key={p.ID} p={p} context={ctx(p.AccountRef)} />)}</ul>
              )}
            </section>
          </div>

          <section aria-labelledby="act-mix" className="rounded-xl border bg-card p-4">
            <h2 id="act-mix" className="text-base font-semibold">{ACTIVITY_LABEL} this fiscal year by category</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {tasks.rows.length} {ACTIVITY_LABEL.toLowerCase()} since {FISCAL_YEAR_START_LABEL}: {open.length} open, {completedTotal} completed{top && top.open + top.completed > 0 ? `; most are ${top.full}` : ""}.
            </p>
            <div aria-hidden="true" className="mt-3">
              <ChartContainer config={chartConfig} className="h-56 w-full">
                <BarChart data={byCat.filter((c) => c.open + c.completed > 0)} accessibilityLayer={false} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="category" tickLine={false} axisLine={false} tickMargin={8} interval={0} fontSize={10} angle={-30} textAnchor="end" height={54} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar dataKey="completed" stackId="a" fill="var(--color-completed)" radius={[0, 0, 4, 4]} />
                  <Bar dataKey="open" stackId="a" fill="var(--color-open)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ChartContainer>
            </div>
            <Collapsible>
              <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="px-2">View data</Button></CollapsibleTrigger>
              <CollapsibleContent>
                <Table>
                  <TableHeader><TableRow><TableHead>Category</TableHead><TableHead className="text-right">Open</TableHead><TableHead className="text-right">Completed</TableHead></TableRow></TableHeader>
                  <TableBody>{byCat.map((c) => <TableRow key={c.full}><TableCell>{c.full}</TableCell><TableCell className="text-right tabular-nums">{c.open}</TableCell><TableCell className="text-right tabular-nums">{c.completed}</TableCell></TableRow>)}</TableBody>
                </Table>
              </CollapsibleContent>
            </Collapsible>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-labelledby="review-heading" className="rounded-xl border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 id="review-heading" className="flex items-center gap-2 text-base font-semibold"><Sparkles className="size-4" aria-hidden="true" />Review suggestions</h2>
                <Button asChild variant="ghost" size="sm"><Link to="/suggestions">All suggestions<ArrowRight aria-hidden="true" /></Link></Button>
              </div>
              {review.length === 0 ? (
                <p className="py-8 text-sm">Nothing waiting for review.</p>
              ) : (
                <ul className="divide-y">{review.slice(0, 6).map((s) => <SuggestionItem key={s.ID} s={s} context={ctx(s.AccountRef)} />)}</ul>
              )}
            </section>
            <section aria-labelledby="tasks-heading" className="rounded-xl border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 id="tasks-heading" className="flex items-center gap-2 text-base font-semibold"><ClipboardCheck className="size-4" aria-hidden="true" />Open {ACTIVITY_LABEL.toLowerCase()} by due date</h2>
                <Button asChild variant="ghost" size="sm"><Link to="/tasks">All {ACTIVITY_LABEL.toLowerCase()}<ArrowRight aria-hidden="true" /></Link></Button>
              </div>
              {upcoming.length === 0 ? (
                <p className="py-8 text-sm">No open {ACTIVITY_LABEL.toLowerCase()}.</p>
              ) : (
                <ul className="divide-y">{upcoming.map((t) => <TaskItem key={t.ID} task={t} context={ctx(t.AccountRef)} />)}</ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
