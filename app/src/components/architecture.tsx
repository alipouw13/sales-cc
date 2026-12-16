import { useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { AppWindow, ArrowRight, BrainCircuit, ChartColumn, Check, Cpu, Database, ExternalLink, Eye, EyeOff, LayoutGrid, List, Plus, Server, ShieldCheck, Sparkles, Workflow, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConnectorErrorState, EmptyState, LoadingState } from "@/components/states";
import { PagerControls, SP } from "@/components/common";
import { usePagedList } from "@/data/live";
import { CRM_LABEL, VENDOR_NAME } from "@/data/owner";
import { AZURE_ICONS } from "@/data/azure-icons";
import { detectArchSuggestions, type ArchSuggestion } from "@/data/tech-detector";
import { safeUrl } from "@/lib/safe-url";
import { cn } from "@/lib/utils";
import {
  Milestones_6e94e684Service as MilestonesSvc,
  NotebookPages_6e94e684Service as PagesSvc,
  Notes_6e94e684Service as NotesSvc,
  Opportunities_6e94e684Service as OppsSvc,
  TechStack_6e94e684Service as TechSvc,
} from "../../generated";
import type { TechStack_6e94e684Read as Comp } from "../../generated/models/TechStack_6e94e684Model";

const FLOW: { layer: string; icon: LucideIcon }[] = [
  { layer: "Sources & apps", icon: AppWindow },
  { layer: "Integration & ingestion", icon: Workflow },
  { layer: "Storage & databases", icon: Database },
  { layer: "Processing & engineering", icon: Cpu },
  { layer: "BI & analytics", icon: ChartColumn },
  { layer: "AI & agents", icon: BrainCircuit },
];
const BANDS: { layer: string; icon: LucideIcon }[] = [
  { layer: "Security & governance", icon: ShieldCheck },
  { layer: "Infrastructure & ops", icon: Server },
];
const LAYERS = [...FLOW, ...BANDS].map((l) => l.layer);
const LAYER_ICON = Object.fromEntries([...FLOW, ...BANDS].map((l) => [l.layer, l.icon]));
const KINDS = ["Primary", "Competitor", "Third party", "Legacy"] as const;
const KIND_LABEL: Record<string, string> = { Primary: VENDOR_NAME, Competitor: "Competitor", "Third party": "Third party", Legacy: "Legacy" };
const STATUSES = ["In use", "Planned", "Evaluating", "Retiring"] as const;

const KIND_STYLE: Record<string, string> = {
  Primary: "border-l-sky-700 dark:border-l-sky-400",
  Competitor: "border-l-red-700 dark:border-l-red-400",
  "Third party": "border-l-slate-500 dark:border-l-slate-400",
  Legacy: "border-l-amber-700 dark:border-l-amber-400",
};
const KIND_TEXT: Record<string, string> = {
  Primary: "text-sky-800 dark:text-sky-300",
  Competitor: "text-red-800 dark:text-red-300",
  "Third party": "text-foreground",
  Legacy: "text-amber-800 dark:text-amber-300",
};
const KIND_DOT: Record<string, string> = {
  Primary: "bg-sky-500",
  Competitor: "bg-red-500",
  "Third party": "bg-slate-400",
  Legacy: "bg-amber-500",
};
const DISMISS_STORAGE_KEY = "cc-arch-dismissed-v1";
function readDismissed(): string[] {
  try {
    const raw = localStorage.getItem(DISMISS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}
function writeDismissed(ids: string[]) {
  try {
    localStorage.setItem(DISMISS_STORAGE_KEY, JSON.stringify(ids.slice(-400)));
  } catch {
    // ignore storage errors
  }
}
const STATUS_BORDER: Record<string, string> = { "In use": "border-solid", Planned: "border-dashed", Evaluating: "border-dotted", Retiring: "border-solid opacity-70" };
const kindOf = (c: Comp) => (c.Kind === "Primary" || c.Kind === "Microsoft" ? "Primary" : (KINDS as readonly string[]).includes(c.Kind ?? "") ? c.Kind! : "Third party");
const statusOf = (c: Comp) => (STATUSES as readonly string[]).includes(c.Status ?? "") ? c.Status! : "In use";
const k$ = (v?: number) => (v === undefined || v === null ? "" : `$${v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(1)}K`);

function NodeIcon({ c }: { c: Comp }) {
  const src = c.IconKey ? AZURE_ICONS[c.IconKey] : undefined;
  if (src) return <img src={src} alt="" className="size-6 shrink-0" />;
  const Icon = LAYER_ICON[c.Layer ?? ""] ?? Server;
  return <Icon className={cn("size-6 shrink-0", KIND_TEXT[kindOf(c)])} aria-hidden="true" />;
}

function Node({ c, selected, onSelect }: { c: Comp; selected: boolean; onSelect: () => void }) {
  const kind = kindOf(c);
  const status = statusOf(c);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex w-full items-start gap-2 rounded-md border border-l-4 bg-card px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
        KIND_STYLE[kind], STATUS_BORDER[status], selected && "ring-2 ring-ring",
      )}
    >
      <NodeIcon c={c} />
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm leading-tight font-medium", status === "Retiring" && "line-through")}>{c.Title}</span>
        <span className="block text-xs text-muted-foreground">
          {kind === "Primary" ? (c.MonthlyUsage ? `${k$(c.MonthlyUsage)}/mo` : c.Vendor || VENDOR_NAME) : `${c.Vendor || kind}`}
          {status !== "In use" && ` · ${status}`}
          {kind !== "Primary" && kind !== "Third party" && <span className={cn("font-medium", KIND_TEXT[kind])}> · {kind}</span>}
        </span>
      </span>
    </button>
  );
}

function Detail({ c, onClose }: { c: Comp; onClose: () => void }) {
  const [status, setStatus] = useState(statusOf(c));
  const [kind, setKind] = useState(kindOf(c));
  const [note, setNote] = useState(c.Note ?? "");
  const [busy, setBusy] = useState(false);
  const docs = safeUrl(c.DocsUrl);
  const compare = safeUrl(c.CompareUrl);
  const evidence = (c.Evidence ?? "").split("\n").filter(Boolean);
  const save = async (fields: Partial<Comp>, done: string) => {
    setBusy(true);
    try {
      const r = await TechSvc.update(String(c.ID), { ...fields, Origin: "Manual" });
      const back = r.data as Comp | undefined;
      const dropped = r.success && back ? Object.entries(fields).filter(([k, v]) => String((back as unknown as Record<string, unknown>)[k] ?? "") !== String(v ?? "")).map(([k]) => k) : [];
      if (!r.success || dropped.length) {
        if (dropped.length) console.error("tech stack save mismatch", dropped);
        toast.error("Couldn't save the change. Try again.");
      } else toast.success(done);
    } catch {
      toast.error("Couldn't save the change. Try again.");
    } finally {
      setBusy(false);
      onClose();
    }
  };
  return (
    <section aria-labelledby="arch-detail-h" className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <NodeIcon c={c} />
        <div className="min-w-0 flex-1">
          <h3 id="arch-detail-h" className="leading-tight font-semibold">{c.Title}</h3>
          <p className="text-sm text-muted-foreground">{c.Vendor} · {c.Layer}{c.MonthlyUsage ? ` · ${k$(c.MonthlyUsage)} monthly usage` : ""}</p>
        </div>
      </div>
      {c.PlatformAlternative && (
        <p className="text-sm"><span className="font-medium">Recommended alternative: </span>{c.PlatformAlternative}</p>
      )}
      {(docs || compare) && (
        <ul className="space-y-1 text-sm">
          {docs && <li><a href={docs} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">{`${c.Vendor || c.Title} documentation`}<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a></li>}
          {compare && compare !== docs && <li><a href={compare} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">Comparison guide<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span></a></li>}
        </ul>
      )}
      {evidence.length > 0 && (
        <div>
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Evidence</h4>
          <ul className="mt-1 space-y-1 text-sm">{evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="arch-status">Status</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger id="arch-status"><SelectValue /></SelectTrigger>
            <SelectContent>{STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="arch-kind">Type</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
            <SelectTrigger id="arch-kind"><SelectValue /></SelectTrigger>
            <SelectContent>{KINDS.map((s) => <SelectItem key={s} value={s}>{KIND_LABEL[s] ?? s}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="arch-note">Note</Label>
        <Textarea id="arch-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save({ Status: status, Kind: kind, Note: note.trim() }, "Saved")}>Save</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save({ Hidden: !c.Hidden }, c.Hidden ? "Shown again" : "Hidden from the diagram")}>
          {c.Hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}{c.Hidden ? "Show" : "Hide"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </section>
  );
}

function AddComponent({ accountId, open, onOpenChange, onDone }: { accountId: number; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [vendor, setVendor] = useState("");
  const [layer, setLayer] = useState(LAYERS[2]);
  const [kind, setKind] = useState<string>("Competitor");
  const [status, setStatus] = useState<string>("In use");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const fields = { Title: name.trim(), Vendor: vendor.trim() || (kind === "Primary" ? VENDOR_NAME : ""), Layer: layer, Kind: kind, Status: status, AccountRef: accountId, Origin: "Manual",
        ItemKey: `${accountId}|manual-${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, Evidence: `Added by hand ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` };
      const r = await TechSvc.create(fields);
      const back = r.data as Comp | undefined;
      if (!r.success || (back && (back.Title ?? "").trim() !== fields.Title)) toast.error("Couldn't add the component. Try again.");
      else { toast.success("Component added"); setName(""); setVendor(""); onOpenChange(false); }
    } catch {
      toast.error("Couldn't add the component. Try again.");
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add a component</DialogTitle></DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void submit(); }}>
          <div className="grid gap-1.5"><Label htmlFor="ac-name">Name</Label><Input id="ac-name" value={name} onChange={(e) => setName(e.target.value)} required /></div>
          <div className="grid gap-1.5"><Label htmlFor="ac-vendor">Vendor</Label><Input id="ac-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} /></div>
          <div className="grid gap-1.5">
            <Label htmlFor="ac-layer">Layer</Label>
            <Select value={layer} onValueChange={setLayer}><SelectTrigger id="ac-layer"><SelectValue /></SelectTrigger><SelectContent>{LAYERS.map((l) => <SelectItem key={l} value={l}>{l}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="ac-kind">Type</Label>
              <Select value={kind} onValueChange={setKind}><SelectTrigger id="ac-kind"><SelectValue /></SelectTrigger><SelectContent>{KINDS.map((l) => <SelectItem key={l} value={l}>{KIND_LABEL[l] ?? l}</SelectItem>)}</SelectContent></Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ac-status">Status</Label>
              <Select value={status} onValueChange={setStatus}><SelectTrigger id="ac-status"><SelectValue /></SelectTrigger><SelectContent>{STATUSES.map((l) => <SelectItem key={l} value={l}>{l}</SelectItem>)}</SelectContent></Select>
            </div>
          </div>
          <DialogFooter><Button type="submit" disabled={busy || !name.trim()}>{busy ? "Adding…" : "Add"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One account's estate as a left-to-right data flow, with Microsoft, competitor, third-party and legacy components marked. */
export function ArchitecturePanel({ accountId }: { accountId: number }) {
  const filter = `AccountRef eq ${accountId}`;
  const list = usePagedList(["techstack", accountId], (o) => TechSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 500 });
  const notes = usePagedList(["notes", accountId], (o) => NotesSvc.getAll(o), { filter, orderBy: ["ID desc"], top: 50 });
  const pages = usePagedList(["notebook-pages", accountId], (o) => PagesSvc.getAll(o), { filter, orderBy: ["PageDateKey desc"], top: 50 });
  const opps = usePagedList(["opportunities", accountId], (o) => OppsSvc.getAll(o), { filter, orderBy: ["ID asc"], top: 100 });
  const msQueries = useQueries({
    queries: opps.rows.filter((o) => o.ID !== undefined).map((o) => ({
      queryKey: ["milestones", o.ID],
      queryFn: async () => {
        const r = await MilestonesSvc.getAll({ filter: `OpportunityRef eq ${o.ID}`, orderBy: ["ID asc"], top: 50 });
        return r.success ? (r.data ?? []) : [];
      },
    })),
  });
  const milestones = useMemo(() => msQueries.flatMap((q) => q.data ?? []), [msQueries]);

  const [view, setView] = useState<"diagram" | "list">("diagram");
  const [showHidden, setShowHidden] = useState(false);
  const [sel, setSel] = useState<number | undefined>();
  const [adding, setAdding] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>(readDismissed);

  const all = list.rows;
  const suggestions = useMemo(
    () => detectArchSuggestions(accountId, all, notes.rows, pages.rows, opps.rows, milestones, new Set(dismissedIds)),
    [accountId, all, notes.rows, pages.rows, opps.rows, milestones, dismissedIds],
  );
  const dismissSuggestion = (id: string) => {
    const next = [...new Set([...dismissedIds, id])];
    setDismissedIds(next);
    writeDismissed(next);
  };
  const applySuggestion = async (s: ArchSuggestion) => {
    setApplyingId(s.id);
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (s.action === "update" && s.existing?.ID !== undefined) {
        const prevEv = (s.existing.Evidence ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
        const ev = [s.evidence, ...prevEv.filter((x) => x !== s.evidence)].slice(0, 6).join("\n");
        const r = await TechSvc.update(String(s.existing.ID), { Status: s.proposedStatus, Evidence: ev, LastSeen: today });
        if (!r.success) throw r.error;
        toast.success(`Updated ${s.entry.title} to ${s.proposedStatus === "In use" ? "In use today" : s.proposedStatus}`);
      } else {
        const r = await TechSvc.create({
          Title: s.entry.title,
          AccountRef: accountId,
          Layer: s.entry.layer,
          Vendor: s.entry.vendor,
          Kind: s.entry.kind,
          Status: s.proposedStatus,
          Evidence: s.evidence,
          PlatformAlternative: s.entry.platformAlternative,
          DocsUrl: s.entry.docsUrl,
          CompareUrl: s.entry.compareUrl,
          IconKey: s.entry.iconKey,
          ItemKey: `${accountId}|${s.entry.key}`,
          Origin: "Auto",
          LastSeen: today,
        });
        if (!r.success) throw r.error;
        toast.success(`Added ${s.entry.title} (${s.proposedStatus})`);
      }
      dismissSuggestion(s.id);
      await list.query.refetch();
    } catch {
      toast.error("Couldn't apply the suggestion. Try again.");
    } finally {
      setApplyingId(null);
    }
  };

  const rows = useMemo(() => all.filter((c) => showHidden || !c.Hidden).sort((a, b) => (b.MonthlyUsage ?? 0) - (a.MonthlyUsage ?? 0) || a.Title.localeCompare(b.Title)), [all, showHidden]);
  const hiddenCount = all.filter((c) => c.Hidden).length;
  const byKind = (k: string) => rows.filter((c) => kindOf(c) === k).length;
  const primaryUsage = rows.reduce((s, c) => s + (kindOf(c) === "Primary" ? c.MonthlyUsage ?? 0 : 0), 0);
  const rivals = rows.filter((c) => kindOf(c) === "Competitor" || kindOf(c) === "Legacy");
  const selected = rows.find((c) => c.ID === sel);
  const inLayer = (l: string) => rows.filter((c) => (c.Layer ?? "Infrastructure & ops") === l || (l === "Infrastructure & ops" && !LAYERS.includes(c.Layer ?? "")));

  if (list.query.isPending) return <LoadingState rows={4} />;
  if (list.query.isError) return <ConnectorErrorState error={list.query.error} connector={SP} action={<Button size="sm" variant="outline" onClick={() => void list.query.refetch()}>Retry</Button>} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm" aria-live="polite">
          <span className="font-medium">{rows.length} components</span>
          <span className="text-muted-foreground"> · {byKind("Primary")} {VENDOR_NAME} · {byKind("Competitor")} competitor · {byKind("Legacy")} legacy · {byKind("Third party")} third party{primaryUsage > 0 ? ` · ${k$(primaryUsage)}/mo` : ""}</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="View" className="flex rounded-md border">
            <Button size="sm" variant={view === "diagram" ? "secondary" : "ghost"} aria-pressed={view === "diagram"} onClick={() => setView("diagram")}><LayoutGrid aria-hidden="true" />Diagram</Button>
            <Button size="sm" variant={view === "list" ? "secondary" : "ghost"} aria-pressed={view === "list"} onClick={() => setView("list")}><List aria-hidden="true" />List</Button>
          </div>
          {hiddenCount > 0 && <Button size="sm" variant="ghost" aria-pressed={showHidden} onClick={() => setShowHidden((v) => !v)}>{showHidden ? "Hide hidden" : `Show hidden (${hiddenCount})`}</Button>}
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus aria-hidden="true" />Add component</Button>
        </div>
      </div>

      {suggestions.length > 0 && (
        <section aria-labelledby="arch-sugg-h" className="rounded-xl border bg-card/85 p-3.5">
          <h4 id="arch-sugg-h" className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            Suggested from recent calls, notes and {CRM_LABEL} ({suggestions.length})
          </h4>
          <ul className="divide-y">
            {suggestions.map((s) => {
              const statusLabel = s.proposedStatus === "In use" ? "In use today" : s.proposedStatus;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 py-2 first:pt-0 last:pb-0 text-sm">
                  <span className={cn("size-2.5 shrink-0 rounded-full", KIND_DOT[s.entry.kind] ?? "bg-slate-400")} aria-hidden="true" />
                  <span className="font-semibold">{s.action === "update" ? "Update" : "Add"} {s.entry.title}</span>
                  <span className="text-muted-foreground">→ {statusLabel}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={s.evidence}>{s.evidence}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" className="h-7 gap-1 px-2.5 text-xs" disabled={applyingId === s.id} onClick={() => void applySuggestion(s)}>
                      <Check className="size-3.5" aria-hidden="true" />{applyingId === s.id ? "Applying…" : "Apply"}
                    </Button>
                    <Button size="icon" variant="ghost" className="size-7 text-muted-foreground" aria-label={`Dismiss ${s.entry.title} suggestion`} onClick={() => dismissSuggestion(s.id)}>
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={Server} title="No components yet" description="The weekly scan adds this account's platform services and the technologies named in your calls and notes." />
      ) : view === "diagram" ? (
        <figure className="space-y-3" aria-labelledby="arch-cap">
          <figcaption id="arch-cap" className="sr-only">Architecture flow from sources to AI, with security and infrastructure underneath. The List view has the same components in a table.</figcaption>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
            {KINDS.map((k) => <span key={k} className="inline-flex items-center gap-1.5"><span className={cn("h-3 w-1 rounded-sm border-l-4", KIND_STYLE[k])} />{KIND_LABEL[k] ?? k}</span>)}
            <span>Solid border: in use · dashed: planned · dotted: evaluating · struck through: retiring</span>
          </div>
          <div className="grid gap-2 lg:grid-cols-[repeat(6,minmax(0,1fr))]">
            {FLOW.map((f, i) => {
              const items = inLayer(f.layer);
              const Icon = f.icon;
              return (
                <section key={f.layer} aria-label={f.layer} className="relative rounded-lg border bg-muted/40 p-2">
                  <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"><Icon className="size-3.5" aria-hidden="true" />{f.layer}</h4>
                  <div className="space-y-1.5">
                    {items.length === 0 ? <p className="text-xs text-muted-foreground">None found</p> : items.map((c) => <Node key={c.ID} c={c} selected={sel === c.ID} onSelect={() => setSel(sel === c.ID ? undefined : c.ID)} />)}
                  </div>
                  {i < FLOW.length - 1 && <ArrowRight className="absolute top-3 -right-3.5 z-10 hidden size-5 rounded-full bg-background text-muted-foreground lg:block" aria-hidden="true" />}
                </section>
              );
            })}
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {BANDS.map((b) => {
              const items = inLayer(b.layer);
              const Icon = b.icon;
              return (
                <section key={b.layer} aria-label={b.layer} className="rounded-lg border bg-muted/40 p-2">
                  <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"><Icon className="size-3.5" aria-hidden="true" />{b.layer}</h4>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {items.length === 0 ? <p className="text-xs text-muted-foreground">None found</p> : items.map((c) => <Node key={c.ID} c={c} selected={sel === c.ID} onSelect={() => setSel(sel === c.ID ? undefined : c.ID)} />)}
                  </div>
                </section>
              );
            })}
          </div>
        </figure>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Component</TableHead><TableHead scope="col">Layer</TableHead><TableHead scope="col">Type</TableHead>
              <TableHead scope="col">Status</TableHead><TableHead scope="col" className="text-right">Usage / month</TableHead><TableHead scope="col">Alternative</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => (
              <TableRow key={c.ID} aria-selected={sel === c.ID}>
                <TableCell><button type="button" className="text-left font-medium underline-offset-4 hover:underline" onClick={() => setSel(c.ID)}>{c.Title}</button><div className="text-xs text-muted-foreground">{c.Vendor}</div></TableCell>
                <TableCell>{c.Layer}</TableCell>
                <TableCell className={KIND_TEXT[kindOf(c)]}>{KIND_LABEL[kindOf(c)] ?? kindOf(c)}</TableCell>
                <TableCell>{statusOf(c)}</TableCell>
                <TableCell className="text-right tabular-nums">{k$(c.MonthlyUsage)}</TableCell>
                <TableCell>{c.PlatformAlternative}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <PagerControls pager={list} prevLabel="Previous components" nextLabel="More components" />

      {selected && <Detail key={selected.ID} c={selected} onClose={() => { setSel(undefined); void list.query.refetch(); }} />}

      {rivals.length > 0 && (
        <section aria-labelledby="rivals-h" className="space-y-2">
          <h3 id="rivals-h" className="font-semibold">Competitive and legacy footprint ({rivals.length})</h3>
          <ul className="divide-y rounded-xl border bg-card">
            {rivals.map((c) => {
              const compare = safeUrl(c.CompareUrl) ?? safeUrl(c.DocsUrl);
              return (
                <li key={c.ID} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
                  <span className={cn("font-medium", KIND_TEXT[kindOf(c)])}>{c.Title}</span>
                  <span className="text-muted-foreground">{KIND_LABEL[kindOf(c)] ?? kindOf(c)} · {statusOf(c)}</span>
                  {c.PlatformAlternative && <span className="flex-1">→ {c.PlatformAlternative}</span>}
                  {compare && <a href={compare} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">Compare<ExternalLink className="size-3.5" aria-hidden="true" /><span className="sr-only">{c.Title} comparison (opens in a new tab)</span></a>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <AddComponent accountId={accountId} open={adding} onOpenChange={setAdding} onDone={() => void list.query.refetch()} />
    </div>
  );
}
