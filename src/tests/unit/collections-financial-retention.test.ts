import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { createLocalPrivateDocumentStorageAdapter } from "@/server/document-library/storage-adapter";
import { CollectionsError } from "@/features/collections/config/permissions";
import { chicagoToday, addDays, dateOnly } from "@/features/collections/domain/money-dates";

const mocks = vi.hoisted(() => ({ access: vi.fn(), account: vi.fn(), transaction: vi.fn(), settings: vi.fn(), run: vi.fn(), snapshot: vi.fn(), contract: vi.fn(), ledger: vi.fn(), loadLedger: vi.fn(), lockLedger: vi.fn(), lock: vi.fn(), history: vi.fn(), docs: vi.fn(), findDoc: vi.fn(), createDoc: vi.fn(), audit: vi.fn(), event: vi.fn(), storage: vi.fn(), user: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: mocks.transaction, collectionAccountEvent: { findMany: mocks.history }, documentLibraryDocument: { findMany: mocks.docs } } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access, recordAccountEvent: mocks.event }));
vi.mock("@/features/collections/server/account-service", () => ({ findAccount: mocks.account }));
vi.mock("@/features/collections/server/settings-store", () => ({ loadCollectionsSettings: mocks.settings }));
vi.mock("@/features/collections/server/ledger-service", () => ({ loadLedger: mocks.loadLedger, lockLedgerContract: mocks.lockLedger }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: mocks.storage }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));

import { FINANCIAL_DOCUMENT_TYPE, FINANCIAL_DOCUMENT_EVENT, generateFinancialDocument, getFinancialDocuments } from "@/features/collections/server/financial-documents";
import { POST } from "@/app/api/collections/accounts/[accountId]/financial-documents/route";

const tx = { $executeRaw: mocks.lock, collectionsImportRun: { findFirst: mocks.run }, collectionAccountSnapshot: { findFirst: mocks.snapshot }, servicingContract: { findFirst: mocks.contract }, ledgerTransaction: { findMany: mocks.ledger }, documentLibraryDocument: { findFirst: mocks.findDoc, create: mocks.createDoc }, documentLibraryAuditEvent: { create: mocks.audit } };
const actor: AuthenticatedUser = { id: "staff-a", name: "Sample Collector", email: "staff@example.test", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const account = { id: "account-a", buyerNameRaw: "Sample Customer", externalAccountId: "external-a", dealNumber: "123", archivedAt: null, closedStatus: null, missingFromImportAt: null };
const today = chicagoToday(), month = today.slice(0, 7);
const txn = { id: "payment-a", type: "PAYMENT", amountCents: 10000, effectiveDate: dateOnly(today), source: "IMPORT", referenceNumber: "REF-1", idempotencyKey: "hist:org-a:payment-a", reversesTransactionId: null };
const state = { totalBalanceCents: 50000, amountDueCents: 12000, daysPastDue: 0, lateFeesCents: 0, warnings: [], chargedOffCents: 0, unappliedCents: 0, contractBalanceCents: 50000, feesCents: 0, sideNoteCents: 0, reversed: [] };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const preview = () => getFinancialDocuments(actor, account.id, month);
const generate = (kind: string, token: string | null, transactionId?: string) => generateFinancialDocument(actor, account.id, { kind, expectedToken: token, month, transactionId });
let root: string;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv("COLLECTIONS_MODULE", "REVIEW");
  root = await mkdtemp(join(tmpdir(), "collections-financial-retention-"));
  const adapter = createLocalPrivateDocumentStorageAdapter({ rootDir: root });
  mocks.storage.mockReturnValue({ localPrivateRoot: root, readiness: { readyForByteStorage: true }, adapter: { ...adapter, writeObject: vi.fn(adapter.writeObject) } });
  mocks.access.mockResolvedValue({ actor, organizationId: "org-a", role: "ADMIN" });
  mocks.user.mockResolvedValue(actor);
  mocks.transaction.mockImplementation(async fn => fn(tx));
  mocks.account.mockResolvedValue(account);
  mocks.contract.mockResolvedValue({ id: "contract-a", contractDate: dateOnly(addDays(today, -90)) });
  mocks.run.mockResolvedValue({ id: "run-a", asOfDate: dateOnly(today), errorCount: 0 });
  mocks.snapshot.mockResolvedValue({ id: "snapshot-a", asOfDate: dateOnly(today), totalBalanceCents: state.totalBalanceCents, amountDueCents: state.amountDueCents, daysPastDue: 0, lateCents: 0, paymentDueDate: dateOnly(today) });
  mocks.ledger.mockResolvedValue([txn]);
  mocks.loadLedger.mockResolvedValue({ state, schedule: { id: "schedule-a" }, transactions: [txn] });
  mocks.history.mockResolvedValue([]); mocks.docs.mockResolvedValue([]); mocks.findDoc.mockResolvedValue(null);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe("retained staff financial review PDFs", () => {
  it("retains each eligible kind with precise scope, version, SHA and audit evidence; no money is posted", async () => {
    const reviews = await preview();
    expect(reviews.storageReady).toBe(true);
    expect(reviews.canGenerate).toBe(true);
    expect(reviews.statement.reasons).toEqual([]);
    expect(reviews.payoff.reasons).toEqual([]);
    expect(mocks.createDoc).not.toHaveBeenCalled();
    for (const [kind, token, transactionId] of [["STATEMENT", reviews.statement.token], ["PAYOFF_REVIEW", reviews.payoff.token], ["PAYMENT_EVIDENCE", reviews.receipts[0].token, txn.id]] as const) {
      const saved = await generate(kind, token, transactionId);
      expect(saved.reused).toBe(false);
      const row = mocks.createDoc.mock.calls.at(-1)![0].data;
      expect(row).toMatchObject({ id: saved.documentId, organizationId: "org-a", ownerId: account.id, ownerType: "COLLECTION_ACCOUNT", sensitivity: "RESTRICTED", documentType: FINANCIAL_DOCUMENT_TYPE, source: "GENERATED", retentionCategory: "FINANCIAL_RECORD", checksumSha256: sha(saved.bytes), classificationSnapshot: { kind, internalOnly: true, token, documentId: saved.documentId, sha256: sha(saved.bytes), renderVersion: 2 } });
      expect(row.versions.create).toMatchObject({ version: 1, id: row.currentVersionId, storageReference: row.storageReference, checksumSha256: row.checksumSha256 });
      expect(await readFile(join(root, row.storageReference.slice("local-private://".length)))).toEqual(Buffer.from(saved.bytes));
      expect((await PDFDocument.load(saved.bytes)).getTitle()).toContain("INTERNAL STAFF REVIEW");
      expect(mocks.event).toHaveBeenLastCalledWith(tx, expect.objectContaining({ type: FINANCIAL_DOCUMENT_EVENT, accountId: account.id, userId: actor.id, after: row.classificationSnapshot }));
      expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ documentId: saved.documentId, metadata: row.classificationSnapshot }) }));
    }
    expect(mocks.access).toHaveBeenLastCalledWith(actor, "LOG_ACTIVITY");
    expect(mocks.lock).toHaveBeenCalledTimes(3);
    expect(mocks.createDoc).toHaveBeenCalledTimes(3);
  });

  it("returns exact retained bytes on retry and rejects corrupt objects rather than overwriting them", async () => {
    const { payoff } = await preview();
    const first = await generate("PAYOFF_REVIEW", payoff.token);
    const row = mocks.createDoc.mock.calls[0][0].data;
    mocks.findDoc.mockResolvedValue({ ...row, versions: [row.versions.create] });
    const retry = await generate("PAYOFF_REVIEW", payoff.token);
    expect(retry).toMatchObject({ documentId: first.documentId, fileName: first.fileName, reused: true });
    expect(Buffer.from(retry.bytes)).toEqual(Buffer.from(first.bytes));
    const file = join(root, row.storageReference.slice("local-private://".length));
    await writeFile(file, "altered");
    await expect(generate("PAYOFF_REVIEW", payoff.token)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(file, "utf8")).toBe("altered");
    expect(mocks.createDoc).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.event).toHaveBeenCalledTimes(1);
  });

  it("fails closed for stale evidence, access denial, missing storage and failed storage writes", async () => {
    const { payoff } = await preview();
    const adapter = mocks.storage.mock.results[0].value.adapter;
    await expect(generate("PAYOFF_REVIEW", "stale")).rejects.toMatchObject({ status: 409 });
    mocks.access.mockRejectedValueOnce(new CollectionsError("Denied", 403));
    await expect(generate("PAYOFF_REVIEW", payoff.token)).rejects.toMatchObject({ status: 403 });
    mocks.storage.mockReturnValueOnce({ localPrivateRoot: null, readiness: { readyForByteStorage: false } });
    await expect(generate("PAYOFF_REVIEW", payoff.token)).rejects.toMatchObject({ status: 503 });
    adapter.writeObject.mockRejectedValueOnce(new Error("Storage unavailable"));
    await expect(generate("PAYOFF_REVIEW", payoff.token)).rejects.toThrow("Storage unavailable");
    const actualWrite = createLocalPrivateDocumentStorageAdapter({ rootDir: root }).writeObject;
    adapter.writeObject.mockImplementationOnce(async input => {
      const stored = await actualWrite(input);
      await writeFile(join(root, stored.objectKey), "different bytes");
      return stored;
    });
    await expect(generate("PAYOFF_REVIEW", payoff.token)).rejects.toMatchObject({ status: 409 });
    expect(mocks.createDoc).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });

  it("distinguishes old audit-only history and missing/archived retained metadata without exposing storage references", async () => {
    const at = new Date();
    const id = `collection-financial-${"a".repeat(40)}`, unavailableId = `collection-financial-${"b".repeat(40)}`;
    mocks.history.mockResolvedValue([{ id: "legacy", occurredAt: at, reason: "STATEMENT", after: { generationId: "historical", sha256: "old" } }, { id: "new", occurredAt: at, reason: "PAYMENT_EVIDENCE", after: { documentId: id } }, { id: "missing", occurredAt: at, reason: "PAYOFF_REVIEW", after: { documentId: unavailableId } }]);
    mocks.docs.mockResolvedValue([{ id }]);
    const result = await preview();
    expect(result.history.map(h => [h.retention, h.documentId])).toEqual([["AUDIT_ONLY", null], ["RETAINED", id], ["UNAVAILABLE", null]]);
    expect(mocks.docs).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org-a", ownerId: account.id, ownerType: "COLLECTION_ACCOUNT", documentType: FINANCIAL_DOCUMENT_TYPE, archivedAt: null, status: { not: "ARCHIVED" }, id: { in: [id, unavailableId] } }), select: { id: true } }));
  });

  it("preserves same-origin PDF route behavior and adds retained-document headers", async () => {
    const { statement } = await preview();
    const request = (origin: string) => new Request("http://localhost/api/collections/accounts/account-a/financial-documents", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ kind: "STATEMENT", month, expectedToken: statement.token }) });
    const context = { params: Promise.resolve({ accountId: account.id }) };
    expect((await POST(request("https://foreign.example"), context)).status).toBe(403);
    expect(mocks.createDoc).not.toHaveBeenCalled();
    const result = await POST(request("http://localhost"), context);
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("application/pdf");
    expect(result.headers.get("x-collections-document-id")).toMatch(/^collection-financial-/);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect((await PDFDocument.load(await result.arrayBuffer())).getPageCount()).toBeGreaterThan(0);
  });
});
