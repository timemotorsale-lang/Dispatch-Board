import { describe, expect, it } from "vitest";
import { ACTIVATION_BATCH_LIMIT, batchActivationBlock, parseActivationBatch } from "@/features/collections/domain/servicing-activation";

const row = { accountId: "account-1", basis: "a".repeat(64), contractReference: " signed agreement ", balanceReference: " ledger opening ", confirmed: true };
describe("servicing activation review", () => {
  it("requires independent evidence and explicit confirmation for every unique account", () => {
    expect(parseActivationBatch([row])).toEqual([{ ...row, contractReference: "signed agreement", balanceReference: "ledger opening" }]);
    for (const bad of [[], [row, row], [{ ...row, confirmed: false }], [{ ...row, balanceReference: " " }], [{ ...row, contractReference: "x".repeat(151) }], [{ ...row, basis: "stale" }], Array.from({ length: ACTIVATION_BATCH_LIMIT + 1 }, (_, i) => ({ ...row, accountId: `a${i}` }))]) expect(() => parseActivationBatch(bad)).toThrow();
  });
  it("holds closed, missing, standalone and protected cases out of batch activation", () => {
    expect(batchActivationBlock({ status: "CURRENT" }, [])).toBeNull();
    expect(batchActivationBlock({ status: "CURRENT", archivedAt: new Date() }, [])).toMatch(/closed/);
    expect(batchActivationBlock({ status: "CURRENT", missingFromImportAt: new Date() }, [])).toMatch(/missing/);
    expect(batchActivationBlock({ status: "CURRENT" }, [], true)).toMatch(/standalone/);
    for (const flag of ["BANKRUPTCY", "DECEASED", "DISPUTE"]) expect(batchActivationBlock({ status: "CURRENT" }, [flag])).toMatch(/hold/);
    expect(batchActivationBlock({ status: "REPO_ASSIGNED" }, [])).toMatch(/hold/);
  });
});
