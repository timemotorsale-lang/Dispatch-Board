import { describe, expect, it, vi } from "vitest";
import { searchCollectionsPayments } from "@/server/advisor-workspace/payment-search";
import type { AuthenticatedUser } from "@/server/auth/store";
const mocks = vi.hoisted(() => ({ permitted: vi.fn(), access: vi.fn(), visibility: vi.fn(), ledger: vi.fn(), reported: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { ledgerTransaction: { findMany: mocks.ledger }, customerReportedPayment: { findMany: mocks.reported } } }));
vi.mock("@/features/collections/config/permissions", () => ({ hasCollectionsPermission: mocks.permitted }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: mocks.access }));
vi.mock("@/features/collections/server/account-service", () => ({ visibilityWhere: mocks.visibility }));
const actor = { id: "collector-1", isActive: true } as AuthenticatedUser;
describe("workbook Collections search boundary", () => {
  it("never reads ledger records without existing Collections permission", async () => {
    mocks.permitted.mockReturnValue(false);
    expect(await searchCollectionsPayments(actor, "payment")).toEqual([]);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it("scopes both sources by organization and assigned collector, labels ledger and reported evidence distinctly", async () => {
    mocks.permitted.mockReturnValue(true);
    mocks.access.mockResolvedValue({ organizationId: "org-1" });
    mocks.visibility.mockResolvedValue({ assignedCollectorUserId: actor.id });
    const date = new Date("2025-01-01T00:00:00Z");
    mocks.ledger.mockResolvedValue([{ id: "tx", accountId: "unverified-flat-id", amountCents: 25000, type: "PAYMENT", source: "ZELLE", effectiveDate: date, referenceNumber: "ref", contract: { account: { id: "visible-account", buyerNameRaw: "Sample Customer" } } }]);
    mocks.reported.mockResolvedValue([{ id: "rp", accountId: "visible-account", amountCents: 25000, status: "PENDING_CONFIRMATION", method: "ZELLE", paidDate: date, account: { buyerNameRaw: "Sample Customer" } }]);
    const items = await searchCollectionsPayments(actor, "sample customer money received 250");
    expect(mocks.ledger.mock.calls[0][0].where.contract).toEqual({ organizationId: "org-1", account: { organizationId: "org-1", assignedCollectorUserId: actor.id } });
    expect(mocks.reported.mock.calls[0][0].where.account).toEqual({ organizationId: "org-1", assignedCollectorUserId: actor.id });
    expect(mocks.ledger.mock.calls[0][0].where.AND).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: "Collections ledger", href: "/collections/accounts/visible-account?view=ledger&sheet=entries", readOnly: true });
    expect(items[1]).toMatchObject({ kind: "Reported payment", readOnly: true });
    expect(items[1].description).toContain("not proof of receipt");
  });
});
