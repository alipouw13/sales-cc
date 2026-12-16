import { useEffect, useMemo, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, AlertTriangle, CheckCircle2, Clock, Database, Gauge, RefreshCw, ServerCrash, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, ToneBadge, type Tone } from "@/components/common";
import { choice, usePagedList } from "@/data/live";
import { CHECK_HOURS, CRM_LABEL, TIMEZONE } from "@/data/owner";
import { fmtCheck, fmtLocal, nextCheck, parseWhen } from "@/data/schedule";
import { clearConnectorEvents, getConnectorEvents, subscribeConnectorEvents, type ConnectorEvent } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import {
  AccountMemory_6e94e684Service as MemorySvc,
  Activities_6e94e684Service as TasksSvc,
  Calendar_6e94e684Service as CalSvc,
  FollowUps_6e94e684Service as FollowSvc,
  HandoffRequests_6e94e684Service as HandoffSvc,
  Milestones_6e94e684Service as MsSvc,
  NewsItems_6e94e684Service as NewsSvc,
  People_6e94e684Service as PeopleSvc,
  PrepRequests_6e94e684Service as PrepReqSvc,
  ReplyRequests_6e94e684Service as ReplySvc,
  ServiceUsage_6e94e684Service as SvcUsageSvc,
  SyncRuns_6e94e684Service as RunsSvc,
  TechStack_6e94e684Service as TechSvc,
  type SyncRuns_6e94e684Model,
} from "../../generated";

type SyncRun = SyncRuns_6e94e684Model.SyncRuns_6e94e684Read;

const EVENT_LABEL: Record<ConnectorEvent["kind"], { label: string; tone: Tone }> = {
  throttled_429: { label: "429 Throttled", tone: "amber" },
  gateway_timeout: { label: "Gateway slow / timeout", tone: "amber" },
  threshold_5000: { label: "5,000-row threshold", tone: "red" },
  error: { label: "Connector error", tone: "red" },
};

function useConnectorTelemetry() {
  const [events, setEvents] = useState<ConnectorEvent[]>(getConnectorEvents);
  useEffect(() => subscribeConnectorEvents(() => setEvents([...getConnectorEvents()])), []);
  return events;
}

interface ParsedRunSignals {
  throttled: boolean;
  waits: number;
  waitedSec: number;
  toolFallback: boolean;
  crmError: boolean;
  crmCapped: boolean;
  pbiIssue: boolean;
  onenoteIssue: boolean;
  newsWarning: boolean;
}

function inspectRunSummary(r: SyncRun): ParsedRunSignals {
  const s = `${r.Title ?? ""} ${r.Summary ?? ""}`;
  const low = s.toLowerCase();
  const waitMatch = /(\d+)\s*waits?\s*\((\d+(?:\.\d+)?)s/i.exec(s) ?? /waited\s*(\d+(?:\.\d+)?)s/i.exec(s);
  const waits = waitMatch && waitMatch[2] !== undefined ? Number(waitMatch[1]) : /\b429\b|throttl|sharepoint busy/i.test(s) ? 1 : 0;
  const waitedSec = waitMatch ? Number(waitMatch[2] ?? waitMatch[1] ?? 0) : 0;
  return {
    throttled: waits > 0 || /\b429\b|throttl|sharepoint busy|rate limit|activitylimitreached/i.test(s),
    waits,
    waitedSec,
    toolFallback: /tool_reads\s*:\s*[1-9]/i.test(s),
    crmError: /crm unavailable|crm could not be read|crm reads? failed|crm check failed|refus/i.test(low),
    crmCapped: /capped|crm_reads_capped/i.test(low),
    pbiIssue: /power ?bi.*(unavailable|failed|error|budget|timeout)|could not read.*model/i.test(low),
    onenoteIssue: /notebook.*(throttl|failed|error|budget)/i.test(low),
    newsWarning: /no morning briefing|no '.*' email found|layout not recognised|warnings?:/i.test(low),
  };
}

interface ListVolumeRow {
  name: string;
  count: number;
  cappedAt: number;
  status: "ok" | "warn" | "critical" | "error";
  note: string;
}

const HIGH_VOLUME_LISTS: { name: string; fetch: () => Promise<{ success: boolean; data?: unknown[]; skipToken?: string; error?: unknown }> }[] = [
  { name: "ServiceUsage (monthly service usage)", fetch: () => SvcUsageSvc.getAll({ top: 5000 }) },
  { name: "NewsItems (briefing & product stories)", fetch: () => NewsSvc.getAll({ top: 5000 }) },
  { name: "Milestones", fetch: () => MsSvc.getAll({ top: 5000 }) },
  { name: "People (stakeholders)", fetch: () => PeopleSvc.getAll({ top: 5000 }) },
  { name: "FollowUps", fetch: () => FollowSvc.getAll({ top: 5000 }) },
  { name: "Calendar", fetch: () => CalSvc.getAll({ top: 5000 }) },
  { name: "Activities", fetch: () => TasksSvc.getAll({ top: 5000 }) },
  { name: "TechStack", fetch: () => TechSvc.getAll({ top: 5000 }) },
  { name: "AccountMemory", fetch: () => MemorySvc.getAll({ top: 5000 }) },
];

export function HealthPage() {
  const qc = useQueryClient();
  const isFetching = useIsFetching();
  const events = useConnectorTelemetry();

  const runs = usePagedList(["syncruns", "health"], (o) => RunsSvc.getAll(o), { orderBy: ["ID desc"], top: 30 });
  const replies = usePagedList(["replyrequests", "health"], (o) => ReplySvc.getAll(o), { orderBy: ["ID desc"], top: 60 });
  const preps = usePagedList(["preprequests", "health"], (o) => PrepReqSvc.getAll(o), { orderBy: ["ID desc"], top: 60 });
  const handoffs = usePagedList(["handoffrequests", "health"], (o) => HandoffSvc.getAll(o), { orderBy: ["ID desc"], top: 30 });

  const [volumes, setVolumes] = useState<ListVolumeRow[] | null>(null);
  const [checkingVolumes, setCheckingVolumes] = useState(false);

  const checkListVolumes = async () => {
    setCheckingVolumes(true);
    try {
      const out: ListVolumeRow[] = [];
      for (const item of HIGH_VOLUME_LISTS) {
        try {
          const r = await item.fetch();
          if (!r.success) {
            out.push({ name: item.name, count: 0, cappedAt: 5000, status: "error", note: String((r.error as { message?: string })?.message ?? "Read failed").slice(0, 140) });
            continue;
          }
          const n = (r.data ?? []).length;
          const more = !!r.skipToken?.trim();
          const effective = more && n < 5000 ? 5000 : n;
          const status: ListVolumeRow["status"] = effective >= 4800 || more ? "critical" : effective >= 3500 ? "warn" : "ok";
          const note =
            status === "critical"
              ? "At or over SharePoint's 5,000-row view threshold - ensure indexed filter columns via provision_lists.py"
              : status === "warn"
                ? "Approaching 5,000 rows - indexed filters keep queries working"
                : "Well below the 5,000-row threshold";
          out.push({ name: item.name, count: n, cappedAt: more ? n : 0, status, note });
        } catch (e) {
          out.push({ name: item.name, count: 0, cappedAt: 5000, status: "error", note: e instanceof Error ? e.message.slice(0, 140) : "Read failed" });
        }
      }
      setVolumes(out);
    } finally {
      setCheckingVolumes(false);
    }
  };

  // Browser session telemetry counts
  const count429 = events.filter((e) => e.kind === "throttled_429").length;
  const countTimeout = events.filter((e) => e.kind === "gateway_timeout").length;
  const count5000 = events.filter((e) => e.kind === "threshold_5000").length;
  const countHardErr = events.filter((e) => e.kind === "error").length;

  // Query cache snapshot
  const cacheStats = useMemo(() => {
    const all = qc.getQueryCache().getAll();
    return {
      total: all.length,
      errored: all.filter((q) => q.state.status === "error").length,
      stale: all.filter((q) => q.isStale()).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, events.length, runs.rows.length, isFetching]);

  // Backend SyncRuns analysis
  const runSignals = useMemo(() => runs.rows.map((r) => ({ run: r, sig: inspectRunSummary(r) })), [runs.rows]);
  const recent10 = runSignals.slice(0, 10);
  const backendThrottleRuns = recent10.filter((x) => x.sig.throttled);
  const totalBackendWaits = recent10.reduce((n, x) => n + x.sig.waits, 0);
  const totalBackendWaitSec = Math.round(recent10.reduce((n, x) => n + x.sig.waitedSec, 0));
  const crmErrorRuns = recent10.filter((x) => x.sig.crmError);
  const crmCappedRuns = recent10.filter((x) => x.sig.crmCapped);
  const pbiIssues = recent10.filter((x) => x.sig.pbiIssue);
  const onenoteIssues = recent10.filter((x) => x.sig.onenoteIssue || x.sig.newsWarning);

  // Schedule cadence check
  const now = Date.now();
  const completedRuns = runs.rows.filter((r) => !["Requested", "Running"].includes(r.RequestStatus ?? ""));
  const lastCompleted = completedRuns[0];
  const lastCompletedMs = lastCompleted ? parseWhen(lastCompleted.RanAt || lastCompleted.Created) : undefined;
  const activeSync = runs.rows.find((r) => ["Requested", "Running"].includes(r.RequestStatus ?? ""));
  const activeAgeMin = activeSync ? Math.round((now - (parseWhen(activeSync.Modified || activeSync.Created || activeSync.RanAt) ?? now)) / 60_000) : 0;
  const syncStalled = activeSync?.RequestStatus === "Running" && activeAgeMin > 30;

  // Request queue health
  const queues = useMemo(() => {
    const ageMin = (iso?: string) => {
      const t = parseWhen(iso);
      return t ? Math.max(0, Math.round((Date.now() - t) / 60_000)) : undefined;
    };
    const waitingSync = runs.rows.filter((r) => ["Requested", "Running"].includes(r.RequestStatus ?? ""));
    const failedSync = runs.rows.filter((r) => r.RequestStatus === "Failed");
    const waitingReplies = replies.rows.filter((r) => ["Requested", "Researching"].includes(r.ReplyStatus ?? ""));
    const failedReplies = replies.rows.filter((r) => r.ReplyStatus === "Failed");
    const waitingPrep = preps.rows.filter((r) => !((r.Kind ?? "").startsWith("Brain")) && ["Requested", "Researching"].includes(r.RequestStatus ?? ""));
    const failedPrep = preps.rows.filter((r) => !((r.Kind ?? "").startsWith("Brain")) && r.RequestStatus === "Failed");
    const waitingBrain = preps.rows.filter((r) => (r.Kind ?? "").startsWith("Brain") && ["Requested", "Researching"].includes(r.RequestStatus ?? ""));
    const failedBrain = preps.rows.filter((r) => (r.Kind ?? "").startsWith("Brain") && r.RequestStatus === "Failed");
    const waitingHandoff = handoffs.rows.filter((r) => ["Requested", "Building"].includes(r.RequestStatus ?? ""));
    const failedHandoff = handoffs.rows.filter((r) => r.RequestStatus === "Failed");

    const oldest = (arr: { Created?: string; Modified?: string }[]) =>
      arr.reduce<number | undefined>((max, x) => {
        const a = ageMin(x.Created || x.Modified);
        return a === undefined ? max : max === undefined ? a : Math.max(max, a);
      }, undefined);

    return [
      { name: `${CRM_LABEL} Sync (SyncRuns)`, waiting: waitingSync.length, oldestMin: oldest(waitingSync), failed: failedSync.length, lastFailure: failedSync[0]?.Summary },
      { name: "Email reply drafts (ReplyRequests)", waiting: waitingReplies.length, oldestMin: oldest(waitingReplies), failed: failedReplies.length, lastFailure: failedReplies[0]?.FailReason || failedReplies[0]?.DraftSummary },
      { name: "Meeting prep briefs (PrepRequests)", waiting: waitingPrep.length, oldestMin: oldest(waitingPrep), failed: failedPrep.length, lastFailure: failedPrep[0]?.Summary },
      { name: "Ask Account Brain + Work IQ", waiting: waitingBrain.length, oldestMin: oldest(waitingBrain), failed: failedBrain.length, lastFailure: failedBrain[0]?.Summary },
      { name: "Account handoffs (HandoffRequests)", waiting: waitingHandoff.length, oldestMin: oldest(waitingHandoff), failed: failedHandoff.length, lastFailure: failedHandoff[0]?.Summary },
    ];
  }, [runs.rows, replies.rows, preps.rows, handoffs.rows]);

  const subsystems: { title: string; status: "Healthy" | "Throttled" | "Attention"; tone: Tone; detail: string; hint: string }[] = [
    {
      title: "SharePoint Connector (Browser)",
      status: count5000 > 0 || countHardErr > 0 ? "Attention" : count429 > 0 || countTimeout > 0 ? "Throttled" : "Healthy",
      tone: count5000 > 0 || countHardErr > 0 ? "red" : count429 > 0 || countTimeout > 0 ? "amber" : "green",
      detail: `${count429} throttled (429) · ${countTimeout} gateway timeouts · ${count5000} threshold hits · ${cacheStats.total} cached queries`,
      hint: count429 > 0 ? "Auto-backing off 20–90s with jitter so your per-user allowance recovers." : "10-minute browser cache active; window-focus refetch off.",
    },
    {
      title: "SharePoint Graph (Backend Sync)",
      status: backendThrottleRuns.length > 0 ? "Throttled" : "Healthy",
      tone: backendThrottleRuns.length > 0 ? "amber" : "green",
      detail:
        backendThrottleRuns.length > 0
          ? `${backendThrottleRuns.length}/10 recent runs throttled (${totalBackendWaits} waits, ~${totalBackendWaitSec}s paused)`
          : "0 throttle waits across last 10 sync runs",
      hint: "sp_shim caches each list per run, paces writes (0.4s), and falls back to ListListItems if Graph throttles.",
    },
    {
      title: `${CRM_LABEL} Business-Data SQL`,
      status: crmErrorRuns.length > 0 ? "Attention" : crmCappedRuns.length > 0 ? "Throttled" : "Healthy",
      tone: crmErrorRuns.length > 0 ? "red" : crmCappedRuns.length > 0 ? "amber" : "green",
      detail:
        crmErrorRuns.length > 0
          ? `${crmErrorRuns.length}/10 recent runs could not read ${CRM_LABEL}`
          : crmCappedRuns.length > 0
            ? `Reads capped on ${crmCappedRuns.length}/10 runs`
            : "Connected & reading cleanly",
      hint: "dv_shim batches queries via prefetch and halts SQL after 1 refusal so the session SQL tool is never locked out.",
    },
    {
      title: "Power BI Usage Telemetry",
      status: pbiIssues.length > 0 ? "Attention" : "Healthy",
      tone: pbiIssues.length > 0 ? "amber" : "green",
      detail: pbiIssues.length > 0 ? `${pbiIssues.length} recent run(s) hit a model error or time-budget pause` : "No Power BI errors in recent runs (optional)",
      hint: "Supports resume_run_id continuation when DAX queries approach the 600s script budget.",
    },
    {
      title: "OneNote & News Ingestion",
      status: onenoteIssues.length > 0 ? "Attention" : "Healthy",
      tone: onenoteIssues.length > 0 ? "amber" : "green",
      detail: onenoteIssues.length > 0 ? `${onenoteIssues.length} recent run(s) logged OneNote throttling or missing newsletter warnings` : "Paced at 1.5s/page · briefings healthy",
      hint: "notebook_sync pauses 1.5s between Graph calls and retries 429s up to 3 times.",
    },
    {
      title: "Scheduled Task Cadence",
      status: syncStalled || lastCompleted?.RequestStatus === "Failed" ? "Attention" : "Healthy",
      tone: syncStalled || lastCompleted?.RequestStatus === "Failed" ? "amber" : "green",
      detail: syncStalled
        ? `Run "${activeSync?.Title}" has been Running for ${activeAgeMin}m (stalled)`
        : `Last finished: ${lastCompletedMs ? fmtLocal(lastCompletedMs) : "-"} · Next check: ${fmtCheck(nextCheck(now))}`,
      hint: `Configured hours (${TIMEZONE}): ${CHECK_HOURS.map((h) => `${h}:00`).join(", ")} Sun–Fri.`,
    },
  ];

  const anyIssue = subsystems.some((s) => s.status !== "Healthy");

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Activity className="size-6 text-primary" aria-hidden="true" />App health &amp; throttling
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Where SharePoint, Graph, {CRM_LABEL} SQL, Power BI, or OneNote are throttling or stalling - across both this browser session and your background Cowork runs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={isFetching > 0} onClick={() => void runs.query.refetch()}>
            {isFetching > 0 ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
            Refresh diagnostics
          </Button>
        </div>
      </div>

      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
          anyIssue ? "border-amber-600/40 bg-amber-50/70 dark:bg-amber-950/30" : "border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30",
        )}
      >
        <div className="flex items-center gap-2.5 font-medium">
          {anyIssue ? (
            <AlertTriangle className="size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>
            {anyIssue
              ? "Throttling or sync warnings detected - review the highlighted subsystems below."
              : "All subsystems healthy - zero active SharePoint 429 throttles or stalled syncs."}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          Browser cache: {cacheStats.total} queries ({cacheStats.total - cacheStats.stale} fresh, {cacheStats.errored} errored)
        </span>
      </div>

      {/* 1. Subsystem health cards */}
      <section aria-labelledby="subsystems-h" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <h2 id="subsystems-h" className="sr-only">Subsystem health</h2>
        {subsystems.map((s) => (
          <article key={s.title} className="flex flex-col justify-between rounded-xl border bg-card p-4">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold">{s.title}</h3>
                <ToneBadge tone={s.tone}>{s.status}</ToneBadge>
              </div>
              <p className="text-xs font-medium text-foreground">{s.detail}</p>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{s.hint}</p>
          </article>
        ))}
      </section>

      {/* 2. Live Browser Session Throttling & Error Log */}
      <section aria-labelledby="browser-log-h" className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="browser-log-h" className="flex items-center gap-2 text-base font-semibold">
              <Gauge className="size-4 text-primary" aria-hidden="true" />Browser session throttling &amp; connector events ({events.length})
            </h2>
            <p className="text-xs text-muted-foreground">
              Captured live by TanStack Query whenever SharePoint returns HTTP 429 (Too Many Requests), 202/503 gateway timeouts, or 5,000-row threshold errors.
            </p>
          </div>
          {events.length > 0 && (
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={clearConnectorEvents}>
              <Trash2 className="size-3.5" aria-hidden="true" />Clear log
            </Button>
          )}
        </div>

        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
            No HTTP 429 throttles, gateway timeouts, or connector errors recorded in this browser session.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>List / Query</TableHead>
                <TableHead>Backoff</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.slice(0, 25).map((ev) => {
                const meta = EVENT_LABEL[ev.kind];
                return (
                  <TableRow key={ev.id}>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums">{fmtLocal(ev.at)}</TableCell>
                    <TableCell><ToneBadge tone={meta.tone}>{ev.status ? `${ev.status} · ` : ""}{meta.label}</ToneBadge></TableCell>
                    <TableCell className="font-mono text-xs">{ev.source}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums">
                      {ev.retryDelayMs ? `${Math.round(ev.retryDelayMs / 1000)}s` : "-"}
                    </TableCell>
                    <TableCell className="max-w-md truncate text-xs text-muted-foreground" title={ev.message}>{ev.message}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      {/* 3. Request Queues & Stuck/Failed Jobs */}
      <section aria-labelledby="queues-h" className="space-y-3 rounded-xl border bg-card p-4">
        <div>
          <h2 id="queues-h" className="flex items-center gap-2 text-base font-semibold">
            <Clock className="size-4 text-primary" aria-hidden="true" />Automation request queues
          </h2>
          <p className="text-xs text-muted-foreground">
            Waiting button requests and recent failures across the four SharePoint request lists.
          </p>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Queue</TableHead>
              <TableHead className="text-right">Waiting</TableHead>
              <TableHead className="text-right">Oldest waiting</TableHead>
              <TableHead className="text-right">Failed (recent)</TableHead>
              <TableHead>Latest failure reason</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {queues.map((q) => (
              <TableRow key={q.name}>
                <TableCell className="font-medium text-sm">{q.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {q.waiting > 0 ? <Badge variant="secondary">{q.waiting}</Badge> : <span className="text-xs text-muted-foreground">0</span>}
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">
                  {q.oldestMin !== undefined ? (
                    <span className={cn(q.oldestMin > 65 && "font-semibold text-amber-700 dark:text-amber-400")}>{q.oldestMin} min</span>
                  ) : (
                    "-"
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {q.failed > 0 ? <ToneBadge tone="red">{q.failed}</ToneBadge> : <span className="text-xs text-muted-foreground">0</span>}
                </TableCell>
                <TableCell className="max-w-sm truncate text-xs text-muted-foreground" title={q.lastFailure}>
                  {q.lastFailure || "-"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {/* 4. On-Demand 5,000-Row SharePoint View Threshold Check */}
      <section aria-labelledby="volumes-h" className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="volumes-h" className="flex items-center gap-2 text-base font-semibold">
              <Database className="size-4 text-primary" aria-hidden="true" />SharePoint 5,000-row threshold &amp; index check
            </h2>
            <p className="text-xs text-muted-foreground">
              SharePoint refuses unindexed filters once a list passes 5,000 items. Run on demand so routine browsing doesn't spend your read allowance.
            </p>
          </div>
          <Button size="sm" variant="outline" disabled={checkingVolumes} onClick={() => void checkListVolumes()}>
            {checkingVolumes ? <Spinner className="size-3.5" /> : <Database className="size-3.5" aria-hidden="true" />}
            {checkingVolumes ? "Checking lists…" : volumes ? "Re-check list sizes" : "Inspect list sizes"}
          </Button>
        </div>
        {volumes && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>List</TableHead>
                <TableHead className="text-right">Rows sampled</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Guidance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {volumes.map((v) => (
                <TableRow key={v.name}>
                  <TableCell className="text-sm font-medium">{v.name}</TableCell>
                  <TableCell className="text-right text-xs tabular-nums">
                    {v.status === "error" ? "-" : `${v.count.toLocaleString()}${v.cappedAt ? "+" : ""}`}
                  </TableCell>
                  <TableCell>
                    <ToneBadge tone={v.status === "ok" ? "green" : v.status === "warn" ? "amber" : "red"}>
                      {v.status === "ok" ? "OK" : v.status === "warn" ? "3,500+" : v.status === "critical" ? "Near/over 5,000" : "Error"}
                    </ToneBadge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{v.note}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {/* 5. Recent Backend SyncRuns History */}
      <section aria-labelledby="syncruns-h" className="space-y-3 rounded-xl border bg-card p-4">
        <h2 id="syncruns-h" className="flex items-center gap-2 text-base font-semibold">
          <ServerCrash className="size-4 text-primary" aria-hidden="true" />Recent backend sync runs ({runs.rows.length})
        </h2>
        {runs.query.isPending ? (
          <LoadingState rows={4} />
        ) : runs.query.isError ? (
          <ConnectorErrorState error={runs.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void runs.query.refetch()}>Retry</Button>} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Run</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Signals</TableHead>
                <TableHead>Summary</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runSignals.slice(0, 20).map(({ run, sig }) => {
                const st = run.RequestStatus || choice(run.RunType) || "Done";
                const failed = st === "Failed";
                return (
                  <TableRow key={run.ID}>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums">{fmtLocal(parseWhen(run.RanAt || run.Created))}</TableCell>
                    <TableCell className="text-sm font-medium">{run.Title || choice(run.RunType) || "Sync"}</TableCell>
                    <TableCell>
                      <ToneBadge tone={failed ? "red" : st === "Running" || st === "Requested" ? "amber" : "green"}>{st}</ToneBadge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {sig.throttled && <ToneBadge tone="amber">429 Throttled{sig.waitedSec ? ` (${sig.waitedSec}s)` : ""}</ToneBadge>}
                        {sig.toolFallback && <ToneBadge tone="blue">List-tool fallback</ToneBadge>}
                        {sig.crmError && <ToneBadge tone="red">{CRM_LABEL} read error</ToneBadge>}
                        {sig.crmCapped && <ToneBadge tone="amber">{CRM_LABEL} capped</ToneBadge>}
                        {sig.pbiIssue && <ToneBadge tone="amber">Power BI</ToneBadge>}
                        {sig.onenoteIssue && <ToneBadge tone="amber">OneNote</ToneBadge>}
                        {sig.newsWarning && <ToneBadge tone="amber">Mail warning</ToneBadge>}
                        {!sig.throttled && !sig.crmError && !sig.crmCapped && !sig.pbiIssue && !sig.onenoteIssue && !sig.newsWarning && !failed && (
                          <span className="text-xs text-muted-foreground">Clean</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-md text-xs text-muted-foreground">
                      <span className="line-clamp-2" title={run.Summary}>{run.Summary || "-"}</span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      {/* 6. Built-in Anti-Throttle Protections */}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-4" aria-hidden="true" />How throttling is mitigated across the app and Cowork scripts
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 rounded-xl border bg-muted/30 p-4 text-xs text-muted-foreground">
          <ul className="list-disc space-y-1.5 pl-5">
            <li><strong>Browser SharePoint allowance:</strong> Queries stay fresh for 10 minutes (`refetchOnWindowFocus: false`), SyncBar polls slowly (3–5 min when idle), Global Search loads lazily on first `Ctrl+K`, and any HTTP 429 backs off 20–90s with random jitter.</li>
            <li><strong>Backend SharePoint reads (`sp_shim.py`):</strong> Each list is cached in memory per script run, writes pause `0.4s` between calls, `Retry-After` headers are honored up to 360s/run, and throttled Graph reads fall back to the separate `ListListItems` allowance for non-trust lists.</li>
            <li><strong>{CRM_LABEL} SQL (`dv_shim.py`):</strong> Queries are batched via `prefetch()` and stop immediately after one SQL refusal so two refusals in a row never lock out the session's SQL tool.</li>
            <li><strong>OneNote (`notebook_sync.py`):</strong> Paces Graph page reads at `1.5s` intervals with up to 3 retries on `429` / `502–504`.</li>
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
