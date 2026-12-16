import { useState } from "react";
import { AlertTriangle, MailPlus, RotateCcw, SearchCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useSave } from "@/data/live";
import { todayLabel } from "@/components/reply-button";
import { ReplyRequests_6e94e684Service as ReplySvc } from "../../generated";
import type { ReplyRequests_6e94e684Read as ReplyRow } from "../../generated/models/ReplyRequests_6e94e684Model";

type Mode = "same" | "subject" | "new";
const stripDate = (s?: string) => (s ?? "").split(" · ")[0].trim();

/**
 * Explains why a draft request failed (or never started) and lets the user try again.
 * A retry is a NEW request row (that is what starts the drafting automation) linked to the
 * failed one with RetryOf; the failed row is marked "Retried" so it moves into the attempt history.
 */
export function RetryPanel({ row, stuck }: { row: ReplyRow; stuck: boolean }) {
  const [mode, setMode] = useState<Mode>(row.FailReason === "No email thread found" ? "new" : "same");
  const [subject, setSubject] = useState(stripDate(row.Thread || row.Title));
  const [to, setTo] = useState(row.ToAddresses ?? "");
  const [ask, setAsk] = useState(row.Ask ?? "");
  const id = `retry-${row.ID}`;

  const retry = useSave(
    async (m: Mode) => {
      const thread = m === "subject" ? subject.trim() : stripDate(row.Thread || row.Title);
      const created = await ReplySvc.create({
        Title: (m === "new" ? `New email: ${thread}` : thread).slice(0, 250),
        Thread: thread.slice(0, 250),
        Ask: ask.trim(),
        ReplyStatus: "Requested",
        Kind: { Value: "Reply" },
        Origin: row.Origin?.Value ? { Value: row.Origin.Value } : { Value: "Button" },
        RequestedOn: todayLabel(),
        AccountRef: row.AccountRef,
        CallRef: row.CallRef,
        FollowUpRef: row.FollowUpRef,
        RetryOf: row.ID,
        Attempt: (row.Attempt ?? 1) + 1,
        DraftMode: m === "new" ? "New email" : "Reply",
        ToAddresses: m === "new" ? to.trim() : "",
      });
      if (!created.success) return created;
      return ReplySvc.update(String(row.ID), { ReplyStatus: "Retried" });
    },
    ["replyrequests"],
    (m) => (m === "new" ? "Retry started - I'll draft a new email (nothing is sent)" : "Retry started - the draft will appear here and in Outlook (nothing is sent)"),
  );

  const reason = stuck ? "Not picked up" : row.FailReason || "Failed";
  const detail = stuck
    ? "This request was never started. The drafting automation may be switched off or was interrupted. No draft was created and nothing was sent."
    : row.DraftSummary;
  const next = stuck ? "Click Retry. If it still doesn't start, the drafting automation needs to be turned back on in Copilot." : row.NextAction;
  const canSubmit = !retry.isPending && (mode !== "subject" || subject.trim().length > 2);

  return (
    <div className="mt-3 space-y-3 rounded-md border border-red-200 bg-red-50/50 p-3 dark:border-red-900 dark:bg-red-950/30" role="group" aria-labelledby={`${id}-h`}>
      <h4 id={`${id}-h`} className="flex items-center gap-1.5 text-sm font-semibold">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        {reason}
        {(row.Attempt ?? 1) > 1 && <span className="font-normal text-muted-foreground">· attempt {row.Attempt}</span>}
      </h4>
      {detail && <p className="text-sm whitespace-pre-wrap">{detail}</p>}
      {next && <p className="text-sm"><span className="font-medium">What you can do: </span>{next}</p>}

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) retry.mutate(mode);
        }}
      >
        <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as Mode)} aria-label="How to retry" className="flex-wrap justify-start">
          <ToggleGroupItem value="same" className="gap-1 px-2"><RotateCcw className="size-3.5" aria-hidden="true" />Retry</ToggleGroupItem>
          <ToggleGroupItem value="subject" className="gap-1 px-2"><SearchCheck className="size-3.5" aria-hidden="true" />Retry with a different subject</ToggleGroupItem>
          <ToggleGroupItem value="new" className="gap-1 px-2"><MailPlus className="size-3.5" aria-hidden="true" />Start a new email</ToggleGroupItem>
        </ToggleGroup>
        {mode === "subject" && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-subj`}>Email subject or keywords to reply to</Label>
            <Input id={`${id}-subj`} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
        )}
        {mode === "new" && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-to`}>To (optional)</Label>
            <Input id={`${id}-to`} value={to} onChange={(e) => setTo(e.target.value)} aria-describedby={`${id}-to-hint`} placeholder="name@customer.com; name2@customer.com" />
            <p id={`${id}-to-hint`} className="text-xs text-muted-foreground">Leave blank to address it to the customer people on the call.</p>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-ask`}>What should it cover?</Label>
          <Textarea id={`${id}-ask`} rows={2} value={ask} onChange={(e) => setAsk(e.target.value)} />
        </div>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {retry.isPending ? "Starting…" : mode === "new" ? "Draft a new email" : "Retry now"}
        </Button>
        <p className="text-xs text-muted-foreground">Drafts only - nothing is ever sent.</p>
      </form>
    </div>
  );
}
