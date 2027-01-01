export const productStatuses = ["DRAFT", "ACTIVE", "INACTIVE"] as const;
export const caseKinds = ["CONTRACT", "INSTALLATION", "CANCELLATION"] as const;
export const supportedProductPathways = ["bhph", "outside-finance-one-pay"] as const;
type Status = typeof productStatuses[number];
type Version = { id: string; revision: number };
export type Product = Version & {
  code: string; name: string; category: string; providerId: string | null;
  pricingMethod: "FIXED" | "QUOTE"; priceCents: number | null; costCents: number | null;
  pathways: string[]; fitment: string; taxBasis: string; installationRequired: boolean; terms: string; status: Status;
};
export type Provider = Version & { name: string; category: string; contact: string; reference: string; status: Status };
export type ProductCase = Version & { dealId: string; kind: typeof caseKinds[number]; name: string; reference: string; notes: string; status: "FOLLOW_UP" | "RESOLVED" };
export type SaveProductCommand =
  | { action: "saveProduct"; record: Product }
  | { action: "saveProvider"; record: Provider }
  | { action: "saveCase"; record: ProductCase };
export class ProductOperationsError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}
type Input = Record<string, unknown>;
function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProductOperationsError("Choose a valid record.");
  return value as Input;
}
function string(row: Input, key: string, max: number, required = false): string {
  const raw = row[key];
  if (typeof raw !== "string" || raw.length > max || (required && !raw.trim())) throw new ProductOperationsError("Enter a valid " + key + ".");
  return raw.trim();
}
function choice<T extends string>(row: Input, key: string, values: readonly T[]): T {
  const value = row[key] as T;
  if (!values.includes(value)) throw new ProductOperationsError("Choose a valid " + key + ".");
  return value;
}
function cents(row: Input, key: string): number | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 100_000_000) throw new ProductOperationsError("Enter a valid nonnegative amount.");
  return value;
}
function version(row: Input): Version {
  const id = string(row, "id", 100, true);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw new ProductOperationsError("Reopen this record before saving.");
  if (typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 0 || row.revision >= 2_147_483_647) throw new ProductOperationsError("Invalid record revision.");
  return { id, revision: row.revision };
}
export function validateProductCommand(raw: unknown): SaveProductCommand {
  const input = object(raw), row = object(input.record), rev = version(row);
  if (input.action === "saveProduct") {
    const code = string(row, "code", 40, true).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(code)) throw new ProductOperationsError("Code may contain letters, numbers, hyphens or underscores.");
    const status = choice(row, "status", productStatuses), pricingMethod = choice(row, "pricingMethod", ["FIXED", "QUOTE"] as const);
    const priceCents = cents(row, "priceCents"), costCents = cents(row, "costCents");
    if (!Array.isArray(row.pathways) || row.pathways.some(p => !supportedProductPathways.includes(p))) throw new ProductOperationsError("Choose supported pathways only.");
    if (typeof row.installationRequired !== "boolean") throw new ProductOperationsError("Choose whether installation is required.");
    const pathways = [...new Set(row.pathways as string[])].sort();
    if (pricingMethod === "QUOTE" && priceCents !== null) throw new ProductOperationsError("Quote products must not have a fixed selling price.");
    const taxBasis = string(row, "taxBasis", 2000), terms = string(row, "terms", 4000);
    if (status === "ACTIVE" && (!pathways.length || !taxBasis || !terms || (pricingMethod === "FIXED" && priceCents === null)))
      throw new ProductOperationsError("Active products require eligible pathways, tax-review basis, terms and a fixed price if applicable.");
    return { action: "saveProduct", record: { ...rev, code, name: string(row, "name", 120, true), category: string(row,"category",80,true),
      providerId: row.providerId === null ? null : string(row,"providerId",100,true), pricingMethod, priceCents, costCents, pathways,
      fitment: string(row, "fitment", 2000), taxBasis, installationRequired: row.installationRequired, terms, status } };
  }
  if (input.action === "saveProvider") {
    const status = choice(row, "status", productStatuses), reference = string(row,"reference",2000);
    if (status === "ACTIVE" && !reference) throw new ProductOperationsError("Active providers require an approved supplier/administrator reference.");
    return { action: "saveProvider", record: { ...rev, name:string(row,"name",120,true), category:string(row,"category",80,true), contact:string(row,"contact",500), reference, status } };
  }
  if (input.action === "saveCase") {
    const status = choice(row,"status",["FOLLOW_UP","RESOLVED"] as const);
    if (rev.revision === 0 && status !== "FOLLOW_UP") throw new ProductOperationsError("Open a follow-up before recording a disposition.");
    return { action: "saveCase", record: { ...rev, dealId:string(row,"dealId",100,true), kind:choice(row,"kind",caseKinds), name:string(row,"name",120,true), reference:string(row,"reference",2000,true), notes:string(row,"notes",4000,true), status } };
  }
  throw new ProductOperationsError("Choose a valid products action.");
}
export function checkRevision(existing: Record<string, unknown> | null, requested: Version & Record<string, unknown>, immutable: string[]) {
  if (!existing) {
    if (requested.revision !== 0) throw new ProductOperationsError("Record unavailable. Refresh before saving.", 409);
    return "create";
  }
  if (immutable.some(key => existing[key] !== requested[key])) throw new ProductOperationsError("This record's identity cannot be changed.", 409);
  if (existing.revision === requested.revision + 1 && Object.keys(requested).filter(key=>key!=="revision").every(key=>JSON.stringify(existing[key])===JSON.stringify(requested[key]))) return "replay";
  if (existing.revision !== requested.revision) throw new ProductOperationsError("Record changed. Refresh and review the current revision.", 409);
  return "update";
}
