import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { collectionsAccess } from "./access";
import { saved } from "./contract-opening";
import { chicagoToday, toYmd } from "../domain/money-dates";
import type { OpeningIdentity, StandaloneEntry } from "../domain/contract-opening";
import { buildPortfolio, standalonePortfolioProjection, type PortfolioFilter, type ImportedPortfolioRow, type StandalonePortfolioRow } from "../domain/portfolio-report";

/** Manager-only financial evidence report. One repeatable-read snapshot means an attachment cannot be counted on both sides of the same report. */
export async function getCollectionsPortfolio(actor: AuthenticatedUser | null, filter: PortfolioFilter, page: number, search: string, transaction?: Prisma.TransactionClient) {
  const read = async (tx: Prisma.TransactionClient) => {
    const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY", tx);
    const asOf = chicagoToday();
    const reportScope = { organizationId: org, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status: "COMMITTED" as const };
    const latest = await tx.collectionsImportRun.findFirst({ where: reportScope, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, asOfDate: true } });
    const [accounts, openings, events] = await Promise.all([
      tx.collectionAccount.findMany({ where: { organizationId: org, archivedAt: null, closedStatus: null }, select: { id: true, externalAccountId: true, accountType: true, buyerNameRaw: true, vehicleDescriptionRaw: true, stockNumberRaw: true, vin: true, vehicleId: true, customerId: true, lastImportRunId: true, missingFromImportAt: true,
        vehicle: { select: { organizationId: true, vin: true, stockNumber: true } },
        snapshots: { where: { organizationId: org, importRun: reportScope }, orderBy: [{ asOfDate: "desc" }, { importRun: { committedAt: "desc" } }, { importRunId: "desc" }], take: 1, select: { importRunId: true, asOfDate: true, totalBalanceCents: true, amountDueCents: true } } } }),
      tx.collectionContractOpening.findMany({ where: { organizationId: org, status: "OPEN", attachedAccountId: null } }),
      tx.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: "STANDALONE_LEDGER_ENTRY" }, select: { id: true, occurredAt: true, after: true }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }] })
    ]);
    const entriesByOpening = new Map<string, StandaloneEntry[]>();
    const openIds = new Set(openings.map(o => o.id));
    for (const event of events) {
      const value = event.after as unknown as StandaloneEntry & { openingId: string } | null;
      if (!value || !openIds.has(value.openingId)) continue;
      const entries = entriesByOpening.get(value.openingId) ?? [];
      entries.push({ id: event.id, type: value.type, amountCents: value.amountCents, effectiveDate: value.effectiveDate, reference: value.reference, evidence: value.evidence, reversesTransactionId: value.reversesTransactionId, postedAt: event.occurredAt.toISOString() });
      entriesByOpening.set(value.openingId, entries);
    }
    const imported: ImportedPortfolioRow[] = accounts.map(a => {
      const snap = a.snapshots[0];
      const valid = Boolean(snap && snap.importRunId === a.lastImportRunId);
      const current = valid && snap.importRunId === latest?.id && !a.missingFromImportAt;
      const vehicle = a.vehicle?.organizationId === org ? a.vehicle : null;
      return { id: a.id, customer: a.buyerNameRaw, vehicle: a.vehicleDescriptionRaw, reference: a.externalAccountId, accountType: a.accountType, customerId: a.customerId,
        vehicleId: a.vehicleId, vin: a.vin || vehicle?.vin || null, stockNumber: a.stockNumberRaw || vehicle?.stockNumber || null, canonicalVin: vehicle?.vin, canonicalStock: vehicle?.stockNumber,
        runId: valid ? snap.importRunId : null, missing: Boolean(a.missingFromImportAt),
        projection: { date: valid ? toYmd(snap.asOfDate) : null, balanceCents: valid ? snap.totalBalanceCents : null, dueCents: valid ? snap.amountDueCents : null, issue: !valid ? "No matching committed snapshot." : !current ? "Not confirmed by the latest report." : null } };
    });
    const standalone: StandalonePortfolioRow[] = openings.map(o => {
      const identity = o.identity as unknown as Partial<OpeningIdentity> | null;
      let projection: StandalonePortfolioRow["projection"];
      try {
        const confirmed = saved(o);
        if (confirmed.identity.customerId !== o.customerId || confirmed.identity.vehicleId !== o.vehicleId) throw new Error("Opening identity mismatch");
        projection = standalonePortfolioProjection(confirmed, entriesByOpening.get(o.id) ?? [], asOf);
      } catch { projection = { date: asOf, balanceCents: null, dueCents: null, issue: "Stored signed agreement needs review." }; }
      return { id: o.id, status: o.status, attachedAccountId: o.attachedAccountId, customer: typeof identity?.customerName === "string" ? identity.customerName : "Customer needs review", vehicle: typeof identity?.vehicleLabel === "string" ? identity.vehicleLabel : null, reference: o.reference, accountType: o.accountType, customerId: o.customerId, vehicleId: o.vehicleId,
        vin: typeof identity?.vin === "string" ? identity.vin : null, stockNumber: typeof identity?.stockNumber === "string" ? identity.stockNumber : null,
        projection };
    });
    const evidenceFingerprint = createHash("sha256").update(JSON.stringify({ latest: latest?.id ?? null, imported: [...imported].sort((a, b) => a.id.localeCompare(b.id)), standalone: [...standalone].sort((a, b) => a.id.localeCompare(b.id)), openings: openings.map(o => [o.id, o.confirmationHash]).sort(), entryIds: events.map(e => e.id).sort() })).digest("hex");
    return { ...buildPortfolio(imported, standalone, latest?.id ?? null, filter, page, search), reportDate: toYmd(latest?.asOfDate), asOf, evidenceFingerprint };
  };
  return transaction ? read(transaction) : prisma.$transaction(read, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
}


