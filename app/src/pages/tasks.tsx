import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ConnectorErrorState, LoadingState } from "@/components/states";
import { PagerControls, SP } from "@/components/common";
import { choice } from "@/data/live";
import { ACTIVITY_LABEL } from "@/data/owner";
import { useBookScope } from "@/data/book";
import { TaskItem, dueTime, useAccountNames, useTasks } from "@/components/work-items";

type View = "open" | "closing" | "completed" | "all";

export function TasksPage() {
  const [view, setView] = useState<View>("open");
  const { inBook } = useBookScope();
  const tasks = useTasks("all");
  const accounts = useAccountNames();
  const rows = tasks.rows
    .filter((t) => inBook(t.AccountRef))
    .filter((t) => {
      const st = choice(t.TaskStatus) || "Open";
      if (view === "open") return st === "Open" && !t.CloseRequested;
      if (view === "closing") return st === "Open" && t.CloseRequested;
      if (view === "completed") return st === "Completed";
      return true;
    })
    .sort((a, b) => dueTime(a.Due) - dueTime(b.Due));
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{ACTIVITY_LABEL}</h1>
        <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => v && setView(v as View)} aria-label="Task filter">
          <ToggleGroupItem value="open">Open</ToggleGroupItem>
          <ToggleGroupItem value="closing">Closing</ToggleGroupItem>
          <ToggleGroupItem value="completed">Completed</ToggleGroupItem>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {tasks.query.isPending ? (
        <LoadingState rows={4} />
      ) : tasks.query.isError ? (
        <ConnectorErrorState error={tasks.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void tasks.query.refetch()}>Retry</Button>} />
      ) : (
        <section aria-label="Task list" className="rounded-xl border bg-card px-4">
          {rows.length === 0 ? (
            <p className="flex items-center gap-2 py-10 text-sm"><ClipboardCheck className="size-4" aria-hidden="true" />No tasks in this view.</p>
          ) : (
            <ul className="divide-y">{rows.map((t) => <TaskItem key={t.ID} task={t} context={t.AccountRef ? accounts.get(t.AccountRef) : undefined} />)}</ul>
          )}
          <div className="pb-3"><PagerControls pager={tasks} /></div>
        </section>
      )}
    </div>
  );
}
