import { beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { SUPPLEMENTAL_HEADERS } from "@/features/collections/import/supplemental";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { previewSupplementalImport, finishSupplementalImport } from "@/features/collections/server/supplemental-import-service";
import { confirmCustomerReconciliation, listCustomerReconciliation, summarizeCustomerReconciliation } from "@/features/collections/server/customer-reconciliation";
import { accountAction } from "@/features/collections/server/account-service";
import { buildVerificationReason } from "@/features/collections/ui/customer-reconciliation-verification";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/server/auth/current-user", () => auth);
import { GET, POST } from "@/app/api/collections/reconciliation/customers/route";

describe.skipIf(!RUN_COLLECTIONS_DB)("manager-only identity reconciliation", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let other: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let account: Awaited<ReturnType<typeof prisma.collectionAccount.create>>;
  let customer: Awaited<ReturnType<typeof prisma.customer.create>>;
  let otherCustomer: Awaited<ReturnType<typeof prisma.customer.create>>;
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    other = await createCollectionsTestOrg();
    account = await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "IDENTITY-1", buyerNameRaw: "Test Buyer", primaryPhone: "+16515550123", amountDueCents: 70000, totalBalanceCents: 900000, daysPastDue: 14 } });
    customer = await prisma.customer.create({ data: { organizationId: ctx.organizationId, customerNumber: "C-1", displayName: "Test Buyer", phoneNumber: "+16515550123" } });
    otherCustomer = await prisma.customer.create({ data: { organizationId: other.organizationId, customerNumber: "C-1", displayName: "Test Buyer", phoneNumber: "+16515550123" } });
    await prisma.collectionAccount.create({ data: { organizationId: ctx.organizationId, externalAccountId: "MISSING", buyerNameRaw: "Missing Buyer", missingFromImportAt: new Date() } });
  });
  it("scopes the list, excludes missing accounts and does not expose full contact details", async () => {
    auth.getCurrentUser.mockResolvedValue(ctx.owner);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = await response.json();
    expect(data.summary).toMatchObject({ total: 1, linked: 0, needsAttention: 1, corroborated: 1 });
    expect(data.rows[0]).toMatchObject({ id: account.id, status: "CORROBORATED", candidates: [{ id: customer.id, phoneHint: "*** 0123" }] });
    expect(JSON.stringify(data)).not.toContain("6515550123");
    expect(JSON.stringify(data)).not.toContain(otherCustomer.id);
    expect(await listCustomerReconciliation(other.owner)).toEqual([]);
  });
  it("rejects unauthorized, cross-organization, unconfirmed and stale requests; then links only the relationship and audits it", async () => {
    let [row] = await listCustomerReconciliation(ctx.owner);
    const input = { accountId: account.id, customerId: customer.id, version: row.version, evidenceKey: row.evidenceKey, reason: buildVerificationReason(row.status, "ORIGINAL_CONTRACT", ""), confirmed: true };
    await expect(confirmCustomerReconciliation(null, input)).rejects.toThrow();
    await expect(confirmCustomerReconciliation(ctx.owner, { ...input, confirmed: false })).rejects.toThrow(/confirm/i);
    await expect(confirmCustomerReconciliation(ctx.owner, { ...input, reason: "" })).rejects.toThrow(/describe the evidence/i);
    await expect(confirmCustomerReconciliation(ctx.owner, { ...input, customerId: otherCustomer.id })).rejects.toThrow(/eligible/);
    await expect(confirmCustomerReconciliation(other.owner, input)).rejects.toThrow();
    await expect(accountAction(ctx.owner, account.id, { action: "LINK_CUSTOMER", customerId: customer.id })).rejects.toThrow(/verified identity evidence/i);
    await prisma.customer.update({ where: { id: customer.id }, data: { email: "updated@example.test" } });
    await expect(confirmCustomerReconciliation(ctx.owner, input)).rejects.toThrow(/evidence changed/i);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
    [row] = await listCustomerReconciliation(ctx.owner);
    const fresh = { ...input, evidenceKey: row.evidenceKey };
    auth.getCurrentUser.mockResolvedValue(ctx.owner);
    const request = (origin: string) => new Request("http://localhost/api/collections/reconciliation/customers", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(fresh) });
    expect((await POST(request("https://foreign.example.test"))).status).toBe(403);
    const linked = await POST(request("http://localhost"));
    expect(linked.status).toBe(200);
    expect(await linked.json()).toEqual({ linked: true });
    const after = await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect({ ...after, updatedAt: account.updatedAt }).toEqual({ ...account, customerId: customer.id, suggestedCustomerId: null, version: account.version + 1 });
    expect(await prisma.collectionAccountEvent.findFirst({ where: { accountId: account.id, type: "CUSTOMER_LINKED" } })).toMatchObject({ userId: ctx.owner.id, reason: "Verified against: Original signed contract", after: { customerId: customer.id, sourceRunId: null, evidence: ["Name", "Account phone"], classification: "CORROBORATED" } });
    expect(summarizeCustomerReconciliation(await listCustomerReconciliation(ctx.owner))).toMatchObject({ total: 1, linked: 1, needsAttention: 0, unlinked: 0 });
    expect((await POST(request("http://localhost"))).status).toBe(409);
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: account.id, type: "CUSTOMER_LINKED" } })).toBe(1);
  });
  it("uses only fresh, committed, uniquely matched supplementary signer evidence", async () => {
    const fixture = await createCollectionsTestOrg();
    const sourceAccount = await prisma.collectionAccount.create({ data: {
      organizationId: fixture.organizationId, externalAccountId: "SUP-ID", dealNumber: "D-1", stockNumberRaw: "STOCK-1",
      contractDate: new Date("2026-01-01"), buyerNameRaw: "Source Buyer", vin: "1HGCM82633A004352", amountDueCents: 1000
    } });
    const crm = await prisma.customer.create({ data: { organizationId: fixture.organizationId, customerNumber: "S-1", displayName: "Source Buyer", phoneNumber: "+16515550123" } });
    const values = ["D-1","2026-01-01","ACTIVE","Source","Buyer","STOCK-1","2019","Example","Car","1HGCM82633A004352","100","2000","20","Monthly","999","","651-555-0123","","Example street",""];
    const bytes = new TextEncoder().encode([SUPPLEMENTAL_HEADERS.join(","), values.join(",")].join("\n"));
    const preview = await previewSupplementalImport(fixture.owner, { fileName: "Customer details " + chicagoToday() + ".csv", bytes });
    expect(preview.summary).toMatchObject({ matched: 1 });
    expect((await listCustomerReconciliation(fixture.owner))[0].status).toBe("NAME_ONLY");
    await finishSupplementalImport(fixture.owner, preview.runId, "commit");
    // An inconsistent legacy foreign vehicle association must not become VIN evidence.
    const foreignVehicle = await prisma.vehicle.create({ data: { organizationId: other.organizationId, vehicleNumber: "FOREIGN-" + fixture.suffix, vin: "1M8GDM9AXKP042788", vinState: "LEGACY_UNVERIFIED", vinValidationSource: "SYNTHETIC" } });
    await prisma.collectionAccount.update({ where: { id: sourceAccount.id }, data: { vehicleId: foreignVehicle.id } });
    const [row] = await listCustomerReconciliation(fixture.owner);
    expect(row).toMatchObject({ status: "CORROBORATED", candidates: [{ id: crm.id, evidence: ["Name", "Supplementary signer phone"] }] });
    const input = { accountId: sourceAccount.id, customerId: crm.id, version: row.version, evidenceKey: row.evidenceKey, reason: "Verified independent signed agreement", confirmed: true };
    await prisma.collectionAccount.update({ where: { id: sourceAccount.id }, data: { stockNumberRaw: "CHANGED-STOCK" } });
    expect((await listCustomerReconciliation(fixture.owner))[0].status).toBe("NAME_ONLY");
    await expect(confirmCustomerReconciliation(fixture.owner, input)).rejects.toThrow(/evidence changed/i);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: sourceAccount.id } })).toMatchObject({ customerId: null, amountDueCents: 1000, primaryPhone: null });
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: sourceAccount.id, type: "CUSTOMER_LINKED" } })).toBe(0);
  });
  it("requires an explanation for multiple candidates and preserves the selected method and note", async () => {
    const fixture = await createCollectionsTestOrg();
    const acct = await prisma.collectionAccount.create({ data: { organizationId: fixture.organizationId, externalAccountId: "AMBIGUOUS-1", buyerNameRaw: "Shared Buyer", primaryPhone: "+16515550123", amountDueCents: 5000 } });
    const chosen = await prisma.customer.create({ data: { organizationId: fixture.organizationId, customerNumber: "MATCH-1", displayName: "Shared Buyer", phoneNumber: "+16515550123" } });
    await prisma.customer.create({ data: { organizationId: fixture.organizationId, customerNumber: "MATCH-2", displayName: "Shared Buyer", phoneNumber: "+16515550123" } });
    const [row] = await listCustomerReconciliation(fixture.owner);
    expect(row.status).toBe("AMBIGUOUS");
    const input = { accountId: acct.id, customerId: chosen.id, version: row.version, evidenceKey: row.evidenceKey, confirmed: true };
    const incompleteReason = buildVerificationReason(row.status, "DEAL_PAPERWORK", "");
    expect(incompleteReason).toBeNull();
    await expect(confirmCustomerReconciliation(fixture.owner, { ...input, reason: incompleteReason })).rejects.toThrow(/describe the evidence/i);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: acct.id } })).toEqual(acct);
    const reason = buildVerificationReason(row.status, "DEAL_PAPERWORK", "Signed deal paperwork identifies the selected account holder.");
    expect(reason).toContain("Verified against: Original deal paperwork");
    expect(await confirmCustomerReconciliation(fixture.owner, { ...input, reason })).toEqual({ linked: true });
    expect(await prisma.collectionAccountEvent.findFirst({ where: { accountId: acct.id, type: "CUSTOMER_LINKED" } })).toMatchObject({ reason, after: { customerId: chosen.id, classification: "AMBIGUOUS" } });
  });
  it("rechecks canonical ownership, rejects conflicts, and flags contradictory existing links", async () => {
    const fixture = await createCollectionsTestOrg();
    const vehicle = await prisma.vehicle.create({ data: { organizationId: fixture.organizationId, vehicleNumber: "V-" + fixture.suffix, stockNumber: "OWN-1", stockNumberNormalized: "OWN-1", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic fixture", vinValidationSource: "SYNTHETIC" } });
    const crm = await prisma.customer.create({ data: { organizationId: fixture.organizationId, customerNumber: "OWN-1", displayName: "Owner Buyer", phoneNumber: "+16515550123" } });
    const otherCandidate = await prisma.customer.create({ data: { organizationId: fixture.organizationId, customerNumber: "OWN-2", displayName: "Other Buyer" } });
    const relationship = await prisma.customerVehicle.create({ data: { customerId: crm.id, vehicleId: vehicle.id, relationshipType: "OWNER", effectiveFrom: new Date("2025-01-15") } });
    const acct = await prisma.collectionAccount.create({ data: { organizationId: fixture.organizationId, externalAccountId: "VEH-ID", buyerNameRaw: "Owner Buyer", vehicleId: vehicle.id, suggestedCustomerId: crm.id, amountDueCents: 1000 } });
    let [row] = await listCustomerReconciliation(fixture.owner);
    expect(row).toMatchObject({ status: "CORROBORATED", candidates: [{ id: crm.id, suggested: true, evidence: ["Name", "Current vehicle ownership", "Prior import suggestion (unverified)"] }] });
    const input = { accountId: acct.id, customerId: crm.id, version: row.version, evidenceKey: row.evidenceKey, reason: "Verified independent signed agreement", confirmed: true };
    await prisma.customerVehicle.update({ where: { id: relationship.id }, data: { effectiveTo: new Date("2025-02-01") } });
    [row] = await listCustomerReconciliation(fixture.owner);
    expect(row.status).toBe("NAME_ONLY");
    await expect(confirmCustomerReconciliation(fixture.owner, input)).rejects.toThrow(/evidence changed/i);
    expect(buildVerificationReason(row.status, "ORIGINAL_CONTRACT", "")).toBeNull();

    await prisma.customerVehicle.create({ data: { customerId: otherCandidate.id, vehicleId: vehicle.id, relationshipType: "OWNER", effectiveFrom: new Date("2025-02-01") } });
    [row] = await listCustomerReconciliation(fixture.owner);
    expect(row).toMatchObject({ status: "AMBIGUOUS", hasConflicts: true });
    expect(row.candidates.find(c => c.id === crm.id)).toMatchObject({ suggested: false, conflicts: ["Current vehicle ownership points to another customer"] });
    await expect(confirmCustomerReconciliation(fixture.owner, { ...input, evidenceKey: row.evidenceKey })).rejects.toThrow(/conflicting identity evidence/i);
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: acct.id } })).toMatchObject({ customerId: null, amountDueCents: 1000 });
    expect(await prisma.collectionAccountEvent.count({ where: { accountId: acct.id, type: "CUSTOMER_LINKED" } })).toBe(0);

    // A pre-existing link remains untouched, but the manager sees the contradictory evidence.
    await prisma.collectionAccount.update({ where: { id: acct.id }, data: { customerId: crm.id, suggestedCustomerId: null } });
    [row] = await listCustomerReconciliation(fixture.owner);
    expect(row).toMatchObject({ status: "LINK_REVIEW", linkedName: crm.displayName, linkedConflicts: ["Current vehicle ownership points to another customer"] });
    expect(summarizeCustomerReconciliation([row])).toMatchObject({ linked: 1, needsAttention: 1, conflictsPresent: 1, linkReview: 1 });
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: acct.id } })).toMatchObject({ customerId: crm.id, amountDueCents: 1000 });
  });
});
