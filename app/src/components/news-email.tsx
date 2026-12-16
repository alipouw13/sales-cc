import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, MailPlus, Send, Sparkles, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { parseLinks } from "@/components/calls";
import { todayLabel } from "@/components/reply-button";
import { choice, usePagedList, useSave } from "@/data/live";
import { OWNER_DOMAIN, OWNER_NAME } from "@/data/owner";
import { fmtCheck, nextCheck } from "@/data/schedule";
import {
  Accounts_6e94e684Service as AccountsSvc,
  People_6e94e684Service as PeopleSvc,
  ReplyRequests_6e94e684Service as ReplySvc,
} from "../../generated";
import type { NewsItems_6e94e684Read as Item } from "../../generated/models/NewsItems_6e94e684Model";
import type { People_6e94e684Read as Person } from "../../generated/models/People_6e94e684Model";
import type { ReplyRequests_6e94e684Read as ReplyRow } from "../../generated/models/ReplyRequests_6e94e684Model";

const OWNER_FIRST = OWNER_NAME.split(" ")[0];
const ROLE_WEIGHT: Record<string, number> = { Champion: 5, "Economic Buyer": 4, "Technical Decision Maker": 4, Coach: 3, Influencer: 3, "End User": 1, Unknown: 1 };
const TECH_WORDS = ["data", "ai", "analytics", "cloud", "architect", "engineering", "platform", "security", "technology", "digital", "innovation", "infrastructure", "cto", "cio", "cdo", "fabric", "azure"];
const EMAIL_RE = /^[^\s@;,<>]+@[^\s@;,<>]+\.[^\s@;,<>]+$/;
export const SUBJECT_PREFIX = "News email: ";

export type Candidate = { person: Person; score: number; role: string; reason: string };

const firstName = (p?: Person) => (p?.Title ?? "").trim().split(/\s+/)[0] || "";
const daysAgo = (iso?: string) => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return undefined;
  return Math.floor((Date.now() - Date.parse(iso.slice(0, 10) + "T12:00:00")) / 86_400_000);
};
const shortDate = (iso?: string) => (iso ? new Date(iso.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/** Customer people worth sharing a story with, best first: buying role, recent contact and a title that fits the story. */
export function rankPeople(people: Person[], story: Item): Candidate[] {
  const hay = `${story.Title} ${story.Summary ?? ""}`.toLowerCase();
  const storyWords = TECH_WORDS.filter((w) => new RegExp(`\\b${w}\\b`).test(hay));
  const ownSuffix = `@${OWNER_DOMAIN.toLowerCase()}`;
  return people
    .filter((p) => p.Email && EMAIL_RE.test(p.Email.trim()) && !p.Email.trim().toLowerCase().endsWith(ownSuffix))
    .map((p) => {
      const role = choice(p.BuyingRole) || "Unknown";
      if (role === "Blocker") return null;
      let score = ROLE_WEIGHT[role] ?? 1;
      const why: string[] = [role === "Unknown" ? "" : role];
      const d = daysAgo(p.LastInteraction);
      if (d !== undefined && d <= 30) { score += 2; why.push(`last contact ${shortDate(p.LastInteraction)}`); }
      else if (d !== undefined && d <= 90) { score += 1; why.push(`last contact ${shortDate(p.LastInteraction)}`); }
      const title = (p.JobTitle ?? "").toLowerCase();
      const fit = storyWords.find((w) => new RegExp(`\\b${w}`).test(title));
      if (fit) { score += 1; why.push(`${p.JobTitle} fits this story`); }
      else if (p.JobTitle) why.push(p.JobTitle);
      return { person: p, score, role, reason: why.filter(Boolean).join(" · ") } satisfies Candidate;
    })
    .filter((c): c is Candidate => c !== null)
    .sort((a, b) => b.score - a.score || (b.person.LastInteraction ?? "").localeCompare(a.person.LastInteraction ?? ""));
}

export const newsSubject = (story: Item) => {
  const t = (story.Title ?? "").trim();
  return t.length > 110 ? `${t.slice(0, 107).trimEnd()}…` : t;
};

function messageFor(story: Item, account: string, people: Person[]) {
  const names = people.map(firstName).filter(Boolean);
  const hello = names.length === 0 ? "Hi," : names.length === 1 ? `Hi ${names[0]},` : `Hi ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]},`;
  const link = parseLinks(story.Links)[0]?.url;
  return [
    hello,
    "",
    `I came across this and thought of you: ${story.Title}.`,
    story.Summary ? `\n${story.Summary}` : "",
    link ? `\n${link}` : "",
    "",
    `Happy to walk through what it could mean for ${account || "your team"}. Would 20 minutes next week work?`,
    "",
    "Best,",
    OWNER_FIRST,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

/** People on the given accounts (one read for all of them). */
export function useAccountPeople(accountRefs: number[]) {
  const ids = [...new Set(accountRefs)].sort((a, b) => a - b).slice(0, 20);
  return useQuery({
    queryKey: ["people", "news", ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const rows: Person[] = [];
      let token: string | undefined;
      do {
        const r = await PeopleSvc.getAll({ filter: ids.map((i) => `AccountRef eq ${i}`).join(" or "), orderBy: ["ID asc"], maxPageSize: 500, skipToken: token });
        if (!r.success) throw r.error ?? new Error("SharePoint read failed");
        rows.push(...(r.data ?? []));
        token = r.skipToken?.trim() || undefined;
      } while (token && rows.length < 3000);
      return rows;
    },
  });
}

/** Recent draft requests, to show which stories already have one. */
export function useNewsRequests() {
  return useQuery({
    queryKey: ["replyrequests", "news"],
    queryFn: async () => {
      const r = await ReplySvc.getAll({ orderBy: ["ID desc"], maxPageSize: 300 });
      if (!r.success) throw r.error ?? new Error("SharePoint read failed");
      return (r.data ?? []).filter((x) => (x.Title ?? "").startsWith(SUBJECT_PREFIX));
    },
  });
}

export const requestFor = (rows: ReplyRow[] | undefined, story: Item) => {
  const subject = newsSubject(story);
  return rows?.find((r) => r.Thread === subject && r.ReplyStatus !== "Retried");
};

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/** Review a suggested email for one story: pick who gets it, edit the text, then copy it or have an Outlook draft made (never sent). */
export function NewsEmailDialog({ story, open, onOpenChange }: { story: Item; open: boolean; onOpenChange: (v: boolean) => void }) {
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const mine = useMemo(
    () => accounts.rows.filter((a) => choice(a.Book) !== "Customer demo" && !a.MergedInto && a.HandoffStatus !== "Handed off").sort((a, b) => a.Title.localeCompare(b.Title)),
    [accounts.rows],
  );
  const [accountId, setAccountId] = useState<number | undefined>(story.AccountRef ?? undefined);
  const account = mine.find((a) => a.ID === accountId);
  const people = useAccountPeople(accountId ? [accountId] : []);
  const ranked = useMemo(() => rankPeople(people.data ?? [], story), [people.data, story]);
  const shown = ranked.slice(0, 6);
  const [picked, setPicked] = useState<number[]>([]);
  const [extra, setExtra] = useState("");
  const [subject, setSubject] = useState(newsSubject(story));
  const [body, setBody] = useState("");
  const [edited, setEdited] = useState(false);
  const requests = useNewsRequests();
  const existing = requestFor(requests.data, story);

  // Preselect the best person once the account's people load.
  useEffect(() => {
    setPicked(shown[0]?.person.ID !== undefined ? [shown[0].person.ID!] : []);
    setEdited(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, people.data]);
  const chosen = shown.filter((c) => picked.includes(c.person.ID!)).map((c) => c.person);
  useEffect(() => {
    if (!edited) setBody(messageFor(story, account?.Title ?? story.AccountName ?? "", chosen));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked.join(","), account?.Title, edited, story]);

  const extraAddrs = extra.split(/[;,\s]+/).map((x) => x.trim()).filter(Boolean);
  const badExtra = extraAddrs.filter((x) => !EMAIL_RE.test(x));
  const to = [...chosen.map((p) => p.Email!.trim()), ...extraAddrs.filter((x) => EMAIL_RE.test(x))];
  const when = fmtCheck(nextCheck(Date.now()));

  const request = useSave(
    () =>
      ReplySvc.create({
        Title: `${SUBJECT_PREFIX}${subject.trim()}`.slice(0, 250),
        Thread: newsSubject(story),
        Ask: [
          "Share this news story with the recipients and connect it to what they are working on with us (use the account's recent call notes, follow-ups and open opportunities). Under 150 words, helpful, no hard sell, end with a light offer to talk. Do not state facts that are not in the story or its linked page.",
          `Subject: ${subject.trim()}`,
          `Story: ${story.Title}${story.BriefingDate ? ` (news briefing ${story.BriefingDate})` : ""}`,
          story.Summary ? `Summary: ${story.Summary}` : "",
          story.WhyItMatters ? `Why it matters (internal context, do not quote): ${story.WhyItMatters}` : "",
          story.Links ? `Links:\n${story.Links}` : "",
          `Starting text from ${OWNER_FIRST}:\n${body.trim()}`,
        ].filter(Boolean).join("\n\n"),
        ReplyStatus: "Requested",
        Kind: { Value: "Reply" },
        Origin: { Value: "Button" },
        RequestedOn: todayLabel(),
        AccountRef: accountId,
        DraftMode: "New email",
        ToAddresses: to.join("; "),
      }),
    ["replyrequests"],
    () => `Draft requested - it will be in your Outlook drafts after the ${when} check. Nothing is sent.`,
  );

  const canDraft = !!accountId && to.length > 0 && badExtra.length === 0 && subject.trim().length > 2 && !request.isPending;
  const toggle = (id: number, on: boolean) => setPicked((p) => (on ? [...new Set([...p, id])] : p.filter((x) => x !== id)));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Email this story</DialogTitle>
          <DialogDescription className="line-clamp-2">{story.Title}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {story.AccountRef ? (
            <p className="text-sm"><span className="text-muted-foreground">Account: </span><span className="font-medium">{account?.Title ?? story.AccountName}</span></p>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="ne-account">Account</Label>
              <Select value={accountId ? String(accountId) : ""} onValueChange={(v) => setAccountId(Number(v))}>
                <SelectTrigger id="ne-account" className="w-72"><SelectValue placeholder="Choose an account" /></SelectTrigger>
                <SelectContent>{mine.map((a) => <SelectItem key={a.ID} value={String(a.ID)}>{a.Title}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}

          {accountId && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Send to</legend>
              {people.isPending ? (
                <p className="text-sm text-muted-foreground">Finding the right people…</p>
              ) : people.isError ? (
                <p className="text-sm text-red-700 dark:text-red-400">Couldn't load this account's people. Add addresses below instead.</p>
              ) : shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">No customer contacts with an email address on this account yet. Add addresses below.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {shown.map((c, i) => {
                    const id = `ne-p-${c.person.ID}`;
                    return (
                      <li key={c.person.ID} className="flex items-start gap-3 px-3 py-2">
                        <Checkbox id={id} className="mt-0.5" checked={picked.includes(c.person.ID!)} onCheckedChange={(v) => toggle(c.person.ID!, v === true)} />
                        <Label htmlFor={id} className="grid flex-1 gap-0.5 font-normal">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{c.person.Title}</span>
                            {i === 0 && <Badge variant="secondary" className="font-normal">Best fit</Badge>}
                          </span>
                          <span className="text-xs text-muted-foreground">{c.reason || "Contact on this account"}</span>
                          <span className="text-xs text-muted-foreground">{c.person.Email}</span>
                        </Label>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="ne-extra">Other addresses</Label>
                <Input id="ne-extra" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="name@company.com; …" aria-invalid={badExtra.length > 0} aria-describedby={badExtra.length ? "ne-extra-err" : undefined} />
                {badExtra.length > 0 && <p id="ne-extra-err" className="text-xs text-red-700 dark:text-red-400">Not an email address: {badExtra.join(", ")}</p>}
              </div>
            </fieldset>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="ne-subject">Subject</Label>
            <Input id="ne-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ne-body">Message</Label>
            <Textarea id="ne-body" rows={11} value={body} onChange={(e) => { setBody(e.target.value); setEdited(true); }} />
          </div>

          {existing && (
            <p className="flex items-center gap-2 text-sm" role="status">
              <Check className="size-4 text-green-700 dark:text-green-400" aria-hidden="true" />
              Draft already requested {existing.RequestedOn ? `on ${existing.RequestedOn}` : ""} · {existing.ReplyStatus}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            variant="outline"
            onClick={async () => {
              const ok = await copyText(`To: ${to.join("; ")}\nSubject: ${subject.trim()}\n\n${body}`);
              if (ok) toast.success("Email copied");
              else toast.error("Couldn't copy. Select the message and copy it instead.");
            }}
          >
            <Copy aria-hidden="true" />Copy email
          </Button>
          <div className="flex flex-col items-end gap-1">
            <Button disabled={!canDraft} onClick={() => request.mutate(undefined, { onSuccess: () => onOpenChange(false) })}>
              <Sparkles aria-hidden="true" />{request.isPending ? "Requesting…" : "Tailor & save as Outlook draft"}
            </Button>
            <span className="text-xs text-muted-foreground">Ready after the {when} check · never sent</span>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Email this" button for a story card. */
export function NewsEmailButton({ story, requested }: { story: Item; requested?: ReplyRow }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" className="h-7 gap-1 px-2" onClick={() => setOpen(true)}>
        {requested ? <Check className="size-3.5" aria-hidden="true" /> : <MailPlus className="size-3.5" aria-hidden="true" />}
        {requested ? "Draft requested" : "Email this"}
      </Button>
      {open && <NewsEmailDialog story={story} open={open} onOpenChange={setOpen} />}
    </>
  );
}

/** Who to send today's account stories to: the best-fit contact for each story, with one click to review the email. */
export function SuggestedEmails({ items }: { items: Item[] }) {
  const stories = useMemo(() => items.filter((i) => i.Section === "Account" && i.AccountRef), [items]);
  const people = useAccountPeople(stories.map((s) => s.AccountRef!));
  const requests = useNewsRequests();
  const [openId, setOpenId] = useState<number | undefined>();
  const rows = useMemo(() => {
    const byAcct = new Map<number, Person[]>();
    for (const p of people.data ?? []) if (p.AccountRef) byAcct.set(p.AccountRef, [...(byAcct.get(p.AccountRef) ?? []), p]);
    return stories
      .map((s) => ({ story: s, best: rankPeople(byAcct.get(s.AccountRef!) ?? [], s).slice(0, 2), requested: requestFor(requests.data, s) }))
      .filter((r) => r.best.length > 0)
      .sort((a, b) => Number(!!a.requested) - Number(!!b.requested) || b.best[0].score - a.best[0].score)
      .slice(0, 6);
  }, [stories, people.data, requests.data]);

  if (stories.length === 0 || people.isPending || people.isError || rows.length === 0) return null;
  const open = rows.find((r) => r.story.ID === openId);
  return (
    <section aria-labelledby="sugg-email-h">
      <h2 id="sugg-email-h" className="mb-3 flex items-center gap-2 text-lg font-semibold">
        <Send className="size-5 text-primary" aria-hidden="true" />Suggested emails
        <span className="text-sm font-normal text-muted-foreground">({rows.length})</span>
      </h2>
      <ul className="divide-y rounded-xl border bg-card">
        {rows.map(({ story, best, requested }) => (
          <li key={story.ID} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm">
                Share <span className="font-medium">{story.Title}</span> with{" "}
                <span className="font-medium">{best.map((b) => b.person.Title).join(" or ")}</span>
                <span className="text-muted-foreground"> · {story.AccountName}</span>
              </p>
              <p className="text-xs text-muted-foreground">{best[0].reason}</p>
            </div>
            {requested ? (
              <span className="inline-flex items-center gap-1 text-sm"><Check className="size-4 text-green-700 dark:text-green-400" aria-hidden="true" />Draft {requested.ReplyStatus === "Drafted" ? "ready in Outlook" : "requested"}</span>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setOpenId(story.ID)}><MailPlus aria-hidden="true" />Review email</Button>
            )}
          </li>
        ))}
      </ul>
      {open && <NewsEmailDialog story={open.story} open onOpenChange={(v) => !v && setOpenId(undefined)} />}
    </section>
  );
}
