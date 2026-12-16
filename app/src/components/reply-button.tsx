import { useState } from "react";
import { Mail, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSave } from "@/data/live";
import { ReplyRequests_6e94e684Service as ReplySvc } from "../../generated";

export const todayLabel = () => {
  const d = new Date();
  return `${d.toLocaleDateString("en-US", { month: "short" })} ${d.getDate()}, ${d.getFullYear()}`;
};

export function useRequestReply() {
  return useSave(
    (r: { thread: string; ask?: string; accountRef?: number; callRef?: number; followUpRef?: number }) =>
      ReplySvc.create({
        Title: r.thread.slice(0, 250),
        Thread: r.thread.slice(0, 250),
        Ask: r.ask ?? "",
        ReplyStatus: "Requested",
        Kind: { Value: "Reply" },
        Origin: { Value: "Button" },
        RequestedOn: todayLabel(),
        AccountRef: r.accountRef,
        CallRef: r.callRef,
        FollowUpRef: r.followUpRef,
      }),
    ["replyrequests"],
    () => "Research started - the draft reply will appear in your Outlook drafts and on the Email replies page",
  );
}

/** Small "Research & draft reply" button with an optional note about what the reply should cover. */
export function ReplyButton({ thread, ask, accountRef, callRef, followUpRef, size = "sm", label = "Research & draft reply" }: {
  thread: string; ask?: string; accountRef?: number; callRef?: number; followUpRef?: number; size?: "sm" | "default"; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(ask ?? "");
  const req = useRequestReply();
  const id = `rr-${callRef ?? ""}-${followUpRef ?? ""}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size={size} variant="outline" className="h-7 gap-1 px-2"><Mail className="size-3.5" aria-hidden="true" />{label}</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3">
        <div className="text-sm">I'll find the email thread, research the open questions and save a reply-all draft in Outlook. Nothing is sent.</div>
        <div className="grid gap-1.5">
          <Label htmlFor={id}>What should the reply cover? (optional)</Label>
          <Textarea id={id} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <Button size="sm" disabled={req.isPending} onClick={() => req.mutate({ thread, ask: note.trim(), accountRef, callRef, followUpRef }, { onSuccess: () => setOpen(false) })}>
          <Sparkles aria-hidden="true" />{req.isPending ? "Starting…" : "Research & draft"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
