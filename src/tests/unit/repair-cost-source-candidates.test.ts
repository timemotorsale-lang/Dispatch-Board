import { describe, expect, it } from "vitest";
import { vendorCostCandidate } from "@/server/diagnostics/repair-cost-source-candidates";

const now = new Date("2026-12-23T23:00:00Z");
const date = new Date("2026-12-21T00:00:00Z");

function fixture(): Parameters<typeof vendorCostCandidate>[0] {
  return {
    organizationId: "org", repairOrderId: "ro", vehicleId: "vehicle", now,
    reviews: [{
      id: "review", organizationId: "org", vendorId: "vendor", repairOrderId: "ro", vehicleId: "vehicle",
      workJobId: "job", identityBasis: "REGISTRY", accepted: true, approvedAmountCents: 15000,
      evidenceReference: "Accepted by manager", scopeSnapshot: { vehicleReference: "vehicle ref", workType: "labor", workDescription: null, serviceDate: "2026-12-21", amount: "150" },
      version: 2, reviewedAt: date,
    }],
    jobs: [{
      id: "job", organizationId: "org", vendorId: "vendor", vehicleReference: "vehicle ref",
      workType: "labor", workDescription: null, serviceDate: date, amount: "150", status: "INVOICED",
    }],
    documents: [{
      id: "bill", organizationId: "org", vendorId: "vendor", direction: "PAYABLE", kind: "INVOICE",
      status: "POSTED", amountCents: 17000, taxCents: 0, approvedById: "manager",
      sourceReference: "sensitive external raw invoice reference 1234567890123456789", issueDate: date, createdAt: date,
      version: 3, allocations: [],
      lines: [
        { id: "line", documentId: "bill", organizationId: "org", vendorId: "vendor", workJobId: "job", amountCents: 12000, purchaseItem: "repair", purchaseAccount: "5100" },
        { id: "other", documentId: "bill", organizationId: "org", vendorId: "vendor", workJobId: "other-order-job", amountCents: 5000, purchaseItem: "repair", purchaseAccount: "5100" },
      ],
    }],
  };
}
describe("repair cost vendor evidence candidate", () => {
  it("captures only exact identified work on posted payable invoices and excludes raw references", () => {
    const input = fixture(), candidate = vendorCostCandidate(input);
    expect(candidate.status).toBe("AVAILABLE");
    expect(candidate.cents).toBe(12000);
    expect(candidate.reference).toMatch(/^Vendor billing: matched posted invoice set [a-p]{24}$/);
    expect(candidate.reference).not.toContain("123456");
    expect(candidate.reference.length).toBeLessThanOrEqual(300);
    input.documents[0].lines.reverse();
    expect(vendorCostCandidate(input).reference).toBe(candidate.reference);
    input.reviews[0].version++;
    expect(vendorCostCandidate(input).reference).not.toBe(candidate.reference);
  });
  it("does not infer zero when no exact records or no billed work exist", () => {
    const missing = fixture(); missing.reviews = [];
    const unbilled = fixture(); unbilled.documents = [];
    for (const input of [missing, unbilled]) expect(vendorCostCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null });
  });
  it("rejects cross-tenant, wrong vehicle, wrong order, changed scope, stale or unaccepted work", () => {
    for (const mutate of [
      (x: ReturnType<typeof fixture>) => { x.reviews[0].organizationId = "other"; },
      (x: ReturnType<typeof fixture>) => { x.reviews[0].vehicleId = "other"; },
      (x: ReturnType<typeof fixture>) => { x.reviews[0].repairOrderId = "other"; },
      (x: ReturnType<typeof fixture>) => { x.reviews[0].identityBasis = "INVOICE_REFERENCE"; },
      (x: ReturnType<typeof fixture>) => { x.reviews[0].accepted = false; },
      (x: ReturnType<typeof fixture>) => { x.jobs[0].workDescription = "changed"; },
      (x: ReturnType<typeof fixture>) => { x.jobs[0].vendorId = "other"; },
      (x: ReturnType<typeof fixture>) => { x.jobs[0].status = "CANCELLED"; },
    ]) {
      const input = fixture(); mutate(input);
      expect(vendorCostCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null });
    }
  });
  it("blocks draft/disputed/receivable/adjusted/taxed/mismatched bills", () => {
    for (const mutate of [
      (x: ReturnType<typeof fixture>) => { x.documents[0].status = "DRAFT"; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].status = "DISPUTED"; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].direction = "RECEIVABLE"; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].kind = "OPENING_BALANCE"; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].allocations = [{ id: "credit-or-reversal" }]; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].taxCents = 100; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].approvedById = null; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].sourceReference = ""; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].amountCents++; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].lines[1].workJobId = null; },
      (x: ReturnType<typeof fixture>) => { x.documents[0].createdAt = new Date("2027-01-01"); },
    ]) {
      const input = fixture(); mutate(input);
      expect(vendorCostCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null });
    }
  });
  it("refuses duplicate or over-approved billed scope, and excludes mixed non-service purchases", () => {
    const dup = fixture(); dup.documents.push(dup.documents[0]);
    const over = fixture(); over.reviews[0].approvedAmountCents = 10000;
    const parts = fixture(); parts.documents[0].lines[0].purchaseItem = "parts";
    const overhead = fixture(); overhead.documents[0].lines[0].purchaseAccount = "5900";
    for (const input of [dup, over, parts, overhead]) expect(vendorCostCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null });
  });
  it("blocks over-limit searches instead of supplying partial totals", () => {
    const input = fixture(); input.documents = Array(101).fill(input.documents[0]);
    expect(vendorCostCandidate(input)).toMatchObject({ status: "UNAVAILABLE", cents: null });
  });
});
