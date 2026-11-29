import type { FinancialInstitution } from "./bank-institutions";
import type { GuidedClose } from "./guided-close";
import type { VendorBalances } from "./vendor-balances";

export const ACCOUNTING_IMPORT_KINDS = ["BANK", "WAVE", "PROCESSOR", "TEST_FEED"] as const;
export type AccountingImportKind = typeof ACCOUNTING_IMPORT_KINDS[number];
export type AccountingAccount = {
  id: string; name: string; kind: "BANK" | "CARD" | "CASH";
  institution?: FinancialInstitution;
  last4?: string;
  backfillOpening?: { on: string; bankCents: number; waveCents: number; reference: string; actor: string; at: string };
  testFeed: "READY" | "PAUSED" | "DISCONNECTED"; createdAt: string; openedOn?: string;
  importProfiles?: Partial<Record<AccountingImportKind, { mapping: Record<string, string>; sourceAccount?: string; noHeader?: boolean }>>;
};
export type AccountingBatch = {
  id: string; accountId: string; kind: AccountingImportKind; label: string; from: string; to: string;
  openingCents: number | null; endingCents: number | null; count: number; at: string; digest: string;
  startKeys?: string[]; sourceAccount?: string;
};
export type AccountingRow = {
  id: string; accountId: string; kind: AccountingImportKind; date: string; description: string;
  cents: number; sourceKey: string | null; group?: string; grossCents?: number; feeCents?: number;
  status: "PENDING" | "POSTED" | "REMOVED"; batchIds: string[];
  sourceAccount?: string; timing?: { reason: string; actor: string; at: string };
};
export type AccountingMatch = {
  id: string; accountId: string; bankIds: string[]; bookIds: string[]; processorIds: string[]; at: string; actor: string;
};
export type AllocationLine = { account: string; cents: number; pathway?: string; reference?: string };
export type AccountingAllocation = {
  id: string; rowId: string; lines: AllocationLine[]; status: "DRAFT" | "APPROVED" | "EXPORTED" | "CONFIRMED";
  createdBy: string; at: string; exportId?: string; confirmation?: string; postedRowId?: string;
};
export type AccountingRule = { id: string; contains: string; account: string; pathway?: string; active: boolean };
export type AccountingClose = {
  id: string; accountId: string; from: string; to: string; bankBatchId: string; waveBatchId: string;
  status: "CLOSED" | "REOPENED"; at: string; actor: string; note?: string;
};
export type InternalTransfer = { id: string; outId: string; inId: string; reference: string; actor: string; at: string; reviewedException?: boolean; reopenedAt?: string; reopenedBy?: string; reopenReason?: string };
export type AccountingState = {
  transfers?: InternalTransfer[];
  guidedCloses?: Record<string, GuidedClose>;
  accounts: AccountingAccount[]; batches: AccountingBatch[]; rows: AccountingRow[];
  matches: AccountingMatch[]; allocations: AccountingAllocation[]; rules: AccountingRule[];
  closes: AccountingClose[]; events: { id: string; action: string; actor: string; at: string; detail: string }[];
};
export type AccountingView = AccountingState & { revision: number; external: {
  id: string; kind: string; date: string; label: string; reference: string; cents: number | null; pathway?: string; href?: string;
}[]; externalUnavailable?: boolean; viewerId?: string; vendorBalances?: VendorBalances; vendorBalancesUnavailable?: boolean };

export const emptyAccountingState = (): AccountingState => ({
  accounts: [], batches: [], rows: [], matches: [], allocations: [], rules: [], closes: [], events: []
});
