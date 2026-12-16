import { useState } from "react";
import { ChevronDown, PencilLine, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ToneBadge, type Tone } from "@/components/common";
import { useSave } from "@/data/live";
import { todayLabel } from "@/components/reply-button";
import { ReplyRequests_6e94e684Service as ReplySvc } from "../../generated";
import type { ReplyRequests_6e94e684Read as ReplyRow } from "../../generated/models/ReplyRequests_6e94e684Model";

const QUICK = ["Make it shorter", "More formal", "Warmer, more conversational", "Put a 3-line summary at the top", "Fewer links", "Remove the [confirm] items I haven't answered"];
const REV_TONE: Record<string, Tone> = { Requested: "blue", Researching: "amber", Drafted: "green", Failed: "red" };
const REV_LABEL: Record<string, string> = { Requested: "Rewriting…", Researching: "Rewriting…", Drafted: "Applied", Failed: "Failed" };

export const isPending = (s?: string) => !s || s === "Requested" || s === "Researching";

function useRequestRewrite() {
  return useSave(
    (a: { parent: ReplyRow; feedback: string }) =>
      ReplySvc.create({
        Title: `Edit: ${a.parent.Thread || a.parent.Title || ""}`.slice(0, 250),
        Thread: (a.parent.Thread || a.parent.Title || "").slice(0, 250),
        Kind: { Value: "Revision" },
        ParentRef: a.parent.ID,
        Feedback: a.feedback,
        Ask: a.feedback.slice(0, 250),
        ReplyStatus: "Requested",
        RequestedOn: todayLabel(),
        AccountRef: a.parent.AccountRef,
      }),
    ["replyrequests"],
    () => "Rewrite started - the Outlook draft will be updated with your edits",
  );
}

/** Shows the current draft text, the edit history, and a natural-language "Suggest edits" box. */
export function DraftEditor({ row, revisions }: { row: ReplyRow; revisions: ReplyRow[] }) {
  const [feedback, setFeedback] = useState("");
  const [open, setOpen] = useState(false);
  const rewrite = useRequestRewrite();
  const busy = revisions.some((r) => isPending(r.ReplyStatus));
  const id = `fb-${row.ID}`;
  const add = (q: string) => setFeedback((f) => (f.trim() ? `${f.trim()}. ${q}` : q));

  return (
    <div className="mt-3 space-y-3">
      {row.DraftBody && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="-ml-2 gap-1">
              <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
              {open ? "Hide draft" : "Read draft"}{row.Revisions ? ` (version ${row.Revisions + 1})` : ""}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="max-h-[28rem] overflow-y-auto rounded-md border bg-muted/40 p-3 text-sm whitespace-pre-wrap">{row.DraftBody}</div>
          </CollapsibleContent>
        </Collapsible>
      )}

      {revisions.length > 0 && (
        <div>
          <h4 className="text-xs font-semibold tracking-wide uppercase">Your edits</h4>
          <ol className="mt-1 space-y-1.5">
            {revisions.map((r) => (
              <li key={r.ID} className="flex flex-wrap items-start gap-2 text-sm">
                <ToneBadge tone={REV_TONE[r.ReplyStatus || "Requested"] ?? "gray"}>{REV_LABEL[r.ReplyStatus || "Requested"] ?? r.ReplyStatus}</ToneBadge>
                <span className="min-w-0 flex-1">
                  “{r.Feedback || r.Ask}”
                  {r.RequestedOn && <span className="text-muted-foreground"> · {r.RequestedOn}</span>}
                  {r.DraftSummary && <span className="block text-muted-foreground">{r.DraftSummary}</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <form
        className="space-y-2 rounded-md border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const f = feedback.trim();
          if (!f || busy) return;
          rewrite.mutate({ parent: row, feedback: f }, { onSuccess: () => setFeedback("") });
        }}
      >
        <Label htmlFor={id} className="flex items-center gap-1.5"><PencilLine className="size-4" aria-hidden="true" />Suggest edits</Label>
        <p className="text-xs text-muted-foreground">Say what to change in plain words. I'll rewrite the same Outlook draft (keeping any edits you made there) - nothing is sent.</p>
        <Textarea id={id} rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="e.g. Cut it by half, lead with the pilot timeline, drop the security section and say I'll send the Copilot materials Monday" />
        <div className="flex flex-wrap gap-1.5" aria-label="Quick edits">
          {QUICK.map((q) => (
            <Button key={q} type="button" size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={() => add(q)}>{q}</Button>
          ))}
        </div>
        <Button type="submit" size="sm" disabled={!feedback.trim() || busy || rewrite.isPending}>
          <Wand2 aria-hidden="true" />{busy ? "Rewriting…" : rewrite.isPending ? "Starting…" : "Rewrite draft"}
        </Button>
      </form>
    </div>
  );
}
