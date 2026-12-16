import type { ReactElement } from "react";
import { Activity, Building2, CalendarDays, ClipboardCheck, LayoutDashboard, LineChart, ListChecks, Mail, Newspaper, Sparkles, TrendingUp, type LucideIcon } from "lucide-react";
import { FollowUpsPage } from "@/pages/follow-ups";
import { ImpactPage } from "@/pages/impact";
import { RepliesPage } from "@/pages/replies";
import { HomePage } from "@/pages/home";
import { AccountsPage } from "@/pages/accounts";
import { TasksPage } from "@/pages/tasks";
import { SuggestionsPage } from "@/pages/suggestions";
import { ConsumptionPage } from "@/pages/consumption";
import { CalendarPage } from "@/pages/calendar";
import { NewsPage } from "@/pages/news";
import { HealthPage } from "@/pages/health";

import { ACTIVITY_LABEL } from "@/data/owner";

export interface AppRoute {
  /** "/" is the index route; others are paths under the shell. */
  path: string;
  element: ReactElement;
  label?: string;
  icon?: LucideIcon;
}

export const routes: AppRoute[] = [
  { path: "/", element: <HomePage />, label: "Dashboard", icon: LayoutDashboard },
  { path: "/calendar", element: <CalendarPage />, label: "Calendar", icon: CalendarDays },
  { path: "/news", element: <NewsPage />, label: "News", icon: Newspaper },
  { path: "/accounts", element: <AccountsPage />, label: "Accounts", icon: Building2 },
  { path: "/consumption", element: <ConsumptionPage />, label: "Usage", icon: LineChart },
  { path: "/tasks", element: <TasksPage />, label: ACTIVITY_LABEL, icon: ClipboardCheck },
  { path: "/follow-ups", element: <FollowUpsPage />, label: "Follow-ups", icon: ListChecks },
  { path: "/replies", element: <RepliesPage />, label: "Email replies", icon: Mail },
  { path: "/impact", element: <ImpactPage />, label: "Weekly impact", icon: TrendingUp },
  { path: "/suggestions", element: <SuggestionsPage />, label: "Suggestions", icon: Sparkles },
  { path: "/health", element: <HealthPage />, label: "App health", icon: Activity },
];
