export const RETAIL_DMS_HREF = "/retail";

export function retailDealEditor(id: string, section: "terms" | "documents" | "products" = "terms") {
  return "/crm-next/deals/start?" + new URLSearchParams({ draftId: id, section: section === "products" ? "terms" : section,
    ...(section === "products" ? { focus: "products" } : {}) });
}

export const RETAIL_FINANCE_PATHWAYS = {
  finance: "Dealer-arranged financing", "outside-finance-one-pay": "Outside financing", bhph: "Buy here, pay here",
} as const;

// Only paths with an existing, authoritative optional-products editor.
export const RETAIL_PRODUCT_PATHWAYS = ["bhph", "outside-finance-one-pay"] as const;

export function retailProductEditor(id: string, pathway: string): string | undefined {
  if (pathway === "bhph") return retailDealEditor(id, "products");
  if (pathway === "outside-finance-one-pay") return retailDealEditor(id, "terms") + "#outside-optional-products";
  return undefined;
}

export const RETAIL_DMS_DESTINATIONS = {
  inventory: "/vehicles/inventory/units",
  customers: "/crm-next/customers",
  deals: "/crm-next/deals",
  paperwork: "/sales-documents",
  leads: "/crm-next/pipeline",
  claims: "/vehicles/claims-desk"
} as const;

export type RetailDirectoryTool = { title: string; href: string; keywords?: readonly string[] };

export function matchesRetailTool(tool: RetailDirectoryTool, query: string): boolean {
  const searchable = [tool.title, ...(tool.keywords ?? [])].join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean).every(term => searchable.includes(term));
}
