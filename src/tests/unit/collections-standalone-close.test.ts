import { describe, expect, it } from "vitest";
import { buildStandaloneRegister, prepareStandaloneReview, type EvidenceEvent, type OpeningSummary } from "@/features/collections/domain/standalone-close";
const day = "2026-12-20";
const opening: OpeningSummary = { id: "a", reference: "signed-A", customer: "Example customer", status: "OPEN", attachedAccountId: null, contractDate: "2026-12-01", confirmationHash: "hash" };
const event = (id: string, overrides: Record<string, unknown> = {}): EvidenceEvent => ({ id, userId: "manager", recordedAt: `${day}T14:00:00.000Z`, after: { openingId: opening.id, type: "PAYMENT", amountCents: 20001, effectiveDate: day, reference: `ref-${id}`, evidence: "Observed evidence", reversesTransactionId: null, ...overrides } });
const input = { classifications: { one: "ZELLE" }, observations: { ZELLE: { received: "200.01", returned: "0" } }, confirmBlankZero: true, confirmReview: true, evidence: "Independent Zelle proof" };
describe("standalone daily evidence register", () => {
  it("uses effective date, includes independent open entries and excludes attached history", () => {
    const attached = { ...opening, id: "b", status: "ATTACHED", attachedAccountId: "imported" };
    const data = buildStandaloneRegister(day, [event("one"), event("two", { openingId: "b" }), event("prior", { effectiveDate: "2026-12-19" })], [opening, attached], day);
    expect(data.openRows.map(r => r.id)).toEqual(["one"]); expect(data.attachedRows.map(r => r.id)).toEqual(["two"]); expect(data.issues).toEqual([]);
    const changed = buildStandaloneRegister(day, [event("one")], [{ ...opening, status: "ATTACHED", attachedAccountId: "imported" }], day);
    expect(changed.openRows).toHaveLength(0); expect(changed.openingStates).not.toEqual(data.openingStates);
  });
  it("preserves prior-day reversal dependencies and flags duplicates and malformed links", () => {
    const p = event("payment", { effectiveDate: "2026-12-19" });
    const returned = event("return", { type: "RETURNED_PAYMENT", reversesTransactionId: p.id });
    const data = buildStandaloneRegister(day, [p, returned], [opening], day);
    expect(data.issues).toEqual([]); expect(data.related.map(r => r.id)).toEqual(["payment", "return"]);
    expect(buildStandaloneRegister(day, [returned], [opening], day).issues.join()).toContain("matching original");
    expect(buildStandaloneRegister(day, [p, returned, event("second", { type: "RETURNED_PAYMENT", reversesTransactionId: p.id })], [opening], day).issues.join()).toContain("more than once");
    expect(buildStandaloneRegister(day, [event("one"), event("two", { reference: " REF-ONE " })], [opening], day).issues.join()).toContain("duplicate source");
  });
  it("blocks undated, invalid and voided or dangling entries", () => {
    const data = buildStandaloneRegister(day, [event("invalid", { effectiveDate: "2026-02-30" }), event("zero", { amountCents: 0 }), event("dangling", { openingId: "unknown" })], [{ ...opening, status: "VOIDED" }], day);
    expect(data.issues).toHaveLength(3); expect(data.openRows).toHaveLength(0); expect(data.excludedRows.map(r => r.id)).toEqual(["dangling"]);
    expect(buildStandaloneRegister(day, [event("one")], [{ ...opening, status: "VOIDED" }], day).issues.join()).toContain("voided");
  });
  it("requires actual classification, exact tender amounts and confirmation", () => {
    const rows = buildStandaloneRegister(day, [event("one")], [opening], day).openRows;
    const reviewed = prepareStandaloneReview(rows, input);
    expect(reviewed.status).toBe("MATCHED"); expect(reviewed.comparison.find(r => r.tender === "ZELLE")).toMatchObject({ receivedCents: 20001, recordedReceivedCents: 20001, receivedDifferenceCents: 0 });
    expect(() => prepareStandaloneReview(rows, { ...input, classifications: {} })).toThrow("Classify");
    expect(() => prepareStandaloneReview(rows, { ...input, confirmBlankZero: false })).toThrow("exact dollars");
    expect(() => prepareStandaloneReview(rows, { ...input, confirmReview: false })).toThrow("Confirm");
    expect(() => prepareStandaloneReview(rows, { ...input, observations: { ZELLE: { received: "200.001", returned: "0" } } })).toThrow("exact dollars");
    expect(() => prepareStandaloneReview(rows, { ...input, observations: {} })).toThrow("discrepancy");
    expect(prepareStandaloneReview(rows, { ...input, observations: {}, note: "Check source report" }).status).toBe("DIFFERENCES");
  });
  it("does not infer or offset gross returns with received amounts", () => {
    const rows = buildStandaloneRegister(day, [event("one"), event("return", { type: "RETURNED_PAYMENT", reversesTransactionId: "one" })], [opening], day).openRows;
    const review = prepareStandaloneReview(rows, { ...input, classifications: { one: "CHECK", return: "CHECK" }, observations: {}, note: "Both separate reports are missing" });
    expect(review.comparison.find(c => c.tender === "CHECK")).toMatchObject({ recordedReceivedCents: 20001, recordedReturnedCents: 20001, receivedDifferenceCents: -20001, returnedDifferenceCents: -20001 }); expect(review.status).toBe("DIFFERENCES");
  });
  it("fails closed instead of truncating oversized days", () => {
    expect(() => buildStandaloneRegister(day, Array.from({ length: 501 }, (_, i) => event(String(i))), [opening], day)).toThrow("no partial totals");
  });
});
