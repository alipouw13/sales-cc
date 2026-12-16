import { useState } from "react";
import { Copy, MessageSquareShare, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { SP } from "@/components/common";
import { usePagedList } from "@/data/live";
import { useBook } from "@/data/book";
import { ImpactDigests_6e94e684Service as DigestSvc } from "../../generated";

import { MANAGER } from "@/data/owner";
const teamsChat = `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(MANAGER.email)}`;

export function ImpactPage() {
  const { book } = useBook();
  const list = usePagedList(["impactdigests"], (o) => DigestSvc.getAll(o), { orderBy: ["ID desc"], top: 52 });
  const rows = list.rows.filter((d) => (d.Book || "My book") === book);
  const [picked, setPicked] = useState<string | undefined>();
  const d = rows.find((r) => String(r.ID) === picked) ?? rows[0];
  const metrics = (d?.Metrics ?? "").split("\n").map((l) => l.split(" | ")).filter((p) => p.length >= 2);

  const copy = async (thenOpen: boolean) => {
    if (!d?.Message) return;
    try {
      await navigator.clipboard.writeText(d.Message);
      toast.success(thenOpen ? `Copied. Paste it into your chat with ${MANAGER.name}.` : "Message copied");
    } catch {
      toast.error("Couldn't copy automatically. Select the text and copy it.");
    }
    if (thenOpen) window.open(teamsChat, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Weekly impact</h1>
        {rows.length > 1 && (
          <Select value={String(d?.ID)} onValueChange={setPicked}>
            <SelectTrigger className="w-56" aria-label="Week"><SelectValue /></SelectTrigger>
            <SelectContent>{rows.map((r) => <SelectItem key={r.ID} value={String(r.ID)}>{r.Title}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      {list.query.isPending ? (
        <LoadingState rows={3} />
      ) : list.query.isError ? (
        <ConnectorErrorState error={list.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void list.query.refetch()}>Retry</Button>} />
      ) : !d ? (
        <p className="flex items-center gap-2 py-10 text-sm"><TrendingUp className="size-4" aria-hidden="true" />The first weekly summary is drafted on Friday afternoon.</p>
      ) : (
        <>
          {metrics.length > 0 && (
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {metrics.map(([label, value, detail]) => (
                <div key={label} className="rounded-xl border bg-card px-4 py-3">
                  <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
                  <dt className="text-sm font-medium">{label}</dt>
                  {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
                </div>
              ))}
            </dl>
          )}
          <section aria-labelledby="msg-h" className="rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="msg-h" className="text-base font-semibold">Draft Teams message for {MANAGER.name}</h2>
                <p className="text-sm text-muted-foreground">{d.WeekStart} – {d.WeekEnd} · drafted {d.DraftedOn}. Review it, then send it yourself.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void copy(false)}><Copy aria-hidden="true" />Copy</Button>
                <Button size="sm" onClick={() => void copy(true)}><MessageSquareShare aria-hidden="true" />Copy &amp; open Teams chat<span className="sr-only"> (opens in a new tab)</span></Button>
              </div>
            </div>
            <div className="mt-3 rounded-md bg-muted/50 p-4 text-sm whitespace-pre-wrap">{d.Message}</div>
          </section>
        </>
      )}
    </div>
  );
}
