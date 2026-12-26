import { describe, expect, it } from "vitest";
import { forgetPrintedDiagnosticFee, readPrintedDiagnosticFee, rememberPrintedDiagnosticFee } from "@/features/inventory/customer-repair-authorization-draft";

function storageFixture() {
  const data = new Map<string, string>();
  return { data, storage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } } };
}

const now = 1_000_000_000;
describe("printed diagnostic fee recovery", () => {
  it("recovers the exact fee only for the printed repair order and revision, without storing authorization or customer details", () => {
    const { storage, data } = storageFixture();
    rememberPrintedDiagnosticFee(storage, "order-1", 3, " 125.07 ", now);
    expect(readPrintedDiagnosticFee(storage, "order-1", 3, now + 10)).toBe("125.07");
    expect(readPrintedDiagnosticFee(storage, "order-2", 3, now + 10)).toBeNull();
    expect(readPrintedDiagnosticFee(storage, "order-1", 4, now + 10)).toBeNull();
    expect([...data.values()].map(value => JSON.parse(value))).toEqual([{ version: 3, fee: "125.07", printedAt: now }]);
  });
  it("rejects expired, malformed, future, and invalid fee drafts", () => {
    const { storage } = storageFixture();
    rememberPrintedDiagnosticFee(storage, "order-1", 1, "-5", now);
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now)).toBeNull();
    rememberPrintedDiagnosticFee(storage, "order-1", 1, "0", now);
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now)).toBe("0");
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now - 1)).toBeNull();
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now + 60 * 60 * 1000)).toBeNull();
    storage.setItem("diagnostic-print-fee:order-1", "malformed");
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now)).toBeNull();
  });
  it("clears on edit or successful save and tolerates unavailable storage", () => {
    const { storage } = storageFixture();
    rememberPrintedDiagnosticFee(storage, "order-1", 1, "0.00", now);
    forgetPrintedDiagnosticFee(storage, "order-1");
    expect(readPrintedDiagnosticFee(storage, "order-1", 1, now)).toBeNull();
    const fail = () => { throw new Error("Unavailable"); };
    const blocked = { getItem: fail, setItem: fail, removeItem: fail };
    expect(() => rememberPrintedDiagnosticFee(blocked, "order-1", 1, "125", now)).not.toThrow();
    expect(readPrintedDiagnosticFee(blocked, "order-1", 1, now)).toBeNull();
    expect(() => forgetPrintedDiagnosticFee(blocked, "order-1")).not.toThrow();
  });
});
