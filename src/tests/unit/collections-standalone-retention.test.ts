import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalPrivateDocumentStorageAdapter } from "@/server/document-library/storage-adapter";
import { prepareOpeningSchedule } from "@/features/collections/domain/contract-opening";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";
import { CollectionsError } from "@/features/collections/config/permissions";
import type { AuthenticatedUser } from "@/server/auth/store";

const db = vi.hoisted(() => ({ access: vi.fn(), opening: vi.fn(), transaction: vi.fn(), lock: vi.fn(), saved: vi.fn(), entries: vi.fn(), history: vi.fn(), count: vi.fn(), docs: vi.fn(), findDoc: vi.fn(), createDoc: vi.fn(), audit: vi.fn(), event: vi.fn(), storage: vi.fn(), user: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: db.transaction, collectionContractOpening: { findFirst: db.opening }, documentLibraryDocument: { findFirst: db.findDoc, findMany: db.docs }, collectionAccountEvent: { count: db.count, findMany: db.history } } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: db.access, recordAccountEvent: db.event }));
vi.mock("@/features/collections/server/contract-opening", () => ({ saved: db.saved, readStandaloneEntries: db.entries }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: db.storage }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: db.user }));

import { generateStandaloneDocument, getStandaloneDocumentHistory, getStandaloneDocuments, openStandaloneDocument } from "@/features/collections/server/standalone-documents";
import { GET } from "@/app/api/collections/openings/[openingId]/financial-documents/[documentId]/route";

const actor = { id: "admin-a" } as AuthenticatedUser;
const today = chicagoToday(), month = today.slice(0, 7);
const plan = prepareOpeningSchedule({ calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: addDays(today, -60), firstDueDate: addDays(today, -30), numberOfPayments: "3", paymentAmount: "100", totalOfPayments: "250" }, today, { weekendRule: "NONE", holidays: [] });
const opening = { id: "opening-a", reference: "signed-a", status: "OPEN", confirmationHash: "signed-hash" };
const txn = { $executeRaw: db.lock, collectionContractOpening: { findFirst: db.opening }, documentLibraryDocument: { findFirst: db.findDoc, create: db.createDoc }, documentLibraryAuditEvent: { create: db.audit } };
const preview = () => getStandaloneDocuments(actor, opening.id, month);
const generate = (expectedToken: string | null) => generateStandaloneDocument(actor, opening.id, { kind: "PAYOFF_REVIEW", month, expectedToken });
let root: string;
beforeEach(async () => {
  vi.resetAllMocks(); vi.stubEnv("COLLECTIONS_MODULE", "REVIEW");
  root = await mkdtemp(join(tmpdir(), "collections-standalone-retention-"));
  db.storage.mockReturnValue({ localPrivateRoot: root, adapter: createLocalPrivateDocumentStorageAdapter({ rootDir: root }), readiness: { readyForByteStorage: true } });
  db.access.mockResolvedValue({ organizationId: "org-a", actor, role: "ADMIN" });
  db.user.mockResolvedValue(actor); db.opening.mockResolvedValue(opening);
  db.transaction.mockImplementation(async fn => fn(txn));
  db.saved.mockReturnValue({ ...plan, reference: opening.reference, identity: { customerName: "Synthetic customer", vehicleLabel: "Vehicle" } });
  db.entries.mockResolvedValue([]); db.count.mockResolvedValue(0); db.history.mockResolvedValue([]); db.docs.mockResolvedValue([]); db.findDoc.mockResolvedValue(null);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe("standalone retained financial reviews", () => {
  it("previews without saving and retains exact PDF bytes, immutable versions and audit evidence once", async () => {
    const review = await preview();
    expect(review.storageReady).toBe(true);
    expect(db.createDoc).not.toHaveBeenCalled();
    const first = await generate(review.payoff.token);
    const row = db.createDoc.mock.calls[0][0].data;
    expect(row).toMatchObject({ id: first.documentId, ownerType: "COLLECTION_CONTRACT_OPENING", ownerId: opening.id, organizationId: "org-a", sensitivity: "RESTRICTED", source: "GENERATED", classificationSnapshot: { internalOnly: true, openingId: opening.id, documentId: first.documentId, kind: "PAYOFF_REVIEW", renderVersion: 2 } });
    expect((await PDFDocument.load(first.bytes)).getTitle()).toContain("INTERNAL STAFF REVIEW");
    db.findDoc.mockResolvedValue({ ...row, versions: [row.versions.create] });
    expect(await generate(review.payoff.token)).toMatchObject({ bytes: first.bytes, documentId: first.documentId, reused: true });
    expect((await openStandaloneDocument(actor, opening.id, first.documentId)).bytes).toEqual(first.bytes);
    expect(db.createDoc).toHaveBeenCalledTimes(1); expect(db.audit).toHaveBeenCalledTimes(1); expect(db.event).toHaveBeenCalledTimes(1);
    expect(db.access).toHaveBeenLastCalledWith(actor, "APPROVE_MONEY");
    await writeFile(join(root, row.storageReference.slice("local-private://".length)), "altered");
    await expect(openStandaloneDocument(actor, opening.id, first.documentId)).rejects.toMatchObject({ status: 409 });
    await expect(generate(review.payoff.token)).rejects.toMatchObject({ status: 409 });
    expect(db.createDoc).toHaveBeenCalledTimes(1);
  });
  it("keeps retained history and file access for previously attached/voided openings without permitting new generation", async () => {
    const result = await generate((await preview()).payoff.token);
    const row = db.createDoc.mock.calls[0][0].data;
    db.opening.mockResolvedValue({ ...opening, status: "VOIDED" });
    db.findDoc.mockResolvedValue({ ...row, versions: [row.versions.create] });
    db.count.mockResolvedValue(2);
    db.history.mockResolvedValue([{ id: "old", reason: "STATEMENT", occurredAt: new Date(), after: { generationId: "legacy" } }, { id: "new", reason: "PAYOFF_REVIEW", occurredAt: new Date(), after: { documentId: result.documentId } }]);
    db.docs.mockResolvedValue([{ id: result.documentId }]);
    await expect(preview()).rejects.toMatchObject({ status: 409 });
    const history = await getStandaloneDocumentHistory(actor, opening.id, "1");
    expect(history.history.map(h => [h.retention, h.documentId])).toEqual([["AUDIT_ONLY", null], ["RETAINED", result.documentId]]);
    const response = await GET(new Request("http://localhost"), { params: Promise.resolve({ openingId: opening.id, documentId: result.documentId }) });
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(result.bytes);
    db.opening.mockResolvedValue(null);
    await expect(getStandaloneDocumentHistory(actor, opening.id, "1")).rejects.toMatchObject({ status: 404 });
    await expect(openStandaloneDocument(actor, opening.id, result.documentId)).rejects.toMatchObject({ status: 404 });
  });
  it("denies manager permission failure, stale evidence and unavailable storage before saving", async () => {
    const { payoff } = await preview();
    await expect(generate("stale")).rejects.toMatchObject({ status: 409 });
    db.access.mockRejectedValueOnce(new CollectionsError("Denied", 403));
    await expect(generate(payoff.token)).rejects.toMatchObject({ status: 403 });
    db.storage.mockReturnValueOnce({ localPrivateRoot: null, readiness: { readyForByteStorage: false } });
    await expect(generate(payoff.token)).rejects.toMatchObject({ status: 503 });
    expect(db.createDoc).not.toHaveBeenCalled(); expect(db.event).not.toHaveBeenCalled();
  });
});
