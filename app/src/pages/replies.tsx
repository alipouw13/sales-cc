import { useEffect, useState } from "react";
import { Archive, ChevronDown, ExternalLink, Mail, Sparkles } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { MarkSentButton, RestoreButton } from "@/components/mark-sent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP, ToneBadge, PagerControls, WAITING, WaitingWarning, overdueWait, type Tone } from "@/components/common";
import { LinkList } from "@/components/calls";
import { useRequestReply } from "@/components/reply-button";
import { DraftEditor, isPending } from "@/components/draft-editor";
import { RetryPanel } from "@/components/retry-panel";
import { usePagedList, choice } from "@/data/live";
import { useBookScope } from "@/data/book";
import { safeUrl } from "@/lib/safe-url";
import { Accounts_6e94e684Service as AccountsSvc, ReplyRequests_6e94e684Service as ReplySvc } from "../../generated";

const isArchived = (r: { ReplyStatus?: string }) => r.ReplyStatus === "Sent" || r.ReplyStatus === "Not needed";
const STATUS_TONE: Record<string, Tone> = { Requested: "blue", Researching: "amber", Drafted: "green", Failed: "red", Sent: "green", "Not needed": "gray" };
// A request that hasn't moved for this long was never picked up (automation off or interrupted).
const STUCK_MIN = 20;
const ageMin = (r: { Modified?: string; Created?: string }) => {
  const t = Date.parse(r.Modified || r.Created || "");
  return Number.isFinite(t) ? (Date.now() - t) / 60000 : 0;
};
const isStuck = (r: { ReplyStatus?: string; Modified?: string; Created?: string }) => isPending(r.ReplyStatus) && ageMin(r) > STUCK_MIN;

export function RepliesPage() {
  const { inBook, isDemo } = useBookScope();
  const list = usePagedList(["replyrequests"], (o) => ReplySvc.getAll(o), { orderBy: ["ID desc"], top: 50 });
  const accounts = usePagedList(["accounts"], (o) => AccountsSvc.getAll(o), { orderBy: ["SortOrder asc"], top: 100 });
  const mine = accounts.rows.filter((a) => a.ID !== undefined && !a.MergedInto && choice(a.Book) === (isDemo ? "Customer demo" : "My book"));
  const [thread, setThread] = useState("");
  const [ask, setAsk] = useState("");
  const [acct, setAcct] = useState("none");
  const req = useRequestReply();
  const all = list.rows.filter((r) => inBook(r.AccountRef));
  const parents = all.filter((r) => r.Kind?.Value !== "Revision" && r.ReplyStatus !== "Retried");
  const attemptsFor = (r: (typeof all)[number]) => {
    const chain: typeof all = [];
    let cur = r;
    while (cur.RetryOf) {
      const prev = all.find((x) => x.ID === cur.RetryOf);
      if (!prev) break;
      chain.push(prev);
      cur = prev;
    }
    return chain;
  };
  const rows = parents.filter((r) => !isArchived(r));
  const archived = parents.filter(isArchived);
  const [showArchive, setShowArchive] = useState(false);
  const revsFor = (id?: number) => all.filter((r) => r.Kind?.Value === "Revision" && r.ParentRef === id).sort((a, b) => (a.ID ?? 0) - (b.ID ?? 0));
  const anyPending = all.some((r) => isPending(r.ReplyStatus) && !isStuck(r));
  const { refetch } = list.query;
  useEffect(() => {
    if (!anyPending) return;
    const t = window.setInterval(() => { if (!document.hidden) void refetch(); }, 60000);
    return () => window.clearInterval(t);
  }, [anyPending, refetch]);
  const name = (ref?: number) => accounts.rows.find((a) => a.ID === ref)?.Title;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Email replies</h1>
        <p className="mt-1 text-sm text-muted-foreground">Follow-ups from your calls that need an email answer are drafted automatically at 5 PM (up to 5 a day). Everything here is an Outlook draft only - nothing is ever sent.</p>
      </div>
      <form
        className="space-y-3 rounded-xl border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!thread.trim()) return;
          req.mutate({ thread: thread.trim(), ask: ask.trim(), accountRef: acct === "none" ? undefined : Number(acct) }, { onSuccess: () => { setThread(""); setAsk(""); } });
        }}
      >
        <h2 className="flex items-center gap-2 text-base font-semibold"><Sparkles className="size-4" aria-hidden="true" />Research &amp; draft a reply</h2>
        <p className="text-sm text-muted-foreground">Name the email (subject or a few keywords). I'll read the whole thread and your related call notes, research the open questions against authoritative product documentation, and save a reply-all draft in Outlook for you to review. Nothing is sent.</p>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
          <div className="grid gap-1.5"><Label htmlFor="rr-thread">Email subject or keywords</Label><Input id="rr-thread" value={thread} onChange={(e) => setThread(e.target.value)} placeholder="e.g. Copilot Demo Outcome" /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="rr-acct">Account (optional)</Label>
            <Select value={acct} onValueChange={setAcct}>
              <SelectTrigger id="rr-acct"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Any account</SelectItem>
                {mine.map((a) => <SelectItem key={a.ID} value={String(a.ID)}>{a.Title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="rr-ask">What should the reply cover? (optional)</Label><Textarea id="rr-ask" rows={2} value={ask} onChange={(e) => setAsk(e.target.value)} /></div>
        <Button type="submit" disabled={!thread.trim() || req.isPending}><Mail aria-hidden="true" />{req.isPending ? "Starting…" : "Research & draft reply"}</Button>
      </form>

      {list.query.isPending ? (
        <LoadingState rows={3} />
      ) : list.query.isError ? (
        <ConnectorErrorState error={list.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void list.query.refetch()}>Retry</Button>} />
      ) : rows.length === 0 ? (
        <p className="py-8 text-sm">{archived.length ? "No active drafts - everything is in the archive." : "No reply requests yet."}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const revs = revsFor(r.ID);
            const rewriting = revs.some((v) => isPending(v.ReplyStatus) && !isStuck(v));
            const stuck = isStuck(r);
            const status = r.ReplyStatus || "Requested";
            const earlier = attemptsFor(r);
            const link = safeUrl(r.DraftLink);
            const waited = overdueWait(r.ReplyStatus, WAITING.reply, r)
              ?? revs.map((v) => overdueWait(v.ReplyStatus, WAITING.reply, v)).find((m) => m !== undefined);
            return (
              <li key={r.ID} className="rounded-lg border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-medium">{r.Thread || r.Title}</h3>
                    {r.Origin?.Value === "Auto" && <ToneBadge tone="blue">Auto-drafted from a call follow-up</ToneBadge>}
                    <p className="text-sm text-muted-foreground">{[name(r.AccountRef), r.RequestedOn && `requested ${r.RequestedOn}`, r.DraftedOn && `drafted ${r.DraftedOn}`].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(r.Attempt ?? 1) > 1 && <ToneBadge tone="gray">Attempt {r.Attempt}</ToneBadge>}
                    <ToneBadge tone={stuck ? "red" : rewriting ? "amber" : STATUS_TONE[status] ?? "gray"}>{stuck ? "Not picked up" : rewriting ? "Rewriting…" : status === "Requested" || status === "Researching" ? "Researching…" : r.Revisions ? `Drafted · v${r.Revisions + 1}` : status}</ToneBadge>
                  </div>
                </div>
                <WaitingWarning minutes={waited} className="mt-2" />
                {r.Ask && <p className="mt-2 text-sm"><span className="text-muted-foreground">Asked for: </span>{r.Ask}</p>}
                {r.DraftMode === "New email" && <p className="mt-1 text-xs text-muted-foreground">New email{r.ToAddresses ? ` to ${r.ToAddresses}` : " to the customer people on the call"}</p>}
                {r.DraftSummary && status !== "Failed" && !stuck && <p className="mt-2 text-sm whitespace-pre-wrap">{r.DraftSummary}</p>}
                {(status === "Failed" || stuck) && <RetryPanel row={r} stuck={stuck} />}
                <div className="mt-3 flex flex-wrap gap-2">
                  {link && (
                    <Button asChild size="sm">
                      <a href={link} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />Open draft in Outlook<span className="sr-only"> (opens in a new tab)</span></a>
                    </Button>
                  )}
                  {(status === "Drafted" || status === "Failed" || stuck) && <MarkSentButton row={r} />}
                </div>
                {status === "Drafted" && <DraftEditor row={r} revisions={revs} />}
                {r.Links && <><h4 className="mt-3 text-xs font-semibold tracking-wide uppercase">Sources</h4><LinkList text={r.Links} /></>}
                {earlier.length > 0 && (
                  <Collapsible>
                    <CollapsibleTrigger asChild>
                      <Button variant="ghost" size="sm" className="group mt-2 -ml-2 gap-1">
                        Earlier attempts ({earlier.length})
                        <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <ol className="mt-1 space-y-1.5 text-sm">
                        {earlier.map((e) => (
                          <li key={e.ID} className="rounded-md bg-muted/50 px-3 py-2">
                            <span className="font-medium">Attempt {e.Attempt ?? 1}</span>
                            <span className="text-muted-foreground">{e.RequestedOn ? ` · ${e.RequestedOn}` : ""}{e.FailReason ? ` · ${e.FailReason}` : ""}</span>
                            {e.DraftSummary && <span className="block">{e.DraftSummary}</span>}
                          </li>
                        ))}
                      </ol>
                    </CollapsibleContent>
                  </Collapsible>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {archived.length > 0 && (
        <Collapsible open={showArchive} onOpenChange={setShowArchive}>
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm" className="gap-1.5">
              <Archive aria-hidden="true" />Archive ({archived.length})
              <ChevronDown className={`size-4 transition-transform ${showArchive ? "rotate-180" : ""}`} aria-hidden="true" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-3 space-y-2">
              {archived.map((r) => (
                <li key={r.ID} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border bg-card p-3">
                  <div className="min-w-0">
                    <h3 className="font-medium">{r.Thread || r.Title}</h3>
                    <p className="text-sm text-muted-foreground">{[name(r.AccountRef), r.SentHow, r.SentOn && `marked ${r.SentOn}`].filter(Boolean).join(" · ")}</p>
                    {r.SentNote && <p className="mt-1 text-sm">{r.SentNote}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <ToneBadge tone={r.ReplyStatus === "Sent" ? "green" : "gray"}>{r.ReplyStatus}</ToneBadge>
                    <RestoreButton row={r} />
                  </div>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      <PagerControls pager={list} />
    </div>
  );
}
