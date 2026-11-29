import { closeReviewTasks, guidedCloseStatus, type CloseTask } from "@/lib/accounting-console/guided-close";
import { createHash, randomUUID } from "node:crypto";
import { parseAccountingCsv, type AccountingImportRow } from "@/lib/accounting-console/imports";
import { closeForDate, reconciliation, sumCents, suggestedMatches } from "@/lib/accounting-console/reconcile";
import { ACCOUNTING_IMPORT_KINDS, type AccountingAllocation, type AccountingImportKind, type AccountingRow, type AccountingState, type AllocationLine } from "@/lib/accounting-console/types";
import { linkedTransferRows, normalTransferDays, possiblePayoutRows, processorPayoutRows, transferDelay, transferPair } from "@/lib/accounting-console/internal-transfers";
import { historicalStart } from "@/lib/accounting-console/historical-close";
import { financialInstitutions, type FinancialInstitution } from "@/lib/accounting-console/bank-institutions";
import { AccountingError } from "./error";
import type { AccountingAccess } from "./policy";

export type AccountingCommand = Record<string, unknown>;
type Actor = Pick<AccountingAccess, "user" | "canReview" | "canManage">;
const fail = (message: string, status?: number): never => { throw new AccountingError(message, status); };
const str = (value: unknown, label: string, max = 120, optional = false): string => {
  const text = typeof value === "string" ? value.trim() : "";
  if ((!text && !optional) || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) fail("Enter a valid " + label + ".");
  return text;
};
const member = <T extends string>(value: unknown, values: readonly T[], name: string): T => {
  if (!values.includes(value as T)) return fail("Choose a valid " + name + ".");
  return value as T;
};
const date = (value: unknown) => {
  const day = str(value, "date", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) fail("Use a valid date in YYYY-MM-DD format.");
  return day;
};
export const centsFromDollars = (value: unknown): number => {
  const amount = str(value, "signed dollar amount", 24);
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return fail("Enter a signed dollar amount, for example -125.50.");
  const [whole, fraction = ""] = amount.replace(/[-,]/g, "").split(".");
  const cents = (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (amount.startsWith("-") ? -1 : 1);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > 2_147_483_647) return fail("Amount exceeds the pilot limit.");
  return cents || 0;
};
const selectedIds = (value: unknown, allowEmpty = false): string[] => {
  if (!Array.isArray(value) || value.length > 100 || (!allowEmpty && !value.length)) return fail("Select between one and 100 records.");
  const ids = value.map(item => str(item, "record reference"));
  if (ids.length !== new Set(ids).size) fail("A record can only be selected once.");
  return ids;
};
const fingerprint = (row: Pick<AccountingImportRow, "date" | "description" | "cents" | "group" | "grossCents" | "feeCents" | "sourceAccount">) =>
  JSON.stringify([row.date, row.description, row.cents, row.group, row.grossCents, row.feeCents, row.sourceAccount]);

function importMapping(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 16) return fail("Check the column mappings.");
  const fields = new Set(["date", "description", "amount", "providerId", "sourceKey", "payoutId", "group", "gross", "fee", "account", "sourceAccount", "net", "debit", "credit", "status", "replacesKey"]);
  return Object.fromEntries(Object.entries(value).map(([field, column]) => {
    if (!fields.has(field)) return fail("Check the column mappings.");
    return [field, str(column, "CSV column name", 200)];
  }));
}

export function accountingImport(state: AccountingState, input: AccountingCommand) {
  const account = state.accounts.find(row => row.id === input.accountId) ?? fail("Select an accounting account first.");
  const kind = member(input.kind, ACCOUNTING_IMPORT_KINDS, "import type");
  if (kind === "TEST_FEED" && account.testFeed !== "READY") fail("Enable the test feed before importing sandbox events.");
  const label = str(input.label, "import label", 150);
  const from = date(input.from), to = date(input.to);
  if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86_400_000) fail("Choose an inclusive period of at most 367 days.");
  const isStatement = kind === "BANK" || kind === "WAVE";
  const openingCents = isStatement ? centsFromDollars(input.opening) : null;
  const endingCents = isStatement ? centsFromDollars(input.ending) : null;
  if (typeof input.csv !== "string") return fail("Choose or paste a CSV file.");
  const sourceAccount = str(input.sourceAccount ?? account.importProfiles?.[kind]?.sourceAccount, "source account", 200, true) || undefined;
  const mapping = importMapping(input.mapping ?? account.importProfiles?.[kind]?.mapping);
  const noHeader = input.noHeader === undefined ? account.importProfiles?.[kind]?.noHeader : input.noHeader;
  if (noHeader !== undefined && typeof noHeader !== "boolean") fail("Choose whether the export has column names.");
  const parsed = parseAccountingCsv(input.csv, kind, mapping, sourceAccount, noHeader === true);
  const errors = [...parsed.errors];
  const providerAccounts = new Set(parsed.rows.map(row => row.sourceAccount).filter(Boolean));
  const previousSource = state.batches.find(batch => batch.accountId === account.id && batch.kind === kind && batch.sourceAccount)?.sourceAccount;
  const detectedSource = sourceAccount ?? (providerAccounts.size === 1 ? [...providerAccounts][0] : undefined);
  if (previousSource && detectedSource !== previousSource) errors.push("This account is already mapped to a different source or the source name is missing. Use the account from the previous report.");
  if (providerAccounts.size > 1) errors.push("This file contains several source accounts. Select one before importing.");
  const out = parsed.rows.filter(row => row.date < from || row.date > to);
  if (out.length) errors.push(out.length + " row(s) fall outside the selected period. Export the correct dates or adjust the period.");
  const movement = sumCents(parsed.rows);
  if (isStatement && (endingCents ?? 0) - (openingCents ?? 0) !== movement) errors.push("These rows do not roll from the opening balance to the ending balance. Check signs, account selection and coverage.");

  // Full banking/ledger reports are compared only within their declared, balanced coverage.
  // Preserve occurrences within each file, even when both rows have the same date and amount.
  const historical = state.rows.filter(row => row.accountId === account.id && row.kind === kind);
  const byKey = new Map(historical.filter(row => row.sourceKey).map(row => [row.sourceKey!, row]));
  const bySignature = new Map<string, AccountingRow[]>();
  if (isStatement || kind === "PROCESSOR") for (const row of historical) {
    if (!row.sourceKey && row.status === "POSTED") {
      const key = fingerprint(row);
      bySignature.set(key, [...(bySignature.get(key) ?? []), row]);
    }
  }
  const seen = new Map<string, number>();
  const sourceKeys = new Set<string>();
  const rows = parsed.rows.map(row => {
    const key = fingerprint(row), index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const existing = row.sourceKey ? byKey.get(row.sourceKey) : bySignature.get(key)?.[index];
    if (row.sourceKey) {
      if (kind !== "TEST_FEED" && sourceKeys.has(row.sourceKey)) errors.push("Duplicate source ID " + row.sourceKey + " in this file. Export a single version of each transaction.");
      sourceKeys.add(row.sourceKey);
    }
    if (kind === "TEST_FEED" && !row.sourceKey) errors.push("Every sandbox event needs a stable source ID.");
    if (existing && kind !== "TEST_FEED" && fingerprint(existing) !== key) errors.push("Source ID " + row.sourceKey + " changed. Check the provider report before importing a conflicting record.");
    return { row, existing };
  });
  const records = parsed.rows.map(row => JSON.stringify([fingerprint(row), row.sourceKey, row.status, row.replacesKey]));
  if (kind !== "TEST_FEED") records.sort();
  const digest = createHash("sha256").update(JSON.stringify([account.id, kind, from, to, openingCents, endingCents, detectedSource, records])).digest("hex");
  const replay = state.batches.some(batch => batch.digest === digest);
  if (!replay && kind !== "TEST_FEED" && state.closes.some(close => close.accountId === account.id && close.status === "CLOSED" && from <= close.to && to >= close.from)) errors.push("This import overlaps a signed-off period. Have a reviewer reopen the pilot reconciliation before changing its evidence.");
  return {
    account, kind, label, from, to, openingCents, endingCents, digest, replay, rows, sourceAccount: detectedSource,
    preview: { rows: parsed.rows.slice(0, 30), totalRows: parsed.rows.length, duplicates: rows.filter(entry => entry.existing && (kind !== "TEST_FEED" || fingerprint(entry.existing) === fingerprint(entry.row) && entry.existing.status === (entry.row.status ?? "POSTED"))).length, errors: [...new Set(errors)].slice(0, 25), ignored: parsed.ignored }
  };
}

const escapeCsv = (value: string | number) => {
  const raw = String(value);
  const safe = typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
};
function adjustmentCsv(allocations: AccountingAllocation[], state: AccountingState, exportId: string) {
  const records = [["Export reference", "Allocation ID", "Source transaction ID", "Source date", "Source description", "Allocation account", "Signed amount (USD)", "Revenue pathway", "Business reference"]];
  for (const allocation of allocations) {
    const row = state.rows.find(item => item.id === allocation.rowId)!;
    for (const line of allocation.lines) records.push([exportId, allocation.id, row.id, row.date, row.description, line.account, (line.cents / 100).toFixed(2), line.pathway ?? "", line.reference ?? ""]);
  }
  return records.map(record => record.map((value, index) => index === 6 && /^-?\d+\.\d{2}$/.test(value) ? value : escapeCsv(value)).join(",")).join("\r\n") + "\r\n";
}

export function applyAccountingCommand(state: AccountingState, input: AccountingCommand, actor: Actor, now = new Date()) {
  const action = str(input.action, "action");
  const at = now.toISOString();
  const user = actor.user.id;
  const event = (detail: string) => state.events.unshift({ id: randomUUID(), action, actor: user, at, detail });
  const requireManage = () => { if (!actor.canManage) fail("An accounting integration administrator must make this change.", 403); };
  const requireReview = () => { if (!actor.canReview) fail("An authorized accounting reviewer must make this change.", 403); };
  const openRow = (row: AccountingRow) => { if (closeForDate(state, row.accountId, row.date)) fail("This item is in a signed-off period. Ask an accounting reviewer to reopen the pilot reconciliation.", 409); };
  const account = () => state.accounts.find(item => item.id === input.accountId) ?? fail("Select an accounting account.");
  const sourceRow = (id: unknown) => state.rows.find(item => item.id === id) ?? fail("That source row is unavailable.", 404);
  const allocation = (id: unknown) => state.allocations.find(item => item.id === id) ?? fail("That allocation is unavailable.", 404);
  if (action === "CLOSE_REVIEW_EVIDENCE" || action === "CLOSE_REVIEW_SIGN" || action === "CLOSE_REVIEW_REOPEN") {
    if (action !== "CLOSE_REVIEW_EVIDENCE") requireReview();
    const month = str(input.month, "close month", 7);
    const currentMonth = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(now).slice(0, 7);
    const status = guidedCloseStatus(state, month, currentMonth);
    if (!status.valid) return fail("Choose a finished month from December 2025 or later.");
    const record = status.record ?? { tasks: {}, signoffs: [] };
    if (action === "CLOSE_REVIEW_REOPEN") {
      if (!status.active) return fail("This checklist has no active sign-off to reopen.", 409);
      const reason = str(input.reason, "reopen reason", 250);
      if (reason.length < 12) return fail("Explain why the checklist needs to be reopened.");
      status.active.reopened = { reason, actor: user, at };
      record.tasks = {};
      event("Reopened close checklist for " + month + ". " + reason);
      return {};
    }
    if (status.active) return fail("This checklist is signed off. A reviewer must reopen it before changing the evidence.", 409);
    const reference = str(input.reference, "supporting evidence reference", 250);
    if (reference.length < 4) return fail("Enter a supporting report or worksheet reference.");
    if (action === "CLOSE_REVIEW_EVIDENCE") {
      const task = input.task as CloseTask;
      if (!status.tasks.includes(task)) return fail("Choose a checklist item for this month.");
      if (record.tasks[task]?.reference === reference) return { unchanged: true };
      record.tasks[task] = { reference, actor: user, at };
      event("Recorded " + closeReviewTasks[task].label + " evidence for " + month + ". " + reference);
    } else {
      if (!status.banksReady) return fail("Finish bank and card sign-offs and resolve any opening balance or carryover gaps first.", 409);
      if (status.missingTasks.length) return fail("Record evidence for every checklist item before signing off.", 409);
      record.signoffs.unshift({ reference, actor: user, at, tasks: { ...record.tasks }, accounts: status.accounts });
      event("Signed off the close checklist for " + month + ". Financial reports: " + reference);
    }
    (state.guidedCloses ??= {})[month] = record;
  } else if (action === "ADD_ACCOUNT") {
    requireManage();
    const name = str(input.name, "account name");
    const kind = member(input.kind, ["BANK", "CARD", "CASH"] as const, "account type");
    if (state.accounts.some(item => item.name.toLowerCase() === name.toLowerCase())) fail("An account with that name already exists.", 409);
    if (state.accounts.length >= 40) fail("This pilot supports up to 40 accounting accounts.");
    const openedOn = input.openedOn ? date(input.openedOn) : undefined;
    state.accounts.push({ id: randomUUID(), name, kind, testFeed: "DISCONNECTED", createdAt: at, openedOn });
    event("Created accounting account " + name + ".");
  } else if (action === "SET_ACCOUNT_LABEL") {
    requireManage();
    const target = account();
    const name = str(input.name, "account nickname");
    const last4 = str(input.last4, "last four digits", 4, true);
    if (last4 && (!/^\d{4}$/.test(last4) || target.kind === "CASH")) fail("Use only the last four digits of a bank or card account.");
    if (state.accounts.some(item => item.id !== target.id && item.name.toLowerCase() === name.toLowerCase())) {
      fail("An account with that nickname already exists.", 409);
    }
    if (target.name === name && (target.last4 ?? "") === last4) return { unchanged: true };
    target.name = name;
    target.last4 = last4 || undefined;
    event("Updated the account nickname or masked identifier.");
  } else if (action === "SET_ACCOUNT_INSTITUTION") {
    requireManage();
    const target = account();
    if (target.kind === "CASH") fail("A cash-on-hand account does not have a bank or card connection.");
    const selected = input.institution === "" ? undefined : member(input.institution, Object.keys(financialInstitutions) as FinancialInstitution[], "financial institution");
    if (target.institution === selected) return { unchanged: true };
    target.institution = selected;
    event(selected ? "Selected " + financialInstitutions[selected].name + " as the statement source for " + target.name + "." : "Cleared the institution for " + target.name + ".");
  } else if (action === "SET_BACKFILL_OPENING") {
    requireReview();
    const target = account();
    const on = date(input.on);
    if (on !== historicalStart + "-01" && (on.slice(0, 7) !== historicalStart || on !== target.openedOn)) fail("Use December 1 or this account’s documented opening date in December.");
    const bankCents = centsFromDollars(input.bank);
    const waveCents = centsFromDollars(input.wave);
    if (target.openedOn && target.openedOn > historicalStart + "-31") fail("This account was not open in December 2025.");
    if (target.openedOn && target.openedOn > on && (bankCents !== 0 || waveCents !== 0)) fail("An account not yet open on the evidence date must have zero opening balances.");
    const reference = str(input.reference, "opening-balance evidence reference", 180);
    if (reference.length < 8) fail("Identify the reviewed opening-balance evidence.");
    target.backfillOpening = { on, bankCents, waveCents, reference, actor: user, at };
    event("Reviewed opening evidence for " + target.name + " on " + on + " · Bank cents " + bankCents + " · Wave cents " + waveCents + " · " + reference);
  } else if (action === "SET_ACCOUNT_OPEN_DATE") {
    requireManage();
    const target = account();
    const submitted = str(input.openedOn, "account opening date", 10, true);
    const openedOn = submitted ? date(submitted) : undefined;
    if (openedOn && (state.batches.some(batch => batch.accountId === target.id && batch.to < openedOn) || state.rows.some(row => row.accountId === target.id && row.date < openedOn))) fail("This opening date is later than existing account evidence.");
    target.openedOn = openedOn;
    event(openedOn ? "Recorded opening date " + openedOn + " for " + target.name + "." : "Cleared the opening date for " + target.name + ".");
  } else if (action === "SET_IMPORT_PROFILE") {
    requireManage();
    const target = account(), kind = member(input.kind, ACCOUNTING_IMPORT_KINDS, "import type");
    const mapping = importMapping(input.mapping) ?? {};
    const sourceAccount = str(input.sourceAccount, "source account", 200, true) || undefined;
    if (input.noHeader !== undefined && typeof input.noHeader !== "boolean") fail("Choose whether the export has column names.");
    target.importProfiles = { ...target.importProfiles, [kind]: { mapping, sourceAccount, noHeader: input.noHeader === true } };
    event("Saved reusable " + kind + " column mapping for " + target.name + ".");
  } else if (action === "SET_FEED") {
    requireManage();
    const target = account();
    target.testFeed = member(input.status, ["READY", "PAUSED", "DISCONNECTED"] as const, "test feed status");
    event("Sandbox feed is " + target.testFeed.toLowerCase() + " for " + target.name + ".");
  } else if (action === "IMPORT") {
    const prepared = accountingImport(state, input);
    if (prepared.preview.errors.length) fail(prepared.preview.errors.join(" "));
    if (prepared.replay) return { unchanged: true };
    const { account, kind, label, from, to, openingCents, endingCents, digest, sourceAccount, rows } = prepared;
    if (state.batches.length >= 500 || state.rows.length + rows.filter(item => !item.existing).length > 15_000) fail("This pilot workspace reached its import capacity. Ask accounting administration to plan archival.");
    const id = randomUUID();
    const feedIds = new Map(kind === "TEST_FEED" ? state.rows.filter(item => item.accountId === account.id && item.kind === kind && item.sourceKey).map(item => [item.sourceKey!, item]) : []);
    for (const entry of rows) {
      const row = entry.row, existing = kind === "TEST_FEED" && row.sourceKey ? feedIds.get(row.sourceKey) : entry.existing;
      const status = row.status ?? "POSTED";
      if (kind === "TEST_FEED") {
        if (row.replacesKey && row.replacesKey !== row.sourceKey) {
          const previous = feedIds.get(row.replacesKey);
          if (previous && previous.status !== "REMOVED") {
            event("Sandbox source " + previous.sourceKey + " replaced its " + previous.status + " version (" + previous.date + ", " + previous.cents + " cents).");
            previous.status = "REMOVED";
          }
        }
        if (existing && (fingerprint(existing) !== fingerprint(row) || existing.status !== status)) {
          // This connector cannot mutate statement or Wave evidence or change a closed balance.
          event("Sandbox source " + existing.sourceKey + " updated its " + existing.status + " version (" + existing.date + ", " + existing.cents + " cents).");
          Object.assign(existing, row, { status });
        }
      }
      if (existing) {
        if (!existing.batchIds.includes(id)) existing.batchIds.push(id);
      } else {
        const inserted = { ...row, id: randomUUID(), accountId: account.id, kind, status, batchIds: [id] };
        state.rows.push(inserted);
        if (kind === "TEST_FEED" && row.sourceKey) feedIds.set(row.sourceKey, inserted);
      }
    }
    state.batches.push({ id, accountId: account.id, kind, label, from, to, openingCents, endingCents, count: rows.length, at, digest, sourceAccount });
    event("Imported " + rows.length + " " + kind + " rows for " + account.name + " from " + from + " to " + to + ".");
  } else if (action === "MATCH" || action === "MATCH_SUGGESTIONS") {
    const target = account();
    const proposals = action === "MATCH_SUGGESTIONS" ? suggestedMatches(state, target.id).filter(item => selectedIds(input.bankIds).includes(item.bankIds[0]))
      : [{ bankIds: selectedIds(input.bankIds), bookIds: selectedIds(input.bookIds), processorIds: selectedIds(input.processorIds ?? [], true) }];
    if (!proposals.length) fail("There are no current clear matches to confirm.", 409);
    const used = new Set(state.matches.flatMap(match => [...match.bankIds, ...match.bookIds, ...match.processorIds]));
    for (const { bankIds, bookIds, processorIds } of proposals) {
      const read = (ids: string[], kind: AccountingImportKind) => ids.map(id => {
        const item = sourceRow(id);
        if (item.accountId !== target.id || item.kind !== kind || item.status !== "POSTED" || used.has(item.id) || item.timing) fail("One of these rows is unavailable, already matched, or marked as timing.", 409);
        openRow(item);
        used.add(item.id);
        return item;
      });
      const bank = read(bankIds, "BANK"), book = read(bookIds, "WAVE"), processor = read(processorIds, "PROCESSOR");
      const statementPeriods = state.batches.filter(batch => batch.kind === "BANK" && bank.every(row => row.batchIds.includes(batch.id)));
      const ledgerPeriods = state.batches.filter(batch => batch.kind === "WAVE" && book.every(row => row.batchIds.includes(batch.id)));
      if (!statementPeriods.some(statement => ledgerPeriods.some(ledger => statement.from === ledger.from && statement.to === ledger.to))) fail("Choose matching bank and Wave reports with the same account and dates.");
      if (sumCents(bank) !== sumCents(book) || (processor.length && sumCents(processor) !== sumCents(bank))) fail("These selections do not balance. Check signs, fees, and missing entries.");
      if (processor.length) {
        const transferRows = linkedTransferRows(state);
        if (bank.some(row => transferRows.has(row.id))) fail("A linked internal transfer cannot also be matched to a processor payout.", 409);
        const group = processor[0].group;
        const all = state.rows.filter(item => item.accountId === target.id && item.kind === "PROCESSOR" && item.group === group && item.status === "POSTED");
        if (!group || all.length !== processor.length || processor.some(item => item.group !== group)) fail("Select every entry in the same processor payout.");
      }
      state.matches.push({ id: randomUUID(), accountId: target.id, bankIds, bookIds, processorIds, at, actor: user });
    }
    event("Confirmed " + proposals.length + " balanced match(es) for " + target.name + ".");
  } else if (action === "UNMATCH") {
    const index = state.matches.findIndex(item => item.id === input.matchId);
    if (index < 0) return { unchanged: true };
    const match = state.matches[index];
    [...match.bankIds, ...match.bookIds, ...match.processorIds].forEach(id => openRow(sourceRow(id)));
    state.matches.splice(index, 1);
    event("Returned matched items to review.");
  } else if (action === "TIMING") {
    const row = sourceRow(input.rowId);
    openRow(row);
    if (row.kind !== "WAVE" || row.status !== "POSTED" || state.matches.some(match => match.bookIds.includes(row.id))) fail("Only an unmatched Wave entry can be marked as a timing difference.");
    const reason = str(input.reason, "clearing explanation", 500, true);
    if (reason && reason.length < 12) fail("Describe the timing difference and expected clearing date.");
    if (!reason) delete row.timing;
    else row.timing = { reason, actor: user, at };
    event("Updated timing evidence for " + row.id + ".");
  } else if (action === "LINK_TRANSFER") {
    const out = sourceRow(input.outId), incoming = sourceRow(input.inId);
    const reference = str(input.reference, "statement transfer reference or explanation", 180);
    if (reference.length < 8) fail("Record how you verified both sides of this transfer.");
    if (!transferPair(out, incoming)) fail("Choose equal and opposite statement rows in different accounts.");
    const existing = (state.transfers ?? []).find(item => !item.reopenedAt && item.outId === out.id && item.inId === incoming.id);
    if (existing) {
      if (existing.reviewedException) requireReview();
      if (existing.reference !== reference || existing.actor !== user) fail("This pair is already linked. Review the saved transfer evidence.", 409);
      return { unchanged: true };
    }
    openRow(out);
    openRow(incoming);
    const linked = linkedTransferRows(state);
    const payouts = processorPayoutRows(state);
    if (payouts.has(out.id) || payouts.has(incoming.id)) fail("A statement row already tied to a processor payout cannot be linked as an internal transfer.", 409);
    const possiblePayout = possiblePayoutRows(state);
    const exception = transferDelay(out, incoming) > normalTransferDays || possiblePayout.has(out.id) || possiblePayout.has(incoming.id);
    if (exception) {
      requireReview();
      if (input.reviewException !== true || reference.length < 20) fail("Confirm the exception and document why both entries are the same transfer and not a processor payout.");
    }
    if (linked.has(out.id) || linked.has(incoming.id)) fail("One side is already linked to a different transfer.", 409);
    if (state.allocations.some(item => item.rowId === out.id || item.rowId === incoming.id)) fail("Resolve the existing allocation before linking this transfer.", 409);
    (state.transfers ??= []).push({ id: randomUUID(), outId: out.id, inId: incoming.id, reference, actor: user, at, reviewedException: exception || undefined });
    event("Linked equal and opposite statement rows as an internal transfer. Wave unchanged.");
  } else if (action === "REOPEN_TRANSFER") {
    requireReview();
    const transfer = state.transfers?.find(item => item.id === input.transferId) ?? fail("Transfer link was not found.", 404);
    if (transfer.reopenedAt) return { unchanged: true };
    const reason = str(input.reason, "reason for reopening", 180);
    if (reason.length < 8) fail("Explain why the transfer needs to be reopened.");
    openRow(sourceRow(transfer.outId));
    openRow(sourceRow(transfer.inId));
    transfer.reopenedAt = at;
    transfer.reopenedBy = user;
    transfer.reopenReason = reason;
    event("Reopened an internal transfer link for review.");
  } else if (action === "SAVE_ALLOCATION") {
    const row = sourceRow(input.rowId);
    openRow(row);
    if (linkedTransferRows(state).has(row.id)) fail("This entry is linked as an internal transfer, not income or expense.", 409);
    if (row.kind !== "BANK" || row.status !== "POSTED" || state.matches.some(match => match.bankIds.includes(row.id))) fail("Only unmatched, posted statement activity can generate an allocation proposal.");
    const prior = state.allocations.find(item => item.rowId === row.id);
    if (prior && prior.status !== "DRAFT") fail("This allocation was already approved. Do not reclassify it without a separate adjustment.", 409);
    if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 20) return fail("Enter one to 20 allocation lines.");
    const lines: AllocationLine[] = input.lines.map(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return fail("Enter valid allocation lines.");
      const line = value as AccountingCommand;
      const cents = centsFromDollars(line.amount);
      if (cents === 0 || Math.sign(cents) !== Math.sign(row.cents)) fail("Allocation amounts must be nonzero and use the transaction’s sign.");
      return { account: str(line.account, "ledger account"), cents, pathway: str(line.pathway, "pathway", 80, true) || undefined, reference: str(line.reference, "business reference", 150, true) || undefined };
    });
    if (sumCents(lines) !== row.cents) fail("Allocation splits must add up to the full signed transaction amount.");
    const previous = prior ? JSON.stringify(prior.lines) : null;
    if (prior) Object.assign(prior, { at, lines, createdBy: user });
    else state.allocations.push({ id: randomUUID(), rowId: row.id, lines, status: "DRAFT", createdBy: user, at });
    event(previous ? "Revised allocation " + row.id + ". Previous splits: " + previous : "Saved draft allocation for " + row.id + ".");
  } else if (action === "DISMISS_ALLOCATION") {
    const item = allocation(input.id);
    openRow(sourceRow(item.rowId));
    if (item.createdBy !== user || item.status !== "DRAFT") requireReview();
    if (!["DRAFT", "APPROVED"].includes(item.status)) fail("Exported or confirmed allocations must be corrected in Wave.", 409);
    const reason = str(input.reason, "dismissal reason", 500);
    state.allocations = state.allocations.filter(prior => prior.id !== item.id);
    event("Dismissed allocation " + item.id + ": " + reason + ". Prior splits: " + JSON.stringify(item.lines));
  } else if (action === "APPROVE_ALLOCATION") {
    requireReview();
    const item = allocation(input.id), row = sourceRow(item.rowId);
    openRow(row);
    if (item.createdBy === user) fail("A different accounting reviewer must approve this allocation.", 403);
    if (item.status !== "DRAFT") fail("Only a draft allocation can be approved.", 409);
    if (state.matches.some(match => match.bankIds.includes(row.id))) fail("The statement item already matches Wave. Do not create an adjustment for it.", 409);
    item.status = "APPROVED";
    event("Approved allocation " + item.id + ".");
  } else if (action === "EXPORT") {
    requireReview();
    const items = selectedIds(input.ids).map(allocation);
    if (items.every(item => item.status === "EXPORTED" && item.exportId === items[0].exportId) && items[0].exportId &&
      state.allocations.filter(item => item.exportId === items[0].exportId).length === items.length) {
      return { unchanged: true, exportId: items[0].exportId, csv: adjustmentCsv(items, state, items[0].exportId) };
    }
    if (items.some(item => item.status !== "APPROVED")) fail("Export only approved, previously unexported allocations.", 409);
    for (const item of items) {
      openRow(sourceRow(item.rowId));
      if (state.matches.some(match => match.bankIds.includes(item.rowId))) fail("A selected transaction already matches Wave. Remove it from the adjustment batch.", 409);
    }
    const exportId = "ACC-" + randomUUID();
    for (const item of items) { item.status = "EXPORTED"; item.exportId = exportId; item.confirmation = at; }
    event("Prepared adjustment worksheet " + exportId + ". No entries were posted to Wave.");
    return { exportId, csv: adjustmentCsv(items, state, exportId) };
  } else if (action === "CONFIRM_EXPORT") {
    requireReview();
    const item = allocation(input.id), row = sourceRow(item.rowId), book = sourceRow(input.postedRowId);
    openRow(row);
    const exportId = item.exportId;
    if (item.status !== "EXPORTED" || !exportId || !item.confirmation) return fail("Only an exported allocation can be confirmed.");
    if (book.kind !== "WAVE" || book.status !== "POSTED" || book.accountId !== row.accountId || book.cents !== row.cents ||
      state.allocations.some(prior => prior.postedRowId === book.id) ||
      !state.batches.some(batch => book.batchIds.includes(batch.id) && batch.at > item.confirmation!)) fail("Choose an unused Wave row of the same account and amount from an import received after export.");
    if (!book.description.toUpperCase().includes(exportId.toUpperCase())) fail("Enter the worksheet export reference in the Wave journal memo and re-import to confirm this exact adjustment.");
    item.status = "CONFIRMED";
    item.postedRowId = book.id;
    item.confirmation = at;
    event("Confirmed Wave evidence " + book.id + " for " + item.id + ".");
  } else if (action === "ADD_RULE") {
    requireReview();
    const contains = str(input.contains, "matching text", 80);
    if (contains.length < 3) fail("Use at least three characters to identify a recurring transaction.");
    if (state.rules.some(item => item.active && item.contains.toLowerCase() === contains.toLowerCase())) fail("A recurring rule already uses that text.", 409);
    state.rules.push({ id: randomUUID(), contains, account: str(input.account, "ledger account"), pathway: str(input.pathway, "pathway", 80, true) || undefined, active: true });
    event("Added a recurring suggestion rule. It does not post entries.");
  } else if (action === "CLOSE") {
    requireReview();
    const target = account();
    const bankBatchId = str(input.bankBatchId, "statement"), waveBatchId = str(input.waveBatchId, "Wave export");
    const bank = state.batches.find(batch => batch.id === bankBatchId && batch.accountId === target.id && batch.kind === "BANK") ?? fail("Choose this account’s bank statement.");
    if (state.closes.some(close => close.accountId === target.id && close.status === "CLOSED" && close.from <= bank.to && close.to >= bank.from)) fail("An overlapping reconciliation is already signed off.", 409);
    const balance = reconciliation(state, bankBatchId, waveBatchId);
    if (balance.issues.length) fail(balance.issues.join(" "), 409);
    const unresolved = state.allocations.some(item => {
      const row = sourceRow(item.rowId);
      return row.accountId === target.id && row.date >= bank.from && row.date <= bank.to && item.status !== "CONFIRMED";
    });
    if (unresolved) fail("Resolve outstanding allocations in this period before signing off.", 409);
    state.closes.push({ id: randomUUID(), accountId: target.id, from: bank.from, to: bank.to, bankBatchId, waveBatchId, status: "CLOSED", at, actor: user });
    event("Signed off this pilot reconciliation. Wave was not locked or changed.");
  } else if (action === "REOPEN") {
    requireReview();
    const close = state.closes.find(item => item.id === input.id && item.status === "CLOSED") ?? fail("That reconciliation is not signed off.");
    const reason = str(input.reason, "reopen reason", 500);
    if (reason.length < 12) fail("Explain why this reconciliation needs to be reopened.");
    close.status = "REOPENED"; close.note = reason;
    event("Reopened pilot reconciliation " + close.id + ": " + reason);
  } else {
    fail("That accounting action is not supported.");
  }
  return {};
}
