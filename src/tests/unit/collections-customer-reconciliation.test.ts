import { describe, expect, it } from "vitest";
import { identityCandidates, identityStatus, type IdentityAccount, type IdentityCustomer } from "@/features/collections/domain/customer-reconciliation";
import { buildVerificationReason, isVerificationMethod, requiresVerificationNote, verificationNoteLimit } from "@/features/collections/ui/customer-reconciliation-verification";

const account: IdentityAccount = { buyerNameRaw: "Marie Garc\u00eda", primaryPhone: "(651) 555-0123", primaryEmail: null };
const customer = (id: string, overrides: Partial<IdentityCustomer> = {}): IdentityCustomer => ({ id, displayName: "GARC\u00cdA Marie", customerNumber: id, phoneNumber: "+16515550123", email: null, contactPoints: [], ...overrides });

describe("evidence-based identity candidate discovery", () => {
  it("requires a real verification method and only requires notes for nonroutine matches", () => {
    expect(isVerificationMethod("ORIGINAL_CONTRACT")).toBe(true);
    expect(isVerificationMethod("toString")).toBe(false);
    expect(isVerificationMethod("")).toBe(false);
    expect(requiresVerificationNote("CORROBORATED", "DEAL_PAPERWORK")).toBe(false);
    expect(buildVerificationReason("CORROBORATED", "INDEPENDENT_RECORD", "")).toBe("Verified against: Independent customer record");
    expect(buildVerificationReason("CORROBORATED", "OTHER", "")).toBeNull();
    expect(buildVerificationReason("CORROBORATED", "", "Reviewed signed contract")).toBeNull();
    for (const status of ["AMBIGUOUS", "NAME_ONLY", "CONTACT_ONLY", "OTHER_EVIDENCE"] as const) {
      expect(buildVerificationReason(status, "ORIGINAL_CONTRACT", "         ")).toBeNull();
      expect(buildVerificationReason(status, "ORIGINAL_CONTRACT", "Reviewed signed contract")).toBe("Verified against: Original signed contract. Reviewed signed contract");
    }
    expect(buildVerificationReason("CORROBORATED", "ORIGINAL_CONTRACT", "a".repeat(verificationNoteLimit("ORIGINAL_CONTRACT")))?.length).toBe(500);
    expect(buildVerificationReason("CORROBORATED", "ORIGINAL_CONTRACT", "a".repeat(501))).toBeNull();
  });
  it("normalizes Unicode and formatted phones, retaining only masked contact hints", () => {
    const candidates = identityCandidates(account, [customer("1", { displayName: "Garci\u0301a Marie" })]);
    expect(candidates).toEqual([{ id: "1", displayName: "Garci\u0301a Marie", customerNumber: "1", phoneHint: "*** 0123", evidence: ["Name", "Account phone"], conflicts: [], corroborated: true, suggested: true }]);
    expect(identityStatus(candidates)).toBe("CORROBORATED");
  });
  it("does not silently prefer a corroborated candidate when a contact is shared", () => {
    const candidates = identityCandidates(account, [customer("1"), customer("2", { displayName: "Other Person" })]);
    expect(identityStatus(candidates)).toBe("AMBIGUOUS");
    expect(candidates.map(c => c.id)).toEqual(["1", "2"]);
    expect(candidates.every(c => !c.suggested)).toBe(true);
    expect(candidates[1].conflicts).toContain("Names differ");
  });
  it("recognizes supplementary phone and CRM contact points independently", () => {
    const candidates = identityCandidates({ ...account, primaryPhone: null, sourcePhone: "6515550123" }, [customer("1", { phoneNumber: null, contactPoints: [{ type: "PHONE", normalizedValue: "+16515550123" }] })]);
    expect(candidates[0]).toMatchObject({ evidence: ["Name", "Supplementary signer phone"], corroborated: true, phoneHint: null, suggested: true });
  });
  it("classifies limited name, contact, or other evidence and missing candidates without guessing", () => {
    expect(identityStatus(identityCandidates(account, [customer("1", { phoneNumber: null })]))).toBe("NAME_ONLY");
    expect(identityStatus(identityCandidates({ ...account, buyerNameRaw: "Unknown" }, [customer("1")]))).toBe("CONTACT_ONLY");
    expect(identityStatus(identityCandidates(account, [customer("1", { displayName: "Different Buyer", phoneNumber: "0000000000" })]))).toBe("NO_MATCH");
    expect(identityStatus(identityCandidates({ ...account, priorSuggestedCustomerId: "1" }, [customer("1", { displayName: "Unknown", phoneNumber: null })]))).toBe("OTHER_EVIDENCE");
  });
  it("finds accent spelling variants but never recommends one based on name variation alone", () => {
    const candidates = identityCandidates({ ...account, primaryPhone: null }, [customer("1", { displayName: "Marie Garcia", phoneNumber: null })]);
    expect(candidates[0]).toMatchObject({ evidence: ["Name variation"], conflicts: [], corroborated: false, suggested: false });
    expect(identityStatus(candidates)).toBe("NAME_ONLY");
  });
  it("blocks contradictory evidence instead of letting a strong signal overwhelm it", () => {
    const candidates = identityCandidates({ ...account, primaryEmail: "other@example.test" }, [customer("1", { email: "different@example.test" })]);
    expect(candidates[0]).toMatchObject({ corroborated: false, suggested: false, conflicts: ["Account email differs"] });
    expect(identityStatus(candidates)).toBe("CONFLICT");
    const nameDiff = identityCandidates(account, [customer("1", { displayName: "Other Person" })]);
    expect(identityStatus(nameDiff)).toBe("CONFLICT");
    const phoneDiff = identityCandidates({ ...account, sourcePhone: "6515550199" }, [customer("1")]);
    expect(phoneDiff[0].conflicts).toContain("Supplementary phone differs");
    expect(identityStatus(phoneDiff)).toBe("CONFLICT");
  });
  it("uses current ownership as independent evidence; prior suggestions and shared addresses are support only", () => {
    const vehicleAccount = { ...account, primaryPhone: null, vehicleId: "v1", priorSuggestedCustomerId: "1", mailingAddress: "123 Example Street" };
    const matches = identityCandidates(vehicleAccount, [customer("1", { phoneNumber: null, address: "123 example street", ownedVehicleIds: ["v1"] })]);
    expect(matches[0]).toMatchObject({ evidence: ["Name", "Current vehicle ownership", "Prior import suggestion (unverified)", "Account address"], suggested: true });
    const withoutOwner = identityCandidates(vehicleAccount, [customer("1", { phoneNumber: null, address: "123 example street" })]);
    expect(withoutOwner[0]).toMatchObject({ suggested: false, corroborated: false });
    expect(identityStatus(withoutOwner)).toBe("NAME_ONLY");
    expect(identityCandidates({ ...account, primaryPhone: null, mailingAddress: "123 Example Street" }, [customer("2", { displayName: "Other Person", phoneNumber: null, address: "123 Example Street" })])).toEqual([]);
  });
  it("shows competing current ownership as contradictory and forbids a unique recommendation", () => {
    const candidates = identityCandidates({ ...account, vehicleId: "v1" }, [customer("1"), customer("2", { displayName: "Other Person", phoneNumber: null, ownedVehicleIds: ["v1"] })]);
    expect(identityStatus(candidates)).toBe("AMBIGUOUS");
    expect(candidates.find(c => c.id === "1")?.conflicts).toContain("Current vehicle ownership points to another customer");
    expect(candidates.every(c => !c.suggested)).toBe(true);
  });
});
