/**
 * Promises, payment plans and customer-reported payments (spec sections 3.5-3.7, 6.3).
 * Recording one of these never changes DealerCenter; it only tracks what the customer said.
 */
import type { CustomerReportedPaymentMethod, Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { CollectionsError } from "../config/permissions";
import { chicagoToday, chicagoClock, chicagoDateTime, timeToMinutes, dateOnly, parseBusinessDate, parseMoneyToCents, toYmd } from "../domain/money-dates";
import { resolveAccountPromises, resolveAccountReportedPayments, resolvePlanStatus, validatePlan, type AccountPromiseFact, type AccountReportedFact, type InstallmentStatus, type SnapshotPoint } from "../domain/resolution";
import type { CollectionsSettings } from "../domain/settings";
import { collectionsAccess, recordAccountEvent, type CollectionsAccess } from "./access";
import { recalculateAccounts } from "./account-state";
import { findAccount, text } from "./account-service";
import { loadCollectionsSettings } from "./settings-store";
import { formatDay } from "../domain/account-ref";
import { PAYMENT_POSTED } from "./payment-readiness";
import { isPaymentTender, receiptNumberFor, readPaymentIntake, reportMethodForTender, PAYMENT_TENDERS } from "../domain/payment-posting";

type Db = Prisma.TransactionClient;

const METHODS: CustomerReportedPaymentMethod[] = ["ONLINE", "IN_PERSON", "PHONE", "CASH_AT_STORE", "ZELLE", "OTHER"];

function amount(value: unknown, label = "amount") {
  const cents = parseMoneyToCents(value);
  if (cents === null || cents === undefined || cents <= 0 || cents > 10_000_000) throw new CollectionsError(`Enter a ${label} above $0.`);
  return cents;
}
function date(value: unknown, label = "date") {
  const ymd = parseBusinessDate(value);
  if (!ymd) throw new CollectionsError(`Choose a valid ${label}.`);
  return ymd;
}

/** Hook called whenever a payment, promise or plan is recorded (Stage 9 adds the re-enable task). */
export type ArrangementHook = (db: Db, access: CollectionsAccess, accountId: string, kind: "PROMISE" | "PLAN" | "REPORTED_PAYMENT") => Promise<void>;
const arrangementHooks: ArrangementHook[] = [];
export function onArrangementRecorded(hook: ArrangementHook) {
  if (!arrangementHooks.includes(hook)) arrangementHooks.push(hook);
}
async function runArrangementHooks(db: Db, access: CollectionsAccess, accountId: string, kind: "PROMISE" | "PLAN" | "REPORTED_PAYMENT") {
  for (const hook of arrangementHooks) await hook(db, access, accountId, kind);
}

async function assertNotFrozen(db: Db, accountId: string) {
  const freeze = await db.collectionFlag.findFirst({ where: { accountId, type: "BANKRUPTCY", clearedAt: null }, select: { id: true } });
  if (freeze) throw new CollectionsError("This account has a bankruptcy freeze. Don't make collection arrangements; review with your bankruptcy attorney.", 409);
}

/** Allocate under the existing organization transaction lock, including voided and historical records.
 * The audit event is the durable receipt register; external references must not collide with it. */
async function nextReceiptNumber(tx: Db, organizationId: string) {
  const [row] = await tx.$queryRaw<{ maximum: bigint }[]>`
    SELECT COALESCE(MAX(CASE WHEN number ~ '^R-[0-9]{6,12}$' THEN substring(number from 3)::bigint END), 0) AS maximum
    FROM (
      SELECT upper("after"->>'receiptNumber') AS number FROM "CollectionAccountEvent"
        WHERE "organizationId" = ${organizationId} AND "type" = 'PAYMENT_REPORTED'
      UNION ALL
      SELECT upper("referenceNumber") FROM "CustomerReportedPayment" WHERE "organizationId" = ${organizationId}
      UNION ALL
      SELECT upper("referenceNumber") FROM "LedgerTransaction" WHERE "organizationId" = ${organizationId}
    ) receipts
  `;
  const next = Number(row.maximum) + 1;
  if (!Number.isSafeInteger(next) || next > 999999999999) throw new CollectionsError("Receipt numbering capacity reached. Contact administration.", 409);
  return "R-" + next.toString().padStart(6, "0");
}

export async function promiseAction(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const action = text(input.action, 50);
  const access = await collectionsAccess(actor, "LOG_ACTIVITY");
  const today = chicagoToday();
  return prisma.$transaction(async tx => {
    // Coordinate arrangement edits with the scheduled/import outcome resolver.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const account = await findAccount(tx, access, accountId);
    const event = (type: string, after: unknown, reason = "", before?: unknown) => recordAccountEvent(tx, { organizationId: access.organizationId, accountId, type, userId: access.actor.id, before, after, reason });
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const finish = async () => { await recalculateAccounts(tx, access.organizationId, settings, [accountId]); };

    switch (action) {
      case "RECORD_PROMISE": {
        await assertNotFrozen(tx, accountId);
        const cents = amount(input.amount, "promised amount");
        const promisedDate = date(input.promisedDate, "promise date");
        if (promisedDate < today) throw new CollectionsError("The promise date can't be in the past.");
        const promise = await tx.paymentPromise.create({
          data: { organizationId: access.organizationId, accountId, promisedAmountCents: cents, promisedDate: dateOnly(promisedDate), takenByUserId: access.actor.id, source: "MANUAL", baselineAmountDueCents: account.amountDueCents, baselineDaysPastDue: account.daysPastDue }
        });
        if (input.logContact !== false) {
          await tx.collectionContactAttempt.create({ data: { organizationId: access.organizationId, accountId, userId: access.actor.id, channel: (text(input.channel, 20) || "CALL_OUT") as never, outcome: "PROMISE_MADE", notes: text(input.notes, 2000) || `Promised $${(cents / 100).toFixed(2)} on ${promisedDate}` } });
          await tx.collectionAccount.update({ where: { id: accountId }, data: { lastContactAt: new Date() } });
        }
        await event("PROMISE_RECORDED", { promiseId: promise.id, amountCents: cents, promisedDate });
        await runArrangementHooks(tx, access, accountId, "PROMISE");
        await finish();
        return { ok: true as const, message: `Promise saved: $${(cents / 100).toFixed(2)} on ${formatDay(promisedDate)}.`, promiseId: promise.id };
      }
      case "CANCEL_PROMISE": {
        const promise = await tx.paymentPromise.findFirst({ where: { id: text(input.promiseId, 100), accountId, status: "OPEN" } });
        if (!promise) throw new CollectionsError("This promise isn't open.", 404);
        const reason = text(input.reason, 500);
        if (reason.length < 5) throw new CollectionsError("Write a short reason for cancelling.");
        await tx.paymentPromise.update({ where: { id: promise.id }, data: { status: "CANCELLED", resolvedAt: new Date(), resolutionNote: reason } });
        await event("PROMISE_CANCELLED", { promiseId: promise.id }, reason);
        await finish();
        return { ok: true as const, message: "Promise cancelled." };
      }
      case "CREATE_PLAN": {
        await assertNotFrozen(tx, accountId);
        const reason = text(input.reason, 1000);
        if (reason.length < 5) throw new CollectionsError("Write a short reason for the plan.");
        const raw = Array.isArray(input.installments) ? input.installments : [];
        const installments = raw.map(item => {
          const record = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          const cents = parseMoneyToCents(record.amount);
          return { date: parseBusinessDate(record.date) ?? "", amountCents: typeof cents === "number" ? cents : 0 };
        });
        const problems = validatePlan(installments, today);
        if (problems.length) throw new CollectionsError(problems.join(" "));
        // Re-planning supersedes the previous active or broken plan.
        const previous = await tx.paymentPlan.findMany({ where: { accountId, status: { in: ["ACTIVE", "BROKEN"] } } });
        const total = installments.reduce((sum, item) => sum + item.amountCents, 0);
        const plan = await tx.paymentPlan.create({ data: { organizationId: access.organizationId, accountId, createdByUserId: access.actor.id, reason, totalCatchUpCents: total } });
        for (const old of previous) {
          await tx.paymentPlan.update({ where: { id: old.id }, data: { status: "CANCELLED", supersededByPlanId: plan.id, resolvedAt: new Date() } });
          await tx.paymentPromise.updateMany({ where: { planId: old.id, status: "OPEN" }, data: { status: "SUPERSEDED", resolvedAt: new Date(), resolutionNote: "Replaced by a new plan" } });
        }
        // An open one-off promise is replaced by the plan.
        await tx.paymentPromise.updateMany({ where: { accountId, planId: null, status: "OPEN" }, data: { status: "SUPERSEDED", resolvedAt: new Date(), resolutionNote: "Replaced by a payment plan" } });
        let number = 0;
        for (const item of installments) {
          number += 1;
          await tx.paymentPromise.create({ data: { organizationId: access.organizationId, accountId, planId: plan.id, installmentNumber: number, promisedAmountCents: item.amountCents, promisedDate: dateOnly(item.date), takenByUserId: access.actor.id, source: "PLAN_INSTALLMENT", baselineAmountDueCents: account.amountDueCents, baselineDaysPastDue: account.daysPastDue } });
        }
        await tx.collectionContactAttempt.create({ data: { organizationId: access.organizationId, accountId, userId: access.actor.id, channel: (text(input.channel, 20) || "CALL_OUT") as never, outcome: "PLAN_MADE", notes: `Plan: ${installments.length} payments, $${(total / 100).toFixed(2)} total. ${reason}` } });
        await tx.collectionAccount.update({ where: { id: accountId }, data: { lastContactAt: new Date() } });
        await event("PLAN_CREATED", { planId: plan.id, installments: installments.length, totalCents: total, superseded: previous.map(p => p.id) }, reason);
        await runArrangementHooks(tx, access, accountId, "PLAN");
        await finish();
        return { ok: true as const, message: `Payment plan saved: ${installments.length} payments, $${(total / 100).toFixed(2)} total.`, planId: plan.id };
      }
      case "CANCEL_PLAN": {
        const plan = await tx.paymentPlan.findFirst({ where: { id: text(input.planId, 100), accountId, status: "ACTIVE" } });
        if (!plan) throw new CollectionsError("This plan isn't active.", 404);
        const reason = text(input.reason, 500);
        if (reason.length < 5) throw new CollectionsError("Write a short reason for cancelling.");
        await tx.paymentPlan.update({ where: { id: plan.id }, data: { status: "CANCELLED", resolvedAt: new Date() } });
        await tx.paymentPromise.updateMany({ where: { planId: plan.id, status: "OPEN" }, data: { status: "CANCELLED", resolvedAt: new Date(), resolutionNote: reason } });
        await event("PLAN_CANCELLED", { planId: plan.id }, reason);
        await finish();
        return { ok: true as const, message: "Plan cancelled." };
      }
      case "REPORT_PAYMENT": {
        const tender = isPaymentTender(input.paymentMethod) ? input.paymentMethod : null;
        const received = input.received === true;
        const requestId = text(input.requestId, 100);
        if ((received && (!tender || !requestId)) || (requestId && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId))) throw new CollectionsError("Choose a payment method and use a valid request reference.");
        const cents = amount(input.amount, "payment amount");
        const method = tender ? reportMethodForTender(tender) : METHODS.includes(input.method as CustomerReportedPaymentMethod) ? input.method as CustomerReportedPaymentMethod : (() => { throw new CollectionsError("Choose how they paid."); })();
        const paidDate = date(input.paidDate, "paid date");
        const recordedAt = new Date(), clock = chicagoClock(recordedAt);
        if (paidDate > clock.ymd) throw new CollectionsError("The paid date can't be in the future.");
        const enteredTime = received ? text(input.receivedTime, 20) || null : null;
        if (enteredTime) {
          if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(enteredTime)) throw new CollectionsError("Enter a valid received time.");
          const instant = chicagoDateTime(paidDate, enteredTime), local = chicagoClock(instant);
          if (local.ymd !== paidDate || local.minutes !== timeToMinutes(enteredTime) || instant > recordedAt) throw new CollectionsError("Enter a valid Central Time that is not in the future.");
        }
        const receivedTime = received ? enteredTime ?? (paidDate === clock.ymd ? `${String(Math.floor(clock.minutes / 60)).padStart(2, "0")}:${String(clock.minutes % 60).padStart(2, "0")}` : null) : null;
        const externalReference = text(input.referenceNumber, received ? 80 : 100) || null;
        if (requestId || externalReference) {
          const previousRequest = requestId ? await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, type: "PAYMENT_REPORTED", after: { path: ["requestId"], equals: requestId } } }) : null;
          const previousId = readPaymentIntake(previousRequest?.after)?.reportedPaymentId;
          const existing = previousId ? await tx.customerReportedPayment.findFirst({ where: { organizationId: access.organizationId, id: previousId } }) : externalReference ? await tx.customerReportedPayment.findFirst({ where: { organizationId: access.organizationId, referenceNumber: { equals: externalReference, mode: "insensitive" } } }) : null;
          if (previousRequest && !existing) throw new CollectionsError("Receipt history is incomplete. Review the original payment.", 409);
          if (existing) {
            const original = await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId: existing.accountId, type: "PAYMENT_REPORTED", after: { path: ["reportedPaymentId"], equals: existing.id } } });
            const intake = readPaymentIntake(original?.after);
            const expectedReference = externalReference ?? (received ? receiptNumberFor(existing.id, intake) : null);
            if (existing.accountId === accountId && existing.amountCents === cents && toYmd(existing.paidDate) === paidDate && intake?.tender === tender && intake?.received === received && existing.referenceNumber === expectedReference && intake.enteredTime === enteredTime && existing.status !== "CANCELLED") return { ok: true as const, message: "Payment already recorded. No duplicate was recorded.", reportedPaymentId: existing.id, receiptNumber: received ? receiptNumberFor(existing.id, intake) : null };
            throw new CollectionsError("This receipt reference already exists. Review the original payment.", 409);
          }
          if (externalReference && await tx.ledgerTransaction.findFirst({ where: { organizationId: access.organizationId, referenceNumber: { equals: externalReference, mode: "insensitive" }, type: { in: ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"] } }, select: { id: true } })) throw new CollectionsError("This receipt is already in the servicing ledger.", 409);
        }
        if (externalReference && /^R-(?:[a-f0-9-]{36}|[0-9]{6,12})$/i.test(externalReference)) throw new CollectionsError("Enter the external confirmation, not a system receipt number.");
        const receiptNumber = received ? await nextReceiptNumber(tx, access.organizationId) : null;
        const referenceNumber = externalReference ?? receiptNumber;
        const reported = await tx.customerReportedPayment.create({
          data: { organizationId: access.organizationId, accountId, method, amountCents: cents, paidDate: dateOnly(paidDate), reportedAt: recordedAt, referenceNumber, notes: text(input.notes, 2000), enteredByUserId: access.actor.id, baselineAmountDueCents: account.amountDueCents, baselineDaysPastDue: account.daysPastDue }
        });
        await tx.collectionContactAttempt.create({ data: { organizationId: access.organizationId, accountId, userId: access.actor.id, channel: (text(input.channel, 20) || "CALL_IN") as never, outcome: "PAYMENT_REPORTED", notes: `${received ? "Received" : "Says they paid"} $${(cents / 100).toFixed(2)} by ${tender ? PAYMENT_TENDERS[tender].label : method.toLowerCase().replaceAll("_", " ")} on ${paidDate}.` } });
        await event("PAYMENT_REPORTED", { reportedPaymentId: reported.id, amountCents: cents, method, paidDate, ...(tender ? { tender, received, requestId, receiptNumber, externalReference, receivedTime, enteredTime } : {}), ...(received ? { receiptIdentity: { customerName: account.buyerNameRaw, dealNumber: account.dealNumber, vehicle: account.vehicleDescriptionRaw, stockNumber: account.stockNumberRaw } } : {}) });
        await runArrangementHooks(tx, access, accountId, "REPORTED_PAYMENT");
        await finish();
        if (received) return { ok: true as const, message: "Payment received and recorded. Apply it to the servicing balance when ready.", reportedPaymentId: reported.id, receiptNumber };
        const outside = method === "ZELLE" || method === "OTHER" || method === "CASH_AT_STORE";
        return { ok: true as const, message: `Saved. It will be confirmed automatically when a source import shows it.${outside ? " Reminder: ensure this payment is posted to the authoritative financial record." : ""}` };
      }
      case "CANCEL_REPORTED_PAYMENT": {
        const reported = await tx.customerReportedPayment.findFirst({ where: { id: text(input.reportedPaymentId, 100), accountId, status: { in: ["PENDING_CONFIRMATION", "NOT_FOUND"] } } });
        if (!reported) throw new CollectionsError("This reported payment can't be cancelled.", 404);
        const reason = text(input.reason, 500);
        if (reason.length < 5) throw new CollectionsError("Write a short reason.");
        if (await tx.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId, type: PAYMENT_POSTED, after: { path: ["reportedPaymentId"], equals: reported.id } } })) throw new CollectionsError("This payment was applied. Reverse the ledger entry instead.", 409);
        await tx.customerReportedPayment.update({ where: { id: reported.id }, data: { status: "CANCELLED", resolvedAt: new Date(), resolutionNote: reason } });
        await event("REPORTED_PAYMENT_CANCELLED", { reportedPaymentId: reported.id }, reason);
        return { ok: true as const, message: "Reported payment cancelled." };
      }
    }
    throw new CollectionsError("Unknown action.");
  }, { timeout: 30_000 });
}

export const PROMISE_ACTIONS = ["RECORD_PROMISE", "CANCEL_PROMISE", "CREATE_PLAN", "CANCEL_PLAN", "REPORT_PAYMENT", "CANCEL_REPORTED_PAYMENT"] as const;

export type ResolutionSummary = { promisesKept: number; promisesPartial: number; promisesBroken: number; reportedConfirmed: number; reportedNotFound: number; plansBroken: number; plansCompleted: number; changedAccountIds: string[]; brokenAccountIds: string[]; partialAccountIds: string[]; notFoundAccountIds: string[] };

/**
 * Resolves every open promise and pending reported payment in the organization. Idempotent:
 * Historical outcomes reserve previously allocated evidence; only OPEN/PENDING rows change.
 */
export async function resolveOutcomes(db: Db, organizationId: string, settings: CollectionsSettings, today = chicagoToday()): Promise<ResolutionSummary> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${organizationId}`}))`;
  const summary: ResolutionSummary = { promisesKept: 0, promisesPartial: 0, promisesBroken: 0, reportedConfirmed: 0, reportedNotFound: 0, plansBroken: 0, plansCompleted: 0, changedAccountIds: [], brokenAccountIds: [], partialAccountIds: [], notFoundAccountIds: [] };
  const [reported, promises] = await Promise.all([
    db.customerReportedPayment.findMany({ where: { organizationId, status: "PENDING_CONFIRMATION" } }),
    db.paymentPromise.findMany({ where: { organizationId, status: "OPEN" } })
  ]);
  const accountIds = [...new Set([...reported.map(r => r.accountId), ...promises.map(p => p.accountId)])];
  if (!accountIds.length) return summary;
  // Include previously resolved rows: filtering only open rows made the same snapshot/payment
  // reusable on the next scheduler invocation. Existing history remains unchanged.
  const [snaps, reportHistory, promiseHistory, resolutionEvents] = await Promise.all([
    db.collectionAccountSnapshot.findMany({ where: { organizationId, accountId: { in: accountIds } }, select: { accountId: true, asOfDate: true, amountDueCents: true, daysPastDue: true, createdAt: true } }),
    db.customerReportedPayment.findMany({ where: { organizationId, accountId: { in: accountIds }, status: { not: "CANCELLED" } } }),
    db.paymentPromise.findMany({ where: { organizationId, accountId: { in: accountIds }, status: { in: ["OPEN", "KEPT", "PARTIALLY_KEPT", "BROKEN"] } } }),
    db.collectionAccountEvent.findMany({ where: { organizationId, accountId: { in: accountIds }, type: { in: ["REPORTED_PAYMENT_CONFIRMED", "PROMISE_KEPT", "PROMISE_PARTIALLY_KEPT"] } }, select: { after: true } })
  ]);
  // New events carry dated evidence and allocation; old events only had an outcome.
  // Reserve the entire promised/reported amount for ambiguous legacy records instead of crediting it again.
  const metadata = new Map<string, { evidenceDate?: string; allocatedCents?: number; confirmationBasis?: "AMOUNT_REDUCTION" | "DPD_ONLY" }>();
  for (const event of resolutionEvents) {
    const value = event.after;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const id = value.promiseId ?? value.reportedPaymentId;
    if (typeof id !== "string") continue;
    metadata.set(id, {
      evidenceDate: typeof value.evidenceDate === "string" ? value.evidenceDate : undefined,
      allocatedCents: typeof value.allocatedCents === "number" && Number.isInteger(value.allocatedCents) && value.allocatedCents >= 0 ? value.allocatedCents : undefined,
      confirmationBasis: value.confirmationBasis === "AMOUNT_REDUCTION" || value.confirmationBasis === "DPD_ONLY" ? value.confirmationBasis : undefined
    });
  }
  const byAccount = new Map<string, SnapshotPoint[]>();
  for (const s of snaps) byAccount.set(s.accountId, [...(byAccount.get(s.accountId) ?? []), { asOfDate: toYmd(s.asOfDate)!, amountDueCents: s.amountDueCents, daysPastDue: s.daysPastDue, createdAt: s.createdAt.toISOString() }]);
  const changed = new Set<string>();

  const planIds = new Set<string>();
  for (const accountId of accountIds) {
    const snapshots = byAccount.get(accountId) ?? [];
    const payments: AccountReportedFact[] = reportHistory.filter(p => p.accountId === accountId).map(p => ({
      id: p.id, amountCents: p.amountCents, paidDate: toYmd(p.paidDate)!, reportedDate: chicagoToday(p.reportedAt),
      baselineAmountDueCents: p.baselineAmountDueCents, baselineDaysPastDue: p.baselineDaysPastDue, status: p.status,
      resolvedDate: p.resolvedAt ? chicagoToday(p.resolvedAt) : undefined, ...metadata.get(p.id)
    }));
    // Confirm reported payments first, so the verified amount evidence can also satisfy a promise.
    const paymentOutcomes = resolveAccountReportedPayments({ payments, snapshots, today, windowDays: settings.reportedPaymentConfirmationDays });
    for (const payment of payments) {
      const outcome = paymentOutcomes.get(payment.id);
      if (!outcome || outcome.status === "PENDING_CONFIRMATION") continue;
      const saved = await db.customerReportedPayment.updateMany({ where: { id: payment.id, organizationId, accountId, status: "PENDING_CONFIRMATION" }, data: { status: outcome.status, resolvedAt: new Date(), resolutionNote: outcome.note } });
      if (!saved.count) continue;
      await db.collectionAccountEvent.create({ data: { organizationId, accountId, type: outcome.status === "CONFIRMED_BY_IMPORT" ? "REPORTED_PAYMENT_CONFIRMED" : "REPORTED_PAYMENT_NOT_FOUND", after: { reportedPaymentId: payment.id, ...(outcome.confirmationBasis ? { confirmationBasis: outcome.confirmationBasis } : {}), ...(outcome.evidenceDate ? { evidenceDate: outcome.evidenceDate } : {}) }, reason: outcome.note } });
      payment.status = outcome.status;
      payment.confirmationBasis = outcome.confirmationBasis;
      payment.evidenceDate = outcome.evidenceDate;
      payment.resolvedDate = today;
      if (outcome.status === "CONFIRMED_BY_IMPORT") summary.reportedConfirmed += 1;
      else { summary.reportedNotFound += 1; summary.notFoundAccountIds.push(accountId); }
      changed.add(accountId);
    }

    const accountPromises: AccountPromiseFact[] = promiseHistory.filter(p => p.accountId === accountId).map(p => ({
      id: p.id, planId: p.planId, status: p.status, promisedAmountCents: p.promisedAmountCents, promisedDate: toYmd(p.promisedDate)!, createdDate: chicagoToday(p.createdAt),
      baselineAmountDueCents: p.baselineAmountDueCents, baselineDaysPastDue: p.baselineDaysPastDue,
      resolvedDate: p.resolvedAt ? chicagoToday(p.resolvedAt) : undefined, ...metadata.get(p.id)
    }));
    const promiseOutcomes = resolveAccountPromises({ promises: accountPromises, snapshots, today, graceDays: settings.promiseGraceDays,
      reportedPayments: payments.map(p => ({ status: p.status, amountCents: p.amountCents, paidDate: p.paidDate, amountEvidence: p.confirmationBasis === "AMOUNT_REDUCTION", confirmedDate: p.evidenceDate ?? p.resolvedDate })) });
    for (const promise of accountPromises) {
      const outcome = promiseOutcomes.get(promise.id);
      if (!outcome || outcome.status === "OPEN") continue;
      const saved = await db.paymentPromise.updateMany({ where: { id: promise.id, organizationId, accountId, status: "OPEN" }, data: { status: outcome.status, resolvedAt: new Date(), resolutionNote: outcome.note } });
      if (!saved.count) continue;
      const allocatedCents = outcome.status === "KEPT" ? promise.promisedAmountCents : Math.min(promise.promisedAmountCents, outcome.reductionCents);
      await db.collectionAccountEvent.create({ data: { organizationId, accountId, type: `PROMISE_${outcome.status}`, after: { promiseId: promise.id, reductionCents: outcome.reductionCents, allocatedCents, ...(outcome.evidenceDate ? { evidenceDate: outcome.evidenceDate } : {}) }, reason: outcome.note } });
      if (outcome.status === "KEPT") summary.promisesKept += 1;
      if (outcome.status === "PARTIALLY_KEPT") { summary.promisesPartial += 1; summary.partialAccountIds.push(accountId); }
      if (outcome.status === "BROKEN") { summary.promisesBroken += 1; summary.brokenAccountIds.push(accountId); }
      if (promise.planId) planIds.add(promise.planId);
      changed.add(accountId);
    }
  }

  for (const planId of planIds) {
    const plan = await db.paymentPlan.findUnique({ where: { id: planId }, include: { installments: { select: { status: true } } } });
    if (!plan || plan.status !== "ACTIVE") continue;
    const next = resolvePlanStatus(plan.installments.map(i => i.status as InstallmentStatus));
    if (next === "ACTIVE") continue;
    await db.paymentPlan.update({ where: { id: plan.id }, data: { status: next, resolvedAt: new Date() } });
    if (next === "BROKEN") {
      // Remaining installments stay on record but are no longer expected.
      await db.paymentPromise.updateMany({ where: { planId: plan.id, status: "OPEN" }, data: { status: "CANCELLED", resolvedAt: new Date(), resolutionNote: "Plan broken" } });
      summary.plansBroken += 1;
      if (!summary.brokenAccountIds.includes(plan.accountId)) summary.brokenAccountIds.push(plan.accountId);
    } else summary.plansCompleted += 1;
    await db.collectionAccountEvent.create({ data: { organizationId, accountId: plan.accountId, type: `PLAN_${next}`, after: { planId: plan.id } } });
  }
  summary.changedAccountIds = [...changed];
  if (changed.size) await recalculateAccounts(db, organizationId, settings, [...changed]);
  return summary;
}
