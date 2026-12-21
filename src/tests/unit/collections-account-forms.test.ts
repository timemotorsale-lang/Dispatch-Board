import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "@/features/collections/config/permissions";

const db = vi.hoisted(() => ({
  access: vi.fn(), account: vi.fn(), recordEvent: vi.fn(), lock: vi.fn(), transaction: vi.fn(),
  snapshot: vi.fn(), contract: vi.fn(), schedules: vi.fn(), reports: vi.fn(), ledger: vi.fn(),
  findDoc: vi.fn(), createDoc: vi.fn(), audit: vi.fn(), storage: vi.fn(), write: vi.fn(), getUser: vi.fn()
}));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: db.transaction } }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: db.access, recordAccountEvent: db.recordEvent }));
vi.mock("@/features/collections/server/account-service", () => ({ findAccount: db.account }));
vi.mock("@/features/collections/server/period-control", () => ({ lockShadowPostingWrites: db.lock }));
vi.mock("@/features/collections/server/ledger-service", () => ({ lockLedgerContract: vi.fn() }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: db.storage }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: db.getUser }));

import { generateAccountForms, parseAccountFormKinds, previewAccountForms } from "@/features/collections/server/account-forms";
import { POST } from "@/app/api/collections/accounts/[accountId]/forms/route";

const actor = { id: "staff-a" } as AuthenticatedUser;
const tx = {
  collectionAccountSnapshot: { findFirst: db.snapshot }, servicingContract: { findFirst: db.contract },
  paymentSchedule: { findMany: db.schedules }, customerReportedPayment: { findMany: db.reports }, ledgerTransaction: { findMany: db.ledger },
  documentLibraryDocument: { findFirst: db.findDoc, create: db.createDoc }, documentLibraryAuditEvent: { create: db.audit }
};
const kinds = ["ACCOUNT_SUMMARY", "REPORTED_PAYMENT_HISTORY"];
const account = { id: "account-a", buyerNameRaw: "Sample Person", externalAccountId: "example-1", dealNumber: "7", accountType: "LEASE_TO_OWN", status: "CURRENT", paymentFrequency: "MONTHLY", contractDate: null, vehicleDescriptionRaw: "Sample vehicle", missingFromImportAt: null, archivedAt: null };
const preview = (selected = kinds) => previewAccountForms(actor, account.id, { kinds: selected });
const generate = (expectedToken: string, selected = kinds) => generateAccountForms(actor, account.id, { kinds: selected, expectedToken });

beforeEach(() => {
  vi.resetAllMocks();
  db.access.mockResolvedValue({ actor, organizationId: "org-a", role: "ADMIN" });
  db.account.mockResolvedValue(account);
  db.getUser.mockResolvedValue(actor);
  db.transaction.mockImplementation(async fn => fn(tx));
  db.snapshot.mockResolvedValue(null);
  db.contract.mockResolvedValue(null);
  db.schedules.mockResolvedValue([]);
  db.reports.mockResolvedValue([]);
  db.ledger.mockResolvedValue([]);
  db.findDoc.mockResolvedValue(null);
  db.storage.mockReturnValue({ localPrivateRoot: "private-root", readiness: { readyForByteStorage: true }, adapter: { provider: "LOCAL_PRIVATE", writeObject: db.write } });
  db.write.mockImplementation(async input => ({ provider: "LOCAL_PRIVATE", reference: "local-private://packet.pdf", checksumSha256: input.expectedChecksumSha256, fileName: input.fileName, sizeBytes: input.bytes.length }));
});
afterEach(() => vi.unstubAllEnvs());

describe("internal account forms packet", () => {
  it("accepts only unique supported forms and makes selection order canonical", () => {
    expect(parseAccountFormKinds([...kinds].reverse())).toEqual(kinds);
    for (const invalid of [[], ["PAYOFF"], ["ACCOUNT_SUMMARY", "ACCOUNT_SUMMARY"], "ACCOUNT_SUMMARY", [null]]) {
      expect(() => parseAccountFormKinds(invalid)).toThrow(CollectionsError);
    }
  });

  it("checks the visible account, scopes sources, labels missing evidence, and never writes during preview", async () => {
    const result = await preview();
    expect(db.access).toHaveBeenCalledWith(actor, "VIEW");
    expect(db.account).toHaveBeenCalledWith(tx, expect.objectContaining({ organizationId: "org-a" }), account.id);
    expect(db.reports).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "org-a", accountId: account.id } }));
    expect(result.forms[0].lines.join(" ")).toContain("No reliable committed source snapshot");
    expect(result.forms[1].lines.join(" ")).toContain("not proof of no payments");
    expect(result.notice).toBeTruthy();
    expect(result.token).toMatch(/^[a-f0-9]{64}$/);
    expect(result.storageReady).toBe(true);
    expect(db.write).not.toHaveBeenCalled();
    expect(db.createDoc).not.toHaveBeenCalled();
    expect(db.audit).not.toHaveBeenCalled();
    expect(db.recordEvent).not.toHaveBeenCalled();
  });

  it("blocks unauthorized accounts and incomplete schedule evidence before retaining files", async () => {
    db.account.mockRejectedValueOnce(new CollectionsError("Account unavailable", 404));
    await expect(preview()).rejects.toMatchObject({ status: 404 });
    expect(db.snapshot).not.toHaveBeenCalled();
    await expect(preview(["PAYMENT_SCHEDULE"])).rejects.toMatchObject({ status: 409 });
    expect(db.write).not.toHaveBeenCalled();
  });

  it("prepares schedule, ledger and reversal evidence without inventing a running balance or a missing original", async () => {
    const effectiveDate = new Date("2026-01-01T00:00:00.000Z");
    db.contract.mockResolvedValue({ id: "contract-a", source: "MANUAL", calcMethod: "FIXED", frequency: "MONTHLY" });
    db.schedules.mockResolvedValue([{ id: "schedule-a", version: 1, effectiveDate, installments: [{ number: 1, dueDate: effectiveDate, amountCents: 1000, principalCents: null, interestCents: null }] }]);
    db.ledger.mockResolvedValueOnce([{ id: "reversal-a", type: "PAYMENT_REVERSAL", amountCents: 1000, effectiveDate, postedAt: effectiveDate, source: "IMPORT", referenceNumber: null, reversesTransactionId: "missing-original" }]).mockResolvedValueOnce([]);
    const result = await preview(["PAYMENT_SCHEDULE", "LEDGER_HISTORY", "REVERSED_TRANSACTION_HISTORY"]);
    expect(result.forms[0].lines.join(" ")).toContain("Principal Not recorded");
    expect(result.forms[1].lines.join(" ")).toContain("no running balance");
    expect(result.forms[2].lines.join(" ")).toContain("Original transaction evidence is unavailable");
    expect(db.ledger).toHaveBeenLastCalledWith(expect.objectContaining({ where: { organizationId: "org-a", accountId: account.id, contractId: "contract-a", id: { in: ["missing-original"] } } }));
    expect(db.createDoc).not.toHaveBeenCalled();
  });

  it("rejects stale evidence or changed selection before writing", async () => {
    const reviewed = await preview();
    db.reports.mockResolvedValue([{ id: "report-a", paidDate: new Date("2026-01-01T00:00:00.000Z"), reportedAt: new Date("2026-01-01T12:00:00.000Z"), amountCents: 100, method: "CASH", status: "PENDING_CONFIRMATION", referenceNumber: null }]);
    await expect(generate(reviewed.token)).rejects.toMatchObject({ status: 409 });
    await expect(generate(reviewed.token, ["ACCOUNT_SUMMARY"])).rejects.toMatchObject({ status: 409 });
    expect(db.write).not.toHaveBeenCalled();
  });

  it("retains a real combined PDF and both audit records under the account; a retry reuses it", async () => {
    const reviewed = await preview();
    const saved = await generate(reviewed.token);
    expect(db.access).toHaveBeenLastCalledWith(actor, "LOG_ACTIVITY");
    expect(db.lock).toHaveBeenCalledWith(tx, "org-a");
    expect(saved.reused).toBe(false);
    expect(saved.href).toContain(`/accounts/${account.id}/documents/${saved.documentId}`);
    const input = db.write.mock.calls[0][0];
    expect((await PDFDocument.load(input.bytes)).getPageCount()).toBe(2);
    expect(input.owner).toMatchObject({ id: account.id, type: "COLLECTION_ACCOUNT" });
    expect(input.expectedChecksumSha256).toMatch(/^[a-f0-9]{64}$/);
    const stored = db.createDoc.mock.calls[0][0].data;
    expect(stored).toMatchObject({ id: saved.documentId, organizationId: "org-a", ownerId: account.id, ownerType: "COLLECTION_ACCOUNT", sensitivity: "RESTRICTED", source: "GENERATED", classificationSnapshot: { kinds, token: reviewed.token, internalOnly: true, renderVersion: 2 } });
    expect(stored.versions.create.checksumSha256).toBe(input.expectedChecksumSha256);
    expect(db.audit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ documentId: saved.documentId, actorUserId: actor.id }) }));
    expect(db.recordEvent).toHaveBeenCalledWith(tx, expect.objectContaining({ accountId: account.id, userId: actor.id, organizationId: "org-a" }));
    db.findDoc.mockResolvedValue(stored);
    expect(await generate(reviewed.token)).toMatchObject({ reused: true, documentId: saved.documentId });
    expect(db.write).toHaveBeenCalledTimes(1);
    expect(db.createDoc).toHaveBeenCalledTimes(1);
    expect(db.audit).toHaveBeenCalledTimes(1);
  });

  it("does not create metadata when storage is unavailable or the write failed", async () => {
    const reviewed = await preview();
    db.storage.mockReturnValueOnce({ localPrivateRoot: null, readiness: { readyForByteStorage: false } });
    expect((await preview()).storageReady).toBe(false);
    db.storage.mockReturnValueOnce({ localPrivateRoot: null, readiness: { readyForByteStorage: false } });
    await expect(generate(reviewed.token)).rejects.toMatchObject({ status: 503 });
    db.write.mockRejectedValueOnce(new Error("mock storage failure"));
    await expect(generate(reviewed.token)).rejects.toThrow("mock storage failure");
    expect(db.createDoc).not.toHaveBeenCalled();
    expect(db.audit).not.toHaveBeenCalled();
    expect(db.recordEvent).not.toHaveBeenCalled();
  });

  it("rejects cross-site requests and turned-off modules before accessing account data", async () => {
    const request = (origin: string) => new Request("http://localhost/api/collections/accounts/account-a/forms", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ action: "preview", kinds }) });
    const context = { params: Promise.resolve({ accountId: account.id }) };
    vi.stubEnv("COLLECTIONS_MODULE", "OFF");
    expect((await POST(request("http://localhost"), context)).status).toBe(404);
    vi.stubEnv("COLLECTIONS_MODULE", "REVIEW");
    expect((await POST(request("https://another.example"), context)).status).toBe(403);
    expect(db.account).not.toHaveBeenCalled();
    const result = await POST(request("http://localhost"), context);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
  });
});
