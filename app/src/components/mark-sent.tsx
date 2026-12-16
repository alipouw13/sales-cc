import { useState } from "react";
import { Archive, CheckCheck, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSave } from "@/data/live";
import { todayLabel } from "@/components/reply-button";
import { ReplyRequests_6e94e684Service as ReplySvc } from "../../generated";
import type { ReplyRequests_6e94e684Read as ReplyRow } from "../../generated/models/ReplyRequests_6e94e684Model";

const OPTIONS = [
  { value: "Sent this draft", status: "Sent", label: "I sent this draft (as is or with my edits)" },
  { value: "Sent parts in another email", status: "Sent", label: "I sent parts of it in another email" },
  { value: "Not needed", status: "Not needed", label: "Not needed anymore" },
];

/** "Mark as sent" - records how the draft was used and moves it to the archive. Nothing is sent from here. */
export function MarkSentButton({ row }: { row: ReplyRow }) {
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState(OPTIONS[0].value);
  const [note, setNote] = useState("");
  const save = useSave(
    (a: { how: string; note: string }) =>
      ReplySvc.update(String(row.ID), {
        ReplyStatus: OPTIONS.find((o) => o.value === a.how)?.status ?? "Sent",
        SentHow: a.how,
        SentOn: todayLabel(),
        SentNote: a.note,
      }),
    ["replyrequests"],
    () => "Moved to the archive",
  );
  const id = `sent-${row.ID}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline"><CheckCheck aria-hidden="true" />Mark as sent</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ how, note: note.trim() }, { onSuccess: () => setOpen(false) });
          }}
        >
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">What happened to this draft?</legend>
            <RadioGroup value={how} onValueChange={setHow}>
              {OPTIONS.map((o) => (
                <div key={o.value} className="flex items-start gap-2">
                  <RadioGroupItem id={`${id}-${o.value}`} value={o.value} className="mt-0.5" />
                  <Label htmlFor={`${id}-${o.value}`} className="font-normal leading-snug">{o.label}</Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-note`}>Note (optional)</Label>
            <Textarea id={`${id}-note`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={how === "Sent parts in another email" ? "e.g. Covered pricing in my follow-up email to the champion" : ""} />
          </div>
          <p className="text-xs text-muted-foreground">This only files it here. If the Outlook draft is still in your Drafts folder, delete it there when you're done with it.</p>
          <Button type="submit" size="sm" disabled={save.isPending}><Archive aria-hidden="true" />{save.isPending ? "Saving…" : "Move to archive"}</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function RestoreButton({ row }: { row: ReplyRow }) {
  const save = useSave(
    () => ReplySvc.update(String(row.ID), { ReplyStatus: row.DraftId ? "Drafted" : "Failed", SentHow: "", SentOn: "", SentNote: "" }),
    ["replyrequests"],
    () => "Moved back to your active drafts",
  );
  return (
    <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(undefined)}>
      <RotateCcw aria-hidden="true" />{save.isPending ? "Restoring…" : "Restore"}
    </Button>
  );
}
