import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, ExternalLink, Lock, MapPin, Send, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, ToneBadge, WAITING, WaitingWarning, overdueWait, type Tone } from "@/components/common";
import { LinkList } from "@/components/calls";
import { todayLabel } from "@/components/reply-button";
import { usePagedList, useSave } from "@/data/live";
import { useBookScope } from "@/data/book";
import { safeUrl } from "@/lib/safe-url";
import { cn } from "@/lib/utils";
import {
  Accounts_6e94e684Service as AccountsSvc,
  Calendar_6e94e684Service as CalSvc,
  MeetingPrep_6e94e684Service as PrepSvc,
  PrepRequests_6e94e684Service as PrepReqSvc,
} from "../../generated";
import type { Calendar_6e94e684Read as CalRow } from "../../generated/models/Calendar_6e94e684Model";
import type { PrepRequests_6e94e684Read as PrepReq } from "../../generated/models/PrepRequests_6e94e684Model";
import type { MeetingPrep_6e94e684Read as Prep } from "../../generated/models/MeetingPrep_6e94e684Model";

const DAY_MS = 86400000;
const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const mondayOf = (d: Date) => {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
};
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const fmtLong = (d: Date) => `${d.toLocaleDateString("en-US", { month: "short" })} ${d.getDate()}, ${d.getFullYear()}`;
const minutesOf = (t?: string) => {
  const m = /(\d+):(\d+)\s*(AM|PM)/i.exec(t ?? "");
  if (!m) return 0;
  return ((Number(m[1]) % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(m[2]);
};
const isDemoRow = (r: CalRow) => (r.MeetingKey ?? "").startsWith("demo|");
const lines = (s?: string) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

const PREP_TONE: Record<string, Tone> = { Requested: "amber", Researching: "amber", Sent: "green", Failed: "red" };
const PREP_LABEL: Record<string, string> = { Requested: "Preparing…", Researching: "Preparing…", Sent: "Prep emailed", Failed: "Prep failed" };
// A prep request that hasn't finished in 30 minutes was not picked up or was interrupted.
const STUCK_MIN = 30;
const stuckReq = (r?: PrepReq) => {
  if (!r || !(r.RequestStatus === "Requested" || r.RequestStatus === "Researching")) return false;
  const t = Date.parse(r.Modified || r.Created || "");
  return Number.isFinite(t) && (Date.now() - t) / 60000 > STUCK_MIN;
};
const pendingReq = (r?: PrepReq) => !!r && (r.RequestStatus === "Requested" || r.RequestStatus === "Researching") && !stuckReq(r);
const CTX_HEAD = "NEEDS MORE CONTEXT";
// The prep automation starts a brief with a "NEEDS MORE CONTEXT" block when it needs the owner's input.
const splitBrief = (text?: string): { questions: string[]; body: string } => {
  const t = (text ?? "").replace(/\r/g, "");
  if (!t.trimStart().startsWith(CTX_HEAD)) return { questions: [], body: t };
  const rest = t.trimStart().slice(CTX_HEAD.length);
  const cut = rest.search(/\n\s*\n/);
  const block = cut >= 0 ? rest.slice(0, cut) : rest;
  return {
    questions: block.split("\n").map((x) => x.replace(/^\s*[-•]\s*/, "").trim()).filter(Boolean),
    body: cut >= 0 ? rest.slice(cut).trim() : "",
  };
};
const QUICK = ["Who's who and their roles", "Open commitments and follow-ups", "Where the deal stands in CRM", "Competitive angle", "Questions I should ask", "Recent news on the account"];

interface Placed { row: CalRow; day: string; date: Date }

function useRequestPrep() {
  return useSave(
    (a: { row: CalRow; date: Date; focus: string }) =>
      PrepReqSvc.create({
        Title: (a.row.Title ?? "Meeting").slice(0, 250),
        CalendarRef: a.row.ID,
        MeetingKey: a.row.MeetingKey,
        MeetingDate: fmtLong(a.date),
        MeetingTime: a.row.MeetingTime,
        Focus: a.focus,
        RequestStatus: "Requested",
        RequestedOn: todayLabel(),
        AccountRef: a.row.AccountRef,
      }),
    ["preprequests"],
    () => "Prep started - I'm gathering context and will email you the brief",
  );
}

export function CalendarPage() {
  const { inBook, isDemo } = useBookScope();
  const [week, setWeek] = useState(0);
  const [customerOnly, setCustomerOnly] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);

  const cal = usePagedList(["calendar"], (o) => CalSvc.getAll(o), { orderBy: ["ID desc"], top: 600 });
  const demo = usePagedList(["calendar", "demo"], (o) => CalSvc.getAll(o), { filter: "SyncedOn eq 'Demo data'", orderBy: ["ID asc"], top: 50 });
  const reqs = usePagedList(["preprequests"], (o) => PrepReqSvc.getAll(o), { orderBy: ["ID desc"], top: 200 });
  const preps = usePagedList(["meetingprep", "calendar"], (o) => PrepSvc.getAll(o), { orderBy: ["ID desc"], top: 200 });
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const acctName = (ref?: number) => accounts.rows.find((a) => a.ID === ref)?.Title;

  const anyPending = reqs.rows.some(pendingReq);
  const { refetch: refetchReqs } = reqs.query;
  const { refetch: refetchPreps } = preps.query;
  useEffect(() => {
    if (!anyPending) return;
    const t = window.setInterval(() => { if (document.hidden) return; void refetchReqs(); void refetchPreps(); }, 60000);
    return () => window.clearInterval(t);
  }, [anyPending, refetchReqs, refetchPreps]);

  const monday = useMemo(() => new Date(mondayOf(new Date()).getTime() + week * 7 * DAY_MS), [week]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)), [monday]);
  const todayKey = keyOf(new Date());

  const placed: Placed[] = useMemo(() => {
    const out: Placed[] = [];
    if (isDemo) {
      if (week !== 0) return out;
      for (const r of demo.rows) {
        const n = Number((r.DayKey ?? "").split(":")[1] ?? 0);
        const d = days[n] ?? days[0];
        if (inBook(r.AccountRef)) out.push({ row: r, day: keyOf(d), date: d });
      }
    } else {
      const keys = new Set(days.map(keyOf));
      for (const r of cal.rows) {
        if (isDemoRow(r) || r.IsCancelled || !r.DayKey || !keys.has(r.DayKey)) continue;
        if (!inBook(r.AccountRef)) continue;
        const [y, m, dd] = r.DayKey.split("-").map(Number);
        out.push({ row: r, day: r.DayKey, date: new Date(y, m - 1, dd) });
      }
    }
    return out
      .filter((p) => !customerOnly || p.row.IsCustomer)
      .sort((a, b) => a.day.localeCompare(b.day) || (a.row.IsAllDay ? -1 : 0) - (b.row.IsAllDay ? -1 : 0) || minutesOf(a.row.MeetingTime) - minutesOf(b.row.MeetingTime));
  }, [isDemo, week, demo.rows, cal.rows, days, inBook, customerOnly]);

  const shownDays = days.filter((d, i) => i < 5 || placed.some((p) => p.day === keyOf(d)));
  const latestReq = (r: CalRow) => reqs.rows.find((q) => q.CalendarRef === r.ID || (!!r.MeetingKey && q.MeetingKey === r.MeetingKey));
  const briefFor = (r: CalRow) => preps.rows.find((p) => !!r.MeetingKey && p.MeetingKey === r.MeetingKey);
  const lastSync = useMemo(() => cal.rows.filter((r) => !isDemoRow(r) && r.SyncedOn).map((r) => r.SyncedOn!).sort((a, b) => Date.parse(b) - Date.parse(a))[0], [cal.rows]);
  const open = placed.find((p) => p.row.ID === openId) ?? null;
  const customerCount = placed.filter((p) => p.row.IsCustomer).length;
  const loading = cal.query.isPending || (isDemo && demo.query.isPending);
  const error = cal.query.isError ? cal.query.error : demo.query.isError ? demo.query.error : null;
  const weekLabel = `${fmtDay(days[0])} – ${fmtDay(days[4])}`;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Calendar</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {isDemo
              ? "Sample meetings for the demo accounts. Open one to see the prep brief."
              : <>Refreshed from Outlook on every main sync{lastSync ? ` · last refreshed ${lastSync}` : ""}. Every meeting you're attending gets a prep brief by email automatically (the evening before, or that morning if it was added late). Open a meeting to answer any questions I have or ask me to sharpen the brief - I'll update it and email you again.</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch id="cal-cust" checked={customerOnly} onCheckedChange={setCustomerOnly} />
            <Label htmlFor="cal-cust">Customer meetings only</Label>
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Week">
            <Button size="icon" variant="outline" aria-label="Previous week" onClick={() => setWeek((w) => w - 1)}><ChevronLeft aria-hidden="true" /></Button>
            <Button size="sm" variant={week === 0 ? "default" : "outline"} aria-pressed={week === 0} onClick={() => setWeek(0)}>This week</Button>
            <Button size="icon" variant="outline" aria-label="Next week" onClick={() => setWeek((w) => w + 1)}><ChevronRight aria-hidden="true" /></Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <h2 className="text-base font-semibold" aria-live="polite">{weekLabel}</h2>
        <span className="text-muted-foreground">{placed.length} meetings · {customerCount} with customers</span>
      </div>

      {loading ? (
        <LoadingState rows={5} />
      ) : error ? (
        <ConnectorErrorState error={error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => { void cal.query.refetch(); void demo.query.refetch(); }}>Retry</Button>} />
      ) : (
        <div className={cn("grid gap-3", shownDays.length > 5 ? "lg:grid-cols-7" : "md:grid-cols-5")}>
          {shownDays.map((d) => {
            const k = keyOf(d);
            const evs = placed.filter((p) => p.day === k);
            const isToday = k === todayKey;
            return (
              <section key={k} aria-labelledby={`day-${k}`} className={cn("min-w-0 rounded-xl border bg-card", isToday && "ring-2 ring-primary")}>
                <h3 id={`day-${k}`} className="flex items-baseline justify-between border-b px-3 py-2 text-sm font-semibold">
                  <span>{fmtDay(d)}</span>
                  {isToday && <span className="text-xs font-medium text-primary">Today</span>}
                </h3>
                {evs.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted-foreground">No meetings</p>
                ) : (
                  <ul className="space-y-1.5 p-2">
                    {evs.map(({ row: r }) => {
                      const req = latestReq(r);
                      const brief = briefFor(r);
                      const st = req?.RequestStatus;
                      return (
                        <li key={r.ID}>
                          <button
                            type="button"
                            aria-haspopup="dialog"
                            onClick={() => setOpenId(r.ID ?? null)}
                            className={cn(
                              "w-full rounded-lg border px-2.5 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                              r.IsCustomer ? "border-l-4 border-l-primary" : "border-dashed",
                              (r.ShowAs === "free" || r.ResponseStatus === "notResponded") && "opacity-80",
                            )}
                          >
                            <span className="block text-xs text-muted-foreground tabular-nums">{r.IsAllDay ? "All day" : `${r.MeetingTime ?? ""}${r.EndTime ? `–${r.EndTime}` : ""}`}</span>
                            <span className="mt-0.5 flex items-start gap-1 font-medium leading-snug">
                              {r.IsPrivate && <Lock className="mt-0.5 size-3.5 shrink-0" aria-label="Private" />}
                              <span className="line-clamp-3 break-words">{r.Title}</span>
                            </span>
                            {(r.IsCustomer || st || brief) && (
                              <span className="mt-1 flex flex-wrap gap-1">
                                {r.IsCustomer && acctName(r.AccountRef) && <ToneBadge tone="blue">{acctName(r.AccountRef)}</ToneBadge>}
                                {st && (pendingReq(req) || stuckReq(req) || st === "Failed")
                                  ? <ToneBadge tone={stuckReq(req) ? "red" : PREP_TONE[st] ?? "gray"}>{stuckReq(req) ? "Prep didn't finish" : PREP_LABEL[st] ?? st}</ToneBadge>
                                  : brief && splitBrief(brief.Brief).questions.length > 0 && r.DayKey && r.DayKey >= todayKey
                                    ? <ToneBadge tone="amber">Needs your context</ToneBadge>
                                    : brief ? <ToneBadge tone="green">Prep emailed</ToneBadge>
                                    : st ? <ToneBadge tone={PREP_TONE[st] ?? "gray"}>{PREP_LABEL[st] ?? st}</ToneBadge> : null}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      {isDemo && week !== 0 && <p className="text-sm text-muted-foreground">Demo meetings are shown in the current week.</p>}
      <p className="text-xs text-muted-foreground">Customer meetings have a solid colored edge and an account tag; internal meetings have a dashed border.</p>

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {open && <MeetingDetail p={open} account={acctName(open.row.AccountRef)} req={latestReq(open.row)} history={reqs.rows.filter((q) => q.CalendarRef === open.row.ID)} brief={briefFor(open.row)} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function MeetingDetail({ p, account, req, history, brief }: { p: Placed; account?: string; req?: PrepReq; history: PrepReq[]; brief?: Prep }) {
  const r = p.row;
  const [focus, setFocus] = useState("");
  const request = useRequestPrep();
  const demo = isDemoRow(r);
  const busy = pendingReq(req);
  const join = safeUrl(r.JoinUrl);
  const people = lines(r.Attendees);
  const add = (q: string) => setFocus((f) => (f.trim() ? `${f.trim()}; ${q}` : q));
  const answer = (q: string) => setFocus((f) => `${f.trim() ? `${f.trim()}\n` : ""}${q}\nAnswer: `);
  const parsed = splitBrief(brief?.Brief);
  const hasBrief = !!brief && !demo;
  const upcoming = !!r.DayKey && r.DayKey >= keyOf(new Date());
  const response: Record<string, string> = { accepted: "Accepted", tentativelyAccepted: "Tentative", notResponded: "Not answered", organizer: "You're the organizer", none: "" };

  return (
    <div className="space-y-5 p-1">
      <SheetHeader className="p-0">
        <SheetTitle className="pr-6 text-lg leading-snug">{r.Title}</SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1"><CalendarDays className="size-4" aria-hidden="true" />{fmtDay(p.date)}</span>
          <span className="inline-flex items-center gap-1"><Clock className="size-4" aria-hidden="true" />{r.IsAllDay ? "All day" : `${r.MeetingTime ?? ""}${r.EndTime ? ` – ${r.EndTime}` : ""}`}</span>
        </SheetDescription>
      </SheetHeader>

      {r.IsPrivate ? (
        <p className="text-sm">This is a private appointment, so its details aren't shown and it can't be prepped.</p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
            {account && <><dt className="text-muted-foreground">Account</dt><dd>{account}</dd></>}
            {r.Organizer && <><dt className="text-muted-foreground">Organizer</dt><dd className="break-all">{r.Organizer}</dd></>}
            {response[r.ResponseStatus ?? ""] && <><dt className="text-muted-foreground">Your response</dt><dd>{response[r.ResponseStatus ?? ""]}</dd></>}
            {r.Location && <><dt className="text-muted-foreground">Where</dt><dd className="inline-flex items-start gap-1"><MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{r.Location}</dd></>}
          </dl>
          {join && (
            <Button asChild size="sm" variant="outline">
              <a href={join} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />Join meeting<span className="sr-only"> (opens in a new tab)</span></a>
            </Button>
          )}
          {people.length > 0 && (
            <div>
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase"><Users className="size-3.5" aria-hidden="true" />Attendees ({r.AttendeeCount ?? people.length})</h3>
              <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-sm">{people.map((a) => <li key={a} className="break-words">{a}</li>)}</ul>
            </div>
          )}

          <section aria-labelledby="prep-h" className="space-y-3 rounded-lg border p-3">
            <h3 id="prep-h" className="text-base font-semibold">{hasBrief ? "Refine this prep" : "Help me prep"}</h3>
            {hasBrief && !busy && (
              <p className="text-sm text-muted-foreground">Your brief{brief?.PreparedOn ? ` from ${brief.PreparedOn}` : ""} was emailed to you. Add context or a specific ask below and I'll update it and email you the new version.</p>
            )}
            {hasBrief && parsed.questions.length > 0 && upcoming && (
              <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40" role="note" aria-labelledby={`ctx-h-${r.ID}`}>
                <h4 id={`ctx-h-${r.ID}`} className="font-semibold">I need more context for this one</h4>
                <ul className="space-y-1.5">
                  {parsed.questions.map((q) => (
                    <li key={q} className="flex flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0 flex-1">{q}</span>
                      <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => answer(q)}>Answer</Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {req && (
              <div className="space-y-1 text-sm" aria-live="polite">
                <ToneBadge tone={stuckReq(req) ? "red" : PREP_TONE[req.RequestStatus ?? ""] ?? "gray"}>{stuckReq(req) ? "Prep didn't finish" : PREP_LABEL[req.RequestStatus ?? ""] ?? req.RequestStatus}{req.RequestStatus === "Sent" && req.SentOn ? ` · ${req.SentOn}` : ""}</ToneBadge>
                <WaitingWarning minutes={overdueWait(req.RequestStatus, WAITING.prep, req)} />
                {busy && <p className="text-muted-foreground">Searching your email, chats, files, call notes and CRM. The brief will arrive in your inbox, usually within 10–15 minutes.</p>}
                {stuckReq(req) && <p>This request was never completed: the prep automation didn't pick it up or was interrupted. Nothing was emailed. Use the button below to try again.</p>}
                {req.Summary && <p className="whitespace-pre-wrap">{req.RequestStatus === "Failed" ? <><span className="font-medium">Why it failed: </span>{req.Summary}</> : req.Summary}</p>}
              </div>
            )}
            {demo ? (
              <p className="text-sm text-muted-foreground">Demo meeting - the sample brief is shown below.</p>
            ) : (
              <form
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (busy) return;
                  request.mutate({ row: r, date: p.date, focus: focus.trim() }, { onSuccess: () => setFocus("") });
                }}
              >
                <Label htmlFor={`focus-${r.ID}`}>{hasBrief ? "Your context or a specific ask" : "Anything to focus on? (optional)"}</Label>
                <Textarea id={`focus-${r.ID}`} rows={hasBrief ? 4 : 3} value={focus} onChange={(e) => setFocus(e.target.value)} placeholder={hasBrief ? "e.g. I'm presenting the OneLake section - optimise the brief for a 20-minute talk track and likely objections" : "e.g. They'll ask about Databricks vs Fabric costs - get me the latest numbers and what we promised last time"} />
                <div className="flex flex-wrap gap-1.5" aria-label="Quick focus areas">
                  {QUICK.map((q) => <Button key={q} type="button" size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={() => add(q)}>{q}</Button>)}
                </div>
                <Button type="submit" disabled={busy || request.isPending || (hasBrief && !focus.trim())}>
                  <Send aria-hidden="true" />{busy ? "Updating…" : request.isPending ? "Starting…" : hasBrief ? "Update the brief and email me" : req && (req.RequestStatus === "Failed" || stuckReq(req)) ? "Try again - email me a brief" : "Help me prep - email me a brief"}
                </Button>
                <p className="text-xs text-muted-foreground">The brief is emailed to you only. Nothing goes to anyone else.</p>
              </form>
            )}
          </section>

          {brief && (
            <section aria-labelledby="brief-h">
              <h3 id="brief-h" className="text-base font-semibold">Prep brief</h3>
              {brief.PreparedOn && <p className="text-xs text-muted-foreground">Prepared {brief.PreparedOn}</p>}
              {brief.Attendees && <p className="mt-2 text-sm whitespace-pre-wrap">{brief.Attendees}</p>}
              {parsed.body && <p className="mt-2 text-sm whitespace-pre-wrap">{parsed.body}</p>}
              {brief.Links && <><h4 className="mt-3 text-xs font-semibold tracking-wide uppercase">References</h4><LinkList text={brief.Links} /></>}
            </section>
          )}

          {history.length > 1 && (
            <div>
              <h3 className="text-xs font-semibold tracking-wide uppercase">Earlier prep requests</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {history.slice(1).map((h) => <li key={h.ID}>{h.RequestedOn} · {PREP_LABEL[h.RequestStatus ?? ""] ?? h.RequestStatus}{h.Focus ? ` · “${h.Focus}”` : ""}</li>)}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
