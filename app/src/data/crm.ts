import { safeUrl } from "@/lib/safe-url";
import { CRM_APP_ID, CRM_BASE_URL } from "@/data/owner";

// Configurable CRM record deep links (Dynamics 365 Sales by default when CRM_BASE_URL is configured).
// Only well-formed GUIDs and safe entity logical names become links.
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ENTITY = /^[a-z][a-z0-9_]{1,63}$/i;

export function crmUrl(entity?: string, id?: string): string | undefined {
  if (!CRM_BASE_URL || !entity || !id || !SAFE_ENTITY.test(entity.trim()) || !GUID.test(id.trim())) return undefined;
  const params = new URLSearchParams({ pagetype: "entityrecord", etn: entity.trim(), id: id.trim() });
  if (CRM_APP_ID) params.set("appid", CRM_APP_ID);
  return safeUrl(`${CRM_BASE_URL.replace(/\?$/, "")}?${params.toString()}`);
}
