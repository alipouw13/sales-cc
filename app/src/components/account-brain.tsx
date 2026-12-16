import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowLeft, BrainCircuit, ChevronDown, ChevronRight, ExternalLink, Globe, History, MessageSquare, RotateCcw, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, money } from "@/components/common";
import { choice, usePagedList, useSave } from "@/data/live";
import { ACTIVITY_LABEL, CRM_LABEL } from "@/data/owner";
import { fmtCheck, nextCheck } from "@/data/schedule";
import { safeUrl } from "@/lib/safe-url";
import { cn } from "@/lib/utils";
import {
  AccountMemory_6e94e684Service as MemSvc,
  Activities_6e94e684Service as TasksSvc,
  Consumption_6e94e684Service as ConsSvc,
  FollowUps_6e94e684Service as FollowSvc,
  MeetingPrep_6e94e684Service as PrepSvc,
  Milestones_6e94e684Service as MilestonesSvc,
  NewsItems_6e94e684Service as NewsSvc,
  NotebookPages_6e94e684Service as PagesSvc,
  Notes_6e94e684Service as NotesSvc,
  Opportunities_6e94e684Service as OppsSvc,
  People_6e94e684Service as PeopleSvc,
  PrepRequests_6e94e684Service as PrepReqSvc,
  TechStack_6e94e684Service as TechSvc,
  TodoItems_6e94e684Service as TodoSvc,
} from "../../generated";
import type { PrepRequests_6e94e684Read as PrepReq } from "../../generated/models/PrepRequests_6e94e684Model";

export type Freshness = "Current" | "Older" | "Historical" | "Undated";
export type ConfidenceLevel = "High" | "Medium" | "Low";

export interface BrainSource {
  ref: string; // e.g. "S1" or "W1"
  origin: "app" | "workiq";
  kind: string;
  title: string;
  text: string;
  quote?: string;
  date: string;
  freshness: Freshness;
  confidence: ConfidenceLevel;
  cited: boolean;
  url?: string;
  score?: number;
}

interface StoredAnswerPayload {
  mode: "instant" | "cowork";
  confidence: ConfidenceLevel;
  answer: string;
  sources: BrainSource[];
}

interface StoredFocusPayload {
  question: string;
  includeWorkIq: boolean;
  convId: string;
  prior?: { q: string; a: string }[];
}

const STOP = new Set(
  "the a an and or of to for in on at with from by is are was be this that it as we our your you their they i me my can what how who which offer top best review help".split(" "),
);

function words(t: string): Set<string> {
  return new Set((t.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]{1,}/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w)));
}

function parseDate(raw?: string): Date | null {
  if (!raw) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (iso) return new Date(`${iso[1]}T12:00:00`);
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : new Date(t);
}

function freshnessOf(d: Date | null): Freshness {
  if (!d) return "Undated";
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days <= 45) return "Current";
  if (days <= 120) return "Older";
  return "Historical";
}

const nowStamp = () =>
  new Date().toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function parseSummary(raw?: string): StoredAnswerPayload | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<StoredAnswerPayload>;
      if (typeof parsed.answer === "string" && Array.isArray(parsed.sources)) {
        return {
          mode: parsed.mode === "cowork" ? "cowork" : "instant",
          confidence: parsed.confidence ?? "Medium",
          answer: parsed.answer,
          sources: parsed.sources,
        };
      }
    } catch {
      // fall through to plain text fallback
    }
  }
  return { mode: "cowork", confidence: "Medium", answer: trimmed, sources: [] };
}

function parseFocus(raw?: string, fallbackTitle?: string): StoredFocusPayload {
  if (raw && raw.trim().startsWith("{")) {
    try {
      const p = JSON.parse(raw) as Partial<StoredFocusPayload>;
      return {
        question: p.question || fallbackTitle || "",
        includeWorkIq: !!p.includeWorkIq,
        convId: p.convId || "default",
        prior: p.prior,
      };
    } catch {
      // ignore
    }
  }
  return { question: raw || fallbackTitle || "", includeWorkIq: false, convId: "default" };
}

interface RawCandidate {
  kind: string;
  title: string;
  text: string;
  date: string;
  freshness: Freshness;
  confidence: ConfidenceLevel;
  url?: string;
  score: number;
}

/** Deterministic local Account Brain retrieval + cited synthesis so every question has immediate grounded citations and confidence. */
function synthesizeInstantAnswer(question: string, accountName: string, cands: RawCandidate[]): StoredAnswerPayload {
  const qw = words(question);
  const scored = cands
    .map((c) => {
      const tw = words(`${c.title} ${c.text} ${c.kind}`);
      let overlap = 0;
      qw.forEach((w) => {
        if (tw.has(w)) overlap += 1;
      });
      const recBonus = c.freshness === "Current" ? 1.5 : c.freshness === "Older" ? 0.7 : 0.1;
      return { ...c, score: Number((c.score + overlap * 2.4 + recBonus).toFixed(2)), overlap };
    })
    .sort((a, b) => b.score - a.score);

  const top = scored.slice(0, 20);
  const citedCount = Math.min(6, Math.max(2, top.filter((x) => x.overlap > 0 || x.score >= 2.2).length));
  const sources: BrainSource[] = top.map((c, idx) => ({
    ref: `S${idx + 1}`,
    origin: "app",
    kind: c.kind,
    title: c.title,
    text: c.text,
    date: c.date,
    freshness: c.freshness,
    confidence: c.confidence,
    cited: idx < citedCount,
    url: c.url,
    score: c.score,
  }));

  const cited = sources.filter((s) => s.cited);
  if (cited.length === 0) {
    return {
      mode: "instant",
      confidence: "Low",
      answer: `I don't have enough recorded signals for **${accountName}** yet to answer this confidently. Switch on **Include Microsoft 365 (Work IQ)** to also search your recent emails, Teams chats, and SharePoint docs at the next check.`,
      sources,
    };
  }

  const currentCited = cited.filter((s) => s.freshness === "Current").length;
  const overallConfidence: ConfidenceLevel =
    currentCited >= 2 && cited.some((s) => s.confidence === "High")
      ? "High"
      : cited.length >= 2
        ? "Medium"
        : "Low";

  const bullets = cited.map((s, i) => {
    const histNote = s.freshness === "Historical" ? " *(historical context - verify current scope)*" : "";
    const snippet = s.text.replace(/\s+/g, " ").trim();
    return `${i + 1}. **${s.title}** (${s.kind}${s.date ? ` · ${s.date}` : ""}): ${clip(snippet, 260)}${histNote} [${s.ref}]`;
  });

  const leadNames = cited.slice(0, 3).map((s) => `**${clip(s.title, 48)}**`).join(", ");
  const leadRefs = cited.slice(0, 3).map((s) => `[${s.ref}]`).join("");
  const answer = [
    `Based on the latest ${CRM_LABEL} and Command Center signals for **${accountName}**, the strongest evidence points to ${leadNames}.${leadRefs}`,
    "",
    ...bullets,
  ].join("\n");

  return { mode: "instant", confidence: overallConfidence, answer, sources };
}

function FreshPill({ f }: { f: Freshness }) {
  const cls =
    f === "Current"
      ? "border-emerald-700/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
      : f === "Older"
        ? "border-amber-700/40 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        : "border-border bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", cls)}>
      <span className={cn("size-1.5 rounded-full", f === "Current" ? "bg-emerald-500" : f === "Older" ? "bg-amber-500" : "bg-muted-foreground")} aria-hidden="true" />
      {f}
    </span>
  );
}

function ConfidencePill({ level, labelSuffix = "confidence" }: { level: ConfidenceLevel; labelSuffix?: string }) {
  const cls =
    level === "High"
      ? "border-emerald-700/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
      : level === "Medium"
        ? "border-amber-700/40 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        : "border-border bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", cls)}>
      <span className={cn("size-1.5 rounded-full", level === "High" ? "bg-emerald-500" : level === "Medium" ? "bg-amber-500" : "bg-muted-foreground")} aria-hidden="true" />
      {level}{labelSuffix ? ` ${labelSuffix}` : ""}
    </span>
  );
}

/** Render bold spans and clickable [S1]/[W1] citation chips inside an answer paragraph. */
function renderRichLine(line: string, onPickSource: (ref: string) => void): ReactNode[] {
  const tokens = line.split(/(\*\*\*?.+?\*\*\*?|\[(?:S|W)\d+\])/g);
  return tokens.map((tok, idx) => {
    if (/^\[(?:S|W)\d+\]$/.test(tok)) {
      const ref = tok.slice(1, -1);
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onPickSource(ref)}
          className="mx-0.5 inline-flex items-center rounded border border-sky-700/40 bg-sky-50 px-1.5 py-0 text-xs font-semibold text-sky-900 hover:bg-sky-100 dark:bg-sky-950 dark:text-sky-200 dark:hover:bg-sky-900"
          title={`Inspect source ${ref}`}
        >
          {tok}
        </button>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return <strong key={idx} className="font-semibold text-foreground">{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return <em key={idx} className="italic text-muted-foreground">{tok.slice(1, -1)}</em>;
    }
    return <span key={idx}>{tok}</span>;
  });
}

function FormattedAnswer({ text, onPickSource }: { text: string; onPickSource: (ref: string) => void }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-2.5 text-sm leading-relaxed">
      {lines.map((ln, idx) => {
        const trimmed = ln.trim();
        if (!trimmed) return null;
        const numMatch = /^(\d+)\.\s+(.*)$/.exec(trimmed);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="mt-0.5 shrink-0 font-semibold text-muted-foreground tabular-nums">{numMatch[1]}.</span>
              <p className="min-w-0 flex-1">{renderRichLine(numMatch[2], onPickSource)}</p>
            </div>
          );
        }
        const bulMatch = /^[-•]\s+(.*)$/.exec(trimmed);
        if (bulMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
              <p className="min-w-0 flex-1">{renderRichLine(bulMatch[1], onPickSource)}</p>
            </div>
          );
        }
        return <p key={idx}>{renderRichLine(trimmed, onPickSource)}</p>;
      })}
    </div>
  );
}

function SourceCard({ s, highlighted }: { s: BrainSource; highlighted: boolean }) {
  const link = safeUrl(s.url);
  return (
    <li
      id={`brain-src-${s.ref}`}
      className={cn("rounded-lg border bg-card/80 p-3 text-xs transition-colors", highlighted && "ring-2 ring-primary")}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono font-semibold">[{s.ref}]</span>
        <span className="font-medium text-muted-foreground">{s.kind}</span>
        {s.cited && (
          <span className="inline-flex items-center gap-1 rounded-full border border-sky-700/40 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-200">
            <span className="size-1.5 rounded-full bg-sky-500" aria-hidden="true" />Cited
          </span>
        )}
        <FreshPill f={s.freshness} />
        <ConfidencePill level={s.confidence} labelSuffix="" />
      </div>
      {s.date && <p className="mt-1 text-muted-foreground">{s.date}</p>}
      <p className="mt-0.5 font-medium text-foreground">
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 underline-offset-4 hover:underline">
            <span>{s.title}</span>
            <ExternalLink className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          </a>
        ) : (
          s.title
        )}
      </p>
      {s.origin === "workiq" ? (
        <div className="mt-1.5 space-y-1 text-muted-foreground">
          {s.text && <p>{s.text}</p>}
          {s.quote && <blockquote className="border-l-2 border-border pl-2 italic">"{s.quote}"</blockquote>}
        </div>
      ) : (
        s.text && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <button type="button" className="group mt-1.5 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                <span>Show what it says</span>
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1.5 rounded bg-muted/50 p-2 whitespace-pre-wrap text-muted-foreground">
              {s.text}
            </CollapsibleContent>
          </Collapsible>
        )
      )}
    </li>
  );
}

export function AccountBrainPanel({ accountId, accountName }: { accountId: number; accountName: string }) {
  const filter = `AccountRef eq ${accountId}`;
  const mem = usePagedList(["memory", accountId], (o) => MemSvc.getAll(o), { filter, orderBy: ["LastSeenKey desc"], top: 200 });
  const opps = usePagedList(["opportunities", accountId], (o) => OppsSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 100 });
  const follow = usePagedList(["followups", accountId], (o) => FollowSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 200 });
  const notes = usePagedList(["notes", accountId], (o) => NotesSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 100 });
  const people = usePagedList(["people", accountId], (o) => PeopleSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 200 });
  const tech = usePagedList(["techstack", accountId], (o) => TechSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 200 });
  const pages = usePagedList(["notebook-pages", accountId], (o) => PagesSvc.getAll(o), { filter, orderBy: ["PageDateKey desc"], top: 60 });
  const todo = usePagedList(["todo-items", accountId], (o) => TodoSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 60 });
  const tasks = usePagedList(["activities", `acct-${accountId}`], (o) => TasksSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 150 });
  const cons = usePagedList(["consumption", accountId], (o) => ConsSvc.getAll(o), { filter, orderBy: ["WeekOrder desc"], top: 12 });
  const prep = usePagedList(["meetingprep", accountId], (o) => PrepSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 20 });
  const news = useQuery({
    queryKey: ["newsitems", "brain", accountId],
    staleTime: 3 * 60_000,
    queryFn: async () => {
      const r = await NewsSvc.getAll({ orderBy: ["ID desc"], top: 300 });
      return r.success ? (r.data ?? []).filter((n) => n.AccountRef === accountId) : [];
    },
  });
  const msQueries = useQueries({
    queries: opps.rows.filter((o) => o.ID !== undefined).map((o) => ({
      queryKey: ["milestones", o.ID],
      queryFn: async () => {
        const r = await MilestonesSvc.getAll({ filter: `OpportunityRef eq ${o.ID}`, orderBy: ["ID asc"], top: 50 });
        return r.success ? (r.data ?? []) : [];
      },
    })),
  });
  const milestones = useMemo(() => msQueries.flatMap((q) => q.data ?? []), [msQueries]);

  // Persisted Brain Q&A rows stored in PrepRequests (Kind "Brain" | "BrainWorkIQ", MeetingKey "brain|<convId>")
  const brainRows = useQuery({
    queryKey: ["preprequests", "brain", accountId],
    queryFn: async () => {
      const r = await PrepReqSvc.getAll({ orderBy: ["ID asc"], top: 400 });
      if (!r.success) throw r.error;
      return (r.data ?? []).filter(
        (q) => q.AccountRef === accountId && ((q.Kind ?? "").startsWith("Brain") || (q.MeetingKey ?? "").startsWith("brain|")),
      );
    },
  });

  const [mode, setMode] = useState<"chat" | "history">("chat");
  const [includeWorkIq, setIncludeWorkIq] = useState(false);
  const [activeConvId, setActiveConvId] = useState<string>(() => `${Date.now()}`);
  const [input, setInput] = useState("");
  const [selectedTurnId, setSelectedTurnId] = useState<number | undefined>();
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);

  // Group rows into conversations
  const conversations = useMemo(() => {
    const map = new Map<string, PrepReq[]>();
    for (const r of brainRows.data ?? []) {
      const cid = (r.MeetingKey ?? "").startsWith("brain|") ? (r.MeetingKey ?? "").slice(6) : String(r.ID ?? "default");
      map.set(cid, [...(map.get(cid) ?? []), r]);
    }
    return [...map.entries()]
      .map(([convId, turns]) => ({
        convId,
        turns,
        firstQuestion: parseFocus(turns[0]?.Focus, turns[0]?.Title).question || turns[0]?.Title || "Conversation",
        lastAt: turns[turns.length - 1]?.SentOn || turns[turns.length - 1]?.RequestedOn || "",
      }))
      .reverse();
  }, [brainRows.data]);

  const activeTurns = useMemo(
    () => conversations.find((c) => c.convId === activeConvId)?.turns ?? [],
    [conversations, activeConvId],
  );

  // Poll when any turn in this account is still awaiting Cowork / Work IQ enrichment
  const hasPendingCowork = (brainRows.data ?? []).some(
    (r) => (r.Kind === "BrainWorkIQ" || r.RequestStatus === "Researching") && (r.RequestStatus === "Requested" || r.RequestStatus === "Researching"),
  );
  const { refetch: refetchBrain } = brainRows;
  useEffect(() => {
    if (!hasPendingCowork) return;
    const t = window.setInterval(() => {
      if (!document.hidden) void refetchBrain();
    }, 30_000);
    return () => window.clearInterval(t);
  }, [hasPendingCowork, refetchBrain]);

  // Build candidate corpus for instant retrieval
  const corpus = useMemo<RawCandidate[]>(() => {
    const out: RawCandidate[] = [];
    const push = (kind: string, title: string, text: string, dateStr?: string, baseScore = 0, conf: ConfidenceLevel = "High", url?: string) => {
      const d = parseDate(dateStr);
      const freshness = freshnessOf(d);
      const effectiveConf: ConfidenceLevel = freshness === "Historical" && conf === "High" ? "Medium" : conf;
      out.push({ kind, title: title || "(untitled)", text, date: dateStr ?? "", freshness, confidence: effectiveConf, url, score: baseScore });
    };

    for (const m of mem.rows) {
      if ((m.Status || "Active") !== "Active") continue;
      const conf: ConfidenceLevel = m.Confidence === "Low" ? "Low" : m.Confidence === "Medium" ? "Medium" : "High";
      push(`Memory · ${m.Kind || "Context"}`, m.Title || clip(m.Detail ?? "", 80), m.Detail ?? "", m.LastSeen, 1.2 + (m.Pinned ? 1.0 : 0), conf);
    }
    for (const o of opps.rows) {
      const val = o.DealValue !== undefined && String(o.DealValue) !== "" ? ` · Value ${money(o.DealValue)}` : "";
      push("Opportunity", o.Title, `Stage ${o.Stage || "Open"}${val}${o.CloseDate ? ` · Closes ${o.CloseDate}` : ""}`, `Current ${CRM_LABEL}`, 0.9, "High");
    }
    for (const ms of milestones) {
      const st = choice(ms.Status);
      if (st === "Cancelled") continue;
      push("Milestone", ms.Title, `${st || "Open"}${ms.Due ? ` · Due ${ms.Due}` : ""}${ms.Workload ? ` · ${ms.Workload}` : ""}${ms.Owners ? ` · Owners: ${ms.Owners}` : ""}`, ms.Due || `Current ${CRM_LABEL}`, st === "Completed" ? 0.5 : 0.9, "High");
    }
    for (const f of follow.rows) {
      if ((f.ItemKey ?? "").startsWith("group|") || (f.ItemKey ?? "").startsWith("dissolved|")) continue;
      if ((f.Resolution ?? "").includes("Not my responsibility")) continue;
      const st = choice(f.FollowStatus) || "Open";
      push(`Follow-up (${st})`, f.Title, [f.Research, f.StatusEvidence && `Status: ${f.StatusEvidence}`].filter(Boolean).join("\n"), f.ResearchedOn || f.Due, st === "Open" ? 1.0 : 0.4, "High");
    }
    for (const n of notes.rows) {
      push("Call note", n.Title, [n.Body, n.Takeaways].filter(Boolean).join("\n"), n.NoteDate, 0.8, "High");
    }
    for (const t of tech.rows) {
      if (t.Hidden) continue;
      push("Tech stack", `${t.Title} (${t.Status || "In use"})`, `${t.Vendor || t.Kind} · ${t.Layer}${t.MonthlyUsage ? ` · $${t.MonthlyUsage}K/mo` : ""}\n${t.Evidence ?? ""}`, t.LastSeen, 0.7, "High", t.DocsUrl);
    }
    for (const p of people.rows) {
      const role = choice(p.BuyingRole) || "Unknown";
      if (role === "Unknown" && !p.JobTitle) continue;
      push("Stakeholder", p.Title, `${p.JobTitle || "Contact"} · Role: ${role}${p.RoleEvidence ? `\n${p.RoleEvidence}` : ""}`, p.LastInteraction, 0.5, role !== "Unknown" ? "High" : "Medium");
    }
    for (const h of tasks.rows) {
      push(ACTIVITY_LABEL, h.Title, `${choice(h.TaskCategory) || "Task"} · ${choice(h.TaskStatus) || "Open"}${h.Details ? `\n${h.Details}` : ""}`, h.Due, 0.5, "High");
    }
    if (cons.rows.length > 0) {
      const rollup = cons.rows.slice(0, 6).map((c) => `${c.Title}: $${c.UsageK ?? 0}K`).join(" · ");
      push("Rollup", `Monthly usage trend (${cons.rows[0]?.Title ?? "latest"})`, rollup, cons.rows[0]?.Title, 0.8, "High");
    }
    for (const pg of pages.rows) {
      if (pg.UseInPrep === false) continue;
      push("OneNote", pg.Title, pg.Summary || clip(pg.Content ?? "", 500), pg.PageDate, 0.6, "Medium", pg.PageUrl);
    }
    for (const td of todo.rows) {
      if (choice(td.TodoStatus) === "Completed") continue;
      push("To Do", td.Title, td.Body ?? "", td.Due || td.CreatedOn, 0.4, "Medium");
    }
    for (const nw of news.data ?? []) {
      push("News", nw.Title ?? "News", [nw.Summary, nw.WhyItMatters].filter(Boolean).join("\n"), nw.BriefingDate, 0.5, "Medium");
    }
    for (const mp of prep.rows) {
      push("Meeting prep", mp.Title, clip(mp.Brief ?? "", 600), mp.MeetingDate, 0.4, "Medium");
    }
    return out;
  }, [mem.rows, opps.rows, milestones, follow.rows, notes.rows, tech.rows, people.rows, tasks.rows, cons.rows, pages.rows, todo.rows, news.data, prep.rows]);

  const askMutation = useSave(
    async (qText: string) => {
      const instant = synthesizeInstantAnswer(qText, accountName, corpus);
      const prior = activeTurns.slice(-3).map((t) => ({
        q: parseFocus(t.Focus, t.Title).question,
        a: clip(parseSummary(t.Summary)?.answer ?? "", 400),
      }));
      const focusObj: StoredFocusPayload = {
        question: qText,
        includeWorkIq,
        convId: activeConvId,
        prior: prior.length ? prior : undefined,
      };
      // Cap JSON nicely under SharePoint multiline limit
      const compactInstant: StoredAnswerPayload = {
        ...instant,
        sources: instant.sources.slice(0, 16).map((s) => ({ ...s, text: clip(s.text, 280) })),
      };
      return PrepReqSvc.create({
        Title: qText.slice(0, 240),
        AccountRef: accountId,
        MeetingKey: `brain|${activeConvId}`,
        Kind: includeWorkIq ? "BrainWorkIQ" : "Brain",
        RequestStatus: includeWorkIq ? "Requested" : "Answered",
        RequestedOn: nowStamp(),
        Focus: JSON.stringify(focusObj),
        Summary: JSON.stringify(compactInstant),
      });
    },
    ["preprequests"],
  );

  const inspectedTurn = useMemo(() => {
    if (selectedTurnId !== undefined) {
      const hit = activeTurns.find((t) => t.ID === selectedTurnId);
      if (hit) return hit;
    }
    return activeTurns[activeTurns.length - 1];
  }, [activeTurns, selectedTurnId]);

  const inspectedParsed = useMemo(() => parseSummary(inspectedTurn?.Summary), [inspectedTurn?.Summary]);
  const inspectedFocus = useMemo(() => parseFocus(inspectedTurn?.Focus, inspectedTurn?.Title), [inspectedTurn?.Focus, inspectedTurn?.Title]);

  const appCited = (inspectedParsed?.sources ?? []).filter((s) => s.origin !== "workiq" && s.cited);
  const appUncited = (inspectedParsed?.sources ?? []).filter((s) => s.origin !== "workiq" && !s.cited);
  const workIqSources = (inspectedParsed?.sources ?? []).filter((s) => s.origin === "workiq");

  const submitQuestion = (qRaw?: string) => {
    const q = (qRaw ?? input).trim();
    if (!q || askMutation.isPending) return;
    setInput("");
    setMode("chat");
    askMutation.mutate(q, {
      onSuccess: (created) => {
        const row = created as PrepReq | undefined;
        if (row?.ID !== undefined) setSelectedTurnId(row.ID);
      },
    });
  };

  const startNewChat = () => {
    setActiveConvId(`${Date.now()}`);
    setSelectedTurnId(undefined);
    setHighlightedRef(null);
    setMode("chat");
  };

  const pickCitation = (ref: string) => {
    setHighlightedRef(ref);
    const el = document.getElementById(`brain-src-${ref}`);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const starters = [
    `Review ${CRM_LABEL} and account signals and offer the top 3 opportunities to expand usage at ${accountName}`,
    `What open commitments, follow-ups, or risks do I currently owe ${accountName}?`,
    `Summarize ${accountName}'s current tech stack, competitors, and active milestones`,
    `Who are the key stakeholders at ${accountName} and what came up on our recent calls?`,
  ];

  if (brainRows.isPending && opps.query.isPending) return <LoadingState rows={4} />;
  if (brainRows.isError) {
    return <ConnectorErrorState error={brainRows.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void brainRows.refetch()}>Retry</Button>} />;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <section aria-labelledby="brain-heading" className="flex min-h-[34rem] flex-col rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 id="brain-heading" className="flex items-center gap-2 text-sm font-semibold">
              <BrainCircuit className="size-4 text-primary" aria-hidden="true" />
              Ask about {accountName}
            </h3>
            <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as "chat" | "history")} aria-label="Account Brain mode">
              <ToggleGroupItem value="chat" className="gap-1.5 px-2.5 text-xs">
                <MessageSquare className="size-3.5" aria-hidden="true" />Chat
              </ToggleGroupItem>
              <ToggleGroupItem value="history" className="gap-1.5 px-2.5 text-xs">
                <History className="size-3.5" aria-hidden="true" />History ({conversations.length})
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch id="brain-workiq" checked={includeWorkIq} onCheckedChange={setIncludeWorkIq} />
              <Label htmlFor="brain-workiq" className="text-xs font-normal text-muted-foreground">Include Microsoft 365 (Work IQ)</Label>
            </div>
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={startNewChat}>
              <RotateCcw className="size-3.5" aria-hidden="true" />New
            </Button>
          </div>
        </div>

        {mode === "history" ? (
          <div className="flex-1 space-y-2 overflow-y-auto p-4">
            {conversations.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">No saved conversations for {accountName} yet.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {conversations.map((c) => (
                  <li key={c.convId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{c.firstQuestion}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.turns.length} {c.turns.length === 1 ? "question" : "questions"}{c.lastAt ? ` · last ${c.lastAt}` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setActiveConvId(c.convId);
                        setSelectedTurnId(c.turns[c.turns.length - 1]?.ID);
                        setMode("chat");
                      }}
                    >
                      Continue this conversation
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            {conversations.some((c) => c.convId === activeConvId) && conversations.length > 1 && (
              <div className="flex items-center justify-between border-b bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
                <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setMode("history")}>
                  <ArrowLeft className="size-3.5" aria-hidden="true" />All conversations
                </button>
                <span>{activeTurns.length} {activeTurns.length === 1 ? "question" : "questions"} · {activeTurns[activeTurns.length - 1]?.RequestedOn}</span>
              </div>
            )}

            <div className="flex-1 space-y-5 overflow-y-auto p-4">
              {activeTurns.length === 0 ? (
                <div className="space-y-4 py-6">
                  <div className="space-y-1">
                    <p className="text-sm font-medium">Grounded Q&amp;A across {accountName}'s memory, {CRM_LABEL} deals, calls, follow-ups, and tech stack</p>
                    <p className="text-xs text-muted-foreground">
                      Every claim cites its source (`[S1]`, `[S2]`) with freshness and confidence. Turn on <strong>Include Microsoft 365 (Work IQ)</strong> to also search recent emails, Teams chats, and SharePoint docs (`[W1]`, `[W2]`).
                    </p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {starters.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => submitQuestion(prompt)}
                        className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-left text-xs hover:bg-muted"
                      >
                        <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span>{prompt}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                activeTurns.map((turn) => {
                  const f = parseFocus(turn.Focus, turn.Title);
                  const ans = parseSummary(turn.Summary);
                  const waitingWorkIq = turn.Kind === "BrainWorkIQ" && (turn.RequestStatus === "Requested" || turn.RequestStatus === "Researching");
                  const selected = inspectedTurn?.ID === turn.ID;
                  return (
                    <div key={turn.ID} className="space-y-3" onClick={() => setSelectedTurnId(turn.ID)}>
                      <div className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl bg-sky-600/15 px-4 py-2.5 text-sm font-medium text-foreground dark:bg-sky-400/20">
                          {f.question}
                        </div>
                      </div>
                      <div className={cn("rounded-xl border bg-background/80 p-4", selected && activeTurns.length > 1 && "border-primary/40")}>
                        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {ans && <ConfidencePill level={ans.confidence} />}
                            <span className="text-xs text-muted-foreground">
                              {ans?.mode === "cowork" ? "Account Brain + Work IQ" : "Account Brain"}
                            </span>
                          </div>
                          {waitingWorkIq && (
                            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                              <Spinner className="size-3" />Enriching with Microsoft 365 (Work IQ) at {fmtCheck(nextCheck(Date.now()))}…
                            </span>
                          )}
                        </div>
                        {ans ? (
                          <FormattedAnswer text={ans.answer} onPickSource={(ref) => { setSelectedTurnId(turn.ID); pickCitation(ref); }} />
                        ) : (
                          <p className="text-sm text-muted-foreground">Gathering sources…</p>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form
              className="flex items-end gap-2 border-t p-3"
              onSubmit={(e) => {
                e.preventDefault();
                submitQuestion();
              }}
            >
              <Textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitQuestion();
                  }
                }}
                placeholder={`Ask about ${accountName}…`}
                aria-label={`Ask Account Brain about ${accountName}`}
                className="min-h-10 resize-none text-sm"
              />
              <Button type="submit" disabled={!input.trim() || askMutation.isPending}>
                <Send className="size-4" aria-hidden="true" />{askMutation.isPending ? "Asking…" : "Ask"}
              </Button>
            </form>
          </>
        )}
      </section>

      <aside aria-label="Answer sources" className="rounded-xl border bg-card p-4">
        {!inspectedTurn || !inspectedParsed ? (
          <div className="space-y-1.5 py-8 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Sources &amp; citations</p>
            <p>Ask a question to inspect cited {CRM_LABEL} records, call notes, account memories, and Microsoft 365 Work IQ items here.</p>
          </div>
        ) : (
          <div className="max-h-[38rem] space-y-4 overflow-y-auto pr-1">
            <div>
              <h4 className="text-sm font-semibold leading-snug">Sources for "{clip(inspectedFocus.question, 46)}"</h4>
              {inspectedTurn.RequestedOn && <p className="mt-0.5 text-xs text-muted-foreground">Asked {inspectedTurn.RequestedOn}</p>}
            </div>

            <div className="space-y-2">
              <h5 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                Cited in the answer ({appCited.length})
              </h5>
              {appCited.length === 0 ? (
                <p className="text-xs text-muted-foreground">No local items cited.</p>
              ) : (
                <ul className="space-y-2">
                  {appCited.map((s) => <SourceCard key={s.ref} s={s} highlighted={highlightedRef === s.ref} />)}
                </ul>
              )}
            </div>

            {appUncited.length > 0 && (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <button type="button" className="group flex w-full items-center gap-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase hover:text-foreground">
                    <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden="true" />
                    Also retrieved, not cited ({appUncited.length})
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-2">
                  <ul className="space-y-2">
                    {appUncited.map((s) => <SourceCard key={s.ref} s={s} highlighted={highlightedRef === s.ref} />)}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            )}

            {(workIqSources.length > 0 || inspectedTurn.Kind === "BrainWorkIQ") && (
              <div className="space-y-2 border-t pt-3">
                <h5 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  <Globe className="size-3.5" aria-hidden="true" />Microsoft 365 (Work IQ) ({workIqSources.length})
                </h5>
                {workIqSources.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Queued for Work IQ search across recent Outlook emails, Teams chats, and SharePoint files (answers at {fmtCheck(nextCheck(Date.now()))}).
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {workIqSources.map((s) => <SourceCard key={s.ref} s={s} highlighted={highlightedRef === s.ref} />)}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
