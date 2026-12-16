import type { ReactNode } from "react";
import { fmtCheck, nextCheck, parseWhen } from "@/data/schedule";
import { TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Pager } from "@/data/live";

export type Tone = "green" | "amber" | "red" | "blue" | "gray";

export const SP = "SharePoint";
export const TONE: Record<Tone, { badge: string; dot: string; mark: string }> = {
  green: { badge: "border-green-200 bg-green-50 text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200", dot: "bg-green-600", mark: "fill-green-600" },
  amber: { badge: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200", dot: "bg-amber-500", mark: "fill-amber-500" },
  red: { badge: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200", dot: "bg-red-600", mark: "fill-red-600" },
  blue: { badge: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200", dot: "bg-blue-600", mark: "fill-blue-600" },
  gray: { badge: "border-border bg-muted text-foreground", dot: "bg-slate-500", mark: "fill-slate-500" },
};
export const toneOf = (map: Record<string, Tone>, v: string): Tone => map[v] ?? "gray";
export const ENGAGEMENT_TONE: Record<string, Tone> = { Strong: "green", Neutral: "gray", "At risk": "red" };
export const SPIKE_TONE: Record<string, Tone> = { New: "blue", "Specialist contacted": "amber", "Customer contacted": "green" };
export const MILESTONE_TONE: Record<string, Tone> = { "On track": "green", "At risk": "amber", Blocked: "red", Completed: "gray", Cancelled: "gray" };
export const ROLE_LAYER: Record<string, number> = { "Economic buyer": 0, Champion: 1, "Key influencer": 1, "Technical evaluator": 2, Detractor: 2 };
export const NEXT_SPIKE: Record<string, string> = { New: "Specialist contacted", "Specialist contacted": "Customer contacted" };

export const money = (v: number | string) => {
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(n)
    : String(v);
};

export function ToneBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <Badge variant="outline" className={cn("h-auto gap-1.5 whitespace-normal", TONE[tone].badge)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", TONE[tone].dot)} aria-hidden="true" />
      {children}
    </Badge>
  );
}

// ── Requests that have waited too long for the button automation ──
export const WAIT_WARN_MIN = 30;
export const WAITING = {
  reply: ["Requested", "Researching"],
  prep: ["Requested", "Researching"],
  sync: ["Requested", "Running"],
  handoff: ["Requested", "Building"],
} as const;

/** Minutes since a request row last changed (Modified, falling back to Created). */
export const minutesSince = (r: { Modified?: string; Created?: string }): number | undefined => {
  const t = parseWhen(r.Modified || r.Created || "");
  return t !== undefined ? Math.max(0, (Date.now() - t) / 60000) : undefined;
};

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
/** "45 minutes", "2 hours 5 minutes", "3 days 4 hours". */
export const formatWait = (minutes: number) => {
  const m = Math.floor(minutes);
  if (m < 60) return plural(m, "minute");
  if (m < 1440) return [plural(Math.floor(m / 60), "hour"), m % 60 ? plural(m % 60, "minute") : ""].filter(Boolean).join(" ");
  const h = Math.floor((m % 1440) / 60);
  return [plural(Math.floor(m / 1440), "day"), h ? plural(h, "hour") : ""].filter(Boolean).join(" ");
};

/** Minutes a request has been waiting, only when it is in a waiting status for longer than WAIT_WARN_MIN. */
export const overdueWait = (status: string | undefined, waiting: readonly string[], r: { Modified?: string; Created?: string }) => {
  if (!status || !waiting.includes(status)) return undefined;
  const m = minutesSince(r);
  return m !== undefined && m > WAIT_WARN_MIN ? m : undefined;
};

export function WaitingWarning({ minutes, className }: { minutes?: number; className?: string }) {
  if (minutes === undefined) return null;
  return (
    <div role="note" className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm", TONE.amber.badge, className)}>
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0">
        Waiting {formatWait(minutes)} – it will be picked up at the next scheduled check, {fmtCheck(nextCheck(Date.now()))}. If it is still waiting after that, check that the scheduled task is switched on in Cowork.
      </p>
    </div>
  );
}

export function PagerControls({ pager, prevLabel = "Previous page", nextLabel = "Next page" }: { pager: Pager; prevLabel?: string; nextLabel?: string }) {
  if (!pager.hasPrevious && !pager.nextToken) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {pager.hasPrevious && <Button size="sm" variant="outline" disabled={pager.query.isFetching} onClick={pager.previous}>{prevLabel}</Button>}
      {pager.nextToken && <Button size="sm" variant="outline" disabled={pager.query.isFetching} onClick={pager.next}>{pager.query.isFetching ? "Loading…" : nextLabel}</Button>}
    </div>
  );
}

