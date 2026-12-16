import { useMemo, useState } from "react";
import { BrainCircuit, ChevronDown, EyeOff, Eye, Pencil, Pin, PinOff, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConnectorErrorState, EmptyState, LoadingState } from "@/components/states";
import { SP } from "@/components/common";
import { usePagedList, useSave } from "@/data/live";
import { cn } from "@/lib/utils";
import { AccountMemory_6e94e684Service as MemSvc } from "../../generated";
import type { AccountMemory_6e94e684Read as Memory } from "../../generated/models/AccountMemory_6e94e684Model";

const KINDS: { kind: string; hint: string }[] = [
  { kind: "Commitment", hint: "What someone promised to do" },
  { kind: "Decision", hint: "What was agreed" },
  { kind: "Requirement", hint: "What the customer needs" },
  { kind: "Risk", hint: "Blockers and concerns" },
  { kind: "Relationship", hint: "Who matters and how" },
  { kind: "Preference", hint: "How they like to work" },
  { kind: "Competitor", hint: "Other platforms in play" },
  { kind: "Context", hint: "Background worth keeping" },
];
type View = "active" | "pinned" | "gone";
type Vis = "any" | "private" | "handoff" | "customer" | "shareable";

const statusOf = (m: Memory) => m.Status || "Active";
const lines = (s?: string) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const todayLabel = () => new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const todayKey = () => { const d = new Date(); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };

function Flag({ children, tone }: { children: React.ReactNode; tone: "blue" | "green" | "amber" | "muted" }) {
  const cls = {
    blue: "border-sky-700/40 bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
    green: "border-emerald-700/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
    amber: "border-amber-700/40 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
    muted: "border-border bg-muted text-foreground",
  }[tone];
  return <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", cls)}>{children}</span>;
}

export function MemoryPanel({ accountId, accountName }: { accountId: number; accountName: string }) {
  const mem = usePagedList(["memory", accountId], (o) => MemSvc.getAll(o), { filter: `AccountRef eq ${accountId}`, orderBy: ["LastSeenKey desc"], top: 500 });
  const [view, setView] = useState<View>("active");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [vis, setVis] = useState<Vis>("any");
  const [editing, setEditing] = useState<Memory | "new" | null>(null);

  const save = useSave(
    ({ id, fields }: { id: number; fields: Partial<Memory>; msg: string }) => MemSvc.update(String(id), { ...fields, EditedOn: todayLabel() } as Memory),
    ["memory"],
    (a) => a.msg,
  );

  const all = mem.rows;
  const active = all.filter((m) => statusOf(m) === "Active");
  const counts = {
    active: active.length,
    pinned: active.filter((m) => m.Pinned).length,
    private: active.filter((m) => m.Private).length,
    handoff: active.filter((m) => m.HandoffSafe && !m.Private).length,
    customer: active.filter((m) => m.CustomerSafe && !m.Private).length,
    gone: all.length - active.length,
  };

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all
      .filter((m) => (view === "gone" ? statusOf(m) !== "Active" : statusOf(m) === "Active" && (view === "active" || m.Pinned)))
      .filter((m) => kind === "all" || (m.Kind || "Context") === kind)
      .filter((m) =>
        vis === "any" ? true
        : vis === "private" ? !!m.Private
        : vis === "handoff" ? !!m.HandoffSafe && !m.Private
        : vis === "customer" ? !!m.CustomerSafe && !m.Private
        : !m.Private)
      .filter((m) => !needle || [m.Detail, m.People, m.Topics, m.Sources].some((x) => (x ?? "").toLowerCase().includes(needle)))
      .sort((a, b) => Number(!!b.Pinned) - Number(!!a.Pinned) || (b.LastSeenKey ?? 0) - (a.LastSeenKey ?? 0));
  }, [all, view, kind, vis, q]);

  const groups = KINDS.map((k) => ({ ...k, items: shown.filter((m) => (m.Kind || "Context") === k.kind) }))
    .concat([{ kind: "Other", hint: "", items: shown.filter((m) => !KINDS.some((k) => k.kind === (m.Kind || "Context"))) }])
    .filter((g) => g.items.length > 0);

  return (
    <section aria-labelledby="memory-heading" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h3 id="memory-heading" className="flex items-center gap-2 text-base font-semibold">
            <BrainCircuit className="size-4" aria-hidden="true" />What I remember about {accountName}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Short facts distilled each Friday from calls and OneNote notes older than two weeks. They're kept after the raw notes are cleaned up, and your prep briefs, suggestions and reply drafts draw on them. Pin what matters, fix what's off, forget what's wrong.
          </p>
        </div>
        <Button onClick={() => setEditing("new")}><Plus aria-hidden="true" />Add a memory</Button>
      </div>

      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {[["Active", counts.active], ["Pinned", counts.pinned], ["Private", counts.private], ["Handoff-safe", counts.handoff], ["Customer-safe", counts.customer]].map(([l, n]) => (
          <div key={l} className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">{l}</dt><dd className="font-semibold tabular-nums">{n}</dd></div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" value={view} onValueChange={(v) => v && setView(v as View)} aria-label="Which memories">
          <ToggleGroupItem value="active" className="px-3">Active ({counts.active})</ToggleGroupItem>
          <ToggleGroupItem value="pinned" className="px-3">Pinned ({counts.pinned})</ToggleGroupItem>
          <ToggleGroupItem value="gone" className="px-3">Replaced or forgotten ({counts.gone})</ToggleGroupItem>
        </ToggleGroup>
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people, topics, facts" aria-label="Search memories" className="pl-8" />
        </div>
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-44" aria-label="Kind"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All kinds</SelectItem>
            {KINDS.map((k) => <SelectItem key={k.kind} value={k.kind}>{k.kind}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={vis} onValueChange={(v) => setVis(v as Vis)}>
          <SelectTrigger className="w-44" aria-label="Visibility"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any visibility</SelectItem>
            <SelectItem value="private">Private</SelectItem>
            <SelectItem value="shareable">Not private</SelectItem>
            <SelectItem value="handoff">Handoff-safe</SelectItem>
            <SelectItem value="customer">Customer-safe</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {mem.query.isPending ? (
        <LoadingState rows={4} />
      ) : mem.query.isError ? (
        <ConnectorErrorState error={mem.query.error} connector={SP} className="py-8" action={<Button size="sm" variant="outline" onClick={() => void mem.query.refetch()}>Retry</Button>} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={BrainCircuit}
          title={all.length === 0 ? "No memories yet" : "Nothing matches these filters"}
          description={all.length === 0 ? "Each Friday, calls and notes older than two weeks are distilled here. You can also add one yourself." : "Try another filter or clear the search."}
        />
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.kind} aria-labelledby={`mem-${g.kind}`}>
              <h4 id={`mem-${g.kind}`} className="mb-2 text-xs font-semibold tracking-wide uppercase">
                {g.kind}<span className="font-normal normal-case text-muted-foreground">{g.hint ? ` · ${g.hint}` : ""} · {g.items.length}</span>
              </h4>
              <ul className="divide-y rounded-lg border bg-card">
                {g.items.map((m) => (
                  <MemoryRow key={m.ID} m={m} busy={save.isPending}
                    onPin={() => save.mutate({ id: m.ID!, fields: { Pinned: !m.Pinned }, msg: m.Pinned ? "Unpinned" : "Pinned" })}
                    onPrivate={() => save.mutate({ id: m.ID!, fields: m.Private ? { Private: false } : { Private: true, HandoffSafe: false, CustomerSafe: false }, msg: m.Private ? "No longer private" : "Made private" })}
                    onForget={() => save.mutate({ id: m.ID!, fields: { Status: "Forgotten", Pinned: false }, msg: "Forgotten. It won't be used or re-added." })}
                    onRestore={() => save.mutate({ id: m.ID!, fields: { Status: "Active" }, msg: "Restored" })}
                    onEdit={() => setEditing(m)} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {editing && <MemoryDialog accountId={accountId} memory={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function MemoryRow({ m, busy, onPin, onPrivate, onForget, onRestore, onEdit }: {
  m: Memory; busy: boolean; onPin: () => void; onPrivate: () => void; onForget: () => void; onRestore: () => void; onEdit: () => void;
}) {
  const src = lines(m.Sources);
  const gone = statusOf(m) !== "Active";
  return (
    <li className="flex flex-col gap-3 p-4 lg:flex-row lg:items-start">
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className={cn("text-sm", gone && "text-muted-foreground line-through decoration-1")}>{m.Detail || m.Title}</p>
        <div className="flex flex-wrap gap-1.5">
          {m.Pinned && <Flag tone="amber"><Pin className="size-3" aria-hidden="true" />Pinned</Flag>}
          {m.Private && <Flag tone="muted"><EyeOff className="size-3" aria-hidden="true" />Private</Flag>}
          {!m.Private && m.HandoffSafe && <Flag tone="blue">Handoff-safe</Flag>}
          {!m.Private && m.CustomerSafe && <Flag tone="green">Customer-safe</Flag>}
          {m.Confidence && m.Confidence !== "High" && <Flag tone="muted">{m.Confidence} confidence</Flag>}
          {m.Origin === "Manual" && <Flag tone="muted">Added or edited by you</Flag>}
          {gone && <Flag tone="muted">{statusOf(m)}</Flag>}
        </div>
        <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
          {m.LastSeen && <span>Last seen {m.LastSeen}</span>}
          {m.People && <span>People: {m.People}</span>}
          {m.Topics && <span>Topics: {m.Topics}</span>}
        </p>
        {src.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="group h-7 gap-1 px-1.5 text-xs text-muted-foreground">
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />Where this came from ({src.length})
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="mt-1 list-disc space-y-0.5 pl-6 text-xs">{src.map((s) => <li key={s}>{s}</li>)}</ul>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-1">
        {gone ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRestore}><RotateCcw aria-hidden="true" />Restore</Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onPin}>{m.Pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}{m.Pinned ? "Unpin" : "Pin"}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onPrivate}>{m.Private ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}{m.Private ? "Make shareable" : "Make private"}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onEdit}><Pencil aria-hidden="true" />Edit</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onForget}><Trash2 aria-hidden="true" />Forget</Button>
          </>
        )}
      </div>
    </li>
  );
}

function MemoryDialog({ accountId, memory, onClose }: { accountId: number; memory?: Memory; onClose: () => void }) {
  const [kind, setKind] = useState(memory?.Kind || "Context");
  const [detail, setDetail] = useState(memory?.Detail || "");
  const [people, setPeople] = useState(memory?.People || "");
  const [topics, setTopics] = useState(memory?.Topics || "");
  const [priv, setPriv] = useState(!!memory?.Private);
  const [handoff, setHandoff] = useState(memory ? !!memory.HandoffSafe : true);
  const [customer, setCustomer] = useState(!!memory?.CustomerSafe);
  const save = useSave(
    (f: Partial<Memory>) => (memory?.ID ? MemSvc.update(String(memory.ID), f as Memory) : MemSvc.create(f as Memory)),
    ["memory"],
    () => (memory ? "Memory updated" : "Memory added"),
  );
  const text = detail.replace(/\s+/g, " ").trim();
  const submit = () => {
    const f: Partial<Memory> = {
      Title: text.slice(0, 250), Detail: text, Kind: kind, People: people.trim(), Topics: topics.trim(),
      Private: priv, HandoffSafe: handoff && !priv, CustomerSafe: customer && !priv,
      Origin: "Manual", EditedOn: todayLabel(),
    };
    if (!memory) Object.assign(f, { AccountRef: accountId, Status: "Active", Pinned: false, Confidence: "High", LastSeen: todayLabel(), LastSeenKey: todayKey(), Sources: `Added by you, ${todayLabel()}` });
    save.mutate(f, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{memory ? "Edit memory" : "Add a memory"}</DialogTitle>
          <DialogDescription>Write one or two sentences that will still matter in a month. Memories you add or edit are never changed by the weekly distill.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="mem-kind">Kind</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger id="mem-kind"><SelectValue /></SelectTrigger>
              <SelectContent>{KINDS.map((k) => <SelectItem key={k.kind} value={k.kind}>{k.kind} – {k.hint}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="mem-detail">What to remember</Label>
            <Textarea id="mem-detail" value={detail} onChange={(e) => setDetail(e.target.value)} rows={4} maxLength={700} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="mem-people">People</Label><Input id="mem-people" value={people} onChange={(e) => setPeople(e.target.value)} placeholder="Names, separated by ;" /></div>
            <div className="grid gap-1.5"><Label htmlFor="mem-topics">Topics</Label><Input id="mem-topics" value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="Short tags, separated by ;" /></div>
          </div>
          <div className="grid gap-2 rounded-md border p-3">
            <label className="flex items-center justify-between gap-3 text-sm"><span>Private: only in your own prep</span><Switch checked={priv} onCheckedChange={setPriv} /></label>
            <label className="flex items-center justify-between gap-3 text-sm"><span>Handoff-safe: include if you hand the account off</span><Switch checked={handoff && !priv} disabled={priv} onCheckedChange={setHandoff} /></label>
            <label className="flex items-center justify-between gap-3 text-sm"><span>Customer-safe: OK to reuse in customer emails</span><Switch checked={customer && !priv} disabled={priv} onCheckedChange={setCustomer} /></label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={text.length < 8 || save.isPending} onClick={submit}>{memory ? "Save" : "Add memory"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
