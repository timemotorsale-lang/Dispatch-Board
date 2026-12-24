import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

export type VendorCostCandidate = {
  status: "AVAILABLE" | "UNAVAILABLE";
  cents: number | null;
  reference: string;
  detail: string;
  sources?: {id:string;kind:string;label:string}[];
};

type Review = {
  id: string;
  organizationId: string;
  vendorId: string;
  workJobId: string;
  vehicleId: string | null;
  repairOrderId: string | null;
  identityBasis: string;
  accepted: boolean;
  approvedAmountCents: number;
  evidenceReference: string;
  scopeSnapshot: unknown;
  version: number;
  reviewedAt: Date;
};
type Work = {
  id: string;
  organizationId: string;
  vendorId: string;
  vehicleReference: string;
  workType: string;
  workDescription: string | null;
  serviceDate: Date;
  amount: { toString(): string } | null;
  status: string;
};
type Line = {
  id: string;
  organizationId: string;
  vendorId: string;
  documentId: string;
  workJobId: string | null;
  amountCents: number;
  purchaseItem: string | null;
  purchaseAccount: string | null;
};
type Bill = {
  id: string;
  organizationId: string;
  vendorId: string;
  number?: string;
  direction: string;
  kind: string;
  status: string;
  amountCents: number;
  taxCents: number;
  approvedById: string | null;
  sourceReference: string;
  issueDate: Date;
  createdAt: Date;
  version: number;
  lines: Line[];
  // Reader selects only potentially ambiguous allocations (e.g. credits).
  allocations: { id: string }[];
};

const limit = 100;
const supportedCents = 100_000_000;
const unavailable = (detail: string): VendorCostCandidate => ({ status: "UNAVAILABLE", cents: null, reference: "", detail });
const positive = (cents: number) => Number.isSafeInteger(cents) && cents > 0;
const validDate = (value: Date, now: Date) => Number.isFinite(value.getTime()) && value <= now;
const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
const canonical = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return v;
};
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
function workSnapshot(job: Work) {
  return {
    vehicleReference: job.vehicleReference,
    workType: job.workType,
    workDescription: job.workDescription,
    serviceDate: job.serviceDate.toISOString().slice(0, 10),
    amount: job.amount?.toString() ?? null,
  };
}

/** Evidence aid only. Requires a current, exact accepted work allocation; not a payment or accounting posting. */
export function vendorCostCandidate(input: {
  organizationId: string;
  repairOrderId: string;
  vehicleId: string | null;
  now: Date;
  reviews: Review[];
  jobs: Work[];
  documents: Bill[];
}): VendorCostCandidate {
  const { organizationId, repairOrderId, vehicleId, now, reviews, jobs, documents } = input;
  try {
    if (!vehicleId || !reviews.length) return unavailable("No exact vendor work review is linked to this repair order. Confirm actual vendor costs manually.");
    if (reviews.length > limit || jobs.length > limit || documents.length > limit) return unavailable("The linked vendor records exceed the review limit. Reconcile the vendor ledger manually.");
    const byJob = new Map<string, Review>();
    const jobRecords = new Map(jobs.map(job => [job.id, job]));
    if (jobRecords.size !== jobs.length) return unavailable("Duplicate work-ticket evidence requires review.");
    for (const review of reviews) {
      const job = jobRecords.get(review.workJobId);
      if (byJob.has(review.workJobId) || review.organizationId !== organizationId || review.repairOrderId !== repairOrderId || review.vehicleId !== vehicleId || review.identityBasis !== "REGISTRY" ||
          !review.accepted || !text(review.evidenceReference) || !positive(review.approvedAmountCents) || !validDate(review.reviewedAt, now) ||
          !job || job.organizationId !== organizationId || job.vendorId !== review.vendorId || job.status === "CANCELLED" ||
          !validDate(job.serviceDate, now) || digest(review.scopeSnapshot) !== digest(workSnapshot(job))) {
        return unavailable("Linked work is unmatched, unaccepted or changed since review. Confirm vendor work and its approved scope.");
      }
      byJob.set(review.workJobId, review);
    }

    const sums = new Map<string, number>();
    const matched: { documentId: string; version: number; lineId: string; reviewId: string; reviewVersion: number; cents: number }[] = [];
    const seenDocs = new Set<string>();
    const seenLines = new Set<string>();
    let total = 0;
    for (const bill of documents) {
      if (bill.organizationId !== organizationId || bill.direction !== "PAYABLE") return unavailable("Vendor invoice identity requires review.");
      if (bill.status === "VOID") continue; // Voided drafts do not represent incurred cost.
      if (seenDocs.has(bill.id) || bill.kind !== "INVOICE" || bill.status !== "POSTED" || !text(bill.approvedById) || !text(bill.sourceReference) ||
          bill.taxCents !== 0 || bill.allocations.length > 0 || !validDate(bill.issueDate, now) || !validDate(bill.createdAt, now) || !positive(bill.amountCents) ||
          !bill.lines.length || bill.lines.length > limit) {
        return unavailable("Linked invoices include unposted, disputed, adjusted, taxed or incomplete evidence. Reconcile the vendor amounts manually.");
      }
      seenDocs.add(bill.id);
      if (bill.lines.some(line => line.documentId !== bill.id || line.organizationId !== organizationId || line.vendorId !== bill.vendorId ||
        !positive(line.amountCents) || !text(line.workJobId)) ||
        bill.lines.reduce((sum, line) => sum + line.amountCents, 0) !== bill.amountCents) {
        return unavailable("Invoice lines do not fully reconcile to identified work and the invoice amount.");
      }
      let matchedAny = false;
      for (const line of bill.lines) {
        if (seenLines.has(line.id)) return unavailable("Duplicate invoice-line evidence requires review.");
        seenLines.add(line.id);
        const review = line.workJobId ? byJob.get(line.workJobId) : undefined;
        if (!review) continue; // Other explicitly identified work is not charged to this order.
        if (review.vendorId !== bill.vendorId) return unavailable("Invoice and work-ticket vendor identity do not agree.");
        if (line.purchaseItem && !["repair", "detailing", "towing"].includes(line.purchaseItem) ||
          line.purchaseAccount && line.purchaseAccount !== "5100") {
          return unavailable("Matched invoices include non-service purchase categories. Split service and parts costs manually to avoid double counting.");
        }
        matchedAny = true;
        const jobTotal = (sums.get(review.workJobId) ?? 0) + line.amountCents;
        if (jobTotal > review.approvedAmountCents) return unavailable("The total billed for linked work exceeds the approved work amount.");
        sums.set(review.workJobId, jobTotal);
        total += line.amountCents;
        if (total > supportedCents) return unavailable("The linked invoice total exceeds the supported cost amount.");
        matched.push({ documentId: bill.id, version: bill.version, lineId: line.id, reviewId: review.id, reviewVersion: review.version, cents: line.amountCents });
      }
      if (!matchedAny) return unavailable("Invoice lines do not match the repair order's accepted work tickets.");
    }
    if (!matched.length || [...byJob.keys()].some(jobId => !sums.has(jobId))) return unavailable("Accepted linked vendor work is missing a posted payable invoice. Confirm all vendor charges manually.");
    // A stable letter-only evidence token excludes raw vendor text, bank IDs and
    // other private references, and fits the existing 300-character review field.
    matched.sort((a, b) => a.lineId.localeCompare(b.lineId));
    const fingerprint = digest(matched).slice(0, 24).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
    return {
      status: "AVAILABLE",
      cents: total,
      reference: "Vendor billing: matched posted invoice set " + fingerprint,
      sources: [...seenDocs].sort().map(id=>{
        const bill=documents.find(d=>d.id===id)!;
        const safe=bill.number&&bill.number.length<=80&&!/[\x00-\x1f]/.test(bill.number)&&!/(?:\d[ -]?){13,19}/.test(bill.number)?bill.number.trim():null;
        return {id,kind:"VENDOR_INVOICE",label:safe?"Invoice "+safe:"Vendor invoice "+id};
      }),
      detail: matched.length + " linked line(s) on " + seenDocs.size + " posted payable invoice(s). Receipt/payment allocations are not added; disputed bills, ambiguous credits, tax and known non-service categories are blocked. Confirm the invoices, separate any embedded parts and other expenses, and prevent duplicate allocation before saving.",
    };
  } catch {
    return unavailable("Vendor source records are not valid enough to prepare a candidate. Confirm actual vendor expenses manually.");
  }
}

export async function readVendorCostCandidate(tx: Prisma.TransactionClient, org: string, repairOrderId: string, vehicleId: string | null, now: Date): Promise<VendorCostCandidate> {
  if (!vehicleId) return unavailable("Registry vehicle identity is unavailable; verify vendor costs manually.");
  const reviews = await tx.vendorBillingWorkReview.findMany({
    where: { organizationId: org, repairOrderId },
    take: limit + 1,
    select: { id: true, organizationId: true, vendorId: true, workJobId: true, repairOrderId: true, vehicleId: true, identityBasis: true, accepted: true, approvedAmountCents: true, evidenceReference: true, scopeSnapshot: true, version: true, reviewedAt: true },
  });
  if (!reviews.length || reviews.length > limit) return vendorCostCandidate({ organizationId: org, repairOrderId, vehicleId, now, reviews, jobs: [], documents: [] });
  const workIds = [...new Set(reviews.map(review => review.workJobId))];
  const jobs = await tx.vendorWorkJob.findMany({
    where: { organizationId: org, id: { in: workIds } },
    take: limit + 1,
    select: { id: true, organizationId: true, vendorId: true, vehicleReference: true, workType: true, workDescription: true, serviceDate: true, amount: true, status: true },
  });
  const documents = await tx.vendorBillingDocument.findMany({
    where: { organizationId: org, direction: "PAYABLE", status: { not: "VOID" }, lines: { some: { organizationId: org, workJobId: { in: workIds } } } },
    take: limit + 1,
    select: {
      id: true, organizationId: true, vendorId: true, number:true, direction: true, kind: true, status: true,
      amountCents: true, taxCents: true, approvedById: true, issueDate: true, createdAt: true,
      sourceReference: true, version: true,
      lines: { take: limit + 1, select: { id: true, organizationId: true, vendorId: true, documentId: true, workJobId: true, amountCents: true, purchaseItem: true, purchaseAccount: true } },
      allocations: { where: { settlement: { kind: { notIn: ["PAYMENT", "OFFSET"] } } }, take: 1, select: { id: true } },
    },
  });
  return vendorCostCandidate({ organizationId: org, repairOrderId, vehicleId, now, reviews, jobs, documents });
}
