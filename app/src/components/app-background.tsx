import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ImageIcon, ImageUp, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import mountains from "@/assets/snowy-mountains.jpg";

export type Intensity = "off" | "subtle" | "balanced" | "vivid";
const KEY_IMG = "se-command-center.bg.image";
const KEY_INT = "se-command-center.bg.intensity";
const MAX_BYTES = 3 * 1024 * 1024;

const LEVELS: { value: Intensity; label: string; hint: string }[] = [
  { value: "subtle", label: "Subtle", hint: "A hint of the picture" },
  { value: "balanced", label: "Balanced", hint: "Visible, still calm" },
  { value: "vivid", label: "Vivid", hint: "More picture, less page" },
  { value: "off", label: "Off", hint: "Plain background" },
];
/** How much of the page color sits over the picture (higher = calmer, easier to read). */
const VEIL: Record<Exclude<Intensity, "off">, string> = { subtle: "opacity-[0.9]", balanced: "opacity-[0.76]", vivid: "opacity-[0.58]" };

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

type Ctx = { image: string; custom: boolean; intensity: Intensity; setIntensity: (v: Intensity) => void; setCustom: (dataUrl: string | null) => Promise<boolean> };
const BgContext = createContext<Ctx | null>(null);

export function BackgroundProvider({ children }: { children: ReactNode }) {
  const [customImg, setCustomImg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadImage().then((v) => live && setCustomImg(v)).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const [intensity, setIntensityState] = useState<Intensity>(() => {
    const v = read(KEY_INT);
    return v === "off" || v === "subtle" || v === "vivid" ? v : "balanced";
  });
  const setIntensity = useCallback((v: Intensity) => {
    setIntensityState(v);
    try {
      localStorage.setItem(KEY_INT, v);
    } catch {
      /* storage unavailable: keep the in-memory choice */
    }
  }, []);
  const setCustom = useCallback(async (dataUrl: string | null) => {
    try {
      await saveImage(dataUrl);
    } catch {
      if (dataUrl) return false;
    }
    setCustomImg(dataUrl);
    return true;
  }, []);
  const value = useMemo(() => ({ image: customImg ?? mountains, custom: !!customImg, intensity, setIntensity, setCustom }), [customImg, intensity, setIntensity, setCustom]);
  return <BgContext.Provider value={value}>{children}</BgContext.Provider>;
}

export function useBackground() {
  const ctx = useContext(BgContext);
  if (!ctx) throw new Error("useBackground must be used inside BackgroundProvider");
  return ctx;
}

/** The picture behind the whole app, softened by a veil of the page color. Hidden in high-contrast mode. */
export function BackgroundLayer() {
  const { image, intensity } = useBackground();
  if (intensity === "off") return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden forced-colors:hidden">
      <img src={image} alt="" className="size-full object-cover dark:brightness-[0.55]" />
      <div className={cn("absolute inset-0 bg-background", VEIL[intensity])} />
    </div>
  );
}

/** Read a picked picture as a data URL (the only image source the published app allows). */
function toDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

// The picture is kept in this browser's IndexedDB (localStorage is too small for a 3 MB photo).
const DB = "se-command-center";
const STORE = "background";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = run(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const loadImage = () => idb<unknown>("readonly", (s) => s.get(KEY_IMG)).then((v) => (typeof v === "string" && v.startsWith("data:image/") ? v : null));
const saveImage = (v: string | null) => (v ? idb<IDBValidKey>("readwrite", (s) => s.put(v, KEY_IMG)) : idb<undefined>("readwrite", (s) => s.delete(KEY_IMG)));

/** Sidebar button that opens the background picker. */
export function BackgroundPicker({ className }: { className?: string }) {
  const { image, custom, intensity, setIntensity, setCustom } = useBackground();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onFile = async (file?: File) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return void toast.error("Pick a JPG, PNG or WebP picture.");
    if (file.size > MAX_BYTES) return void toast.error("That picture is over 3 MB. Pick a smaller one.");
    setBusy(true);
    try {
      const url = await toDataUrl(file);
      if (!(await setCustom(url))) return void toast.error("This device has no room to save that picture. Try a smaller one.");
      if (intensity === "off") setIntensity("balanced");
      toast.success("Background updated");
    } catch {
      toast.error("Couldn't read that picture. Try another one.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon" variant="ghost" className={cn("size-8 text-sidebar-foreground", className)} aria-label="Background picture">
          <ImageIcon className="size-4" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" className="w-72 space-y-3">
        <div>
          <h2 className="text-sm font-semibold">Background</h2>
          <p className="text-xs text-muted-foreground">Saved on this device only. JPG, PNG or WebP up to 3 MB.</p>
        </div>
        <img src={image} alt={custom ? "Your background picture" : "Snowy mountains at dawn"} className="aspect-video w-full rounded-md border object-cover" />
        <div className="flex gap-2">
          <input ref={fileRef} id="bg-file" type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
          <Button size="sm" variant="secondary" className="flex-1" disabled={busy} onClick={() => fileRef.current?.click()}>
            <ImageUp aria-hidden="true" />{busy ? "Saving…" : "Change image"}
          </Button>
          {custom && (
            <Button size="sm" variant="outline" onClick={() => void setCustom(null)} aria-label="Back to the snowy mountains">
              <RotateCcw aria-hidden="true" />Reset
            </Button>
          )}
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium">Intensity</legend>
          <RadioGroup value={intensity} onValueChange={(v) => setIntensity(v as Intensity)} className="gap-1.5">
            {LEVELS.map((l) => (
              <div key={l.value} className="flex items-center gap-2">
                <RadioGroupItem id={`bg-${l.value}`} value={l.value} />
                <Label htmlFor={`bg-${l.value}`} className="text-sm font-normal">
                  <span className="font-medium">{l.label}</span>
                  <span className="text-xs text-muted-foreground">· {l.hint}</span>
                </Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}
