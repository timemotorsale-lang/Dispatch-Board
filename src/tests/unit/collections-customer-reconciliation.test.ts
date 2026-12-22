import { describe, expect, it } from "vitest";
import { identityCandidates, identityStatus, type IdentityAccount, type IdentityCustomer } from "@/features/collections/domain/customer-reconciliation";

const account: IdentityAccount = { buyerNameRaw: "Marie García", primaryPhone: "(651) 555-0123", primaryEmail: null };
const customer = (id: string, overrides: Partial<IdentityCustomer> = {}): IdentityCustomer => ({ id, displayName: "GARCÍA Marie", customerNumber: id, phoneNumber: "+16515550123", email: null, contactPoints: [], ...overrides });

describe("exact identity candidate discovery", () => {
  it("normalizes Unicode and formatted phones, retains only masked contact hints", () => {
    const candidates = identityCandidates(account, [customer("1", { displayName: "Garci\u0301a Marie" })]);
    expect(candidates).toEqual([{ id: "1", displayName: "Garci\u0301a Marie", customerNumber: "1", phoneHint: "*** 0123", evidence: ["Name", "Account phone"], corroborated: true }]);
    expect(identityStatus(candidates)).toBe("CORROBORATED");
  });
  it("does not silently prefer a corroborated candidate when a contact is shared", () => {
    const candidates = identityCandidates(account, [customer("1"), customer("2", { displayName: "Other Person" })]);
    expect(identityStatus(candidates)).toBe("AMBIGUOUS");
    expect(candidates.map(c => c.id)).toEqual(["1", "2"]);
  });
  it("recognizes supplementary phone and CRM contact points independently", () => {
    const candidates = identityCandidates({ ...account, primaryPhone: null, sourcePhone: "6515550123" }, [customer("1", { phoneNumber: null, contactPoints: [{ type: "PHONE", normalizedValue: "+16515550123" }] })]);
    expect(candidates[0]).toMatchObject({ evidence: ["Name", "Supplementary signer phone"], corroborated: true, phoneHint: null });
  });
  it("classifies insufficient, exact contact and no-match evidence without guessing", () => {
    expect(identityStatus(identityCandidates(account, [customer("1", { phoneNumber: null })]))).toBe("NAME_ONLY");
    expect(identityStatus(identityCandidates(account, [customer("1", { displayName: "Other Person" })]))).toBe("CONTACT_ONLY");
    expect(identityStatus(identityCandidates(account, [customer("1", { displayName: "Marie Garcia", phoneNumber: "0000000000" })]))).toBe("NO_MATCH");
  });
});
