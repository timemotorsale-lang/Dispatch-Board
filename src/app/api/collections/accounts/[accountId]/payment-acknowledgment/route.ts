import { getCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "@/features/collections/config/permissions";
import { assertModuleOn, collectionsErrorResponse } from "@/features/collections/server/http";
import { collectionsAccess } from "@/features/collections/server/access";
import { findAccount } from "@/features/collections/server/account-service";
import { PAYMENT_POSTED } from "@/features/collections/server/payment-readiness";
import { renderCustomerPaymentReceipt } from "@/features/collections/server/customer-payment-receipt-pdf";
import { buildFinancialDocumentPdf } from "@/features/collections/server/financial-document-pdf";
import { accountRefs } from "@/features/collections/domain/account-ref";
import { formatCents, toYmd, chicagoToday, dateOnly } from "@/features/collections/domain/money-dates";
import { allocationLabel } from "@/features/collections/domain/ledger";
import { PAYMENT_TENDERS, receiptNumberFor, postingAmounts, readPaymentPosting, readPaymentIntake, readReceiptIdentity, isPaymentEntry } from "@/features/collections/domain/payment-posting";

/** Print a customer intake receipt or the separate internal posting evidence. */
export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  try {
    assertModuleOn();
    const access = await collectionsAccess(await getCurrentUser(), "VIEW");
    const { accountId } = await context.params;
    const query = new URL(request.url).searchParams;
    const receiptId = query.get("reportedPaymentId");
    const validId = (v: string | null): v is string => Boolean(v && /^[a-zA-Z0-9-]{1,100}$/.test(v));
    const respond = (bytes: Uint8Array, id: string) => new Response(new Uint8Array(bytes).buffer, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="payment-${id}.pdf"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
    if (receiptId) {
      if (!validId(receiptId)) throw new CollectionsError("Select a recorded payment.", 400);
      const data = await prisma.$transaction(async tx => {
        const account = await findAccount(tx, access, accountId);
        const report = await tx.customerReportedPayment.findFirst({ where: { organizationId: access.organizationId, accountId, id: receiptId } });
        const event = await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId, type: "PAYMENT_REPORTED", after: { path: ["reportedPaymentId"], equals: receiptId } } });
        const intake = readPaymentIntake(event?.after);
        if (!report || !event || !intake?.received || !report.referenceNumber) throw new CollectionsError("Received payment acknowledgment unavailable.", 404);
        const recorded = event.after as { amountCents?: unknown; paidDate?: unknown };
        if (recorded.amountCents !== report.amountCents || recorded.paidDate !== toYmd(report.paidDate)) throw new CollectionsError("Receipt evidence does not match the saved payment.", 409);
        const application = await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId, type: PAYMENT_POSTED, after: { path: ["reportedPaymentId"], equals: receiptId } } });
        const posting = readPaymentPosting(application?.after);
        const linkedEntry = posting ? await tx.ledgerTransaction.findFirst({ where: { id: posting.transactionId, organizationId: access.organizationId, accountId } }) : null;
        const applied = Boolean(posting && linkedEntry && isPaymentEntry(linkedEntry.type) && linkedEntry.amountCents === report.amountCents && posting.amountCents === report.amountCents && posting.tender === intake.tender && posting.reference === report.referenceNumber && posting.date === toYmd(report.paidDate) && linkedEntry.referenceNumber === posting.reference && toYmd(linkedEntry.effectiveDate) === posting.date && linkedEntry.source === PAYMENT_TENDERS[posting.tender].source);
        if (application && !applied) throw new CollectionsError("Payment application evidence could not be verified. Review the original ledger entry.", 409);
        const reversed = posting ? Boolean(await tx.ledgerTransaction.findFirst({ where: { organizationId: access.organizationId, accountId, reversesTransactionId: posting.transactionId, type: { in: ["PAYMENT_REVERSAL", "RETURNED_PAYMENT"] }, effectiveDate: { lte: dateOnly(chicagoToday()) } } })) : false;
        const organization = await tx.organization.findUniqueOrThrow({ where: { id: access.organizationId }, select: { name: true } });
        return { account, report, event, intake, posting: applied ? posting : null, reversed, companyName: organization.name };
      });
      const { account, report, event, intake, posting, reversed, companyName } = data;
      const identity = readReceiptIdentity(event.after);
      const bytes = await renderCustomerPaymentReceipt({
        organizationId: access.organizationId, companyName,
        ...(identity ?? { customerName: account.buyerNameRaw, dealNumber: account.dealNumber, vehicle: account.vehicleDescriptionRaw, stockNumber: account.stockNumberRaw }), legacyIdentity: !identity,
        receiptNumber: receiptNumberFor(report.id, intake), paidDate: toYmd(report.paidDate)!, recordedAt: report.reportedAt.toISOString(), receivedTime: intake.receivedTime,
        amountCents: report.amountCents, tender: intake.tender,
        status: report.status === "CANCELLED" ? "VOID" : reversed ? "REVERSED" : "RECEIVED", posting
      });
      return respond(bytes, "receipt-" + receiptId);
    }
    const id = query.get("transactionId");
    if (!validId(id)) throw new CollectionsError("Select a recorded payment.", 400);
    const data = await prisma.$transaction(async tx => {
      const account = await findAccount(tx, access, accountId);
      const entry = await tx.ledgerTransaction.findFirst({ where: { id, organizationId: access.organizationId, accountId } });
      const event = await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId, type: PAYMENT_POSTED, after: { path: ["transactionId"], equals: id } } });
      const p = readPaymentPosting(event?.after);
      if (!entry || !event || !p || !isPaymentEntry(entry.type) || entry.amountCents !== p.amountCents || entry.referenceNumber !== p.reference || toYmd(entry.effectiveDate) !== p.date || entry.source !== PAYMENT_TENDERS[p.tender].source) throw new CollectionsError("Payment acknowledgment is unavailable.", 404);
      const reversed = Boolean(await tx.ledgerTransaction.findFirst({ where: { organizationId: access.organizationId, accountId, reversesTransactionId: id, type: { in: ["PAYMENT_REVERSAL", "RETURNED_PAYMENT"] }, effectiveDate: { lte: dateOnly(chicagoToday()) } } }));
      return { account, event, p, reversed };
    });
    const { account, event, p, reversed } = data, amounts = postingAmounts(p);
    const bytes = await buildFinancialDocumentPdf({ kind: "PAYMENT_EVIDENCE", title: "Payment posting acknowledgment", accountName: account.buyerNameRaw, accountRefs: accountRefs(account), externalAccountId: account.externalAccountId, asOf: p.asOf, generatedAt: event.occurredAt.toISOString(), generationId: p.transactionId, notice: "Calculated servicing ledger entry only. Not a settlement receipt, customer statement or payoff.", lines: [
      `Status: ${reversed ? "REVERSED - original posting shown below" : "RECORDED"}`, `Payment date: ${p.date}`, `Method: ${PAYMENT_TENDERS[p.tender].label}`, ...(p.receiptNumber ? [`Receipt number: ${p.receiptNumber}`] : []), `Payment reference: ${p.reference}`, `Payment amount: ${formatCents(p.amountCents)}`, `Balance before: ${formatCents(p.beforeCents)}`, `Allocated credit: ${formatCents(amounts.appliedCents)}`, `Unapplied funds: ${formatCents(amounts.unappliedCents)}`, `Balance reduction: ${formatCents(amounts.balanceReductionCents)}`, `Balance after: ${formatCents(p.afterCents)}`, `Amount due after: ${formatCents(p.afterDueCents)}`, ...p.split.map(a => `${allocationLabel(a)}: ${formatCents(a.amountCents)}`)
    ] });
    return respond(bytes, id);
  } catch (error) { return collectionsErrorResponse(error); }
}
