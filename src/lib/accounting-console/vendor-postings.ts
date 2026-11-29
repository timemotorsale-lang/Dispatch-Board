import type { ShadowCode, ShadowLine } from "./shadow-journal";

export const vendorOffsetCodes = {
  PAYABLE: ["1200", "1300", "5000", "5100", "5900"],
  RECEIVABLE: ["4100", "4200", "4300", "4400"]
} as const satisfies Record<string, readonly ShadowCode[]>;

export type VendorPostingSource = {
  id: string; vendorId: string; vendorName: string; number: string; title: string;
  direction: keyof typeof vendorOffsetCodes; issueDate: string; amountCents: number; version: number;
};

export function vendorPostingLines(source: Pick<VendorPostingSource, "direction" | "amountCents">, offset: ShadowCode): ShadowLine[] | null {
  if (!(vendorOffsetCodes[source.direction] as readonly ShadowCode[]).includes(offset)) return null;
  if (!Number.isSafeInteger(source.amountCents) || source.amountCents <= 0 || source.amountCents > 2_147_483_647) return null;
  const cents = source.amountCents;
  return source.direction === "PAYABLE" ? [{ code: offset, side: "DEBIT", cents }, { code: "2000", side: "CREDIT", cents }]
    : [{ code: "1100", side: "DEBIT", cents }, { code: offset, side: "CREDIT", cents }];
}
