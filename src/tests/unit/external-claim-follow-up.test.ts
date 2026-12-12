import { describe, expect, it } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { attachClaimEvidence, createInMemoryClaimsWorkspaceRepository, createInsuranceClaim, getClaimsDeskReadModel, getClaimWorkspaceReadModel, requestClaimHandoff, updateClaimExecutionDetails } from "@/server/claims-workspace/service";

const actor: AuthenticatedUser = { duties: { all: [], direct: [], roleDefaults: [] }, email: "example@example.test", id: "manager", isActive: true, name: "Test Manager", roles: ["General Manager"] };
const intake = { externalRole: "LIENHOLDER", followUpAccess: "NOT_AVAILABLE", followUpDate: "2026-12-15", followUpAction: "Ask carrier for claim number", vehiclePlate: "SYN123", idempotencyKey: "synthetic-external-claim" };
const patch = { updateType: "EXTERNAL_FOLLOW_UP", followUpAccess: "REQUESTED", followUpDate: "2026-12-18", followUpAction: "Call for an update", carrierName: "Example Carrier", claimNumber: "TEST-32", adjusterName: "Example Adjuster", adjusterEmail: "adjuster@example.test", adjusterPhone: "555-0100", note: "Carrier asked for the lienholder documentation." };

describe("external claim follow-up", () => {
  it("saves, reopens, and finishes internal follow-up without a carrier claim number at intake", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository([]);
    const deps = { repository };
    const created = await createInsuranceClaim(actor, intake, deps);
    const id = created.readModel.claim.id;
    expect(created.readModel.claim).toMatchObject({ ownerUserId: actor.id, externalFollowUp: { role: "LIENHOLDER", access: "NOT_AVAILABLE", completed: false } });
    expect(created.readModel.claim.claimNumber).toBeFalsy();
    expect((await createInsuranceClaim(actor, intake, deps)).readModel.claim.id).toBe(id);
    await expect(createInsuranceClaim(actor, { ...intake, externalRole: "LESSOR" }, deps)).rejects.toThrow("different details");
    const queue = await getClaimsDeskReadModel(actor, deps);
    expect(queue.claims).toHaveLength(1);
    expect(queue.claims[0].queueTags).toEqual(["externalFollowUp"]);
    expect(queue.metrics).toMatchObject({ paymentWatch: 0, readyHandoff: 0 });
    const reopened = await getClaimWorkspaceReadModel(actor, id, deps);
    const changed = await updateClaimExecutionDetails(actor, id, { ...patch, expectedVersion: reopened.claim.version }, deps);
    const readBack = await getClaimWorkspaceReadModel(actor, id, deps);
    expect(readBack.claim).toMatchObject({ claimNumber: "TEST-32", adjusterEmail: "adjuster@example.test", nextAction: "Call for an update", externalFollowUp: { access: "REQUESTED", dueDate: "2026-12-18" } });
    expect(readBack.activities[0].detail).toContain(patch.note);
    expect(readBack.handoff).toMatchObject({ allowed: false, exceptionAllowed: false });
    expect(readBack.billingRecovery.invoicePacket.ready).toBe(false);
    await expect(updateClaimExecutionDetails(actor, id, { ...patch, expectedVersion: reopened.claim.version }, deps)).rejects.toThrow("Reload");
    await updateClaimExecutionDetails(actor, id, { ...patch, followUpCompleted: true, expectedVersion: changed.claim.version }, deps);
    expect((await getClaimsDeskReadModel(actor, deps)).claims[0].queueTags).toEqual([]);
    expect((await getClaimWorkspaceReadModel(actor, id, deps)).claim).toMatchObject({ status: "OPEN", stage: "INTAKE", externalFollowUp: { completed: true } });
  });

  it("keeps operational actions and permission overrides separate", async () => {
    const deps = { repository: createInMemoryClaimsWorkspaceRepository([]) };
    const { readModel } = await createInsuranceClaim(actor, { ...intake, externalRole: "LESSOR" }, deps);
    const id = readModel.claim.id;
    await expect(requestClaimHandoff(actor, id, { exceptionReason: "Manager override" }, deps)).rejects.toMatchObject({ code: "CLAIM_HANDOFF_BLOCKED" });
    await expect(attachClaimEvidence(actor, id, { category: "AUTHORIZATION", title: "Fake authorization" }, deps)).rejects.toMatchObject({ code: "CLAIM_HANDOFF_BLOCKED" });
    await expect(updateClaimExecutionDetails(actor, id, { ...patch, expectedVersion: readModel.claim.version, approvedRepairAmount: "200" }, deps)).rejects.toMatchObject({ code: "CLAIM_INVALID" });
    await expect(updateClaimExecutionDetails({ ...actor, roles: [] }, id, patch, deps)).rejects.toThrow("not authorized");
    expect((await getClaimWorkspaceReadModel(actor, id, deps)).activities).toHaveLength(1);
  });

  it("requires a useful case identifier and a valid follow-up plan", async () => {
    const deps = { repository: createInMemoryClaimsWorkspaceRepository([]) };
    await expect(createInsuranceClaim(actor, { ...intake, vehiclePlate: "" }, deps)).rejects.toThrow("identify this follow-up");
    await expect(createInsuranceClaim(actor, { ...intake, followUpDate: "2026-02-30" }, deps)).rejects.toThrow("valid next follow-up date");
    await expect(createInsuranceClaim(actor, { ...intake, adjusterEmail: "not-an-email" }, deps)).rejects.toThrow("valid adjuster email");
    const standard = await createInsuranceClaim(actor, { customerName: "Standard Customer", vehicleVin: "VIN-STANDARD", claimNumber: "STD-1", adjusterName: "Staff Test", adjusterEmail: "test@example.test", adjusterPhone: "555-0102" }, deps);
    expect(standard.readModel.claim).toMatchObject({ claimNumber: "STD-1", adjusterName: "Staff Test", adjusterEmail: "test@example.test", adjusterPhone: "555-0102" });
    expect(standard.readModel.claim.externalFollowUp).toBeUndefined();
    await expect(createInsuranceClaim(actor, { ...intake, claimNumber: "STD-1" }, deps)).rejects.toThrow("already open");
  });
});
