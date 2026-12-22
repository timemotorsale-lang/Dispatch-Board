/**
 * Servicing ledger service (spec 25.1–25.3). In Release 1 this is a SHADOW ledger:
 * DealerCenter remains the system of record (SYSTEM_OF_RECORD is locked), so nothing here
 * takes money or changes what the customer owes in DealerCenter. It exists so the app can
 * prove, account by account, that its own calculations match DealerCenter (Stage 15).
 *
 * Transactions are append-only; corrections are reversals. Balances, amount past due and
 * days past due are always replayed from the transactions (domain/ledger.ts).
 */
import type { LedgerTransactionSource, LedgerTransactionType, Prisma, ServicingCalcMethod } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

import { resolveSystemOfRecord } from "../config/flags";
import { CollectionsError } from "../config/permissions";
import { buildSchedule, NEEDS_APPROVAL, replayLedger, REVERSIBLE_TYPES, type ContractTerms, type Frequency, type Installment, type LedgerTx } from "../domain/ledger";
import { addDays, chicagoToday, dateOnly, parseBusinessDate, parseMoneyToCents, parseWholeNumber, toYmd } from "../domain/money-dates";
import { summarizePaymentPerformance } from "../domain/payment-performance";
import type { CollectionsSettings } from "../domain/settings";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount, text } from "./account-service";
import { assertShadowPostingOpen, lockShadowPostingWrites } from "./period-control";
import { loadCollectionsSettings } from "./settings-store";

type Db = Prisma.TransactionClient;

export const LEDGER_ACTIONS = ["CREATE_CONTRACT", "POST_LEDGER_TRANSACTION", "RESCHEDULE"] as const;
const FREQUENCIES: Frequency[] = ["WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY"];
const TX_TYPES: LedgerTransactionType[] = ["PAYMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT", "LATE_FEE", "LATE_FEE_WAIVER", "FEE", "CREDIT", "ADJUSTMENT", "PAYOFF", "CHARGE_OFF", "RECOVERY", "REPO_EXPENSE", "SALE_PROCEEDS", "SIDE_NOTE_PAYMENT", "OPENING_BALANCE"];
const SOURCES: LedgerTransactionSource[] = ["CASH_DRAWER", "PROCESSOR", "ZELLE", "MONEY_ORDER", "IMPORT", "SYSTEM", "MANUAL"];

type ContractRow = Prisma.ServicingContractGetPayload<object>;

export function termsFrom(c: ContractRow): ContractTerms {
  return {
    calcMethod: c.calcMethod, frequency: c.frequency as Frequency, contractDate: toYmd(c.contractDate)!, firstDueDate: toYmd(c.firstDueDate)!,
    numberOfPayments: c.numberOfPayments, paymentAmountCents: c.paymentAmountCents, totalOfPaymentsCents: c.totalOfPaymentsCents,
    amountFinancedCents: c.amountFinancedCents, aprBasisPoints: c.aprBasisPoints, sideNoteCents: c.sideNoteCents
  };
}

/** Older revisions retain their original Chicago recording date if no effective date was stored. */
function scheduleDate(schedule: { version: number; effectiveDate: Date | null; createdAt: Date }, contractDate: Date) {
  return toYmd(schedule.effectiveDate) ?? (schedule.version === 1 ? toYmd(contractDate)! : chicagoToday(schedule.createdAt));
}

/** Replay payments across the dated schedule history, including amendments that were later superseded. */
export async function loadLedger(db: Db, contractId: string, settings: CollectionsSettings, asOf = chicagoToday()) {
  const contract = await db.servicingContract.findUniqueOrThrow({ where: { id: contractId } });
  const schedules = await db.paymentSchedule.findMany({ where: { contractId }, orderBy: { version: "asc" }, include: { installments: { orderBy: { number: "asc" } } } });
  const original = schedules.find(s => s.version === 1);
  const eligible = schedules.filter(s => s.version > 1 && scheduleDate(s, contract.contractDate) <= asOf);
  const schedule = eligible.at(-1) ?? original ?? null;
  const txs = await db.ledgerTransaction.findMany({ where: { contractId }, orderBy: [{ effectiveDate: "asc" }, { postedAt: "asc" }, { id: "asc" }] });
  const installments = (rows: { number: number; dueDate: Date; amountCents: number; principalCents: number | null; interestCents: number | null }[]): Installment[] => rows.map(i => ({ number: i.number, dueDate: toYmd(i.dueDate)!, amountCents: i.amountCents, principalCents: i.principalCents ?? undefined, interestCents: i.interestCents ?? undefined }));
  const ledgerTxs: LedgerTx[] = txs.map(t => ({ id: t.id, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate)!, postedAt: t.postedAt.toISOString(), reversesTransactionId: t.reversesTransactionId }));
  const state = replayLedger(termsFrom(contract), installments(original?.installments ?? []), ledgerTxs, asOf, settings.ledger.allocationOrder, eligible.map(s => ({ version: s.version, effectiveDate: scheduleDate(s, contract.contractDate), recordedAt: s.createdAt.toISOString(), installments: installments(s.installments) })));
  if (!original) state.warnings.push("No original payment schedule exists for this contract; review the source agreement.");
  return { contract, schedule, schedules, transactions: txs, state };
}

/** Serialize financial writes for one contract; the caller must be in a database transaction. */
export async function lockLedgerContract(db: Db, input: { contractId: string; organizationId: string; accountId: string }) {
  const locked = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "ServicingContract" WHERE "id" = ${input.contractId} AND "organizationId" = ${input.organizationId} AND "accountId" = ${input.accountId} FOR UPDATE`;
  if (!locked.length) throw new CollectionsError("The servicing contract does not belong to this account.", 409);
}

/** Post one transaction (append-only), store how it was split, and return the new state. Used by people and by Stage 15's shadow posting. */
export async function postLedgerTransaction(db: Db, input: {
  organizationId: string; contractId: string; accountId: string; type: LedgerTransactionType; amountCents: number; effectiveDate: string; source: LedgerTransactionSource;
  referenceNumber?: string | null; memo?: string; enteredByUserId: string | null; approvedByUserId?: string | null; reversesTransactionId?: string | null; idempotencyKey?: string | null; settings: CollectionsSettings;
}) {
  await lockShadowPostingWrites(db, input.organizationId);
  await lockLedgerContract(db, input);
  if (NEEDS_APPROVAL.includes(input.type) && !input.approvedByUserId) throw new CollectionsError("This kind of entry needs an approver.", 403);
  if (input.type !== "ADJUSTMENT" && input.amountCents < 0) throw new CollectionsError("Amounts must be positive (use a reversal or a credit to take money back).");
  const isReversal = input.type === "PAYMENT_REVERSAL" || input.type === "RETURNED_PAYMENT";
  if (isReversal) {
    const target = input.reversesTransactionId ? await db.ledgerTransaction.findFirst({ where: { id: input.reversesTransactionId, contractId: input.contractId } }) : null;
    if (!target || !REVERSIBLE_TYPES.includes(target.type)) throw new CollectionsError("Choose the payment to reverse.", 400);
    if (input.effectiveDate < toYmd(target.effectiveDate)!) throw new CollectionsError("A reversal cannot be dated before the original payment.");
    input = { ...input, amountCents: target.amountCents };
  }
  if (input.idempotencyKey) {
    const existing = await db.ledgerTransaction.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      if (existing.organizationId !== input.organizationId || existing.accountId !== input.accountId || existing.contractId !== input.contractId || existing.type !== input.type || existing.amountCents !== input.amountCents || toYmd(existing.effectiveDate) !== input.effectiveDate || existing.source !== input.source || existing.referenceNumber !== (input.referenceNumber ?? null) || existing.memo !== (input.memo ?? "") || existing.reversesTransactionId !== (input.reversesTransactionId ?? null)) throw new CollectionsError("This transaction reference was already used for a different entry. Review the existing transaction before retrying.", 409);
      return { transactionId: existing.id, duplicate: true as const };
    }
  }
  if (input.referenceNumber && input.enteredByUserId && input.source !== "IMPORT" && input.source !== "SYSTEM") {
    const referenced = await db.ledgerTransaction.findMany({ where: { contractId: input.contractId, type: input.type, referenceNumber: input.referenceNumber }, take: 2 });
    if (referenced.length) {
      const existing = referenced[0];
      if (referenced.length === 1 && existing.amountCents === input.amountCents && toYmd(existing.effectiveDate) === input.effectiveDate && existing.source === input.source && existing.memo === (input.memo ?? "") && existing.reversesTransactionId === (input.reversesTransactionId ?? null)) return { transactionId: existing.id, duplicate: true as const };
      throw new CollectionsError("That source reference is already recorded for this kind of entry. Compare the existing entry before retrying.", 409);
    }
  }
  if (isReversal && await db.ledgerTransaction.findFirst({ where: { reversesTransactionId: input.reversesTransactionId }, select: { id: true } })) throw new CollectionsError("That payment was already reversed.", 409);
  await assertShadowPostingOpen(db, input.organizationId, input.effectiveDate);
  const tx = await db.ledgerTransaction.create({ data: {
    organizationId: input.organizationId, contractId: input.contractId, accountId: input.accountId, type: input.type, amountCents: input.amountCents,
    effectiveDate: dateOnly(input.effectiveDate), source: input.source, referenceNumber: input.referenceNumber ?? null, memo: input.memo ?? "",
    enteredByUserId: input.enteredByUserId, approvedByUserId: input.approvedByUserId ?? null, reversesTransactionId: input.reversesTransactionId ?? null, idempotencyKey: input.idempotencyKey ?? null
  } });
  const { state } = await loadLedger(db, input.contractId, input.settings, input.effectiveDate > chicagoToday() ? input.effectiveDate : chicagoToday());
  const split = state.allocations[tx.id] ?? [];
  if (split.length) await db.ledgerAllocation.createMany({ data: split.map(a => ({ transactionId: tx.id, bucket: a.bucket, amountCents: a.amountCents, installmentNumber: a.installmentNumber ?? null })) });
  return { transactionId: tx.id, duplicate: false as const, state };
}

export async function ledgerAction(actor: AuthenticatedUser | null, accountId: string, input: Record<string, unknown>) {
  const action = text(input.action, 40);
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  return prisma.$transaction(async tx => {
    await lockShadowPostingWrites(tx, access.organizationId);
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const account = await findAccount(tx, access, accountId);
    const org = access.organizationId;
    switch (action) {
      case "CREATE_CONTRACT": {
        if (await tx.servicingContract.findUnique({ where: { accountId }, select: { id: true } })) throw new CollectionsError("This account already has a servicing contract.", 409);
        const money = (v: unknown, label: string, required = true) => { const c = parseMoneyToCents(v); if (c === undefined || (required && (c === null || c <= 0)) || (c !== null && c < 0)) throw new CollectionsError(`Enter a valid ${label}.`); return c ?? 0; };
        const frequency = (FREQUENCIES as string[]).includes(String(input.frequency)) ? (input.frequency as Frequency) : null;
        if (!frequency) throw new CollectionsError("Choose weekly, biweekly, semimonthly or monthly.");
        const calcMethod: ServicingCalcMethod = input.calcMethod === "SIMPLE_INTEREST" ? "SIMPLE_INTEREST" : "FIXED_PAYMENT";
        const count = parseWholeNumber(input.numberOfPayments);
        if (!count || count < 1) throw new CollectionsError("Enter the number of payments.");
        const firstDue = parseBusinessDate(input.firstDueDate), contractDate = parseBusinessDate(input.contractDate) ?? toYmd(account.contractDate);
        if (!firstDue || !contractDate) throw new CollectionsError("Enter the contract date and first due date.");
        await assertShadowPostingOpen(tx, org, contractDate);
        const payment = money(input.paymentAmount, "payment amount");
        const amountFinanced = money(input.amountFinanced, "amount financed", calcMethod === "SIMPLE_INTEREST");
        const apr = input.apr === undefined || input.apr === "" ? null : Math.round(Number(input.apr) * 100);
        if (calcMethod === "SIMPLE_INTEREST" && (apr === null || !Number.isFinite(apr) || apr < 0 || apr > 10_000)) throw new CollectionsError("Enter the APR for a simple-interest contract.");
        const total = calcMethod === "FIXED_PAYMENT" ? (money(input.totalOfPayments, "total of payments", false) || payment * count) : 0;
        const terms: ContractTerms = { calcMethod, frequency, contractDate, firstDueDate: firstDue, numberOfPayments: count, paymentAmountCents: payment, totalOfPaymentsCents: total, amountFinancedCents: amountFinanced, aprBasisPoints: apr, sideNoteCents: money(input.sideNote, "side note", false) };
        let installments: Installment[];
        try { installments = buildSchedule(terms, { weekendRule: settings.ledger.weekendRule, holidays: settings.ledger.holidays }); } catch (e) { throw new CollectionsError(e instanceof Error ? e.message : "Those terms don't work."); }
        const contract = await tx.servicingContract.create({ data: {
          organizationId: org, accountId, accountType: account.accountType, calcMethod, cashPriceCents: money(input.cashPrice, "cash price", false), downPaymentCents: money(input.downPayment, "down payment", false),
          sideNoteCents: terms.sideNoteCents, feesCents: money(input.fees, "fees", false), amountFinancedCents: amountFinanced, totalOfPaymentsCents: calcMethod === "FIXED_PAYMENT" ? total : installments.reduce((s, i) => s + i.amountCents, 0),
          aprBasisPoints: apr, paymentAmountCents: payment, frequency, numberOfPayments: count, firstDueDate: dateOnly(firstDue), contractDate: dateOnly(contractDate), source: "MANUAL", createdByUserId: access.actor.id
        } });
        await tx.paymentSchedule.create({ data: { organizationId: org, contractId: contract.id, version: 1, effectiveDate: dateOnly(contractDate), reason: "Original schedule", createdByUserId: access.actor.id, installments: { create: installments.map(i => ({ number: i.number, dueDate: dateOnly(i.dueDate), amountCents: i.amountCents, principalCents: i.principalCents ?? null, interestCents: i.interestCents ?? null })) } } });
        await recordAccountEvent(tx, { organizationId: org, accountId, type: "LEDGER_CONTRACT_CREATED", userId: access.actor.id, after: { contractId: contract.id, calcMethod, frequency, numberOfPayments: count } });
        return { ok: true as const, message: `Shadow contract created with ${count} ${frequency.toLowerCase()} payments.` };
      }
      case "POST_LEDGER_TRANSACTION": {
        const contract = await tx.servicingContract.findUnique({ where: { accountId } });
        if (!contract) throw new CollectionsError("Create the servicing contract first.", 409);
        const type = (TX_TYPES as string[]).includes(String(input.type)) ? (input.type as LedgerTransactionType) : null;
        if (!type) throw new CollectionsError("Choose the kind of entry.");
        const amount = type === "PAYMENT_REVERSAL" || type === "RETURNED_PAYMENT" || type === "CHARGE_OFF" ? 0 : parseMoneyToCents(input.amount);
        if (amount === null || amount === undefined || (type !== "ADJUSTMENT" && type !== "CHARGE_OFF" && type !== "PAYMENT_REVERSAL" && type !== "RETURNED_PAYMENT" && amount <= 0)) throw new CollectionsError("Enter a valid amount.");
        const enteredDate = parseBusinessDate(input.effectiveDate);
        if (enteredDate === undefined) throw new CollectionsError("Enter a valid effective date.");
        const date = enteredDate ?? chicagoToday();
        const memo = text(input.memo, 500);
        if (NEEDS_APPROVAL.includes(type) && memo.length < 5) throw new CollectionsError("Reversals, returned payments, adjustments, waivers, credits and charge-offs need a reason in the memo.");
        const source = (SOURCES as string[]).includes(String(input.source)) ? (input.source as LedgerTransactionSource) : "MANUAL";
        const requestId = text(input.requestId, 100);
        if (requestId && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)) throw new CollectionsError("Invalid transaction request reference.");
        const result = await postLedgerTransaction(tx, {
          organizationId: org, contractId: contract.id, accountId, type, amountCents: amount, effectiveDate: date, source, referenceNumber: text(input.referenceNumber, 80) || null, memo,
          enteredByUserId: access.actor.id, approvedByUserId: NEEDS_APPROVAL.includes(type) ? access.actor.id : null, reversesTransactionId: text(input.reversesTransactionId, 100) || null, idempotencyKey: requestId ? `manual:${contract.id}:${requestId}` : null, settings
        });
        if (result.duplicate) return { ok: true as const, message: "This entry was already recorded in the shadow ledger." };
        await recordAccountEvent(tx, { organizationId: org, accountId, type: "LEDGER_TRANSACTION", userId: access.actor.id, after: { transactionId: result.transactionId, type, amountCents: amount, effectiveDate: date }, reason: memo });
        return { ok: true as const, message: `${type.toLowerCase().replaceAll("_", " ")} recorded in the shadow ledger.` };
      }
      case "RESCHEDULE": {
        // A due-date change / deferral: a new schedule version that moves unpaid installments from one number on (spec 25.2).
        const contract = await tx.servicingContract.findUnique({ where: { accountId } });
        if (!contract) throw new CollectionsError("Create the servicing contract first.", 409);
        const from = parseWholeNumber(input.fromInstallment), days = parseWholeNumber(input.shiftDays);
        const reason = text(input.reason, 500);
        if (!from || !days || days < 1 || days > 366) throw new CollectionsError("Choose the first payment to move and how many days to move it.");
        if (reason.length < 5) throw new CollectionsError("Give the reason (for example the approved extension).");
        const enteredDate = parseBusinessDate(input.effectiveDate);
        if (enteredDate === undefined) throw new CollectionsError("Enter a valid effective date.");
        const effectiveDate = enteredDate ?? chicagoToday();
        const requestKey = text(input.requestId, 100) || null;
        if (requestKey && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestKey)) throw new CollectionsError("Invalid schedule request reference.");
        const expectedVersion = parseWholeNumber(input.expectedVersion);
        if (expectedVersion === undefined || (expectedVersion !== null && expectedVersion < 1)) throw new CollectionsError("Invalid schedule version.");
        await lockLedgerContract(tx, { contractId: contract.id, organizationId: org, accountId });
        const current = await tx.paymentSchedule.findFirstOrThrow({ where: { contractId: contract.id, isCurrent: true }, include: { installments: { orderBy: { number: "asc" } } } });
        if (requestKey) {
          const prior = await tx.paymentSchedule.findUnique({ where: { contractId_requestKey: { contractId: contract.id, requestKey } }, include: { installments: { orderBy: { number: "asc" } } } });
          if (prior) {
            const previous = await tx.paymentSchedule.findUnique({ where: { contractId_version: { contractId: contract.id, version: prior.version - 1 } }, include: { installments: { orderBy: { number: "asc" } } } });
            const matches = previous && (expectedVersion === null || expectedVersion === previous.version) && scheduleDate(prior, contract.contractDate) === effectiveDate && prior.reason === reason && previous.installments.some(i => i.number === from) && prior.installments.length === previous.installments.length && prior.installments.every((i, idx) => i.number === previous.installments[idx].number && toYmd(i.dueDate) === addDays(toYmd(previous.installments[idx].dueDate)!, i.number >= from ? days : 0));
            if (!matches) throw new CollectionsError("That schedule request was already used for different terms. Review the saved revision.", 409);
            return { ok: true as const, message: `Schedule version ${prior.version} was already recorded.` };
          }
        }
        if (expectedVersion !== null && expectedVersion !== current.version) throw new CollectionsError("The schedule changed since you opened it. Refresh and review the latest version.", 409);
        await assertShadowPostingOpen(tx, org, effectiveDate);
        if (effectiveDate < scheduleDate(current, contract.contractDate)) throw new CollectionsError("The effective date cannot precede the latest revision. Review the previously approved schedule first.", 409);
        if (!current.installments.some(i => i.number === from)) throw new CollectionsError("Choose a payment number on the current schedule.");
        // Include posted future-effective transactions in the paid-installment safety check.
        const lastEntry = await tx.ledgerTransaction.findFirst({ where: { contractId: contract.id }, orderBy: { effectiveDate: "desc" }, select: { effectiveDate: true } });
        const lastEntryDate = toYmd(lastEntry?.effectiveDate);
        // Preserve already-posted history, including returned payments and allocated future entries.
        // Do not place a new revision before an existing entry or at a pre-entered future posting date.
        if (lastEntryDate && (effectiveDate < lastEntryDate || (effectiveDate === lastEntryDate && effectiveDate > chicagoToday()))) throw new CollectionsError("The schedule revision cannot precede an existing ledger entry or overlap a pre-entered future entry. Review the source history and record a later effective date.", 409);
        const checkDate = [effectiveDate, chicagoToday(), lastEntryDate ?? ""].sort().at(-1)!;
        const { state } = await loadLedger(tx, contract.id, settings, checkDate);
        if (state.warnings.length) throw new CollectionsError("Review the existing shadow ledger warnings before revising the schedule.", 409);
        if (state.paidOff || state.chargedOffCents > 0) throw new CollectionsError("A paid-off or charged-off shadow contract cannot be rescheduled.", 409);
        if (state.installments.some(i => i.number >= from && i.paidCents > 0)) throw new CollectionsError("Choose a later payment: paid and partially paid installments cannot be moved.", 409);
        await tx.paymentSchedule.update({ where: { id: current.id }, data: { isCurrent: false } });
        const next = await tx.paymentSchedule.create({ data: {
          organizationId: org, contractId: contract.id, version: current.version + 1, reason, effectiveDate: dateOnly(effectiveDate), requestKey, approvedByUserId: access.actor.id, createdByUserId: access.actor.id,
          installments: { create: current.installments.map(i => ({ number: i.number, dueDate: i.number >= from ? dateOnly(addDays(toYmd(i.dueDate)!, days)) : i.dueDate, amountCents: i.amountCents, principalCents: i.principalCents, interestCents: i.interestCents })) }
        } });
        await recordAccountEvent(tx, { organizationId: org, accountId, type: "LEDGER_RESCHEDULED", userId: access.actor.id, before: { version: current.version }, after: { version: next.version, effectiveDate, fromInstallment: from, shiftDays: days }, reason });
        return { ok: true as const, message: `Schedule version ${next.version}: payments from #${from} moved ${days} days.` };
      }
      default:
        throw new CollectionsError("Unknown ledger action.");
    }
  });
}

/** Account page: the shadow ledger, replayed to today. */
export async function getAccountLedger(actor: AuthenticatedUser | null, accountId: string) {
  const access = await collectionsAccess(actor, "VIEW");
  await findAccount(prisma, access, accountId);
  const settings = await loadCollectionsSettings(access.organizationId);
  const contract = await prisma.servicingContract.findUnique({ where: { accountId }, select: { id: true } });
  const base = { systemOfRecord: resolveSystemOfRecord(), canPost: access.role === "ADMIN" };
  if (!contract) return { ...base, contract: null };
  const l = await prisma.$transaction(tx => loadLedger(tx, contract.id, settings));
  const allocs = await prisma.ledgerAllocation.findMany({ where: { transaction: { contractId: contract.id } } });
  const allocationsByTransaction = new Map<string, typeof allocs>();
  for (const allocation of allocs) {
    const existing = allocationsByTransaction.get(allocation.transactionId);
    if (existing) existing.push(allocation);
    else allocationsByTransaction.set(allocation.transactionId, [allocation]);
  }
  const reversed = new Set(l.state.reversed);
  return {
    ...base,
    contract: { id: l.contract.id, calcMethod: l.contract.calcMethod, frequency: l.contract.frequency, numberOfPayments: l.contract.numberOfPayments, paymentAmountCents: l.contract.paymentAmountCents, aprBasisPoints: l.contract.aprBasisPoints, source: l.contract.source, status: l.contract.status },
    scheduleVersion: l.schedule?.version ?? null,
    paymentPerformance: summarizePaymentPerformance(l.contract, l.state, l.transactions),
    scheduleHistory: l.schedules.map(s => ({ version: s.version, effectiveDate: scheduleDate(s, l.contract.contractDate), reason: s.reason, recordedAt: s.createdAt.toISOString(), approved: Boolean(s.approvedByUserId), installments: s.installments.map(i => ({ number: i.number, dueDate: toYmd(i.dueDate)!, amountCents: i.amountCents })) })),
    state: { ...l.state, allocations: undefined },
    transactions: l.transactions.map(t => ({ id: t.id, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate), source: t.source, referenceNumber: t.referenceNumber, memo: t.memo, reversed: reversed.has(t.id), reversesTransactionId: t.reversesTransactionId,
      split: (l.state.allocations[t.id] ?? (allocationsByTransaction.get(t.id) ?? []).map(a => ({ bucket: a.bucket, amountCents: a.amountCents, installmentNumber: a.installmentNumber ?? undefined }))) }))
  };
}
