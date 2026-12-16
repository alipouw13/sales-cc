import { useEffect, useState } from "react";
import { ArrowRightLeft, ExternalLink, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ToneBadge, WAITING, WaitingWarning, overdueWait, type Tone } from "@/components/common";
import { TODAY, usePagedList, useSave } from "@/data/live";
import { safeUrl } from "@/lib/safe-url";
import { parseWhen } from "@/data/schedule";
import { Accounts_6e94e684Service as AccountsSvc, HandoffRequests_6e94e684Service as HandoffSvc } from "../../generated";
import type { Accounts_6e94e684Read as Account } from "../../generated/models/Accounts_6e94e684Model";

const ST_TONE: Record<string, Tone> = { Requested: "amber", Building: "amber", Done: "green", Failed: "red" };
const ST_LABEL: Record<string, string> = { Requested: "Preparing handoff…", Building: "Preparing handoff…", Done: "Done", Failed: "Failed" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Hand off an account to another SE (brief + Outlook draft + stop syncing) or take it back. */
export function HandoffControl({ account }: { account: Account }) {
  const id = account.ID!;
  const reqs = usePagedList(["handoffrequests", id], (o) => HandoffSvc.getAll(o), { filter: `AccountRef eq ${id}`, orderBy: ["ID desc"], top: 10 });
  const latest = reqs.rows[0];
  const inFlight = !!latest && (latest.RequestStatus === "Requested" || latest.RequestStatus === "Building");
  const ageMin = latest ? (Date.now() - (parseWhen(latest.Modified || latest.Created) ?? Date.now())) / 60000 : 0;
  // Not finished after 30 minutes = never picked up or interrupted; let the user try again.
  const stuck = inFlight && Number.isFinite(ageMin) && ageMin > 30;
  const pending = inFlight && !stuck;
  const { refetch } = reqs.query;
  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(() => { if (!document.hidden) void refetch(); }, 60000);
    return () => window.clearInterval(t);
  }, [pending, refetch]);

  const [open, setOpen] = useState(false);
  const [toName, setToName] = useState("");
  const [toEmail, setToEmail] = useState("");
  const [notes, setNotes] = useState("");
  const emailOk = !toEmail.trim() || EMAIL.test(toEmail.trim());

  const request = useSave(
    async (a: { kind: "Handoff" | "Take back" }) => {
      const r = await HandoffSvc.create({
        Title: `${a.kind}: ${account.Title}`.slice(0, 250),
        AccountRef: id,
        Kind: a.kind,
        ToName: a.kind === "Handoff" ? toName.trim() : "",
        ToEmail: a.kind === "Handoff" ? toEmail.trim() : "",
        Notes: a.kind === "Handoff" ? notes.trim() : "",
        RequestStatus: "Requested",
        RequestedOn: TODAY,
      });
      if (r.success && a.kind === "Handoff") {
        // interim label only: the handoff itself is done by the automation, which clears this if it fails
        const u = await AccountsSvc.update(String(id), { HandoffStatus: "Handing off", HandoffTo: toName.trim() });
        if (!u.success) console.error("connector error", u.error);
      }
      return r;
    },
    ["handoffrequests", "accounts"],
    (a) => (a.kind === "Handoff" ? "Handoff queued - the brief, data pack and draft email are prepared at the next scheduled check" : "Taking the account back - it syncs again from the next run"),
  );

  const status = account.HandoffStatus || "";
  const brief = safeUrl(latest?.BriefLink);
  const draft = safeUrl(latest?.DraftLink);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "Handed off" ? (
        <>
          <ToneBadge tone="gray">Handed off to {account.HandoffTo || "another SE"}{account.HandoffOn ? ` · ${account.HandoffOn}` : ""}</ToneBadge>
          <Button size="sm" variant="outline" disabled={request.isPending || !!pending} onClick={() => request.mutate({ kind: "Take back" })}><Undo2 aria-hidden="true" />Take back</Button>
        </>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" disabled={!!pending}><ArrowRightLeft aria-hidden="true" />{pending ? "Handing off…" : "Hand off account"}</Button>
          </DialogTrigger>
          <DialogContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!toName.trim() || !emailOk) return;
                request.mutate({ kind: "Handoff" }, { onSuccess: () => { setOpen(false); setNotes(""); } });
              }}
            >
              <DialogHeader>
                <DialogTitle>Hand off {account.Title}</DialogTitle>
                <DialogDescription>
                  I'll build a handoff brief (deals and CRM links, milestones, stakeholders, open follow-ups and tasks, recent calls, usage) and a data pack the new owner can import into their own Command Center, save both to the site, and put a draft email to the new owner in your Outlook Drafts with both attached - nothing is sent. This account then stops syncing. CRM team changes stay with you; the brief lists them.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5"><Label htmlFor="ho-name">New owner's name</Label><Input id="ho-name" required value={toName} onChange={(e) => setToName(e.target.value)} /></div>
              <div className="grid gap-1.5">
                <Label htmlFor="ho-email">New owner's email (for the draft)</Label>
                <Input id="ho-email" type="email" value={toEmail} aria-invalid={!emailOk} aria-describedby="ho-email-hint" onChange={(e) => setToEmail(e.target.value)} />
                <p id="ho-email-hint" className="text-xs text-muted-foreground">{emailOk ? "A colleague's work address. Leave blank to skip the draft email." : "Enter a valid email address."}</p>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="ho-notes">Note for the new owner (optional)</Label><Textarea id="ho-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. The head of analytics is the real champion; the PoC exit review is mid-November" /></div>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                <Button type="submit" disabled={!toName.trim() || !emailOk || request.isPending}>{request.isPending ? "Starting…" : "Hand off"}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {latest && (
        <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
          {(pending || stuck || latest.RequestStatus === "Failed") && <ToneBadge tone={stuck ? "red" : ST_TONE[latest.RequestStatus ?? ""] ?? "gray"}>{stuck ? "Handoff didn't finish" : ST_LABEL[latest.RequestStatus ?? ""] ?? latest.RequestStatus}</ToneBadge>}
          {stuck && <span className="text-muted-foreground">It was never completed. Click Hand off account to try again.</span>}
          <WaitingWarning minutes={overdueWait(latest.RequestStatus, WAITING.handoff, latest)} className="basis-full" />
          {latest.Kind === "Handoff" && brief && <a href={brief} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">Handoff brief<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a>}
          {latest.Kind === "Handoff" && draft && <a href={draft} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">Draft email<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a>}
          {latest.RequestStatus === "Failed" && latest.Summary && <span className="text-muted-foreground">Why: {latest.Summary} - click Hand off account to try again.</span>}
        </div>
      )}
    </div>
  );
}
