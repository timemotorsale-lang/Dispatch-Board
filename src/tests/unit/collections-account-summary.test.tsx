import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccountSummary, ServicingLedgerSummary } from "@/features/collections/ui/account-summary";
import { MoneyPanel } from "@/features/collections/ui/account-workspace";
import { ACCOUNT_GROUPS, ACCOUNT_VIEWS, accountGroupFor, financialDocumentSheetFrom, guidanceDestination, SECTION_SHEETS, PAYMENT_SHEETS } from "@/features/collections/ui/account-views";
import { AccountPaymentEvidence, AccountPaymentPerformance } from "@/features/collections/ui/account-payment-evidence";
import { FinancialDocumentsScreen } from "@/features/collections/ui/financial-documents-screen";
import { ExtensionsAndFeesPanel } from "@/features/collections/ui/upgrades-panels";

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
    for (const text of ["Calculated balance", "$123.45", "$20.00", "$10.00", "not a payoff quote", "Ledger exceptions need review"]) expect(html).toContain(text);
    expect(html).not.toMatch(/dealercenter/i);
  });
  it("does not infer current payment status or zero balance from a missing snapshot", () => {
    const html = renderToStaticMarkup(<><AccountSummary d={detail} /><MoneyPanel d={detail} /></>);
    expect(html).toContain("Not reported");
    expect(html).toContain("No financial report on file");
    expect(html).not.toMatch(/dealercenter/i);
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain(">Current<");
  });
  it("shows the recorded origination date without inferring it from a payment or report date", () => {
    const d = { ...detail, account: { ...detail.account, contractDate: "2025-07-14" }, snapshot: { asOfDate: "2026-12-20", paymentDueDate: "2027-01-15" } };
    const html = renderToStaticMarkup(<AccountSummary d={d} />);
    expect(html).toContain('Origination date</span><strong title="Account record date; signed contract not verified">Jul 14, 2025</strong>');
    for (const contractDate of [null, "2025-02-30"]) {
      const missing = renderToStaticMarkup(<AccountSummary d={{ ...d, account: { ...d.account, contractDate } }} />);
      expect(missing).toContain("Origination date</span><strong>Not on file</strong>");
    }
  });
  it("prioritizes the verified contract date rather than unverified local terms", () => {
    const d = { ...detail, account: { ...detail.account, contractDate: "2025-07-14" } };
    const ledger = { canPost: true, contract: { contractDate: "2025-07-15" }, readiness: { ready: true }, state: { asOf: "2026-12-20", pastDueCents: 0, warnings: [] } } as unknown as NonNullable<Parameters<typeof AccountSummary>[0]["ledger"]>;
    const verified = renderToStaticMarkup(<AccountSummary d={d} ledger={ledger} />);
    expect(verified).toContain('Origination date</span><strong title="Verified servicing contract date">Jul 15, 2025</strong>');
    const unverified = renderToStaticMarkup(<AccountSummary d={d} ledger={{ ...ledger, readiness: { ...ledger.readiness, ready: false } }} />);
    expect(unverified).toContain("Jul 14, 2025");
    expect(unverified).not.toContain("Jul 15, 2025");
  });
  it("shows reported due, dated status, and future insurance as separate evidence", () => {
    const html = renderToStaticMarkup(<><AccountSummary d={{ ...detail, snapshot: { daysPastDue: 31, amountDueCents: 0, totalBalanceCents: 200000, paymentDueDate: "2026-12-20" }, insurance: { effectiveStatus: "NOT_STARTED" } }} /><MoneyPanel d={{ ...detail, snapshot: { asOfDate: "2026-12-20", lateCents: 0 } }} /></>);
    for (const value of ["31 days late", "$0.00", "$2,000.00", "Dec 20, 2026", "Not yet effective", "not payoff", "Optional balances may show zero when not reported"]) expect(html).toContain(value);
  });
  it("uses compact financial instructions while retaining approval thresholds and verification", () => {
    const base = { feeDefaults: {}, extensions: [], adjustments: [], postingEvidence: {}, canApproveMoney: false };
    const render = (threshold: number) => renderToStaticMarkup(<ExtensionsAndFeesPanel d={{ ...detail, account: { ...detail.account, id: "synthetic" } }} u={{ ...base, adjustmentApprovalThresholdCents: threshold } as unknown as Parameters<typeof ExtensionsAndFeesPanel>[0]["u"]} />);
    const all = render(0), threshold = render(2500);
    expect(all).toContain("Owner approval required.");
    expect(threshold).toContain("Owner approval required over $25.00.");
    for (const html of [all, threshold]) {
      expect(html).toContain("Post authorized entries in the financial system and record verification.");
      expect(html).toContain("Submit fee");
      expect(html).not.toMatch(/parallel testing|ask your attorney|authoritative financial system/i);
    }
  });
  it("shows AutoPay and past due separately, and never infers past due from an imported demand", () => {
    const html = renderToStaticMarkup(<AccountSummary d={{ ...detail, snapshot: { amountDueCents: 40000, daysPastDue: 30, dmsAutopayStatus: "INACTIVE" } }} />);
    expect(html).toContain("Calculated past due");
    expect(html).toContain("Not verified");
    expect(html).toContain("AutoPay");
    expect(html).toContain("Inactive");
    expect(html).not.toContain("$0.00");
  });
  it("keeps the compact header free of redundant captions and retains source context and setup access", () => {
    const d = { ...detail, snapshot: { asOfDate: "2026-12-20", amountDueCents: 38000, totalBalanceCents: 192778, daysPastDue: 0, paymentDueDate: "2027-01-15", dmsAutopayStatus: "INACTIVE" } };
    const ledger = { systemOfRecord: "DEALERCENTER", canPost: true, contract: null } as const;
    const html = renderToStaticMarkup(<AccountSummary d={d} ledger={ledger} onOpenLedger={() => {}} />);
    for (const value of ["Account status", "Payment status", "$380.00", "$1,927.78", "Payment report as of Dec 20, 2026", "Balance is not payoff", "Not verified", "Contract required", "Set up contract"]) expect(html).toContain(value);
    for (const caption of ["Servicing status", "Imported account report", "Imported due date", "Reported status", "Coverage evidence", "No local contract"]) expect(html).not.toContain(caption);
    const collector = renderToStaticMarkup(<AccountSummary d={d} ledger={{ ...ledger, canPost: false }} onOpenLedger={() => {}} />);
    expect(collector).toContain("Contract requirements");
    expect(collector).not.toContain("Set up contract");
  });
  it("withholds performance metrics without a contract", () => {
    const html = renderToStaticMarkup(<AccountPaymentPerformance ledger={{ systemOfRecord: "DEALERCENTER", canPost: false, contract: null }} onReview={() => {}} />);
    expect(html).toContain("Insufficient verified history");
    expect(html).not.toContain("On time");
  });
  it("preserves all existing section keys and exposes documents", () => {
    expect(ACCOUNT_VIEWS.map(([key]) => key)).toEqual(expect.arrayContaining(["overview", "contact", "promises", "ledger", "insurance", "recovery", "details", "history", "documents"]));
  });
  it("places every existing deep-link view in exactly one navigation group", () => {
    expect(ACCOUNT_GROUPS.flatMap(group => [...group.views]).sort()).toEqual(ACCOUNT_VIEWS.map(([key]) => key).sort());
    expect(accountGroupFor("ledger").id).toBe("payments");
    expect(accountGroupFor("details").id).toBe("collections");
    expect(accountGroupFor("insurance").id).toBe("protection");
  });
  it("routes guidance to existing review forms without treating a suggestion as authority to contact or execute", () => {
    const allowed = { callBlocked: false, textBlocked: false, contactHold: false, hasPhone: true, frozen: false };
    expect(guidanceDestination("Call today", allowed)).toMatchObject({ view: "contact", sheet: "log" });
    expect(guidanceDestination("Call today", { ...allowed, callBlocked: true })).toMatchObject({ view: "details", sheet: "flags" });
    expect(guidanceDestination("Call the customer", { ...allowed, hasPhone: false })).toMatchObject({ view: "details", sheet: "details" });
    expect(guidanceDestination("Reply to the customer's text", { ...allowed, textBlocked: true })).toMatchObject({ view: "contact", sheet: "consent" });
    expect(guidanceDestination("Work the skip-trace checklist", { ...allowed, contactHold: true })).toMatchObject({ view: "details", sheet: "flags", blockedReason: expect.any(String) });
    expect(guidanceDestination("Review a starter disable", { ...allowed, frozen: true })).toMatchObject({ view: "details", sheet: "flags" });
    expect(guidanceDestination("Nothing needed today", allowed)).toBeNull();
    expect(guidanceDestination("Unrecognized advice", allowed)).toBeNull();
    for (const action of ["Re-enable the starter", "Update the repo case", "Work the skip-trace checklist", "Verify the reported payment against source evidence", "Watch for today's promised payment", "Review scheduled follow-up", "Get proof of insurance"]) {
      const target = guidanceDestination(action, allowed)!;
      if (target.view === "overview") expect(target.anchor).toBe("follow-up");
      else if (target.view === "promises") expect(PAYMENT_SHEETS.some(([key]) => key === target.sheet)).toBe(true);
      else expect(SECTION_SHEETS[target.view].some(([key]) => key === target.sheet)).toBe(true);
    }
  });
  it("separates unverified reports from unavailable local history", () => {
    const html = renderToStaticMarkup(<AccountPaymentEvidence ledger={{ systemOfRecord: "DEALERCENTER", canPost: false, contract: null }} reports={[{ id: "r", amountCents: 10000, paidDate: "2026-12-20", status: "PENDING_CONFIRMATION", method: null }]} onLedger={() => {}} onReports={() => {}} />);
    expect(html).toContain("No servicing contract; local payment history is unavailable");
    expect(html).toContain("$100.00");
    expect(html).toContain("Pending confirmation");
    expect(html).toContain("not proof of settlement");
  });
  it("displays reversed local entries distinctly, without converting them into payment totals", () => {
    const ledger = { contract: { id: "c" }, state: { asOf: "2026-12-21" }, transactions: [{ id: "p", type: "PAYMENT", amountCents: 12500, effectiveDate: "2026-12-20", reversed: true, source: "MANUAL" }, { id: "f", type: "FEE", amountCents: 500, effectiveDate: "2026-12-21", reversed: false, source: "MANUAL" }, { id: "future", type: "PAYMENT", amountCents: 99900, effectiveDate: "2026-12-22", reversed: false, source: "MANUAL" }] } as unknown as Parameters<typeof AccountPaymentEvidence>[0]["ledger"];
    const html = renderToStaticMarkup(<AccountPaymentEvidence ledger={ledger} reports={[]} onLedger={() => {}} onReports={() => {}} />);
    expect(html).toContain("Reversed");
    expect(html).toContain("$125.00");
    expect(html).not.toContain("$5.00");
    expect(html).not.toContain("$999.00");
    expect(html).toContain("No customer-reported payments");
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
