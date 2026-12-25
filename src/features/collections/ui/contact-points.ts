/** Log the actual endpoint used; only documented main-customer details are suggested. */
export function contactPoints(channel: string, account: { primaryPhone?: string | null; primaryEmail?: string | null; mailingAddress?: string | null }, customer?: { phoneNumber?: string | null; email?: string | null } | null) {
  const phone = channel.startsWith("CALL_") || channel.startsWith("TEXT_") || channel === "VOICEMAIL";
  const email = channel.startsWith("EMAIL_");
  const candidates = phone ? [account.primaryPhone, customer?.phoneNumber] : email ? [account.primaryEmail, customer?.email] : channel === "LETTER" ? [account.mailingAddress] : [];
  const seen = new Set<string>();
  return candidates.flatMap(candidate => {
    const value = candidate?.trim();
    if (!value) return [];
    const normalized = phone ? value.replace(/[^0-9]/g, "").replace(/^1(?=\d{10}$)/, "") : value.toLowerCase();
    if (seen.has(normalized)) return [];
    seen.add(normalized);
    return [value];
  });
}
export function contactPointLabel(channel: string) {
  return channel.startsWith("EMAIL_") ? "Email used" : channel === "LETTER" ? "Mailing address used" : channel === "IN_PERSON" ? null : "Phone number used";
}
