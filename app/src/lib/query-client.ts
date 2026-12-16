import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

// Throttling (429) and a slow query the connector gateway gave up waiting on
// (202 Accepted with no result, 502/503/504). The query usually finishes and is
// cached server-side, so a retry often returns it.
const TRANSIENT_STATUS = new Set([202, 429, 502, 503, 504]);
// For errors with no numeric status: the same codes, or a throttling, bad-gateway
// or timeout message.
const TRANSIENT_TEXT =
  /\b(202|429|502|503|504)\b|throttl|too many requests|bad gateway|gateway time-?out|timed? ?out/i;

export interface ConnectorEvent {
  id: string;
  at: number;
  kind: "throttled_429" | "gateway_timeout" | "threshold_5000" | "error";
  status?: number;
  source: string;
  message: string;
  retryDelayMs?: number;
}

const MAX_EVENTS = 100;
let telemetryEvents: ConnectorEvent[] = [];
const listeners = new Set<() => void>();

export function getConnectorEvents(): ConnectorEvent[] {
  return telemetryEvents;
}

export function clearConnectorEvents(): void {
  telemetryEvents = [];
  listeners.forEach((fn) => fn());
}

export function subscribeConnectorEvents(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function extractErrorInfo(error: unknown, depth = 0): { status?: number; message: string } {
  if (typeof error === "string") return { message: error };
  if (!error || typeof error !== "object" || depth > 3) return { message: String(error ?? "Unknown error") };
  const { status, statusCode, message, errorMessage, cause } = error as Record<string, unknown>;
  const code = typeof status === "number" ? status : typeof statusCode === "number" ? statusCode : undefined;
  const msg = typeof message === "string" ? message : typeof errorMessage === "string" ? errorMessage : "";
  if (code !== undefined || msg) {
    const inner = cause !== undefined ? extractErrorInfo(cause, depth + 1) : undefined;
    return { status: code ?? inner?.status, message: msg || inner?.message || `HTTP ${code ?? "error"}` };
  }
  if (cause !== undefined) return extractErrorInfo(cause, depth + 1);
  try {
    return { message: JSON.stringify(error).slice(0, 240) };
  } catch {
    return { message: "Connector error" };
  }
}

function classifyError(status: number | undefined, message: string): ConnectorEvent["kind"] {
  if (status === 429 || /\b429\b|throttl|too many requests/i.test(message)) return "throttled_429";
  if ((status !== undefined && TRANSIENT_STATUS.has(status)) || /\b(202|502|503|504)\b|bad gateway|gateway time-?out|timed? ?out/i.test(message)) {
    return "gateway_timeout";
  }
  if (/5,?000|view threshold|indexed/i.test(message)) return "threshold_5000";
  return "error";
}

function recordConnectorEvent(source: string, error: unknown, retryDelayMs?: number) {
  const { status, message } = extractErrorInfo(error);
  const kind = classifyError(status, message);
  const now = Date.now();
  const prev = telemetryEvents[0];
  if (prev && prev.source === source && prev.kind === kind && now - prev.at < 1500) {
    if (retryDelayMs !== undefined) prev.retryDelayMs = retryDelayMs;
    return;
  }
  const ev: ConnectorEvent = {
    id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
    at: now,
    kind,
    status,
    source,
    message: message.slice(0, 280),
    retryDelayMs,
  };
  telemetryEvents = [ev, ...telemetryEvents].slice(0, MAX_EVENTS);
  listeners.forEach((fn) => fn());
}

let activeQuerySource = "sharepoint";

// Generated apps throw the connector SDK's `result.error` as-is: a plain object
// with a numeric `status` and a `message`, sometimes wrapped as a `cause`. When
// it has a status, the status decides.
export function isTransient(error: unknown, depth = 0): boolean {
  if (typeof error === "string") return TRANSIENT_TEXT.test(error);
  if (!error || typeof error !== "object" || depth > 3) return false;
  const { status, statusCode, message, cause } = error as Record<string, unknown>;
  const code = typeof status === "number" ? status : statusCode;
  if (typeof code === "number") return TRANSIENT_STATUS.has(code);
  if (typeof message === "string" && TRANSIENT_TEXT.test(message)) return true;
  return cause !== undefined && isTransient(cause, depth + 1);
}

// Transient failures get three retries, other failures one.
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return failureCount < (isTransient(error) ? 3 : 1);
}

// Transient failures (mostly SharePoint throttling) back off from 20s up to a
// 90s cap with jitter, so a throttled app gives the allowance time to recover
// instead of retrying into it. Other failures keep TanStack's default delay.
export function retryDelay(attempt: number, error: unknown): number {
  const delay = !isTransient(error)
    ? Math.min(1000 * 2 ** attempt, 30000)
    : (() => {
        const ceiling = Math.min(20000 * 2 ** attempt, 90000);
        return Math.round(ceiling / 2 + Math.random() * (ceiling / 2));
      })();
  recordConnectorEvent(activeQuerySource, error, delay);
  return delay;
}

const formatQueryKey = (key: readonly unknown[]) =>
  key
    .filter((k) => typeof k === "string" || typeof k === "number")
    .slice(0, 3)
    .join(" / ") || "query";

// Single shared TanStack Query client.
// `staleTime` is finite so live connector/API data refetches (e.g. on window
// focus). For purely in-memory state - sample data that never changes on its
// own - override per-query with `staleTime: Infinity` to avoid pointless refetch.
export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      activeQuerySource = formatQueryKey(query.queryKey);
      recordConnectorEvent(activeQuerySource, error);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      const key = mutation.options.mutationKey ? formatQueryKey(mutation.options.mutationKey) : "write";
      recordConnectorEvent(`write:${key}`, error);
    },
  }),
  defaultOptions: {
    queries: {
      // Data stays fresh for 10 minutes and is not re-read just because the
      // window regains focus; the Refresh button in the sync bar reloads on demand.
      staleTime: 10 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: shouldRetry,
      retryDelay,
    },
  },
});
