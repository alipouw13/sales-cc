import { useMemo, useState } from "react";
import { Layers, ListChecks, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP } from "@/components/common";
import {
  FollowUpGroupItem,
  FollowUpItem,
  baseResolution,
  dateVal,
  getParentGroupId,
  isFollowUpGroup,
  isFollowUpOverdue,
  isNotMine,
  withGroupTag,
} from "@/components/calls";
import { useAccountNames } from "@/components/work-items";
import { choice, usePagedList, useSave } from "@/data/live";
import { useBookScope } from "@/data/book";
import {
  FollowUps_6e94e684Service as FollowSvc,
  Notes_6e94e684Service as NotesSvc,
  Opportunities_6e94e684Service as OppsSvc,
  type FollowUps_6e94e684Model,
} from "../../generated";

type FollowUp = FollowUps_6e94e684Model.FollowUps_6e94e684Read;
type View = "all" | "steps" | "asks" | "done" | "notmine";

export function FollowUpsPage() {
  const [view, setView] = useState<View>("all");
  const [groupingMode, setGroupingMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");

  const { inBook } = useBookScope();
  const follow = usePagedList(["followups", "all"], (o) => FollowSvc.getAll(o), { orderBy: ["ID desc"], top: 1000 });
  const notes = usePagedList(["notes", "all"], (o) => NotesSvc.getAll(o), { orderBy: ["ID desc"], top: 1000 });
  const opps = usePagedList(["opportunities", "all"], (o) => OppsSvc.getAll(o), { orderBy: ["ID desc"], top: 500 });
  const accounts = useAccountNames();

  const callOf = useMemo(() => {
    const m = new Map<number, { title: string; date?: string }>();
    notes.rows.forEach((n) => n.ID && m.set(n.ID, { title: n.Title, date: n.NoteDate }));
    return m;
  }, [notes.rows]);

  const oppNames = useMemo(() => {
    const m = new Map<number, string>();
    opps.rows.forEach((o) => o.ID && m.set(o.ID, o.Title));
    return m;
  }, [opps.rows]);

  const inBookRows = useMemo(() => follow.rows.filter((f) => inBook(f.AccountRef)), [follow.rows, inBook]);
  const groupRows = useMemo(() => {
    const m = new Map<number, FollowUp>();
    inBookRows.filter(isFollowUpGroup).forEach((g) => g.ID !== undefined && m.set(g.ID, g));
    return m;
  }, [inBookRows]);

  const subsByGroup = useMemo(() => {
    const m = new Map<number, FollowUp[]>();
    for (const f of inBookRows) {
      if (isFollowUpGroup(f)) continue;
      const gid = getParentGroupId(f);
      if (gid && groupRows.has(gid) && !isNotMine(f)) {
        m.set(gid, [...(m.get(gid) ?? []), f]);
      }
    }
    return m;
  }, [inBookRows, groupRows]);

  const matchesView = (f: FollowUp) => {
    const done = choice(f.FollowStatus) === "Done";
    if (view === "notmine") return isNotMine(f);
    if (view === "done") return done && !isNotMine(f);
    if (done) return false;
    if (view === "all") return true;
    return view === "asks" ? choice(f.Kind) === "Customer follow-up" : choice(f.Kind) !== "Customer follow-up";
  };

  // Build Account -> Opportunity -> Entries (Group or standalone FollowUp)
  type Entry = { kind: "group"; group: FollowUp; subs: FollowUp[]; sortTime: number } | { kind: "item"; item: FollowUp; sortTime: number };
  const structured = useMemo(() => {
    const out = new Map<string, { accountId?: number; byOpp: Map<string, { items: Entry[]; totalCount: number; overdueCount: number }> }>();
    const addEntry = (acctRef: number | undefined, oppRef: number | undefined, entry: Entry, countItems: FollowUp[]) => {
      const acctName = (acctRef && accounts.get(acctRef)) || "Other";
      const oppName = (oppRef && oppNames.get(oppRef)) || "Account-wide";
      let acctBucket = out.get(acctName);
      if (!acctBucket) {
        acctBucket = { accountId: acctRef, byOpp: new Map() };
        out.set(acctName, acctBucket);
      }
      let oppBucket = acctBucket.byOpp.get(oppName);
      if (!oppBucket) {
        oppBucket = { items: [], totalCount: 0, overdueCount: 0 };
        acctBucket.byOpp.set(oppName, oppBucket);
      }
      oppBucket.items.push(entry);
      oppBucket.totalCount += countItems.length;
      oppBucket.overdueCount += countItems.filter(isFollowUpOverdue).length;
    };

    // 1. Groups with matching sub-actions
    for (const [gid, group] of groupRows.entries()) {
      const allSubs = (subsByGroup.get(gid) ?? []).sort((a, b) => dateVal(a.Due) - dateVal(b.Due) || (a.ID ?? 0) - (b.ID ?? 0));
      if (view === "notmine") continue;
      if (view === "done") {
        const allClosed = allSubs.length > 0 && allSubs.every((s) => choice(s.FollowStatus) === "Done");
        if (!allClosed) continue;
        addEntry(group.AccountRef, group.OpportunityRef ?? allSubs[0]?.OpportunityRef, { kind: "group", group, subs: allSubs, sortTime: dateVal(group.ResolvedOn) }, allSubs);
      } else {
        const relevantSubs = view === "all" ? allSubs : allSubs.filter((s) => matchesView(s) || choice(s.FollowStatus) === "Done");
        const hasOpenMatch = allSubs.some((s) => matchesView(s));
        if (!hasOpenMatch) continue;
        const sortTime = Math.max(...allSubs.map((s) => dateVal(callOf.get(s.CallRef ?? 0)?.date)), 0);
        addEntry(group.AccountRef, group.OpportunityRef ?? allSubs[0]?.OpportunityRef, { kind: "group", group, subs: relevantSubs, sortTime }, allSubs.filter((s) => choice(s.FollowStatus) !== "Done"));
      }
    }

    // 2. Standalone items (not inside an active group, or in "notmine" view)
    for (const f of inBookRows) {
      if (isFollowUpGroup(f)) continue;
      const gid = getParentGroupId(f);
      if (gid && groupRows.has(gid) && view !== "notmine") continue;
      if (!matchesView(f)) continue;
      const sortTime = dateVal(callOf.get(f.CallRef ?? 0)?.date);
      addEntry(f.AccountRef, f.OpportunityRef, { kind: "item", item: f, sortTime }, [f]);
    }

    for (const acctBucket of out.values()) {
      for (const oppBucket of acctBucket.byOpp.values()) {
        oppBucket.items.sort((a, b) => b.sortTime - a.sortTime);
      }
    }
    return out;
  }, [inBookRows, groupRows, subsByGroup, view, accounts, oppNames, callOf]);

  const ctx = (ref?: number) => {
    const c = ref ? callOf.get(ref) : undefined;
    return c ? `${c.title}${c.date ? ` · ${c.date}` : ""}` : undefined;
  };

  const selectedItems = useMemo(() => inBookRows.filter((f) => f.ID !== undefined && selectedIds.includes(f.ID)), [inBookRows, selectedIds]);
  const selectedAcct = selectedItems[0]?.AccountRef;

  const openGroupDialog = () => {
    const sample = selectedItems.slice(0, 3).map((s) => (s.Title ?? "").replace(/[.?!]+$/, ""));
    const acctName = (selectedAcct && accounts.get(selectedAcct)) || "Customer";
    setGroupTitle(`${acctName} follow-up bundle (${sample.join("; ").slice(0, 140)})`);
    setDialogOpen(true);
  };

  const createGroup = useSave(
    async (title: string) => {
      const oppRef = selectedItems.find((s) => s.OpportunityRef)?.OpportunityRef;
      const callRef = selectedItems.find((s) => s.CallRef)?.CallRef;
      const earliest = selectedItems.filter((s) => s.Due && dateVal(s.Due) > 0).sort((a, b) => dateVal(a.Due) - dateVal(b.Due))[0];
      const created = await FollowSvc.create({
        Title: title.trim().slice(0, 250),
        Kind: { Value: "Next step" },
        FollowStatus: { Value: "Open" },
        Due: earliest?.Due ?? "",
        AccountRef: selectedAcct,
        OpportunityRef: oppRef,
        CallRef: callRef,
        ItemKey: `group|${Date.now()}`,
      });
      if (!created.success || !created.data) return created;
      const newGroupId = (created.data as FollowUp).ID;
      if (newGroupId !== undefined) {
        for (const s of selectedItems) {
          if (s.ID === undefined) continue;
          await FollowSvc.update(String(s.ID), {
            Resolution: withGroupTag(baseResolution(s), newGroupId),
          });
        }
      }
      return created;
    },
    ["followups"],
    () => `Grouped ${selectedItems.length} follow-ups`,
  );

  const ungroupItem = useSave(
    (sub: FollowUp) =>
      FollowSvc.update(String(sub.ID), {
        Resolution: baseResolution(sub),
      }),
    ["followups"],
    () => "Ungrouped follow-up",
  );

  const joinGroup = useSave(
    ({ sub, groupId }: { sub: FollowUp; groupId: number }) =>
      FollowSvc.update(String(sub.ID), {
        Resolution: withGroupTag(baseResolution(sub), groupId),
      }),
    ["followups"],
    () => "Added to group",
  );

  const dissolveGroup = useSave(
    async ({ group, subs }: { group: FollowUp; subs: FollowUp[] }) => {
      for (const s of subs) {
        if (s.ID === undefined) continue;
        await FollowSvc.update(String(s.ID), { Resolution: baseResolution(s) });
      }
      return FollowSvc.update(String(group.ID), {
        FollowStatus: { Value: "Done" },
        Resolution: "Not my responsibility",
        ItemKey: `dissolved|${group.ID}`,
      });
    },
    ["followups"],
    () => "Ungrouped all sub-actions",
  );

  const toggleSelect = (f: FollowUp, on: boolean) => {
    if (f.ID === undefined) return;
    setSelectedIds((prev) => (on ? [...new Set([...prev, f.ID!])] : prev.filter((x) => x !== f.ID)));
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Follow-ups</h1>
        <div className="flex flex-wrap items-center gap-2">
          {view !== "done" && view !== "notmine" && (
            <Button
              size="sm"
              variant={groupingMode ? "secondary" : "outline"}
              onClick={() => {
                setGroupingMode((g) => !g);
                setSelectedIds([]);
              }}
            >
              <Layers className="size-4" aria-hidden="true" />
              {groupingMode ? "Cancel grouping" : "Group follow-ups"}
            </Button>
          )}
          <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => { if (v) { setView(v as View); setGroupingMode(false); setSelectedIds([]); } }} aria-label="Follow-up view">
            <ToggleGroupItem value="all">All open</ToggleGroupItem>
            <ToggleGroupItem value="steps">My next steps</ToggleGroupItem>
            <ToggleGroupItem value="asks">Customer follow-ups</ToggleGroupItem>
            <ToggleGroupItem value="done">Done</ToggleGroupItem>
            <ToggleGroupItem value="notmine">Not mine</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {groupingMode && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm">
          <span>
            {selectedItems.length === 0
              ? "Select 2 or more open follow-ups on the same account to bundle them into one deliverable group."
              : `${selectedItems.length} selected${selectedAcct ? ` · ${accounts.get(selectedAcct) ?? ""}` : ""}`}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={selectedItems.length < 2} onClick={openGroupDialog}>
              <Layers className="size-3.5" aria-hidden="true" />Create group ({selectedItems.length})
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setGroupingMode(false); setSelectedIds([]); }}>
              <X className="size-3.5" aria-hidden="true" />Done
            </Button>
          </div>
        </div>
      )}

      {follow.query.isPending ? (
        <LoadingState rows={4} />
      ) : follow.query.isError ? (
        <ConnectorErrorState error={follow.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void follow.query.refetch()}>Retry</Button>} />
      ) : structured.size === 0 ? (
        <p className="flex items-center gap-2 py-10 text-sm"><ListChecks className="size-4" aria-hidden="true" />Nothing in this view.</p>
      ) : (
        <div className="space-y-4">
          {[...structured.entries()].map(([acctName, { accountId, byOpp }]) => {
            const acctGroups = [...groupRows.values()].filter((g) => g.AccountRef === accountId && choice(g.FollowStatus) !== "Done");
            const acctTotal = [...byOpp.values()].reduce((n, b) => n + b.totalCount, 0);
            return (
              <section key={acctName} aria-label={acctName} className="space-y-3 rounded-xl border bg-card px-4 py-3">
                <h2 className="text-base font-semibold">
                  {acctName} <span className="text-sm font-normal text-muted-foreground">({acctTotal})</span>
                </h2>
                <div className="space-y-4">
                  {[...byOpp.entries()].map(([oppTitle, bucket]) => (
                    <div key={oppTitle}>
                      <h3 className="border-b pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        {oppTitle} ({bucket.totalCount}{bucket.overdueCount > 0 ? `, ${bucket.overdueCount} overdue` : ""})
                      </h3>
                      <ul className="divide-y">
                        {bucket.items.map((entry) =>
                          entry.kind === "group" ? (
                            <FollowUpGroupItem
                              key={`g-${entry.group.ID}`}
                              group={entry.group}
                              subs={entry.subs}
                              contextOf={ctx}
                              onUngroupItem={(sub) => ungroupItem.mutate(sub)}
                              onDissolveGroup={() => dissolveGroup.mutate({ group: entry.group, subs: entry.subs })}
                            />
                          ) : (
                            <FollowUpItem
                              key={entry.item.ID}
                              f={entry.item}
                              context={ctx(entry.item.CallRef)}
                              showKindBadge={view === "all"}
                              availableGroups={acctGroups}
                              onJoinGroup={(groupId) => joinGroup.mutate({ sub: entry.item, groupId })}
                              selectable={groupingMode && (!selectedAcct || entry.item.AccountRef === selectedAcct)}
                              selected={entry.item.ID !== undefined && selectedIds.includes(entry.item.ID)}
                              onSelectChange={(on) => toggleSelect(entry.item, on)}
                            />
                          ),
                        )}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Group {selectedItems.length} follow-ups</DialogTitle>
            <DialogDescription>Bundle related actions and customer questions under one deliverable heading.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-1.5">
              <Label htmlFor="fu-grp-title">Group title</Label>
              <Input id="fu-grp-title" value={groupTitle} onChange={(e) => setGroupTitle(e.target.value)} maxLength={250} />
            </div>
            <ul className="max-h-44 list-disc space-y-1 overflow-y-auto pl-5 text-xs text-muted-foreground">
              {selectedItems.map((s) => <li key={s.ID}>{s.Title}</li>)}
            </ul>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button
              disabled={!groupTitle.trim() || createGroup.isPending}
              onClick={() =>
                createGroup.mutate(groupTitle, {
                  onSuccess: () => {
                    setDialogOpen(false);
                    setGroupingMode(false);
                    setSelectedIds([]);
                  },
                })
              }
            >
              {createGroup.isPending ? "Grouping…" : "Create group"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
