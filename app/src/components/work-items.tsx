import { useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { IOperationResult } from "@microsoft/managed-apps/data";
import { Check, ChevronDown, ClipboardCheck, Link2, MessageSquareText, Pencil, RotateCcw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConnectorErrorState } from "@/components/states";
import { SP, ToneBadge, PagerControls, type Tone } from "@/components/common";
import { choice, usePagedList, useSave } from "@/data/live";
import { ACTIVITY_LABEL, CRM_LABEL, CRM_MILESTONE_ENTITY } from "@/data/owner";
import { CrmLink } from "@/components/crm-link";
import {
  Activities_6e94e684Service as TasksSvc,
  Suggestions_6e94e684Service as SuggestionsSvc,
  Accounts_6e94e684Service as AccountsSvc,
  Opportunities_6e94e684Service as OppsSvc,
  Milestones_6e94e684Service as MilestonesSvc,
  type Activities_6e94e684Model,
  type Suggestions_6e94e684Model,
  type Opportunities_6e94e684Model,
  type Milestones_6e94e684Model,
} from "../../generated";

export type ActivityItem = Activities_6e94e684Model.Activities_6e94e684Read;
export type Suggestion = Suggestions_6e94e684Model.Suggestions_6e94e684Read;
type SuggestionWrite = Partial<Omit<Suggestions_6e94e684Model.Suggestions_6e94e684Write, "ID">>;
type Opportunity = Opportunities_6e94e684Model.Opportunities_6e94e684Read;
type Milestone = Milestones_6e94e684Model.Milestones_6e94e684Read;

/** An approved activity the sync held back because its calendar session was cancelled. */
export const isHeld = (s: Suggestion) =>
  choice(s.SuggestionStatus) === "Approved" && choice(s.Kind) === "Activity" && (s.Result ?? "").startsWith("Held:");
const isLinked = (s: Suggestion) => !!(s.MilestoneRef || s.OpportunityRef || s.CrmGuid);

async function firstPage<T>(p: Promise<IOperationResult<T[]>>) {
  const r = await p;
  if (!r.success) {
    console.error("connector error", r.error);
    throw r.error;
  }
  return { rows: r.data ?? [], more: !!r.skipToken?.trim() };
}

const OPP_CAP = 100, MS_CAP = 50;
/** One account's opportunities and their open milestones - the places an activity can link to in CRM. */
function useLinkTargets(accountRef?: number) {
  const opps = useQuery({
    queryKey: ["opportunities", "link-targets", accountRef],
    enabled: accountRef !== undefined,
    queryFn: () => firstPage(OppsSvc.getAll({ filter: `AccountRef eq ${accountRef}`, orderBy: ["ID asc"], top: OPP_CAP })),
  });
  const oppRows = (opps.data?.rows ?? []).filter((o): o is Opportunity & { ID: number } => o.ID !== undefined);
  const ms = useQueries({
    queries: oppRows.map((o) => ({
      queryKey: ["milestones", "link-targets", o.ID],
      queryFn: () => firstPage(MilestonesSvc.getAll({ filter: `OpportunityRef eq ${o.ID}`, orderBy: ["ID asc"], top: MS_CAP })),
    })),
  });
  const milestones = ms.flatMap((q) => q.data?.rows ?? []).filter(
    (m): m is Milestone & { ID: number } => m.ID !== undefined && !["Completed", "Cancelled"].includes(choice(m.Status)),
  );
  return {
    opps: oppRows,
    milestones,
    isPending: opps.isPending || ms.some((q) => q.isPending),
    isError: opps.isError || ms.some((q) => q.isError),
    error: opps.error ?? ms.find((q) => q.isError)?.error,
    more: !!opps.data?.more || ms.some((q) => q.data?.more),
    retry: () => { void opps.refetch(); ms.forEach((q) => q.isError && void q.refetch()); },
  };
}

type LinkChoice = { kind: "milestone"; m: Milestone & { ID: number }; label: string } | { kind: "opportunity"; o: Opportunity & { ID: number }; label: string };

/** Select a milestone or opportunity on the suggestion's account and write the CRM link fields. */
function LinkPicker({ s, onLinked }: { s: Suggestion; onLinked?: () => void }) {
  const t = useLinkTargets(s.AccountRef);
  const save = useSave(
    async (c: LinkChoice) => {
      const msEnt = CRM_MILESTONE_ENTITY || "milestone";
      const patch: SuggestionWrite =
        c.kind === "milestone"
          ? { MilestoneRef: c.m.ID, OpportunityRef: c.m.OpportunityRef, CrmEntity: msEnt, CrmGuid: c.m.CrmGuid ?? "" }
          : { OpportunityRef: c.o.ID, CrmEntity: "opportunity", CrmGuid: c.o.CrmGuid ?? "", ...({ MilestoneRef: null } as unknown as SuggestionWrite) };
      const r = await SuggestionsSvc.update(String(s.ID), patch);
      if (r.success && r.data) {
        const d = r.data;
        const wantMs = c.kind === "milestone" ? c.m.ID : undefined;
        const mismatched = [
          (d.MilestoneRef || undefined) !== wantMs && "MilestoneRef",
          d.OpportunityRef !== patch.OpportunityRef && "OpportunityRef",
          (d.CrmEntity ?? "").trim() !== patch.CrmEntity && "CrmEntity",
          (d.CrmGuid ?? "").trim() !== (patch.CrmGuid ?? "").trim() && "CrmGuid",
        ].filter(Boolean);
        if (mismatched.length) {
          console.error("suggestion link did not save", { fields: mismatched });
          throw new Error("Link not saved");
        }
      }
      return r;
    },
    ["suggestions", "syncbar"],
    (c) => `Linked to ${c.label}`,
  );

  const msLabel = (m: Milestone) => `Milestone · ${m.Title}${m.Due ? ` · due ${m.Due}` : ""}`;
  const oppLabel = (o: Opportunity) => `Opportunity · ${o.Title}`;
  const current = s.MilestoneRef ? `m:${s.MilestoneRef}` : s.OpportunityRef ? `o:${s.OpportunityRef}` : undefined;
  const choose = (v: string) => {
    const id = Number(v.slice(2));
    if (v.startsWith("m:")) {
      const m = t.milestones.find((x) => x.ID === id);
      if (m) save.mutate({ kind: "milestone", m, label: msLabel(m) }, { onSuccess: () => onLinked?.() });
    } else {
      const o = t.opps.find((x) => x.ID === id);
      if (o) save.mutate({ kind: "opportunity", o, label: oppLabel(o) }, { onSuccess: () => onLinked?.() });
    }
  };
  const fieldId = `link-${s.ID}`;

  if (s.AccountRef === undefined) return <p className="text-sm">This suggestion isn't tied to an account, so there's nothing to link it to.</p>;
  if (t.isError) return <ConnectorErrorState error={t.error} connector={SP} className="py-3" action={<Button size="sm" variant="outline" onClick={t.retry}>Retry</Button>} />;
  return (
    <div className="grid max-w-xl gap-1.5">
      <Label htmlFor={fieldId}>Link to…</Label>
      <Select value={current} onValueChange={choose} disabled={t.isPending || save.isPending}>
        <SelectTrigger id={fieldId} className="h-auto min-h-9 w-full whitespace-normal text-left">
          <SelectValue placeholder={t.isPending ? "Loading milestones and opportunities…" : "Choose a milestone or opportunity"} />
        </SelectTrigger>
        <SelectContent>
          {t.milestones.length > 0 && (
            <SelectGroup>
              <SelectLabel>Open milestones</SelectLabel>
              {t.milestones.map((m) => <SelectItem key={`m${m.ID}`} value={`m:${m.ID}`} className="whitespace-normal">{msLabel(m)}</SelectItem>)}
            </SelectGroup>
          )}
          {t.opps.length > 0 && (
            <SelectGroup>
              <SelectLabel>Opportunities</SelectLabel>
              {t.opps.map((o) => <SelectItem key={`o${o.ID}`} value={`o:${o.ID}`} className="whitespace-normal">{oppLabel(o)}</SelectItem>)}
            </SelectGroup>
          )}
          {!t.isPending && t.opps.length === 0 && <div className="px-2 py-1.5 text-sm">No opportunities on this account.</div>}
        </SelectContent>
      </Select>
      {t.more && <p className="text-xs text-muted-foreground">Showing the first {OPP_CAP} opportunities and {MS_CAP} milestones per opportunity.</p>}
    </div>
  );
}

const TASK_TONE: Record<string, Tone> = { Open: "blue", Completed: "green", Canceled: "gray" };
const SUGGESTION_TONE: Record<string, Tone> = { New: "blue", Approved: "amber", Applied: "green", Dismissed: "gray", Failed: "red" };

export const dueTime = (d?: string) => {
  const t = d ? Date.parse(d) : NaN;
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};
export const isOverdue = (t: ActivityItem) => choice(t.TaskStatus) === "Open" && dueTime(t.Due) < new Date().setHours(0, 0, 0, 0);

export const useTasks = (key: string, filter?: string, top = 500) =>
  usePagedList(["activities", key], (o) => TasksSvc.getAll(o), { filter, orderBy: ["ID desc"], top });
export const useSuggestions = (key: string, filter?: string, top = 500) =>
  usePagedList(["suggestions", key], (o) => SuggestionsSvc.getAll(o), { filter, orderBy: ["ID desc"], top });

/** Account names for labelling dashboard rows. */
export function useAccountNames() {
  const list = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const map = new Map<number, string>();
  list.rows.forEach((a) => a.ID !== undefined && map.set(a.ID, a.Title));
  return map;
}

export function TaskItem({ task, context }: { task: ActivityItem; context?: string }) {
  const status = choice(task.TaskStatus) || "Open";
  const save = useSave(
    (closeRequested: boolean) => TasksSvc.update(String(task.ID), { CloseRequested: closeRequested }),
    ["activities"],
    (v) => (v ? `"${task.Title}" will close in ${CRM_LABEL} at the next sync` : "Close request withdrawn"),
  );
  const overdue = isOverdue(task);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium"><CrmLink entity="task" id={task.CrmActivityId}>{task.Title}</CrmLink></div>
        <div className="mt-0.5 text-sm text-muted-foreground">
          {[context, task.Regarding && `re: ${task.Regarding}`, task.Due && `due ${task.Due}`].filter(Boolean).join(" · ")}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {choice(task.TaskCategory) && <Badge variant="outline" className="h-auto whitespace-normal">{choice(task.TaskCategory)}</Badge>}
          <ToneBadge tone={TASK_TONE[status] ?? "gray"}>{status}</ToneBadge>
          {overdue && <ToneBadge tone="red">Overdue</ToneBadge>}
          {task.CloseRequested && status === "Open" && <ToneBadge tone="amber">Closing at next sync</ToneBadge>}
        </div>
      </div>
      {status === "Open" &&
        (task.CloseRequested ? (
          <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(false)}>
            <RotateCcw aria-hidden="true" />Undo close
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>
            <Check aria-hidden="true" />Close in {CRM_LABEL}
          </Button>
        ))}
    </li>
  );
}

export function SuggestionItem({ s, context }: { s: Suggestion; context?: string }) {
  const status = choice(s.SuggestionStatus) || "New";
  const kind = choice(s.Kind);
  const fromCall = !!s.CallRef || /(?:^|\n)Call:/i.test(s.Evidence ?? "");
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(s.Body ?? "");
  const setStatus = useSave(
    (v: string) => SuggestionsSvc.update(String(s.ID), { SuggestionStatus: { Value: v } }),
    ["suggestions"],
    (v) => (v === "Approved" ? `Approved - it will sync with ${CRM_LABEL} at the next run` : v === "Dismissed" ? "Suggestion dismissed" : "Moved back to review"),
  );
  const saveBody = useSave((v: string) => SuggestionsSvc.update(String(s.ID), { Body: v }), ["suggestions"], () => "Suggestion updated");
  const confirmHeld = useSave(
    () => SuggestionsSvc.update(String(s.ID), { Result: "Confirmed by you" }),
    ["suggestions", "syncbar"],
    () => `Confirmed - the task will sync with ${CRM_LABEL} at the next run`,
  );
  const dismissHeld = useSave(
    () => SuggestionsSvc.update(String(s.ID), { SuggestionStatus: { Value: "Dismissed" } }),
    ["suggestions", "syncbar"],
    () => "Suggestion dismissed",
  );
  const [relinking, setRelinking] = useState(false);
  const isTask = kind === "Activity";
  const held = isHeld(s);
  const needsLink = isTask && status === "New" && !isLinked(s);
  const evidence = (s.Evidence ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium">
            {isTask ? <ClipboardCheck className="size-4 shrink-0" aria-hidden="true" /> : <MessageSquareText className="size-4 shrink-0" aria-hidden="true" />}
            <span>{s.Title}</span>
          </div>
          {context && <div className="mt-0.5 text-sm text-muted-foreground">{context}</div>}
          {s.CrmGuid && (
            <div className="mt-0.5 text-sm">
              <CrmLink entity={s.CrmEntity} id={s.CrmGuid} label={status === "Applied" ? (s.CrmEntity === "task" ? `Verify task in ${CRM_LABEL}` : `Verify in ${CRM_LABEL}`) : s.CrmEntity === "opportunity" ? `Opportunity in ${CRM_LABEL}` : `Milestone in ${CRM_LABEL}`} />
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {fromCall && <ToneBadge tone="green">From call</ToneBadge>}
          <Badge variant="outline" className="h-auto whitespace-normal">{isTask ? choice(s.TaskCategory) || "Activity" : "Milestone comment"}</Badge>
          {held ? (
            <ToneBadge tone="amber">Held – session cancelled</ToneBadge>
          ) : (
            <ToneBadge tone={SUGGESTION_TONE[status] ?? "gray"}>{status === "Approved" ? "Approved · syncs next run" : status}</ToneBadge>
          )}
        </div>
      </div>
      {editing ? (
        <div className="space-y-2">
          <Label htmlFor={`sb-${s.ID}`}>{isTask ? "Activity description" : "Milestone comment"}</Label>
          <Textarea id={`sb-${s.ID}`} rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" disabled={!body.trim() || saveBody.isPending} onClick={() => saveBody.mutate(body.trim(), { onSuccess: () => setEditing(false) })}>Save</Button>
            <Button size="sm" variant="ghost" onClick={() => { setBody(s.Body ?? ""); setEditing(false); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        s.Body && <p className="text-sm whitespace-pre-wrap">{s.Body}</p>
      )}
      {(s.Due || evidence.length > 0) && (
        <Collapsible>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {s.Due && <span className="text-muted-foreground">Date: <span className="text-foreground">{s.Due}</span></span>}
            {evidence.length > 0 && (
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="xs" className="group gap-1">
                  {evidence.length} {evidence.length === 1 ? "source" : "sources"}
                  <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
                </Button>
              </CollapsibleTrigger>
            )}
          </div>
          <CollapsibleContent>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      {status === "Failed" && s.Result && <p className="text-sm text-destructive">{s.Result}</p>}
      {held && s.Result && <p className="text-sm whitespace-pre-wrap">{s.Result}</p>}
      {!editing && needsLink && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <p id={`needs-link-${s.ID}`} className="text-sm font-medium">Link a milestone or opportunity first – {CRM_LABEL} needs one to create the task.</p>
          <LinkPicker s={s} />
        </div>
      )}
      {!editing && isTask && status === "New" && !needsLink && relinking && (
        <div className="space-y-2">
          <LinkPicker s={s} onLinked={() => setRelinking(false)} />
          <Button size="sm" variant="ghost" onClick={() => setRelinking(false)}>Cancel</Button>
        </div>
      )}
      {!editing && (
        <div className="flex flex-wrap gap-2">
          {status === "New" && (
            <>
              <Button size="sm" disabled={setStatus.isPending || needsLink} aria-describedby={needsLink ? `needs-link-${s.ID}` : undefined} onClick={() => setStatus.mutate("Approved")}><Check aria-hidden="true" />Approve</Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil aria-hidden="true" />Edit</Button>
              {isTask && !needsLink && !relinking && (
                <Button size="sm" variant="ghost" onClick={() => setRelinking(true)}><Link2 aria-hidden="true" />Change link</Button>
              )}
              <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate("Dismissed")}><X aria-hidden="true" />Dismiss</Button>
            </>
          )}
          {held && (
            <>
              <Button size="sm" disabled={confirmHeld.isPending || dismissHeld.isPending} onClick={() => confirmHeld.mutate(undefined)}><Send aria-hidden="true" />Create anyway</Button>
              <Button size="sm" variant="ghost" disabled={confirmHeld.isPending || dismissHeld.isPending} onClick={() => dismissHeld.mutate(undefined)}><X aria-hidden="true" />Dismiss</Button>
            </>
          )}
          {!held && (status === "Approved" || status === "Dismissed" || status === "Failed") && (
            <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate("New")}><RotateCcw aria-hidden="true" />Back to review</Button>
          )}
        </div>
      )}
    </li>
  );
}

/** One opportunity's tasks and suggestions, loaded once and shared with its milestones. */
export function useOppWorkItems(opportunityId: number) {
  const filter = `OpportunityRef eq ${opportunityId}`;
  const tasks = useTasks(`opp-${opportunityId}`, filter, 100);
  const suggestions = useSuggestions(`opp-${opportunityId}`, filter, 100);
  return { tasks, suggestions };
}
export type OppWorkItems = ReturnType<typeof useOppWorkItems>;

/** Tasks and suggestions for a milestone (milestoneId) or for the opportunity itself (items with no milestone). */
export function WorkItemsFor({ items, milestoneId }: { items: OppWorkItems; milestoneId?: number }) {
  const { tasks, suggestions } = items;
  if (milestoneId === undefined) {
    if (tasks.query.isPending || suggestions.query.isPending) return <p className="py-2 text-sm text-muted-foreground" role="status">Loading tasks and suggestions…</p>;
    if (tasks.query.isError) return <ConnectorErrorState error={tasks.query.error} connector={SP} className="py-4" action={<Button size="sm" variant="outline" onClick={() => void tasks.query.refetch()}>Retry</Button>} />;
    if (suggestions.query.isError) return <ConnectorErrorState error={suggestions.query.error} connector={SP} className="py-4" action={<Button size="sm" variant="outline" onClick={() => void suggestions.query.refetch()}>Retry</Button>} />;
  } else if (!tasks.query.isSuccess || !suggestions.query.isSuccess) {
    return null; // the opportunity card shows loading and error states once for all its milestones
  }
  const inScope = <T extends { MilestoneRef?: number }>(rows: T[]) =>
    milestoneId !== undefined ? rows.filter((r) => r.MilestoneRef === milestoneId) : rows.filter((r) => !r.MilestoneRef);
  const openTasks = inScope(tasks.rows).filter((t) => choice(t.TaskStatus) !== "Canceled");
  const liveSugg = inScope(suggestions.rows).filter((s) => ["New", "Approved", "Failed"].includes(choice(s.SuggestionStatus) || "New"));
  const pagers = milestoneId === undefined && (tasks.nextToken || tasks.hasPrevious || suggestions.nextToken || suggestions.hasPrevious);
  if (openTasks.length === 0 && liveSugg.length === 0 && !pagers) return null;
  return (
    <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-1">
      {openTasks.length > 0 && (
        <section aria-label={ACTIVITY_LABEL}>
          <h4 className="pt-2 text-xs font-semibold tracking-wide uppercase">{ACTIVITY_LABEL}</h4>
          <ul className="divide-y">{openTasks.map((t) => <TaskItem key={t.ID} task={t} />)}</ul>
        </section>
      )}
      {liveSugg.length > 0 && (
        <section aria-label="Suggestions">
          <h4 className="pt-2 text-xs font-semibold tracking-wide uppercase">Suggestions</h4>
          <ul className="divide-y">{liveSugg.map((s) => <SuggestionItem key={s.ID} s={s} />)}</ul>
        </section>
      )}
      {pagers && (
        <div className="flex flex-wrap gap-4 py-2">
          <PagerControls pager={tasks} prevLabel="Previous tasks" nextLabel="More tasks" />
          <PagerControls pager={suggestions} prevLabel="Previous suggestions" nextLabel="More suggestions" />
        </div>
      )}
    </div>
  );
}
