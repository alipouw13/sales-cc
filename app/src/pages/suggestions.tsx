import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { PagerControls, SP } from "@/components/common";
import { choice } from "@/data/live";
import { ACTIVITY_LABEL, CRM_LABEL } from "@/data/owner";
import { useBookScope } from "@/data/book";
import { SuggestionItem, useAccountNames, useSuggestions } from "@/components/work-items";

export function SuggestionsPage() {
  const [status, setStatus] = useState("New");
  const [kind, setKind] = useState("all");
  const [source, setSource] = useState<"all" | "calls">("all");
  const { inBook } = useBookScope();
  const sugg = useSuggestions("all");
  const accounts = useAccountNames();
  const isFromCall = (s: (typeof sugg.rows)[number]) => !!s.CallRef || /(?:^|\n)Call:/i.test(s.Evidence ?? "");
  const rows = sugg.rows.filter(
    (s) =>
      inBook(s.AccountRef) &&
      (choice(s.SuggestionStatus) || "New") === status &&
      (kind === "all" || choice(s.Kind) === kind) &&
      (source === "all" || isFromCall(s)),
  );
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Suggestions</h1>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" variant="outline" size="sm" value={status} onValueChange={(v) => v && setStatus(v)} aria-label="Suggestion status">
            <ToggleGroupItem value="New">To review</ToggleGroupItem>
            <ToggleGroupItem value="Approved">Approved</ToggleGroupItem>
            <ToggleGroupItem value="Applied">Synced to {CRM_LABEL}</ToggleGroupItem>
            <ToggleGroupItem value="Dismissed">Dismissed</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup type="single" variant="outline" size="sm" value={source} onValueChange={(v) => v && setSource(v as "all" | "calls")} aria-label="Suggestion source">
            <ToggleGroupItem value="all">All sources</ToggleGroupItem>
            <ToggleGroupItem value="calls">Recent calls</ToggleGroupItem>
          </ToggleGroup>
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="w-44" aria-label="Suggestion type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="Milestone comment">Milestone comments</SelectItem>
              <SelectItem value="Activity">{ACTIVITY_LABEL}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {sugg.query.isPending ? (
        <LoadingState rows={4} />
      ) : sugg.query.isError ? (
        <ConnectorErrorState error={sugg.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void sugg.query.refetch()}>Retry</Button>} />
      ) : (
        <section aria-label="Suggestion list" className="rounded-xl border bg-card px-4">
          {rows.length === 0 ? (
            <p className="flex items-center gap-2 py-10 text-sm"><Sparkles className="size-4" aria-hidden="true" />No suggestions in this view.</p>
          ) : (
            <ul className="divide-y">{rows.map((s) => <SuggestionItem key={s.ID} s={s} context={s.AccountRef ? accounts.get(s.AccountRef) : undefined} />)}</ul>
          )}
          <div className="pb-3"><PagerControls pager={sugg} /></div>
        </section>
      )}
    </div>
  );
}
