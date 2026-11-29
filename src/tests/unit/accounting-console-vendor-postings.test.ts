import { describe, expect, it } from "vitest";
import { validShadowLines } from "@/lib/accounting-console/shadow-journal";
import { vendorPostingLines } from "@/lib/accounting-console/vendor-postings";

describe("source-linked vendor journal", () => {
  it("keeps a vendor bill and vendor invoice in separate payable and receivable accounts", () => {
    const payable = vendorPostingLines({ direction: "PAYABLE", amountCents: 7051 }, "5100")!;
    const receivable = vendorPostingLines({ direction: "RECEIVABLE", amountCents: 5051 }, "4100")!;
    expect(validShadowLines(payable)).toBe(true);
    expect(validShadowLines(receivable)).toBe(true);
    expect(payable).toEqual([{ code: "5100", side: "DEBIT", cents: 7051 }, { code: "2000", side: "CREDIT", cents: 7051 }]);
    expect(receivable).toEqual([{ code: "1100", side: "DEBIT", cents: 5051 }, { code: "4100", side: "CREDIT", cents: 5051 }]);
  });
  it("requires a positive amount and accepts only offset choices for the invoice direction", () => {
    expect(vendorPostingLines({ direction: "PAYABLE", amountCents: 100 }, "4100")).toBeNull();
    expect(vendorPostingLines({ direction: "RECEIVABLE", amountCents: 0 }, "4100")).toBeNull();
  });
});
