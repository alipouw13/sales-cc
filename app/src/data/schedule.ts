// When the scheduled task next picks up button requests, shown in the VIEWER'S own time zone.
// The schedule itself lives in data/owner.ts (CHECK_HOURS in TIMEZONE, the zone the scheduled task runs in).
import { CHECK_HOURS, RUN_ON_SATURDAY, TIMEZONE } from "@/data/owner";

const zoneFmt = new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" });
const zoneParts = (t: number) => {
  const o = Object.fromEntries(zoneFmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { wd: o.weekday as string, h: Number(o.hour), m: Number(o.minute) };
};

/** The first scheduled check at or after t (CHECK_HOURS in TIMEZONE; Saturdays only when RUN_ON_SATURDAY). */
export function nextCheck(t: number): number {
  const STEP = 15 * 60_000; // quarter hours cover every time-zone offset
  let x = Math.ceil(t / STEP) * STEP;
  for (let i = 0; i < 4 * 24 * 4; i++, x += STEP) {
    const p = zoneParts(x);
    if ((RUN_ON_SATURDAY || p.wd !== "Sat") && p.m === 0 && CHECK_HOURS.includes(p.h)) return x;
  }
  return t + 2 * 3_600_000;
}

/** A moment in the viewer's local time with their zone, e.g. "3:00 PM EST" ("Tue 7:00 AM EST" when it is not today). */
export const fmtCheck = (t: number) => {
  const sameDay = new Date(t).toDateString() === new Date().toDateString();
  return new Date(t).toLocaleString("en-US", { ...(sameDay ? {} : { weekday: "short" }), hour: "numeric", minute: "2-digit", timeZoneName: "short" });
};

/** A date and time in the viewer's local time, e.g. "Nov 16, 1:33 PM". */
export const fmtLocal = (t?: number) =>
  t === undefined ? "-" : new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Parse the dates SharePoint hands back: ISO 8601, or "M/D/YYYY H:MM:SS" (UTC with no zone marker). Always returns UTC milliseconds. */
export function parseWhen(v?: string): number | undefined {
  if (!v) return undefined;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v.trim());
  if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +(m[6] ?? 0));
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) || !/T\d/.test(v) ? v : v + "Z");
  return Number.isFinite(t) ? t : undefined;
}
