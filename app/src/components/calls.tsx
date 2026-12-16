import { useMemo, useState } from "react";
import { BookOpen, CalendarClock, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, FolderPlus, Layers, NotebookPen, RotateCcw, Unlink, UserX, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, ToneBadge, PagerControls, type Tone } from "@/components/common";
import { TaskItem, SuggestionItem, useTasks, useSuggestions } from "@/components/work-items";
import { choice, usePagedList, useSave, TODAY } from "@/data/live";
import { safeUrl } from "@/lib/safe-url";
import { ReplyButton } from "@/components/reply-button";
import { cn } from "@/lib/utils";
import {
  Notes_6e94e684Service as NotesSvc,
  FollowUps_6e94e684Service as FollowSvc,
  MeetingPrep_6e94e684Service as PrepSvc,
  type Notes_6e94e684Model,
  type FollowUps_6e94e684Model,
  type MeetingPrep_6e94e684Model,
} from "../../generated";

type Note = Notes_6e94e684Model.Notes_6e94e684Read;
type FollowUp = FollowUps_6e94e684Model.FollowUps_6e94e684Read;
type Prep = MeetingPrep_6e94e684Model.MeetingPrep_6e94e684Read;

const SOURCE_TONE: Record<string, Tone> = { Transcript: "green", "Meeting chat": "blue", "Recap email": "blue", "Calendar only": "gray", "Unrecorded session": "amber", Notebook: "amber" };
export const dateVal = (d?: string) => {
  const t = d ? Date.parse(d) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const lines = (s?: string) => (s ? s.split("\n").map((x) => x.replace(/^[-•*]\s*/, "").trim()).filter(Boolean) : []);
export function parseLinks(s?: string) {
  return lines(s)
    .map((l) => {
      const i = l.lastIndexOf(" | ");
      const title = i > 0 ? l.slice(0, i) : l;
      const url = safeUrl(i > 0 ? l.slice(i + 3) : l);
      return url && /^https?:/i.test(url) ? { title, url } : undefined;
    })
    .filter((x): x is { title: string; url: string } => !!x);
}

export function LinkList({ text }: { text?: string }) {
  const links = parseLinks(text);
  if (!links.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-sm">
      {links.map((l) => (
        <li key={l.url}>
          <a href={l.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 underline-offset-4 hover:underline">
            {l.title}<ExternalLink className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

const NOT_MINE = "Not my responsibility";
const GROUP_TAG_RE = /(?:^|\|)group:(\d+)\b/;

export const isFollowUpGroup = (f: FollowUp) => (f.ItemKey ?? "").startsWith("group|");
export function getParentGroupId(f: FollowUp): number | undefined {
  const m = GROUP_TAG_RE.exec(f.Resolution ?? "");
  return m ? Number(m[1]) : undefined;
}
export function baseResolution(f: FollowUp): string {
  return (f.Resolution ?? "").replace(/(?:^|\|)group:\d+\b/g, "").replace(/^\|+|\|+$/g, "").trim();
}
export function withGroupTag(res: string, groupId?: number): string {
  return [res.trim(), groupId ? `group:${groupId}` : ""].filter(Boolean).join("|");
}
export const isNotMine = (f: FollowUp) => choice(f.FollowStatus) === "Done" && baseResolution(f) === NOT_MINE;
export const isAutoDone = (f: FollowUp) => choice(f.FollowStatus) === "Done" && baseResolution(f).startsWith("Auto-closed");
export const isFollowUpOverdue = (f: FollowUp) => {
  if (choice(f.FollowStatus) === "Done" || !f.Due) return false;
  const t = dateVal(f.Due);
  return t > 0 && t < new Date().setHours(0, 0, 0, 0);
};

/** A next step or customer follow-up: mark it done or not my responsibility (both close it), reopen, group/ungroup, and see its research. */
export function FollowUpItem({
  f,
  context,
  onUngroup,
  availableGroups,
  onJoinGroup,
  selectable,
  selected,
  onSelectChange,
  showKindBadge,
}: {
  f: FollowUp;
  context?: string;
  onUngroup?: () => void;
  availableGroups?: FollowUp[];
  onJoinGroup?: (groupId: number) => void;
  selectable?: boolean;
  selected?: boolean;
  onSelectChange?: (checked: boolean) => void;
  showKindBadge?: boolean;
}) {
  const done = choice(f.FollowStatus) === "Done";
  const notMine = isNotMine(f);
  const autoDone = isAutoDone(f);
  const overdue = isFollowUpOverdue(f);
  const isQuestion = choice(f.Kind) === "Customer follow-up";
  const parentGroupId = getParentGroupId(f);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);

  const save = useSave(
    (v: "Done" | "Not mine" | "Open") =>
      FollowSvc.update(String(f.ID), {
        FollowStatus: { Value: v === "Open" ? "Open" : "Done" },
        Resolution: withGroupTag(v === "Open" ? "" : v === "Not mine" ? NOT_MINE : "Done", parentGroupId),
        ResolvedOn: v === "Open" ? "" : TODAY,
      }),
    ["followups"],
    (v) => (v === "Done" ? "Marked done" : v === "Not mine" ? "Marked not your responsibility" : "Reopened"),
  );
  const id = `fu-${f.ID}`;
  return (
    <li className="py-2.5">
      <div className="flex items-start gap-2.5">
        {selectable ? (
          <Checkbox
            id={`sel-${id}`}
            className="mt-0.5 border-primary"
            checked={!!selected}
            aria-label={`Select to group: ${f.Title}`}
            onCheckedChange={(v) => onSelectChange?.(v === true)}
          />
        ) : (
          <Checkbox
            id={id}
            className="mt-0.5"
            checked={done && !notMine}
            disabled={save.isPending || notMine}
            aria-label={`Done: ${f.Title}`}
            onCheckedChange={(v) => save.mutate(v === true ? "Done" : "Open")}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <label htmlFor={selectable ? `sel-${id}` : id} className={cn("min-w-0 flex-1 text-sm font-medium", done && "font-normal text-muted-foreground line-through")}>
              {f.Title}
            </label>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {showKindBadge && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
                    isQuestion
                      ? "border-sky-700/40 bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-200"
                      : "border-border bg-muted text-muted-foreground",
                  )}
                >
                  <span className={cn("size-1.5 rounded-full", isQuestion ? "bg-sky-500" : "bg-muted-foreground")} aria-hidden="true" />
                  {isQuestion ? "Question" : "Action"}
                </span>
              )}
              {autoDone && (
                <ToneBadge tone="green">
                  <CheckCircle2 className="mr-1 size-3" aria-hidden="true" />Auto-done · 95%+
                </ToneBadge>
              )}
              {notMine && <ToneBadge tone="gray">Not my responsibility</ToneBadge>}
              {onUngroup && (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onUngroup}>
                  <Unlink className="size-3.5" aria-hidden="true" />Ungroup
                </Button>
              )}
              {!onUngroup && !done && availableGroups && availableGroups.length > 0 && onJoinGroup && (
                <Popover open={groupMenuOpen} onOpenChange={setGroupMenuOpen}>
                  <PopoverTrigger asChild>
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs">
                      <FolderPlus className="size-3.5" aria-hidden="true" />Add to group
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-72 p-2">
                    <p className="px-2 py-1 text-xs font-medium text-muted-foreground">Move into group</p>
                    <ul className="space-y-0.5">
                      {availableGroups.map((g) => (
                        <li key={g.ID}>
                          <button
                            type="button"
                            className="w-full truncate rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
                            onClick={() => {
                              if (g.ID !== undefined) onJoinGroup(g.ID);
                              setGroupMenuOpen(false);
                            }}
                          >
                            {g.Title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </PopoverContent>
                </Popover>
              )}
              {done ? (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={save.isPending} onClick={() => save.mutate("Open")}>
                  <RotateCcw className="size-3.5" aria-hidden="true" />Reopen
                </Button>
              ) : (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={save.isPending} onClick={() => save.mutate("Not mine")}>
                  <UserX className="size-3.5" aria-hidden="true" />Not mine
                </Button>
              )}
            </div>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {context && <span>{context}</span>}
            {f.Due && (
              <span className={cn(overdue && "font-medium text-red-600 dark:text-red-400")}>
                {overdue ? `Overdue · was due ${f.Due}` : `Due ${f.Due}`}
              </span>
            )}
            {done && f.ResolvedOn && <span>{notMine ? "Handed off" : autoDone ? "Auto-closed" : "Closed"} {f.ResolvedOn}</span>}
            {f.StatusEvidence && <span className="basis-full text-muted-foreground">{f.StatusEvidence}</span>}
          </div>
          {!done && (
            <div className="mt-1.5">
              <ReplyButton thread={(context ?? f.Title).split(" · ")[0]} ask={f.Title} accountRef={f.AccountRef} callRef={f.CallRef} followUpRef={f.ID} label="Research & draft reply" />
            </div>
          )}
          {(f.Research || f.Links) && (
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="group mt-1 h-7 gap-1 px-2 text-xs">
                  <BookOpen className="size-3.5" aria-hidden="true" />Research{f.ResearchedOn ? ` · ${f.ResearchedOn}` : ""}
                  <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="rounded-md bg-muted/50 px-3 py-2">
                {f.Research && <p className="text-sm whitespace-pre-wrap">{f.Research}</p>}
                <LinkList text={f.Links} />
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </div>
    </li>
  );
}

/** A collapsible parent follow-up group holding related sub-actions (next steps and customer questions). */
export function FollowUpGroupItem({
  group,
  subs,
  contextOf,
  onUngroupItem,
  onDissolveGroup,
}: {
  group: FollowUp;
  subs: FollowUp[];
  contextOf: (ref?: number) => string | undefined;
  onUngroupItem: (sub: FollowUp) => void;
  onDissolveGroup: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const openSubs = subs.filter((s) => choice(s.FollowStatus) !== "Done");
  const questionCount = subs.filter((s) => choice(s.Kind) === "Customer follow-up").length;
  const allDone = subs.length > 0 ? openSubs.length === 0 : choice(group.FollowStatus) === "Done";

  const earliestOpen = useMemo(() => {
    const dated = openSubs.filter((s) => s.Due && dateVal(s.Due) > 0).sort((a, b) => dateVal(a.Due) - dateVal(b.Due));
    return dated[0];
  }, [openSubs]);
  const groupOverdue = earliestOpen ? isFollowUpOverdue(earliestOpen) : isFollowUpOverdue(group);
  const dueLabel = earliestOpen?.Due ?? group.Due;

  const toggleAll = useSave(
    async (markDone: boolean) => {
      const target = markDone ? openSubs : subs;
      for (const s of target) {
        if (s.ID === undefined) continue;
        await FollowSvc.update(String(s.ID), {
          FollowStatus: { Value: markDone ? "Done" : "Open" },
          Resolution: withGroupTag(markDone ? "Done" : "", group.ID),
          ResolvedOn: markDone ? TODAY : "",
        });
      }
      return FollowSvc.update(String(group.ID), {
        FollowStatus: { Value: markDone ? "Done" : "Open" },
        Resolution: markDone ? "Done" : "",
        ResolvedOn: markDone ? TODAY : "",
      });
    },
    ["followups"],
    (markDone) => (markDone ? "Group and sub-actions marked done" : "Group reopened"),
  );

  const combinedAsk = openSubs.map((s, i) => `${i + 1}. ${s.Title}`).join("\n").slice(0, 900);
  const firstCallRef = openSubs.find((s) => s.CallRef)?.CallRef ?? subs[0]?.CallRef ?? group.CallRef;
  const threadTitle = (contextOf(firstCallRef) ?? group.Title).split(" · ")[0];

  return (
    <li className="py-3">
      <div className="flex items-start gap-2.5">
        <Checkbox
          id={`grp-${group.ID}`}
          className="mt-0.5"
          checked={allDone}
          disabled={toggleAll.isPending}
          aria-label={`Done group: ${group.Title}`}
          onCheckedChange={(v) => toggleAll.mutate(v === true)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <label htmlFor={`grp-${group.ID}`} className={cn("min-w-0 flex-1 text-sm font-semibold", allDone && "font-normal text-muted-foreground line-through")}>
              {group.Title}
            </label>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-700/40 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-200">
                <Layers className="size-3" aria-hidden="true" />Group
              </span>
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={onDissolveGroup}>
                <Unlink className="size-3.5" aria-hidden="true" />Ungroup all
              </Button>
            </div>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span>{openSubs.length} of {subs.length} sub-actions open</span>
            {questionCount > 0 && <span>· {questionCount} customer {questionCount === 1 ? "question" : "questions"}</span>}
            {dueLabel && (
              <span className={cn(groupOverdue && "font-medium text-red-600 dark:text-red-400")}>
                · {groupOverdue ? `Overdue · was due ${dueLabel}` : `Due ${dueLabel}`}{earliestOpen ? " (earliest sub-action)" : ""}
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-1.5 text-xs font-medium" onClick={() => setExpanded((e) => !e)}>
              {expanded ? (
                <>Hide sub-actions <ChevronUp className="size-3.5" aria-hidden="true" /></>
              ) : (
                <>Show sub-actions ({subs.length}) <ChevronDown className="size-3.5" aria-hidden="true" /></>
              )}
            </Button>
            {openSubs.length > 0 && (
              <ReplyButton
                thread={threadTitle}
                ask={`${group.Title}\n${combinedAsk}`}
                accountRef={group.AccountRef}
                callRef={firstCallRef}
                followUpRef={openSubs[0]?.ID ?? group.ID}
                label="Research & draft reply (all open)"
              />
            )}
          </div>
          {expanded && subs.length > 0 && (
            <ul className="mt-2 ml-2 divide-y border-l-2 border-border/70 pl-4">
              {subs.map((s) => (
                <FollowUpItem
                  key={s.ID}
                  f={s}
                  context={contextOf(s.CallRef)}
                  showKindBadge
                  onUngroup={() => onUngroupItem(s)}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}

export function PrepCard({ p, context }: { p: Prep; context?: string }) {
  return (
    <li className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{p.Title}</span>
        <span className="text-sm">{[p.MeetingDate, p.MeetingTime].filter(Boolean).join(" · ")}</span>
      </div>
      {(context || p.Attendees) && <p className="mt-1 text-xs text-muted-foreground">{[context, p.Attendees].filter(Boolean).join(" · ")}</p>}
      {p.Brief && <p className="mt-2 text-sm whitespace-pre-wrap">{p.Brief}</p>}
      {p.Links && <><h5 className="mt-3 text-xs font-semibold tracking-wide uppercase">References</h5><LinkList text={p.Links} /></>}
    </li>
  );
}

function CallCard({ n, follow, tasks, sugg }: { n: Note; follow: FollowUp[]; tasks: ReturnType<typeof useTasks>["rows"]; sugg: ReturnType<typeof useSuggestions>["rows"] }) {
  const source = n.Source || choice(n.Kind) || "Note";
  const nonGroup = follow.filter((f) => !isFollowUpGroup(f));
  const steps = nonGroup.filter((f) => choice(f.Kind) !== "Customer follow-up");
  const asks = nonGroup.filter((f) => choice(f.Kind) === "Customer follow-up");
  const done = steps.filter((f) => choice(f.FollowStatus) === "Done").length;
  const takeaways = lines(n.Takeaways);
  const people = lines(n.Attendees);
  const linkedTasks = tasks.filter((t) => t.CallRef === n.ID);
  const linkedSugg = sugg.filter((s) => s.CallRef === n.ID);
  return (
    <li className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="font-medium">{n.Title}</h4>
          <p className="text-sm text-muted-foreground">{[n.NoteDate, n.CallTime].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <ToneBadge tone={SOURCE_TONE[source] ?? "gray"}>{source}</ToneBadge>
          {steps.length > 0 && <ToneBadge tone={done === steps.length ? "green" : "amber"}>{done}/{steps.length} next steps done</ToneBadge>}
          <ReplyButton thread={n.Title} accountRef={n.AccountRef} callRef={n.ID} ask={[...steps, ...asks].filter((f) => choice(f.FollowStatus) !== "Done").map((f) => f.Title).join("; ").slice(0, 600)} />
        </div>
      </div>
      {n.Body && <p className="mt-2 text-sm whitespace-pre-wrap">{n.Body}</p>}
      {people.length > 0 && (
        <p className="mt-2 flex items-start gap-1.5 text-sm"><Users className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span>{people.join(" · ")}</span></p>
      )}
      {takeaways.length === 0 && n.CleanedOn && (
        <p className="mt-2 text-xs text-muted-foreground">Raw notes cleaned up on {n.CleanedOn}; the key facts are kept on the Memory tab.</p>
      )}
      {takeaways.length > 0 && (
        <section className="mt-3">
          <h5 className="text-xs font-semibold tracking-wide uppercase">Key takeaways</h5>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{takeaways.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </section>
      )}
      {steps.length > 0 && (
        <section className="mt-3">
          <h5 className="text-xs font-semibold tracking-wide uppercase">My next steps</h5>
          <ul className="divide-y">{steps.map((f) => <FollowUpItem key={f.ID} f={f} />)}</ul>
        </section>
      )}
      {asks.length > 0 && (
        <section className="mt-3">
          <h5 className="text-xs font-semibold tracking-wide uppercase">Customer follow-ups</h5>
          <ul className="divide-y">{asks.map((f) => <FollowUpItem key={f.ID} f={f} />)}</ul>
        </section>
      )}
      {(linkedTasks.length > 0 || linkedSugg.length > 0) && (
        <section className="mt-3 rounded-md border bg-muted/40 px-3 py-1">
          <h5 className="pt-2 text-xs font-semibold tracking-wide uppercase">Linked activities &amp; milestone comments</h5>
          <ul className="divide-y">
            {linkedTasks.map((t) => <TaskItem key={`t${t.ID}`} task={t} />)}
            {linkedSugg.map((s) => <SuggestionItem key={`s${s.ID}`} s={s} />)}
          </ul>
        </section>
      )}
    </li>
  );
}

function NewNote({ accountId }: { accountId: number }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [people, setPeople] = useState("");
  const create = useSave(
    () => NotesSvc.create({ Title: title.trim(), Kind: { Value: "Unrecorded session" }, Source: "Unrecorded session", NoteDate: `${TODAY}, ${new Date().getFullYear()}`, Body: body.trim(), Attendees: people.trim(), AccountRef: accountId }),
    ["notes"],
    () => "Note saved",
  );
  return (
    <form className="space-y-3 rounded-lg border bg-card p-4" onSubmit={(e) => { e.preventDefault(); if (title.trim() && body.trim()) create.mutate(undefined, { onSuccess: () => { setTitle(""); setBody(""); setPeople(""); } }); }}>
      <div className="grid gap-1.5"><Label htmlFor="note-title">Session</Label><Input id="note-title" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
      <div className="grid gap-1.5"><Label htmlFor="note-people">People (one per line)</Label><Textarea id="note-people" rows={2} value={people} onChange={(e) => setPeople(e.target.value)} /></div>
      <div className="grid gap-1.5"><Label htmlFor="note-body">Notes</Label><Textarea id="note-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} /></div>
      <Button type="submit" disabled={!title.trim() || !body.trim() || create.isPending}>{create.isPending ? "Saving…" : "Save note"}</Button>
    </form>
  );
}

export function CallsPanel({ accountId }: { accountId: number }) {
  const filter = `AccountRef eq ${accountId}`;
  const notes = usePagedList(["notes", accountId], (o) => NotesSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 200 });
  const follow = usePagedList(["followups", accountId], (o) => FollowSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 1000 });
  const prep = usePagedList(["meetingprep", accountId], (o) => PrepSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 20 });
  const tasks = useTasks(`acct-${accountId}`, filter, 500);
  const sugg = useSuggestions(`acct-${accountId}`, filter, 500);
  const [view, setView] = useState("all");
  const [adding, setAdding] = useState(false);

  const today = new Date().setHours(0, 0, 0, 0);
  const upcoming = prep.rows.filter((p) => dateVal(p.MeetingDate) >= today);
  const byCall = useMemo(() => {
    const m = new Map<number, FollowUp[]>();
    follow.rows.forEach((f) => { if (f.CallRef) m.set(f.CallRef, [...(m.get(f.CallRef) ?? []), f]); });
    return m;
  }, [follow.rows]);
  const rows = notes.rows
    .filter((n) => view === "all" || (view === "calls" ? (n.Source ?? "") !== "Unrecorded session" && choice(n.Kind) !== "Unrecorded session" : n.Source === "Unrecorded session" || choice(n.Kind) === "Unrecorded session"))
    .sort((a, b) => dateVal(b.NoteDate) - dateVal(a.NoteDate) || (b.ID ?? 0) - (a.ID ?? 0));
  const openSteps = follow.rows.filter((f) => !isFollowUpGroup(f) && choice(f.Kind) !== "Customer follow-up" && choice(f.FollowStatus) !== "Done").length;

  if (notes.query.isPending) return <LoadingState rows={3} />;
  if (notes.query.isError) return <ConnectorErrorState error={notes.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void notes.query.refetch()}>Retry</Button>} />;

  return (
    <div className="space-y-4">
      {upcoming.length > 0 && (
        <section aria-labelledby="prep-h">
          <h3 id="prep-h" className="mb-2 flex items-center gap-2 text-sm font-semibold"><CalendarClock className="size-4" aria-hidden="true" />Prep for upcoming calls</h3>
          <ul className="space-y-3">{upcoming.map((p) => <PrepCard key={p.ID} p={p} />)}</ul>
        </section>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">{rows.length} {rows.length === 1 ? "entry" : "entries"} this fiscal year · {openSteps} open next {openSteps === 1 ? "step" : "steps"}</p>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => v && setView(v)} aria-label="Show">
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="calls">Calls</ToggleGroupItem>
            <ToggleGroupItem value="unrecorded">Unrecorded</ToggleGroupItem>
          </ToggleGroup>
          <Button size="sm" variant={adding ? "secondary" : "default"} onClick={() => setAdding((a) => !a)}><NotebookPen aria-hidden="true" />{adding ? "Close" : "Add unrecorded session"}</Button>
        </div>
      </div>
      {adding && <NewNote accountId={accountId} />}
      {rows.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-6 text-sm"><NotebookPen className="size-5" aria-hidden="true" />No calls or notes yet for this account.</div>
      ) : (
        <ul className="space-y-3">
          {rows.map((n) => <CallCard key={n.ID} n={n} follow={byCall.get(n.ID!) ?? []} tasks={tasks.rows} sugg={sugg.rows} />)}
        </ul>
      )}
      <PagerControls pager={notes} prevLabel="Newer" nextLabel="Older" />
    </div>
  );
}
