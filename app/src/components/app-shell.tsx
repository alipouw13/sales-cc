import { NavLink, Outlet, useLocation } from "react-router-dom";
import { motion } from "motion/react";
import { Compass } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { routes } from "@/routes";
import { SyncBar } from "@/components/sync-bar";
import { GlobalSearch } from "@/components/global-search";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { BookProvider, useBook, useBookScope } from "@/data/book";
import { APP_TITLE, SHOW_DEMO_SWITCH } from "@/data/owner";
import { BackgroundLayer, BackgroundPicker, BackgroundProvider, useBackground } from "@/components/app-background";

function DemoSwitch() {
  const { book, setBook } = useBook();
  const { hasDemoAccounts } = useBookScope();
  if (!SHOW_DEMO_SWITCH || (!hasDemoAccounts && book === "My book")) return null;
  return (
    <div className="mx-2 mb-2 flex items-center justify-between gap-3 rounded-lg border border-sidebar-border px-3 py-2">
      <Label htmlFor="demo-switch" className="text-sm leading-tight">Customer demo</Label>
      <Switch id="demo-switch" checked={book === "Customer demo"} onCheckedChange={(v) => setBook(v ? "Customer demo" : "My book")} />
    </div>
  );
}

export function AppShell() {
  return (
    <BookProvider>
      <BackgroundProvider>
        <Shell />
      </BackgroundProvider>
    </BookProvider>
  );
}

function Shell() {
  const { pathname } = useLocation();
  const nav = routes.filter((r) => r.label);
  const { intensity } = useBackground();
  const pictured = intensity !== "off";
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <BackgroundLayer />
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:outline-2 focus:outline-ring">
        Skip to content
      </a>
      <aside className={cn("flex shrink-0 flex-col border-b text-sidebar-foreground md:sticky md:top-0 md:h-screen md:w-60 md:border-r md:border-b-0", pictured ? "bg-sidebar/85 backdrop-blur-md" : "bg-sidebar")} >
        <div className="flex items-center gap-2.5 px-4 py-4">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"><Compass className="size-4" aria-hidden="true" /></span>
          <span className="flex-1 text-sm leading-tight font-semibold">{APP_TITLE}</span>
          <BackgroundPicker />
        </div>
        <div className="mx-2 mb-2"><GlobalSearch /></div>
        <DemoSwitch />
        <nav aria-label="Main" className="px-2 pb-2 md:flex-1">
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {nav.map((r) => {
              const Icon = r.icon;
              return (
                <li key={r.path}>
                  <NavLink
                    to={r.path}
                    end={r.path === "/"}
                    className={({ isActive }) =>
                      cn(
                        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm whitespace-nowrap outline-none hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring",
                        isActive && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
                      )
                    }
                  >
                    {Icon && <Icon className="size-4 shrink-0" aria-hidden="true" />}
                    {r.label}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>
      </aside>
      <main id="content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
        <SyncBar />
        <motion.div key={pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15, ease: "easeOut" }} className="flex-1">
          <Outlet />
        </motion.div>
      </main>
      <Toaster />
    </div>
  );
}

export default AppShell;
