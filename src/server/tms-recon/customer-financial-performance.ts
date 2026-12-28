import type { PerformanceDetail, PerformanceMetric, PerformanceOrder } from "./performance-domain";

/** Values originate exclusively from the reconciled, closed-RO cost report.
 * A verified cost review may record a loss, and zero is a valid explicit amount. */
export type CustomerFinancialEvidence = { id: string; net: number | null; actual: { status: string; review: { totalCents: number; contribution: number | null } | null } };
const known = (v: number | null | undefined): v is number => typeof v === "number" && Number.isSafeInteger(v);
export function projectCustomerFinancialMetrics(orders: PerformanceOrder[], evidence: readonly CustomerFinancialEvidence[] | null, locationIds: ReadonlySet<string>, from: Date, to: Date): PerformanceMetric[] {
  const candidates = [...new Map(orders.map(o => [o.id, o])).values()].filter(o => o.origin === "CUSTOMER_REPAIR" && o.approvalIdentityVerified === true && locationIds.has(o.locationId) && o.stage === "CLOSED" && o.operatingState === "CLOSED" && o.closedAt && o.closedAt >= from && o.closedAt < to);
  const byOrder = new Map<string, CustomerFinancialEvidence>(), duplicates = new Set<string>();
  for (const row of evidence ?? []) {
    if (byOrder.has(row.id)) duplicates.add(row.id);
    byOrder.set(row.id,row);
  }
  for (const id of duplicates) byOrder.delete(id);
  const specs = [
    { key: "customer-net-billed", label: "Net customer invoice value", description: "Reconciled native invoices after discounts and credits, excluding tax; one settled invoice per closed RO. Not cash receipts or accounting revenue recognition.", value: (r: CustomerFinancialEvidence | undefined) => known(r?.net) && r.net >= 0 ? r.net : null },
    { key: "customer-average-ro", label: "Average RO value", description: "Net reconciled invoice value divided by eligible closed customer ROs with verified invoice evidence. Missing invoices are excluded, not treated as zero.", mean: true, value: (r: CustomerFinancialEvidence | undefined) => known(r?.net) && r.net >= 0 ? r.net : null },
    { key: "customer-reviewed-direct-cost", label: "Reviewed actual direct cost", description: "Direct labor, consumed parts, outside vendor and other direct costs from current, attested cost reviews. Warranty is a subset, not an additional cost.", value: (r: CustomerFinancialEvidence | undefined) => r?.actual.status === "VERIFIED" && known(r.actual.review?.totalCents) && r.actual.review.totalCents >= 0 ? r.actual.review.totalCents : null },
    { key: "customer-gross-profit", label: "Gross profit (direct contribution)", description: "Net reconciled invoice value minus all attested direct costs for matching verified ROs, including losses. Not accounting gross profit or net income; overhead and tax excluded. No estimated labor rate or unreviewed cost is substituted.", value: (r: CustomerFinancialEvidence | undefined) => r?.actual.status === "VERIFIED" && known(r.net) && r.net >= 0 && known(r.actual.review?.totalCents) && r.actual.review.totalCents >= 0 && known(r.actual.review.contribution) && r.actual.review.contribution === r.net - r.actual.review.totalCents ? r.actual.review.contribution : null },
  ];
  return specs.map(spec => {
    const details: PerformanceDetail[] = candidates.map(o => {
      const row = byOrder.get(o.id), value = spec.value(row);
      return { id:o.id,targetId:o.id,kind:"ORDER",reference:o.reference,label:o.label,location:o.location,track:"CUSTOMER_REPAIR",when:o.closedAt!.toISOString(),value,note: value === null ? evidence === null ? "Financial evidence limit reached; narrow scope" : "Missing, stale or unreconciled evidence" : "Canonical closed-RO financial evidence" };
    });
    const values=details.flatMap(d=>d.value===null?[]:[d.value]);
    const total=values.reduce((sum,v)=>sum+v,0);
    return {key:spec.key,label:spec.label,unit:"USD_CENTS",value:values.length&&Number.isSafeInteger(total)?spec.mean?total/values.length:total:null,eligible:details.length,verified:values.length,recordCount:details.length,details,description:spec.description+" Closure-period cohort; current reconciled evidence as of report refresh."} satisfies PerformanceMetric;
  });
}
