import { useMemo, useState } from "react";
import { ChevronDown, ExternalLink, ListTodo, NotebookText, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConnectorErrorState, EmptyState, LoadingState } from "@/components/states";
import { SP, ToneBadge, PagerControls } from "@/components/common";
import { choice, usePagedList, useSave } from "@/data/live";
import { safeUrl } from "@/lib/safe-url";
import {
  NotebookPages_6e94e684Service as PagesSvc,
  TodoItems_6e94e684Service as TodoSvc,
  type NotebookPages_6e94e684Model,
  type TodoItems_6e94e684Model,
} from "../../generated";

type Page = NotebookPages_6e94e684Model.NotebookPages_6e94e684Read;
type Todo = TodoItems_6e94e684Model.TodoItems_6e94e684Read;

const todoUrl = (id?: string) => (id ? `https://to-do.office.com/tasks/id/${encodeURIComponent(id)}/details` : undefined);

function TodoSection({ accountId }: { accountId: number }) {
  const todos = usePagedList(["todoitems", accountId], (o) => TodoSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["DueKey asc"], top: 200 });
  const open = todos.rows.filter((t) => choice(t.TodoStatus) !== "Completed");
  return (
    <section aria-labelledby="todo-h" className="space-y-2">
      <h3 id="todo-h" className="flex items-center gap-2 text-sm font-semibold"><ListTodo className="size-4" aria-hidden="true" />My To Do for this account</h3>
      {todos.query.isPending ? (
        <LoadingState rows={1} />
      ) : todos.query.isError ? (
        <ConnectorErrorState error={todos.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void todos.query.refetch()}>Retry</Button>} />
      ) : open.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          No open To Do items for this account. Tasks whose title starts with the account name (for example "Contoso | send the demo recording"), or that sit in a To Do list named after the account, show up here after the next sync.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {open.map((t: Todo) => (
            <li key={t.ID} className="flex flex-wrap items-start gap-x-3 gap-y-1 p-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t.Title}</p>
                <p className="text-xs text-muted-foreground">
                  To Do list: {t.ListName || "Tasks"}
                  {t.Due && <> · Due {t.Due}</>}
                  {t.CreatedOn && <> · Added {t.CreatedOn}</>}
                  {t.Importance === "high" && <> · High importance</>}
                </p>
              </div>
              {safeUrl(todoUrl(t.TaskId)) && (
                <Button asChild size="sm" variant="ghost">
                  <a href={safeUrl(todoUrl(t.TaskId))} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />Open in To Do<span className="sr-only"> (opens in a new tab)</span></a>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PageItem({ page }: { page: Page }) {
  const [open, setOpen] = useState(false);
  const toggle = useSave(
    ({ id, on }: { id: number; on: boolean; title: string }) => PagesSvc.update(String(id), { UseInPrep: on }),
    ["notebookpages"],
    (a) => (a.on ? `"${a.title}" will be used in prep` : `"${a.title}" left out of prep`),
  );
  const url = safeUrl(page.PageUrl);
  const switchId = `prep-${page.ID}`;
  return (
    <li className="space-y-1.5 p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {page.Title}
            {page.CallRef ? <ToneBadge tone="amber">Saved as call note</ToneBadge> : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {page.Notebook}{page.Section ? ` / ${page.Section}` : ""}{page.PageDate ? ` · ${page.PageDate}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch id={switchId} checked={page.UseInPrep !== false} disabled={toggle.isPending}
            onCheckedChange={(on) => page.ID && toggle.mutate({ id: page.ID, on, title: page.Title })} />
          <Label htmlFor={switchId} className="text-xs font-normal">Use in prep</Label>
        </div>
        {url && (
          <Button asChild size="sm" variant="outline">
            <a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" />Open in OneNote<span className="sr-only"> (opens in a new tab)</span></a>
          </Button>
        )}
      </div>
      {page.Summary && <p className="line-clamp-2 text-sm text-muted-foreground">{page.Summary}</p>}
      {page.Content && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="ghost" aria-expanded={open}>Notes<ChevronDown className={open ? "rotate-180 transition-transform" : "transition-transform"} aria-hidden="true" /></Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-sm">{page.Content}</div>
            {page.Content.length >= 3900 && <p className="mt-1 text-xs text-muted-foreground">Long page: open it in OneNote for the rest.</p>}
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}

export function NotebookPanel({ accountId }: { accountId: number }) {
  const pages = usePagedList(["notebookpages", accountId], (o) => PagesSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["PageDateKey desc", "ID desc"], top: 200 });
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return pages.rows.filter((p) => !s || [p.Title, p.Section, p.Notebook, p.Summary, p.Content].some((v) => (v ?? "").toLowerCase().includes(s)));
  }, [pages.rows, q]);
  const out = pages.rows.filter((p) => p.UseInPrep === false).length;

  return (
    <div className="space-y-6">
      <TodoSection accountId={accountId} />
      <section aria-labelledby="nb-h" className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="nb-h" className="flex items-center gap-2 text-sm font-semibold"><NotebookText className="size-4" aria-hidden="true" />Notebook pages</h3>
          <div className="relative ml-auto w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input aria-label="Find a page" placeholder="Find a page" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
          </div>
        </div>
        {pages.query.isPending ? (
          <LoadingState rows={3} />
        ) : pages.query.isError ? (
          <ConnectorErrorState error={pages.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void pages.query.refetch()}>Retry</Button>} />
        ) : pages.rows.length === 0 ? (
          <EmptyState icon={NotebookText} title="No notebook for this account yet"
            description='Keep a OneNote notebook named after the account (for example "Contoso FY27") in your OneDrive OneNote folder, or in another folder listed in your notebook settings. Its pages appear here after the next sync. Pages dated for a meeting on your calendar become "Unrecorded session" call notes.' />
        ) : (
          <>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {q ? `${shown.length} of ${pages.rows.length} pages` : `${pages.rows.length} pages`} · {out} left out of prep
            </p>
            {shown.length === 0 ? (
              <p className="text-sm text-muted-foreground">No pages match "{q}".</p>
            ) : (
              <ul className="divide-y rounded-lg border">{shown.map((p) => <PageItem key={p.ID} page={p} />)}</ul>
            )}
            <PagerControls pager={pages} prevLabel="Newer pages" nextLabel="Older pages" />
          </>
        )}
      </section>
    </div>
  );
}
