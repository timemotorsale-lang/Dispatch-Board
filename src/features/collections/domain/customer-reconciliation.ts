export type IdentityCustomer = { id: string; displayName: string; customerNumber: string; phoneNumber: string | null; email: string | null; contactPoints: { type: string; normalizedValue: string }[] };
export type IdentityAccount = { buyerNameRaw: string; primaryPhone: string | null; primaryEmail: string | null; sourcePhone?: string | null };

const nameKey = (name: string) => name.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).sort().join(" ");
const phoneKey = (value: string | null | undefined) => {
  if (!value || !/^[+\d().\s-]+$/.test(value)) return null;
  const n = value.replace(/\D/g, "");
  return n.length === 10 && !/^0+$/.test(n) ? `1${n}` : n.length === 11 && n.startsWith("1") && !/^10+$/.test(n) ? n : null;
};
const emailKey = (value: string | null | undefined) => value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null;
const maskPhone = (value: string | null) => value ? `*** ${value.slice(-4)}` : null;

export type IdentityCandidate = { id: string; displayName: string; customerNumber: string; phoneHint: string | null; evidence: string[]; corroborated: boolean };
export type IdentityStatus = "LINKED" | "LINK_REVIEW" | "CORROBORATED" | "AMBIGUOUS" | "NAME_ONLY" | "CONTACT_ONLY" | "NO_MATCH";

/** Exact, deterministic candidate discovery. Index once for large CRM directories. */
export function createIdentityMatcher(customers: IdentityCustomer[]) {
  const index = new Map<string, Set<IdentityCustomer>>();
  const add = (prefix: string, key: string | null, customer: IdentityCustomer) => {
    if (!key) return;
    const indexed = prefix + key;
    const entries = index.get(indexed) ?? new Set();
    entries.add(customer);
    index.set(indexed, entries);
  };
  for (const c of customers) {
    add("n:", nameKey(c.displayName), c);
    add("p:", phoneKey(c.phoneNumber), c);
    add("e:", emailKey(c.email), c);
    for (const p of c.contactPoints) {
      if (p.type === "PHONE") add("p:", phoneKey(p.normalizedValue), c);
      if (p.type === "EMAIL") add("e:", emailKey(p.normalizedValue), c);
    }
  }
  return (account: IdentityAccount): IdentityCandidate[] => {
    const sets: [string, Set<IdentityCustomer> | undefined][] = [
      ["Name", index.get("n:" + nameKey(account.buyerNameRaw))],
      ["Account phone", index.get("p:" + phoneKey(account.primaryPhone))],
      ["Supplementary signer phone", index.get("p:" + phoneKey(account.sourcePhone))],
      ["Account email", index.get("e:" + emailKey(account.primaryEmail))]
    ];
    const entries = new Map<IdentityCustomer, string[]>();
    for (const [label, matches] of sets) for (const c of matches ?? []) {
      const evidence = entries.get(c) ?? [];
      evidence.push(label);
      entries.set(c, evidence);
    }
    return [...entries].map(([customer, evidence]) => ({
      id: customer.id, displayName: customer.displayName, customerNumber: customer.customerNumber,
      phoneHint: maskPhone(phoneKey(customer.phoneNumber)),
      evidence, corroborated: evidence.includes("Name") && evidence.length > 1
    })).sort((a, b) => Number(b.corroborated) - Number(a.corroborated) || a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
  };
}
export function identityCandidates(account: IdentityAccount, customers: IdentityCustomer[]) {
  return createIdentityMatcher(customers)(account);
}

export function identityStatus(candidates: IdentityCandidate[]): IdentityStatus {
  if (!candidates.length) return "NO_MATCH";
  if (candidates.length > 1) return "AMBIGUOUS";
  if (candidates[0].corroborated) return "CORROBORATED";
  return candidates[0].evidence.includes("Name") ? "NAME_ONLY" : "CONTACT_ONLY";
}
