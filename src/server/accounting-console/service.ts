import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { emptyAccountingState, type AccountingState, type AccountingView } from "@/lib/accounting-console/types";
import { AccountingError, type AccountingAccess } from "./policy";
import { accountingImport, applyAccountingCommand, type AccountingCommand } from "./workflow";
import { readOperationalEvidence } from "./operational-evidence";
import { readAccountingVendorBalances } from "./vendor-balances";

const dateInChicago = (value: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(value);
async function view(access: AccountingAccess, state: AccountingState, revision: number): Promise<AccountingView> {
  const now = new Date(), to = dateInChicago(now);
  const from = dateInChicago(new Date(now.getTime() - 90 * 86_400_000));
  const [external, vendors] = await Promise.allSettled([
    readOperationalEvidence(access.organizationId, from, to),
    readAccountingVendorBalances(access.organizationId, to)
  ]);
  return { ...state, revision, viewerId: access.user.id,
    external: external.status === "fulfilled" ? external.value : [],
    externalUnavailable: external.status === "rejected",
    vendorBalances: vendors.status === "fulfilled" ? vendors.value : undefined,
    vendorBalancesUnavailable: vendors.status === "rejected" };
}
async function read(access: AccountingAccess) {
  const row = await prisma.accountingConsolePilot.findUnique({ where: { organizationId: access.organizationId } });
  return { state: row ? row.state as unknown as AccountingState : emptyAccountingState(), revision: row?.revision ?? 0 };
}
export async function readAccountingConsole(access: AccountingAccess) {
  const { state, revision } = await read(access);
  return view(access, state, revision);
}
export async function runAccountingCommand(access: AccountingAccess, input: AccountingCommand) {
  const { state, revision } = await read(access);
  if (input.action === "PREVIEW_IMPORT") return { preview: accountingImport(state, input).preview, revision };
  if (!Number.isInteger(input.revision) || input.revision !== revision) {
    // Retrying a completed import/export after a network failure is safe and still checks access.
    if (input.action !== "IMPORT" && input.action !== "EXPORT" && input.action !== "LINK_TRANSFER") throw new AccountingError("Another update changed these records.", 409);
    const prior = applyAccountingCommand(structuredClone(state), input, access);
    if (!prior.unchanged) throw new AccountingError("Another update changed these records.", 409);
    const current = await view(access, state, revision);
    return prior.csv ? { state: current, csv: prior.csv, exportId: prior.exportId } : current;
  }
  const result = applyAccountingCommand(state, input, access);
  let next = revision;
  if (!result.unchanged) {
    await prisma.accountingConsolePilot.upsert({
      where: { organizationId: access.organizationId },
      update: {},
      create: { organizationId: access.organizationId, state: emptyAccountingState() as unknown as Prisma.InputJsonValue }
    });
    const changed = await prisma.accountingConsolePilot.updateMany({
      where: { organizationId: access.organizationId, revision },
      data: { revision: { increment: 1 }, state: state as unknown as Prisma.InputJsonValue }
    });
    if (changed.count !== 1) throw new AccountingError("Another update changed these records.", 409);
    next++;
  }
  const updated = await view(access, state, next);
  return result.csv ? { state: updated, csv: result.csv, exportId: result.exportId } : updated;
}
