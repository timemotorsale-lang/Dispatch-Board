import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccountSummary, ServicingLedgerSummary } from "@/features/collections/ui/account-summary";
import { MoneyPanel } from "@/features/collections/ui/account-workspace";
import { ACCOUNT_VIEWS, financialDocumentSheetFrom } from "@/features/collections/ui/account-views";
import { FinancialDocumentsScreen } from "@/features/collections/ui/financial-documents-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const detail = { account: { status: "REPO_REVIEW", paymentFrequency: "MONTHLY", amountDueCents: 0 }, insurance: null, snapshot: null };

describe("Account overview financial context", () => {
  it("shows the manager contract setup and collector requirement without inventing a balance", () => {
    const manager = renderToStaticMarkup(<ServicingLedgerSummary ledger={{ systemOfRecord: "DEALERCENTER", canPost: true, contract: null }} onOpen={() => {}} />);
    const collector = renderToStaticMarkup(<ServicingLedgerSummary ledger={{ systemOfRecord: "DEALERCENTER", canPost: false, contract: null }} onOpen={() => {}} />);
    expect(manager).toContain("Set up contract");
    expect(collector).toContain("Contract requirements");
    expect(collector).not.toContain("Set up contract");
    expect(manager).not.toMatch(/\$0\.00|dealercenter/i);
  });
  it("labels calculated amounts independently of imported facts and flags ledger exceptions", () => {
    const ledger = { systemOfRecord: "DEALERCENTER", canPost: true, contract: { id: "synthetic" }, state: { asOf: "2026-12-20", totalBalanceCents: 12345, amountDueCents: 2000, pastDueCents: 1000, warnings: ["Review"] } } as unknown as Parameters<typeof ServicingLedgerSummary>[0]["ledger"];
    const html = renderToStaticMarkup(<ServicingLedgerSummary ledger={ledger} onOpen={() => {}} />);
    for (const text of ["Calculated balance", "$123.45", "$20.00", "$10.00", "parallel review, not payoff", "Ledger exceptions need review"]) expect(html).toContain(text);
    expect(html).not.toMatch(/dealercenter/i);
  });
  it("does not infer current payment status or zero balance from a missing snapshot", () => {
    const html = renderToStaticMarkup(<><AccountSummary d={detail} /><MoneyPanel d={detail} /></>);
    expect(html).toContain("Not reported");
    expect(html).toContain("No imported account snapshot");
    expect(html).not.toMatch(/dealercenter/i);
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain(">Current<");
  });
  it("shows reported due, dated status, and future insurance as separate evidence", () => {
    const html = renderToStaticMarkup(<><AccountSummary d={{ ...detail, snapshot: { daysPastDue: 31, amountDueCents: 0, totalBalanceCents: 200000, paymentDueDate: "2026-12-20" }, insurance: { effectiveStatus: "NOT_STARTED" } }} /><MoneyPanel d={{ ...detail, snapshot: { asOfDate: "2026-12-20", lateCents: 0 } }} /></>);
    for (const value of ["31 days late", "$0.00", "$2,000.00", "Dec 20, 2026", "Not yet effective", "not payoff", "optional balance component"]) expect(html).toContain(value);
  });
  it("preserves all existing section keys and exposes documents", () => {
    expect(ACCOUNT_VIEWS.map(([key]) => key)).toEqual(expect.arrayContaining(["overview", "contact", "promises", "ledger", "insurance", "recovery", "details", "history", "documents"]));
  });
  it("only permits known financial review sheet keys", () => {
    expect(financialDocumentSheetFrom("payments")).toBe("payments");
    expect(financialDocumentSheetFrom("https://example.com")).toBe("statement");
  });
  it("opens the requested financial sheet and retains report/queue navigation when changing month", () => {
    const balance = { asOf: "2026-12-20", balanceCents: null, reasons: ["Not reconciled"], token: null };
    const data = { accountId: "test-account", period: { month: "2026-12" }, today: "2026-12-20", storageReady: true, canGenerate: true, statement: balance, payoff: balance, receipts: [], history: [] } as unknown as Parameters<typeof FinancialDocumentsScreen>[0]["data"];
    const html = renderToStaticMarkup(<FinancialDocumentsScreen data={data} initialSheet="payments" queue="tab=WORK" reportReturn="/collections?sheet=payments" />);
    expect(html).toContain('id="financial-documents-sheet-payments" aria-selected="true"');
    expect(html).toContain('name="sheet" value="payments"');
    expect(html).toContain('name="queue" value="tab=WORK"');
    expect(html).toContain('name="reportReturn" value="/collections?sheet=payments"');
    expect(html).toContain('view=ledger&amp;queue=tab%3DWORK&amp;reportReturn=%2Fcollections%3Fsheet%3Dpayments');
  });
  it("shows retained links without claiming historic audit-only entries have an original PDF", () => {
    const balance = { asOf: "2026-12-20", balanceCents: 1234, reasons: [], token: "review-token" };
    const data = { accountId: "test-account", period: { month: "2026-12" }, today: "2026-12-20", storageReady: false, canGenerate: true, statement: balance, payoff: balance, receipts: [], history: [{ id: "old", at: "2026-12-20", kind: "STATEMENT", documentId: null, retention: "AUDIT_ONLY" }, { id: "new", at: "2026-12-20", kind: "PAYOFF_REVIEW", documentId: "retained-doc", retention: "RETAINED" }] } as unknown as Parameters<typeof FinancialDocumentsScreen>[0]["data"];
    const html = renderToStaticMarkup(<FinancialDocumentsScreen data={data} initialSheet="history" />);
    expect(html).toContain("Private document retention is unavailable");
    expect(html).toContain("Historical audit only");
    expect(html).toContain("/api/collections/accounts/test-account/documents/retained-doc");
    expect(html).toContain("/collections/accounts/test-account/document-library?tab=files");
  });
});
