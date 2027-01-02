/** Search groups: each term must match, with bounded, explicit payment aliases. */
const paymentTerms = ["payment", "payments", "paid", "receipt", "receipts", "money received", "cash received", "remittance"];
export function workSearchGroups(query: string): string[][] {
  const terms = query.trim().toLowerCase().replace(/\$/g, "").replace(/\b(?:money received|cash received|payment received|payments received)\b/g, "payment").split(/\s+/).filter(Boolean).slice(0, 8);
  return terms.map(term => {
    if (paymentTerms.includes(term)) return paymentTerms;
    if (term === "deposit" || term === "deposits") return ["deposit", "deposits", "down payment"];
    if (/^\d[\d,]*(\.\d{1,2})?$/.test(term)) {
      const amount = Number(term.replaceAll(",", ""));
      if (Number.isFinite(amount)) return [...new Set([term, amount.toFixed(2), amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })])];
    }
    return [term];
  });
}
export function matchesWorkSearch(value: string, query: string) {
  const groups = workSearchGroups(query);
  const text = value.toLowerCase();
  return groups.length > 0 && groups.every(group => group.some(term => text.includes(term)));
}
