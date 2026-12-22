export type IdentityCustomer = {
  id: string; displayName: string; customerNumber: string; phoneNumber: string | null; email: string | null;
  contactPoints: { type: string; normalizedValue: string }[];
  address?: string | null; ownedVehicleIds?: string[];
};
export type IdentityAccount = {
  buyerNameRaw: string; primaryPhone: string | null; primaryEmail: string | null;
  sourcePhone?: string | null; mailingAddress?: string | null; sourceAddress?: string | null;
  vehicleId?: string | null; priorSuggestedCustomerId?: string | null; currentCustomerId?: string | null;
};

const normalizeWords = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const nameKey = (name: string) => {
  const value = normalizeWords(name);
  if (!value || /^(unknown|not on file|not provided|none|n a|na|test|customer|buyer)$/.test(value)) return null;
  return value.split(/\s+/).sort().join(" ");
};
const variantNameKey = (name: string) => nameKey(name.normalize("NFD").replace(/\p{M}/gu, ""));
const addressKey = (value: string | null | undefined) => {
  if (!value) return null;
  const key = normalizeWords(value);
  return key.length >= 8 && /\d/.test(key) && /\p{L}/u.test(key) ? key : null;
};
const phoneKey = (value: string | null | undefined) => {
  if (!value || !/^[+\d().\s-]+$/.test(value)) return null;
  const n = value.replace(/\D/g, "");
  return n.length === 10 && !/^0+$/.test(n) ? `1${n}` : n.length === 11 && n.startsWith("1") && !/^10+$/.test(n) ? n : null;
};
const emailKey = (value: string | null | undefined) => value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null;
const maskPhone = (value: string | null) => value ? `*** ${value.slice(-4)}` : null;
const CONTACT_EVIDENCE = ["Account phone", "Supplementary signer phone", "Account email"];

export type IdentityCandidate = {
  id: string; displayName: string; customerNumber: string; phoneHint: string | null;
  evidence: string[]; conflicts: string[]; corroborated: boolean; suggested: boolean;
};
export type IdentityStatus = "LINKED" | "LINK_REVIEW" | "CORROBORATED" | "AMBIGUOUS" | "CONFLICT" | "NAME_ONLY" | "CONTACT_ONLY" | "OTHER_EVIDENCE" | "NO_MATCH";

type IndexedCustomer = {
  customer: IdentityCustomer; name: string | null; variant: string | null;
  phones: Set<string>; emails: Set<string>; address: string | null; ownedVehicleIds: Set<string>;
};
const nonempty = (value: string | null): value is string => Boolean(value);

/** Deterministic evidence matching. Index once for large CRM directories; no fuzzy or name-only automatic linking. */
export function createIdentityMatcher(customers: IdentityCustomer[]) {
  const index = new Map<string, Set<IndexedCustomer>>();
  const add = (prefix: string, key: string | null | undefined, customer: IndexedCustomer) => {
    if (!key) return;
    const indexed = prefix + key;
    const entries = index.get(indexed) ?? new Set<IndexedCustomer>();
    entries.add(customer);
    index.set(indexed, entries);
  };
  const get = (prefix: string, key: string | null | undefined) => key ? index.get(prefix + key) : undefined;
  for (const c of customers) {
    const indexed: IndexedCustomer = {
      customer: c, name: nameKey(c.displayName), variant: variantNameKey(c.displayName),
      phones: new Set([phoneKey(c.phoneNumber), ...c.contactPoints.filter(p => p.type === "PHONE").map(p => phoneKey(p.normalizedValue))].filter(nonempty)),
      emails: new Set([emailKey(c.email), ...c.contactPoints.filter(p => p.type === "EMAIL").map(p => emailKey(p.normalizedValue))].filter(nonempty)),
      address: addressKey(c.address), ownedVehicleIds: new Set(c.ownedVehicleIds)
    };
    add("id:", c.id, indexed);
    add("n:", indexed.name, indexed);
    add("nv:", indexed.variant, indexed);
    for (const phone of indexed.phones) add("p:", phone, indexed);
    for (const email of indexed.emails) add("e:", email, indexed);
    for (const vehicle of indexed.ownedVehicleIds) add("v:", vehicle, indexed);
  }
  return (account: IdentityAccount): IdentityCandidate[] => {
    const name = nameKey(account.buyerNameRaw), variant = variantNameKey(account.buyerNameRaw);
    const phone = phoneKey(account.primaryPhone), sourcePhone = phoneKey(account.sourcePhone), email = emailKey(account.primaryEmail);
    const vehicleMatches = get("v:", account.vehicleId);
    const sets: [string, Set<IndexedCustomer> | undefined][] = [
      ["Name", get("n:", name)], ["Name variation", get("nv:", variant)],
      ["Account phone", get("p:", phone)], ["Supplementary signer phone", get("p:", sourcePhone)],
      ["Account email", get("e:", email)], ["Current vehicle ownership", vehicleMatches],
      ["Prior import suggestion (unverified)", get("id:", account.priorSuggestedCustomerId)],
      ["Existing customer link", get("id:", account.currentCustomerId)]
    ];
    const entries = new Map<IndexedCustomer, string[]>();
    for (const [label, matches] of sets) for (const c of matches ?? []) {
      const evidence = entries.get(c) ?? [];
      if (label !== "Name variation" || !evidence.includes("Name")) evidence.push(label);
      entries.set(c, evidence);
    }
    const result = [...entries].map(([indexed, evidence]) => {
      const { customer } = indexed;
      const conflicts: string[] = [];
      if (name && indexed.name && !evidence.includes("Name") && !evidence.includes("Name variation")) conflicts.push("Names differ");
      if (phone && indexed.phones.size > 0 && !indexed.phones.has(phone)) conflicts.push("Account phone differs");
      if (sourcePhone && indexed.phones.size > 0 && !indexed.phones.has(sourcePhone)) conflicts.push("Supplementary phone differs");
      if (phone && sourcePhone && phone !== sourcePhone && indexed.phones.size === 0) conflicts.push("Account and supplementary phones differ without CRM corroboration");
      if (email && indexed.emails.size > 0 && !indexed.emails.has(email)) conflicts.push("Account email differs");
      if (vehicleMatches?.size && !vehicleMatches.has(indexed)) conflicts.push("Current vehicle ownership points to another customer");
      // Address equality is supporting evidence only; addresses change and are often shared.
      const accountAddress = addressKey(account.mailingAddress), sourceAddress = addressKey(account.sourceAddress);
      if (indexed.address && accountAddress === indexed.address) evidence.push("Account address");
      if (indexed.address && sourceAddress === indexed.address) evidence.push("Supplementary signer address");
      const contact = evidence.some(label => CONTACT_EVIDENCE.includes(label));
      const owner = evidence.includes("Current vehicle ownership");
      return {
        id: customer.id, displayName: customer.displayName, customerNumber: customer.customerNumber,
        phoneHint: maskPhone(phoneKey(customer.phoneNumber)), evidence, conflicts,
        corroborated: conflicts.length === 0 && evidence.includes("Name") && (contact || owner),
        suggested: false
      };
    }).sort((a, b) => Number(b.corroborated) - Number(a.corroborated) || a.conflicts.length - b.conflicts.length ||
      Number(b.evidence.includes("Name")) - Number(a.evidence.includes("Name")) || b.evidence.length - a.evidence.length ||
      a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
    if (result.length === 1 && result[0].corroborated) result[0].suggested = true;
    return result;
  };
}
export function identityCandidates(account: IdentityAccount, customers: IdentityCustomer[]) {
  return createIdentityMatcher(customers)(account);
}

export function identityStatus(candidates: IdentityCandidate[]): IdentityStatus {
  if (!candidates.length) return "NO_MATCH";
  if (candidates.length > 1) return "AMBIGUOUS";
  const candidate = candidates[0];
  if (candidate.conflicts.length > 0) return "CONFLICT";
  if (candidate.corroborated) return "CORROBORATED";
  if (candidate.evidence.some(label => CONTACT_EVIDENCE.includes(label))) return "CONTACT_ONLY";
  return candidate.evidence.includes("Name") || candidate.evidence.includes("Name variation") ? "NAME_ONLY" : "OTHER_EVIDENCE";
}
