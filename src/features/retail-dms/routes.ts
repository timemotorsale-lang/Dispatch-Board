export const RETAIL_DMS_HREF = "/retail";

export function retailDealEditor(id: string, section: "terms" | "documents" | "products" = "terms") {
  return "/crm-next/deals/start?" + new URLSearchParams({ draftId: id, section: section === "products" ? "terms" : section,
    ...(section === "products" ? { focus: "products" } : {}) });
}

export const RETAIL_FINANCE_PATHWAYS = {
  finance: "Dealer-arranged financing", "outside-finance-one-pay": "Outside financing", bhph: "Buy here, pay here",
} as const;

export const RETAIL_DMS_DESTINATIONS = {
  inventory: "/vehicles/inventory/units",
  customers: "/crm-next/customers",
  deals: "/crm-next/deals",
  paperwork: "/sales-documents",
  leads: "/crm-next/pipeline"
} as const;
