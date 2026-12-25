import { describe, expect, it } from "vitest";

import { buildPreview, COMPARED_FIELDS, toImportRecord, type ExistingAccount } from "@/features/collections/import/preview";

const record = toImportRecord({ rowNumber: 2, values: {
  externalAccountId: "A1", buyerName: "Synthetic Buyer", stockNumber: "ST1",
  dealNumber: "D1", totalBalanceCents: 10000, amountDueCents: 500, daysPastDue: 2,
  principalCents: 9900, interestCents: 100, paymentAmountCents: 500,
  dmsInsuranceStatus: "VERIFIED", dmsAutopayStatus: "OFF"
} }, 5);

const existing: ExistingAccount = {
  id: "account-1", externalAccountId: "A1", customerId: "c1", vehicleId: "v1", closed: false,
  previouslyReported: true, sourceSnapshotId: "snapshot-1",
  latest: Object.fromEntries(COMPARED_FIELDS.map(field => [field, record[field]]))
};

describe("incremental source preview", () => {
  it("distinguishes every persisted source field from unchanged and derived fields", () => {
    const result = buildPreview({ records: [{ ...record, rowNumber: 8 }], existing: [existing], matches: new Map(), errorCount: 0 });
    expect(result.summary).toMatchObject({ unchanged: 1, updated: 0 });
    expect(result.rows[0].changedFields).toEqual([]);
    const changed = buildPreview({ records: [{ ...record, principalCents: 9800, interestCents: 200, downCents: 100, creditCents: 100, paymentAmountCents: 600, dmsInsuranceStatus: "EXPIRED" }], existing: [existing], matches: new Map(), errorCount: 0 });
    expect(changed.rows[0].changedFields).toEqual(expect.arrayContaining(["principalCents", "interestCents", "downCents", "creditCents", "paymentAmountCents", "dmsInsuranceStatus"]));
    expect(changed.summary).toMatchObject({ unchanged: 0, updated: 1 });
  });

  it("flags identity evidence changes despite existing links, without changing link ownership", () => {
    const result = buildPreview({ records: [{ ...record, buyerName: "Changed name", stockNumber: "ST2" }], existing: [existing], matches: new Map([["A1", { vehicleId: "v2", suggestedCustomerId: "c2", suggestionSource: "VEHICLE" }]]), errorCount: 0 });
    expect(result.rows[0]).toMatchObject({ accountId: existing.id, needsReview: true, change: "UPDATED" });
    expect(result.rows[0].reviewReasons.join(" ")).toMatch(/customer link.*vehicle.*link will not be replaced.*Financial confirmation blocked/);
    const formatting = buildPreview({ records: [{ ...record, buyerName: "BUYER, SYNTHETIC" }], existing: [existing], matches: new Map(), errorCount: 0 });
    expect(formatting.rows[0].reviewReasons.join(" ")).not.toMatch(/Financial confirmation blocked/);
    const ownership = buildPreview({ records: [record], existing: [existing], matches: new Map([["A1", { vehicleId: "v1", suggestedCustomerId: "new-owner", suggestionSource: "VEHICLE" }]]), errorCount: 0 });
    expect(ownership.rows[0]).toMatchObject({ change: "UNCHANGED", needsReview: true, identityConflict: false });
    expect(ownership.rows[0].reviewReasons.join(" ")).toMatch(/owner conflicts with the confirmed customer/);
  });

  it("preserves missing semantics for local-only and closed accounts and counts a return as updated", () => {
    const result = buildPreview({
      records: [record],
      existing: [
        { ...existing, missingFromImport: true },
        { ...existing, id: "missing", externalAccountId: "A2" },
        { ...existing, id: "local", externalAccountId: "LOCAL", previouslyReported: false },
        { ...existing, id: "closed", externalAccountId: "CLOSED", closed: true },
        { ...existing, id: "archive", externalAccountId: "ARCHIVE", archived: true },
      ],
      matches: new Map(), errorCount: 0
    });
    expect(result.rows[0].changedFields).toEqual(["returnedToSourceReport"]);
    expect(result.summary).toMatchObject({ updated: 1, unchanged: 0, missing: 1 });
    expect(result.missing.map(account => account.id)).toEqual(["missing"]);
  });
});
