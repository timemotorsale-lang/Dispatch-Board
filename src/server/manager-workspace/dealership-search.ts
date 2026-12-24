import type { AuthenticatedUser } from "@/server/auth/store";
import { getPermittedWorkspaces } from "@/server/auth/navigation";
import { listVehicleRegistry } from "@/server/vehicle-registry/service";
import { searchRepairHistory } from "@/server/repair-order/history";
import { searchTasks } from "@/server/services/task-search";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { crmNextCustomer360Href } from "@/features/crm/crm-route-authority";
import { getUnifiedCrmCustomerList } from "@/server/services/unified-crm-customer-read-service";

export const SEARCH_LIMIT = 10;
export type SearchRecord = { id: string; title: string; detail: string; status?: string; href: string };
export type SearchGroup = {
  id: "repairs" | "vehicles" | "customers" | "tasks";
  label: string;
  records: SearchRecord[];
  hasMore: boolean;
  unavailable: boolean;
};

export function normalizeDealershipSearch(raw: unknown) {
  return typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
}

export async function searchDealership(actor: AuthenticatedUser, query: string): Promise<SearchGroup[]> {
  if (!actor.isActive || !getPermittedWorkspaces(actor).some(workspace => workspace.key === "MANAGEMENT")) {
    throw new Error("Management access required.");
  }
  const q = normalizeDealershipSearch(query);
  if (q.length < 2 || q.length > 100) return [];
  const group = async (id: SearchGroup["id"], label: string, load: () => Promise<{ records: SearchRecord[]; hasMore: boolean }>): Promise<SearchGroup> => {
    try {
      return { id, label, ...await load(), unavailable: false };
    } catch {
      // An inaccessible, disabled, or failed source is not an empty result.
      return { id, label, records: [], hasMore: false, unavailable: true };
    }
  };
  return Promise.all([
    group("repairs", "Repair orders & saved estimates", async () => {
      const result = await searchRepairHistory(actor, { query: q, pageSize: SEARCH_LIMIT, state: "ALL" });
      return {
        records: result.items.map(item => ({
          id: item.id, title: [item.number, item.vehicle].filter(Boolean).join(" · "),
          detail: [item.customer, item.title, item.stockNumber && `Stock #${item.stockNumber}`].filter(Boolean).join(" · "),
          status: item.status, href: item.href,
        })), hasMore: result.hasMore,
      };
    }),
    group("vehicles", "Vehicles", async () => {
      const result = await listVehicleRegistry(actor, { query: q, page: 1, pageSize: SEARCH_LIMIT });
      return {
        records: result.items.map(item => ({
          id: item.id, title: [item.year, item.make, item.model].filter(Boolean).join(" ") || item.vehicleNumber,
          detail: [item.vehicleNumber, item.stockNumber && `Stock #${item.stockNumber}`, item.vin].filter(Boolean).join(" · "),
          status: item.status, href: `/vehicles/registry?${new URLSearchParams({ query: q, vehicleId: item.id })}`,
        })), hasMore: result.total > result.items.length,
      };
    }),
    group("customers", "Customers", async () => {
      const crmNext = resolveCrmNextAccess(actor).allowed;
      const result = await getUnifiedCrmCustomerList(actor, { q, limit: SEARCH_LIMIT, status: "all" }, crmNext ? { readMode: "REVIEW" } : {});
      return {
        records: result.items.map(item => ({ id: item.id, title: item.displayName, detail: item.customerNumber, status: item.status, href: crmNext ? crmNextCustomer360Href(item.id) : item.sourceHref })),
        hasMore: result.page.hasMore,
      };
    }),
    group("tasks", "Tasks", async () => {
      const result = await searchTasks(actor, { query: q, limit: SEARCH_LIMIT + 1, literal: true });
      return {
        records: result.slice(0, SEARCH_LIMIT).map(item => ({
          id: item.id, title: item.title, detail: [item.assignedUserName, item.matchedOn].filter(Boolean).join(" · "),
          status: item.status, href: `/tasks/${encodeURIComponent(item.id)}`,
        })), hasMore: result.length > SEARCH_LIMIT,
      };
    }),
  ]);
}
