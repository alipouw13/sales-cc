import { useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { choice } from "@/data/live";
import { CRM_LABEL } from "@/data/owner";
import { useBookScope } from "@/data/book";
import { isHeld } from "@/components/work-items";
import { fmtCheck, fmtLocal, nextCheck, parseWhen } from "@/data/schedule";
import {
  SyncRuns_6e94e684Service as RunsSvc,
  Suggestions_6e94e684Service as SuggSvc,
  Activities_6e94e684Service as TasksSvc,
  Milestones_6e94e684Service as MsSvc,
  Opportunities_6e94e684Service as OppSvc,
} from "../../generated";

// Sync now has no instant automation: the scheduled task picks requests up at its next check (data/schedule.ts).
// Every time on this bar is shown in the viewer's own time zone.
const RUNNING_STALE_MIN = 30; // a "Running" row not touched for this long has stopped
const OVERDUE_GRACE_MIN = 60; // a queued request this long past its check was missed
// How often the bar re-checks SharePoint. Every check counts against the same
// per-user allowance the CRM sync needs, so keep these slow.
const POLL_ACTIVE_MS = 30_000; // a sync is running
const POLL_IDLE_MS = 180_000; // idle or queued
const POLL_PENDING_MS = 300_000; // the "waiting for CRM" counts

const fmtT = fmtLocal;
const fmt = (iso?: string) => fmtLocal(parseWhen(iso));

async function unwrap<T>(p: Promise<{ success: boolean; data?: T[]; error?: unknown }>) {
  const r = await p;
  if (!r.success) {
    console.error("connector error", r.error);
    throw r.error;
  }
  return r.data ?? [];
}

export function SyncBar() {
  const { isDemo } = useBookScope();
  return isDemo ? null : <SyncBarInner />;
}

function SyncBarInner() {
  const qc = useQueryClient();
  const { inBook } = useBookScope();
  const runs = useQuery({
    queryKey: ["syncruns", "bar"],
    queryFn: () => unwrap(RunsSvc.getAll({ orderBy: ["ID desc"], top: 15 })),
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => r.RequestStatus === "Running") ? POLL_ACTIVE_MS : POLL_IDLE_MS),
  });
  const pending = useQuery({
    queryKey: ["syncbar", "pending"],
    queryFn: async () => {
      const [sugg, tasks, ms, opps] = await Promise.all([
        unwrap(SuggSvc.getAll({ orderBy: ["ID desc"], top: 500 })),
        unwrap(TasksSvc.getAll({ orderBy: ["ID desc"], top: 500 })),
        unwrap(MsSvc.getAll({ orderBy: ["ID desc"], top: 1000 })),
        unwrap(OppSvc.getAll({ orderBy: ["ID desc"], top: 500 })),
      ]);
      return { sugg, tasks, ms, opps };
    },
    refetchInterval: POLL_PENDING_MS,
  });
  const fetching = useIsFetching();

  const rows = runs.data ?? [];
  const now = Date.now();
  const active = rows.find((r) => ["Requested", "Running"].includes(r.RequestStatus ?? ""));
  const askedAt = active ? parseWhen(active.Created) ?? parseWhen(active.RanAt) ?? now : undefined;
  const touchedAt = active ? parseWhen(active.Modified) ?? askedAt : undefined;
  const isRunning = active?.RequestStatus === "Running";
  const running = isRunning && touchedAt !== undefined && (now - touchedAt) / 60_000 <= RUNNING_STALE_MIN;
  const stalled = isRunning && !running;
  const queued = active?.RequestStatus === "Requested";
  const dueCheck = askedAt !== undefined ? nextCheck(askedAt) : undefined;
  const missed = queued && dueCheck !== undefined && now > dueCheck + OVERDUE_GRACE_MIN * 60_000;
  const upcoming = nextCheck(now);
  const last = rows.find((r) => !["Requested", "Running"].includes(r.RequestStatus ?? ""));
  const lastFailed = last?.RequestStatus === "Failed";

  // When a request finishes (queued or running -> done/failed), refresh everything on screen and tell the user.
  const watched = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (active?.ID !== undefined) { watched.current = active.ID; return; }
    if (watched.current === undefined) return;
    const done = rows.find((r) => r.ID === watched.current);
    watched.current = undefined;
    void qc.invalidateQueries();
    if (done?.RequestStatus === "Failed") toast.error(done.Summary || "Sync failed. Nothing was lost; the next sync retries.");
    else toast.success(done?.Summary ? `Sync finished: ${done.Summary}` : "Sync finished");
  }, [active?.ID, rows, qc]);

  const cancel = useMutation({
    mutationFn: async () => {
      if (!active?.ID) return;
      const r = await RunsSvc.update(String(active.ID), { RequestStatus: "Done", Summary: "Cancelled by you before it ran." });
      if (!r.success) {
        console.error("connector error", r.error);
        throw r.error;
      }
    },
    onSuccess: () => {
      toast.success("Sync request cancelled");
      watched.current = undefined;
      void qc.invalidateQueries({ queryKey: ["syncruns"] });
    },
    onError: () => toast.error("Couldn't cancel the request. Try again in a minute."),
  });

  const request = useMutation({
    mutationFn: async () => {
      if (active) throw new Error("already");
      const r = await RunsSvc.create({ Title: "Sync requested", RequestStatus: "Requested", RanAt: new Date().toISOString() });
      if (!r.success) {
        console.error("connector error", r.error);
        throw r.error;
      }
    },
    onSuccess: () => {
      toast.success(`Sync queued - it runs at the next scheduled check (${fmtCheck(nextCheck(Date.now()))}). You can keep working.`);
      void qc.invalidateQueries({ queryKey: ["syncruns"] });
    },
    onError: (e) =>
      e instanceof Error && e.message === "already"
        ? toast.info("A sync is already queued or running.")
        : toast.error("Couldn't queue the sync (SharePoint didn't answer). Try again in a minute."),
  });

  const p = useMemo(() => {
    if (!pending.data) return undefined;
    const sugg = pending.data.sugg.filter((x) => inBook(x.AccountRef));
    const tasks = pending.data.tasks.filter((x) => inBook(x.AccountRef));
    return {
      comments: sugg.filter((x) => choice(x.SuggestionStatus) === "Approved" && choice(x.Kind) !== "Activity").length,
      newTasks: sugg.filter((x) => choice(x.SuggestionStatus) === "Approved" && choice(x.Kind) === "Activity" && !isHeld(x)).length,
      held: sugg.filter(isHeld).length,
      closes: tasks.filter((t) => t.CloseRequested && (choice(t.TaskStatus) || "Open") === "Open").length,
      failed: sugg.filter((x) => choice(x.SuggestionStatus) === "Failed").length,
      attaches: pending.data.ms.filter((x) => x.AttachRequest === "Add" || x.AttachRequest === "Remove").length,
      joins: pending.data.opps.filter((x) => inBook(x.AccountRef) && x.JoinRequest === "Add").length,
    };
  }, [pending.data, inBook]);
  const total = p ? p.comments + p.newTasks + p.closes + p.attaches + p.joins : 0;
  const parts = p
    ? [
        p.closes && `${p.closes} task${p.closes === 1 ? "" : "s"} to close`,
        p.newTasks && `${p.newTasks} task${p.newTasks === 1 ? "" : "s"} to create`,
        p.comments && `${p.comments} comment${p.comments === 1 ? "" : "s"} to add`,
        p.attaches && `${p.attaches} milestone team change${p.attaches === 1 ? "" : "s"}`,
        p.joins && `${p.joins} deal team join${p.joins === 1 ? "" : "s"}`,
      ].filter(Boolean)
    : [];

  return (
    <section aria-label={`${CRM_LABEL} sync`} className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 md:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-sm" role="status" aria-live="polite">
          {runs.isError ? (
            <span className="inline-flex items-center gap-2 font-medium text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4" aria-hidden="true" />Couldn't read the sync status. <button type="button" className="underline" onClick={() => void runs.refetch()}>Try again</button></span>
          ) : running ? (
            <span className="inline-flex items-center gap-2 font-medium"><Spinner className="size-4" />Syncing with {CRM_LABEL}… started {fmtT(askedAt)}</span>
          ) : stalled ? (
            <span className="inline-flex items-center gap-2 font-medium text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4" aria-hidden="true" />The sync started {fmtT(touchedAt)} stopped part-way. Nothing is lost - it is retried at {fmtCheck(upcoming)}.</span>
          ) : queued && missed ? (
            <span className="inline-flex items-center gap-2 font-medium text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4" aria-hidden="true" />Sync queued {fmtT(askedAt)} was not picked up at {fmtCheck(dueCheck!)}. It will be retried at {fmtCheck(upcoming)}; if this keeps happening, check that the scheduled task is on in Cowork.</span>
          ) : queued ? (
            <span className="inline-flex items-center gap-2 font-medium"><Clock className="size-4" aria-hidden="true" />Sync queued {fmtT(askedAt)} - runs at the next scheduled check, {fmtCheck(dueCheck!)}</span>
          ) : pending.isPending ? (
            <span>Checking for changes waiting on {CRM_LABEL}…</span>
          ) : pending.isError ? (
            <span>Couldn't check pending changes</span>
          ) : total > 0 ? (
            <span className="inline-flex items-center gap-2 font-medium"><RefreshCw className="size-4" aria-hidden="true" />Waiting for {CRM_LABEL}: {parts.join(" · ")}</span>
          ) : (
            <span className="inline-flex items-center gap-2"><CheckCircle2 className="size-4 text-green-700 dark:text-green-400" aria-hidden="true" />Nothing waiting for {CRM_LABEL}</span>
          )}
          {!!p?.held && <span className="font-medium text-amber-800 dark:text-amber-300">{p.held} held - session cancelled</span>}
          {!!p?.failed && !running && <span className="text-red-700 dark:text-red-400">{p.failed} failed - see Suggestions</span>}
          <span className="text-muted-foreground">
            Last sync {last ? `${fmt(last.RanAt || last.Created)}${last.Title === "Manual sync" ? " (manual)" : ""}` : "-"}
            {lastFailed && (
              <span className="text-red-700 dark:text-red-400" title={last?.Summary}>
                {" "}· failed{last?.Summary ? `: ${last.Summary.slice(0, 120)}` : ""}{" "}
                (<Link to="/health" className="underline">App health</Link>)
              </span>
            )}
          </span>
        </div>
        <Button size="sm" variant="outline" onClick={() => void qc.invalidateQueries()} disabled={fetching > 0} aria-label="Refresh the data on screen">
          {fetching > 0 ? <Spinner className="size-4" /> : <RefreshCw aria-hidden="true" />}
          Refresh
        </Button>
        {queued && (
          <Button size="sm" variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            {cancel.isPending ? <Spinner className="size-4" /> : <X aria-hidden="true" />}
            Cancel request
          </Button>
        )}
        <Button size="sm" onClick={() => request.mutate()} disabled={running || queued || request.isPending}>
          {running || request.isPending ? <Spinner className="size-4" /> : queued ? <Clock aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
          {running ? "Syncing…" : queued ? "Queued" : stalled || lastFailed ? "Retry sync" : "Sync now"}
        </Button>
      </div>
    </section>
  );
}
