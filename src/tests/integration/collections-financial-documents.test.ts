import { PDFDocument } from "pdf-lib";
import { createHash } from "node:crypto";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { chicagoToday, addDays } from "@/features/collections/domain/money-dates";
import { getFinancialDocuments, generateFinancialDocument, FINANCIAL_DOCUMENT_EVENT, FINANCIAL_DOCUMENT_TYPE } from "@/features/collections/server/financial-documents";
import { previewCollectionsImport, commitCollectionsImport } from "@/features/collections/server/import-service";
import { importHistory } from "@/features/collections/server/migration-service";
import { createCollectionsTestOrg, fixtureBytes, RUN_COLLECTIONS_DB } from "./collections-helpers";

const enc = (str: string) => new TextEncoder().encode(str);

describe.skipIf(!RUN_COLLECTIONS_DB)("internal financial document workflow (database)", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string;
  let storageRoot: string | undefined;
  const today = chicagoToday();
  const month = today.slice(0, 7);

  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    storageRoot = await mkdtemp(join(tmpdir(), "collections-financial-db-test-"));
    vi.stubEnv("DOCUMENT_LIBRARY_LOCAL_STORAGE_ROOT", storageRoot);
    const initial = await previewCollectionsImport(ctx.owner, { fileName: "active.csv", bytes: fixtureBytes("active-accounts.sample.csv"), asOfDate: today });
    await commitCollectionsImport(ctx.owner, initial.runId);
    accountId = (await prisma.collectionAccount.findFirstOrThrow({ where: { organizationId: ctx.organizationId, externalAccountId: "FAKE-1001" } })).id;
  });

  afterAll(async () => { vi.unstubAllEnvs(); if (storageRoot) await rm(storageRoot, { recursive: true, force: true }); });

  it("does not let a reported balance substitute for contract and transaction evidence", async () => {
    const result = await getFinancialDocuments(ctx.owner, accountId, month);
    expect(result.statement.token).toBeNull();
    expect(result.payoff.token).toBeNull();
    expect(result.statement.reasons.join(" ")).toMatch(/servicing contract/);
    await expect(generateFinancialDocument(ctx.owner, accountId, { kind: "PAYOFF_REVIEW", month, expectedToken: "not-evidence" })).rejects.toThrow(/servicing contract/);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: FINANCIAL_DOCUMENT_EVENT } })).toBe(0);
  });

  it("generates only internal matching-balance and evidenced payment PDFs with an audit trail, without posting money", async () => {
    const terms = enc([
      "AccountId,Pmt Freq,NumberOfPayments,PaymentAmount,TotalOfPayments,FirstPaymentDate,DealDate",
      `FAKE-1001,Weekly,28,$150.00,"$4,150.00",${addDays(today, -7)},${addDays(today, -60)}`
    ].join("\n"));
    expect((await importHistory(ctx.owner, { kind: "CONTRACTS", bytes: terms, fileName: "terms.csv", columnMap: { frequency: "Pmt Freq" }, dryRun: false })).created).toBe(1);
    expect((await importHistory(ctx.owner, { kind: "PAYMENTS", fileName: "payments.csv", bytes: enc(`AccountId,PaymentDate,Amount,Type,Reference\nFAKE-1001,${addDays(today, -7)},$150.00,Payment,TEST-REF`), dryRun: false })).created).toBe(1);
    const ledgerCount = await prisma.ledgerTransaction.count({ where: { accountId } });
    const snapshotCount = await prisma.collectionAccountSnapshot.count({ where: { accountId } });
    const result = await getFinancialDocuments(ctx.owner, accountId, month);
    expect(result.statement.reasons).toEqual([]);
    expect(result.payoff.reasons).toEqual([]);
    expect(result.payoff.balanceCents).toBe(400000);
    const paymentMonth = addDays(today, -7).slice(0, 7);
    const payment = (await getFinancialDocuments(ctx.owner, accountId, paymentMonth)).receipts[0];
    expect(payment).toMatchObject({ amountCents: 15000, reference: "TEST-REF", reason: null });
    await expect(generateFinancialDocument(ctx.owner, accountId, { kind: "STATEMENT", month, expectedToken: "stale" })).rejects.toThrow(/evidence has changed/);
    const requests = [{ kind: "STATEMENT", month, expectedToken: result.statement.token }, { kind: "PAYOFF_REVIEW", month, expectedToken: result.payoff.token }, { kind: "PAYMENT_EVIDENCE", month: paymentMonth, transactionId: payment.id, expectedToken: payment.token }];
    for (const request of requests) {
      const pdf = await generateFinancialDocument(ctx.owner, accountId, request);
      expect(pdf.fileName).toMatch(/^internal-.*\.pdf$/);
      expect((await PDFDocument.load(pdf.bytes)).getPageCount()).toBeGreaterThan(0);
      const row = await prisma.documentLibraryDocument.findFirstOrThrow({ where: { id: pdf.documentId, organizationId: ctx.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, documentType: FINANCIAL_DOCUMENT_TYPE }, include: { versions: true } });
      expect(row.checksumSha256).toBe(createHash("sha256").update(pdf.bytes).digest("hex"));
      expect(row.versions).toHaveLength(1);
      expect(await readFile(join(storageRoot!, row.storageReference.slice("local-private://".length)))).toEqual(Buffer.from(pdf.bytes));
      const retry = await generateFinancialDocument(ctx.owner, accountId, request);
      expect(retry.reused).toBe(true);
      expect(retry.documentId).toBe(pdf.documentId);
      expect(Buffer.from(retry.bytes)).toEqual(Buffer.from(pdf.bytes));
    }
    expect(await prisma.documentLibraryDocument.count({ where: { organizationId: ctx.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, documentType: FINANCIAL_DOCUMENT_TYPE } })).toBe(3);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId, type: FINANCIAL_DOCUMENT_EVENT } })).toBe(3);
    expect(await prisma.ledgerTransaction.count({ where: { accountId } })).toBe(ledgerCount);
    expect(await prisma.collectionAccountSnapshot.count({ where: { accountId } })).toBe(snapshotCount);
  });

  it("denies access to the account and evidence in another organization", async () => {
    const other = await createCollectionsTestOrg();
    await expect(getFinancialDocuments(other.owner, accountId, month)).rejects.toThrow();
    await expect(generateFinancialDocument(other.owner, accountId, { kind: "STATEMENT", month, expectedToken: "stale" })).rejects.toThrow();
  });
});
