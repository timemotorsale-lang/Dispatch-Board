import { describe, expect, it, vi } from "vitest";
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { prisma } from "@/server/db/client";
import { promiseAction } from "@/features/collections/server/promise-service";
import { previewCollectionsImport, commitCollectionsImport } from "@/features/collections/server/import-service";
import { getAccountLedger, ledgerAction } from "@/features/collections/server/ledger-service";
import { loadOpeningBalances } from "@/features/collections/server/migration-service";
import { addDays, chicagoToday, formatCents } from "@/features/collections/domain/money-dates";
import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

const auth = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: auth.user }));
import { GET } from "@/app/api/collections/accounts/[accountId]/payment-acknowledgment/route";

async function textOf(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const pdf = await PDFDocument.load(await response.arrayBuffer());
  return pdf.getPages().flatMap(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : [contents];
    return streams.flatMap(stream => stream instanceof PDFRawStream
      ? Array.from(Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii").matchAll(/<([0-9a-f]+)> Tj/gi), m => Buffer.from(m[1], "hex").toString("latin1"))
      : []);
  }).join(" ");
}

describe.skipIf(!RUN_COLLECTIONS_DB)("Collections customer receipt route", () => {
  it("reprints original intake identity, denies reported-only/cross-org, and labels cancelled funds", async () => {
    const ctx = await createCollectionsTestOrg(), today = chicagoToday();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "active.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
    await commitCollectionsImport(ctx.owner, preview.runId);
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1003" } });
    const base = { action: "REPORT_PAYMENT", amount: "50", paymentMethod: "CREDIT_CARD", paidDate: addDays(today, -1), receivedTime: "14:35" };
    await promiseAction(ctx.owner, account.id, { ...base, received: true, requestId: crypto.randomUUID(), referenceNumber: "Private reference", notes: "Private staff note" });
    const received = await prisma.customerReportedPayment.findFirstOrThrow({ where: { accountId: account.id, referenceNumber: "Private reference" } });
    const open = (id: string, accountId = account.id) => GET(new Request("http://local/payment?reportedPaymentId=" + id), { params: Promise.resolve({ accountId }) });
    auth.user.mockResolvedValue(ctx.owner);
    const before = await textOf(await open(received.id));
    expect(before).toContain(account.buyerNameRaw);
    expect(before).toContain("$50.00");
    expect(before).toContain("R-000001");
    expect(before).toContain("2:35 PM CT");
    expect(before).toContain("pending ledger application");
    expect(before).not.toContain("Balance after");
    expect(before).not.toMatch(/Private reference|Private staff note|INTERNAL STAFF/);
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { buyerNameRaw: "Fixture corrected name" } });
    expect(await textOf(await open(received.id))).toBe(before);
    await promiseAction(ctx.owner, account.id, { ...base, received: false, requestId: crypto.randomUUID(), referenceNumber: "Reported only" });
    const unverified = await prisma.customerReportedPayment.findFirstOrThrow({ where: { accountId: account.id, referenceNumber: "Reported only" } });
    expect((await open(unverified.id)).status).toBe(404);
    expect((await open(received.id, "wrong-account")).status).toBe(404);
    const other = await createCollectionsTestOrg();
    auth.user.mockResolvedValue(other.owner);
    expect((await open(received.id)).status).toBe(404);
    auth.user.mockResolvedValue(null);
    expect((await open(received.id)).status).toBe(401);
    auth.user.mockResolvedValue(ctx.owner);
    await promiseAction(ctx.owner, account.id, { action: "CANCEL_REPORTED_PAYMENT", reportedPaymentId: received.id, reason: "Test cancellation" });
    expect(await textOf(await open(received.id))).toContain("VOID - CANCELLED");
  }, 30000);
  it("keeps the customer receipt separate from posting evidence and marks a real reversal", async () => {
    const ctx = await createCollectionsTestOrg(), today = chicagoToday();
    const preview = await previewCollectionsImport(ctx.owner, { fileName: "active.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
    await commitCollectionsImport(ctx.owner, preview.runId);
    const account = await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1003" } });
    auth.user.mockResolvedValue(ctx.owner);
    const act = (input: Record<string, unknown>) => ledgerAction(ctx.owner, account.id, input);
    await promiseAction(ctx.owner, account.id, { action: "REPORT_PAYMENT", amount: "100", paymentMethod: "CASH", received: true, requestId: crypto.randomUUID(), paidDate: today });
    const receipt = await prisma.customerReportedPayment.findFirstOrThrow({ where: { accountId: account.id } });
    const open = (query: string) => GET(new Request("http://local/payment?" + query), { params: Promise.resolve({ accountId: account.id }) });
    await act({ action: "CREATE_CONTRACT", frequency: "MONTHLY", paymentAmount: "500", numberOfPayments: "10", contractDate: addDays(today, -30), firstDueDate: addDays(today, -20) });
    await loadOpeningBalances(ctx.owner, { dryRun: false });
    const ledger = await getAccountLedger(ctx.owner, account.id);
    await act({ action: "VERIFY_PAYMENT_OPENING", basis: ledger.readiness.basis, confirmed: true, contractReference: "Signed test", balanceReference: "Source test" });
    await act({ action: "APPLY_REPORTED_PAYMENT", reportedPaymentId: receipt.id, confirmed: true });
    const applied = (await getAccountLedger(ctx.owner, account.id)).postings.find(p => p.reportedPaymentId === receipt.id)!;
    const customer = await textOf(await open("reportedPaymentId=" + receipt.id));
    expect(customer).toContain("Payment applied");
    expect(customer).toContain("Balance before");
    expect(customer).toContain(formatCents(applied.beforeCents));
    expect(customer).toContain("Balance after");
    expect(customer).toContain(formatCents(applied.afterCents));
    expect(customer).toContain("Not separately calculated");
    expect(customer).toContain("Next scheduled payment (remaining)");
    expect(applied.nextPayment).toBeTruthy();
    const after = await getAccountLedger(ctx.owner, account.id);
    expect(after.contract && after.state.nextDue).toMatchObject(applied.nextPayment!);
    expect(customer).toContain(formatCents(applied.nextPayment!.amountCents));
    await act({ action: "POST_LEDGER_TRANSACTION", type: "PAYMENT", amount: "50", paymentMethod: "CASH", referenceNumber: "Another test payment", requestId: crypto.randomUUID(), confirmed: true, effectiveDate: today });
    expect(await textOf(await open("reportedPaymentId=" + receipt.id))).toBe(customer);
    const staff = await textOf(await open("transactionId=" + applied.transactionId));
    expect(staff).toContain("INTERNAL STAFF REVIEW ONLY");
    expect(staff).toContain("Balance after");
    await act({ action: "POST_LEDGER_TRANSACTION", type: "PAYMENT_REVERSAL", reversesTransactionId: applied.transactionId, memo: "Test reversal" });
    const reversed = await textOf(await open("reportedPaymentId=" + receipt.id));
    expect(reversed).toContain("REVERSED");
    expect(reversed).toContain("Original payment amount");
    expect(reversed).not.toContain("Thank you for your payment.");
  }, 30000);

});
