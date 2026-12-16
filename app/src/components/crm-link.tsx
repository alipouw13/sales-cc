import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { crmUrl } from "@/data/crm";
import { CRM_LABEL } from "@/data/owner";

/** Opens the record in the configured CRM in a new tab; renders plain text when CRM_BASE_URL or record ID is unset. */
export function CrmLink({
  entity,
  id,
  children,
  className,
  label = `Open in ${CRM_LABEL}`,
}: {
  entity?: string;
  id?: string;
  children?: ReactNode;
  className?: string;
  label?: string;
}) {
  const href = crmUrl(entity, id);
  if (!href) return children ? <>{children}</> : null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("inline-flex items-center gap-1 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring", className)}
    >
      {children ?? label}
      <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens {CRM_LABEL} in a new tab)</span>
    </a>
  );
}
