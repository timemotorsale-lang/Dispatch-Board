export const idFieldLabels = {
  fullName: "Full name", licenseNumber: "ID / license number", issuingState: "Issuing state",
  dateOfBirth: "Date of birth", expirationDate: "Expiration date", address: "Address",
  issueDate: "Issue date", licenseClass: "License class", endorsements: "Endorsements",
  restrictions: "Restrictions", height: "Height", eyeColor: "Eye color", sex: "Sex as printed"
} as const;
export type IdFieldKey = keyof typeof idFieldLabels;
export type FrontIdFields = Record<IdFieldKey, string>;

export function emptyIdFields(): FrontIdFields {
  return { fullName: "", licenseNumber: "", issuingState: "", dateOfBirth: "", expirationDate: "", address: "",
    issueDate: "", licenseClass: "", endorsements: "", restrictions: "", height: "", eyeColor: "", sex: "" };
}

export function frontIdFieldsFromText(text: string): FrontIdFields {
  const normalized = text.replace(/\r/g, "\n").replace(/[\x00-\x09\x0b-\x1f]/g, " ").slice(0, 30000);
  const lines = normalized.split("\n").map((line) => line.trim()).filter(Boolean);
  const match = (pattern: RegExp) => normalized.match(pattern)?.[1]?.trim() ?? "";
  const date = (labels: string, code: string) => match(new RegExp(`(?:\\b(?:${labels})|(?:^|\\n)[ \\t]*${code})\\b\\s*[:#.-]?\\s*(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b`, "im")).replace(/\./g, "/");
  const labeled = (labels: string) => match(new RegExp(`(?:^|\\n)[ \\t]*(?:${labels})(?:[ \\t]*[:#.-][ \\t]*|[ \\t]+)([^\\n]+)`, "i"));
  const named = match(/(?:^|\n)\s*(?:full name|name)\s*[:#-]\s*([^\n]+)/i);
  const first = match(/(?:^|\n)\s*(?:2\s+|first name\s*[:#-]\s*)([^\n]+)/i);
  const last = match(/(?:^|\n)\s*(?:1\s+|last name\s*[:#-]\s*)([^\n]+)/i);
  const number = match(/\b(?:ID\s*(?:\/\s*license)?\s*(?:number|no\.?|#)|license\s*(?:number|no\.?|#)|DL\s*(?:number|no\.?|#)|4d)\s*[:#-]?\s*([A-Z0-9-]{4,30})\b/i);
  const addressLine = lines.findIndex(line => /^address\s*[:#-]\s*$/i.test(line));
  const wrappedAddress = addressLine >= 0 && /^(?:\d{1,6}\s|P\.?\s*O\.?\s+BOX\b)/i.test(lines[addressLine + 1] ?? "") ? lines[addressLine + 1] : "";
  // A bare leading 8 might be a house number. Strip only a distinctly labeled marker.
  const numberedStreet = match(/(?:^|\n)[ \t]*8(?:[ \t]*[.:#][ \t]*|[ \t]+ADDRESS[ \t]+)([^\n]+)/i);
  const street = (match(/(?:^|\n)[ \t]*address[ \t]*[:#-][ \t]*([^\n]+)/i) || wrappedAddress || numberedStreet || lines.find(line => /^\d{1,6}\s+.+\b(?:street|st|avenue|ave|road|rd|blvd|drive|dr|lane|ln|court|ct)\b/i.test(line)) || "").trim();
  const streetIndex = lines.findIndex(line => line.endsWith(street));
  const city = street && streetIndex >= 0 && /^[\p{L} .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/iu.test(lines[streetIndex + 1] ?? "") ? lines[streetIndex + 1] : "";
  const state = match(/\bissuing state\s*[:#-]\s*([A-Z]{2})\b/i).toUpperCase() || match(/\bstate\s*[:#-]\s*([A-Z]{2})\b/i).toUpperCase();
  return {
    fullName: (named || [first, last].filter(Boolean).join(" ") || lines.find((line) => /^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3}$/.test(line) && !/driver|license|identification|department|secretary|united states|organ donor/i.test(line)) || "").slice(0, 160),
    licenseNumber: number.toUpperCase(),
    issuingState: state || (/^MINNESOTA\b/i.test(lines[0] ?? "") ? "MN" : ""),
    dateOfBirth: date("date of birth|dob|birth", "3"),
    expirationDate: date("expiration date|expiration|expires|exp", "4b"),
    address: [street, city].filter(Boolean).join(", ").slice(0, 180),
    issueDate: date("issue date|date issued|issued|iss", "4a"),
    licenseClass: labeled("(?:9\\s+)?(?:license class|class)").slice(0, 30),
    endorsements: labeled("(?:9a\\s+)?(?:endorsements?|end)").slice(0, 80),
    restrictions: labeled("(?:12\\s+)?(?:restrictions?|restr)").slice(0, 80),
    height: labeled("(?:16\\s+)?(?:height|hgt)").slice(0, 20),
    eyeColor: labeled("(?:18\\s+)?(?:eye color|eyes)").slice(0, 30),
    sex: labeled("(?:15\\s+)?sex").slice(0, 20)
  };
}

export function compareIdSides(front: FrontIdFields, back: { name: string; number: string; state: string }) {
  const normalize = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const sameName = (first: string, second: string) => first.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ") === second.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
  return ([
    ["fullName", back.name], ["licenseNumber", back.number], ["issuingState", back.state]
  ] as const).map(([key, value]) => ({ key, label: idFieldLabels[key], status: !front[key] || !value ? "NOT_READ" as const : (key === "fullName" ? sameName(front[key], value) : normalize(front[key]) === normalize(value)) ? "MATCH" as const : "MISMATCH" as const }));
}
