import { CollectionsError } from "../config/permissions";
import { MIGRATION_KINDS, type MigrationKind } from "../domain/migration-readiness";
import { HISTORY_PROFILES } from "./history-profiles";
import { normalizeHeader } from "./parse";
import type { ImportProfile } from "./profiles";

export const NOTES_PROFILE: ImportProfile = {
  key: "DEALERCENTER_HISTORY_NOTES",
  label: "Source note inventory (account, date, reference)",
  matchFields: ["externalAccountId"], allowRepeatedMatch: true,
  fields: [
    { field: "externalAccountId", columns: ["AccountId", "Account Id", "Account Number", "AcctId", "Account"], kind: "text", required: true },
    { field: "date", columns: ["NoteDate", "Note Date", "CreatedDate", "Date"], kind: "date", required: true },
    { field: "reference", columns: ["NoteId", "Note ID", "Reference", "Note Reference"], kind: "text", required: true }
  ]
};

export const MAPPING_PROFILES = { ...HISTORY_PROFILES, NOTES: NOTES_PROFILE };
export const MAPPING_LABELS: Record<MigrationKind, string> = { CONTRACTS: "Contract history", PAYMENTS: "Payment history", NOTES: "Note inventory" };

export function mappingKind(value: unknown): MigrationKind {
  if (!MIGRATION_KINDS.includes(value as MigrationKind)) throw new CollectionsError("Choose a supported history review mapping profile.");
  return value as MigrationKind;
}

/** This is an exact column-header assignment only, never a transformation or authority change. */
export function validateColumnMap(kind: MigrationKind, raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CollectionsError("Column mapping must be a JSON object.");
  const available = MAPPING_PROFILES[kind].fields;
  const fields = new Map(available.map(f => [f.field, f]));
  const headers = new Set<string>();
  const result: Record<string, string> = {};
  for (const [field, value] of Object.entries(raw)) {
    if (!fields.has(field) || typeof value !== "string" || value.length > 150 || /[\u0000-\u001f\u007f]/.test(value) || !normalizeHeader(value)) throw new CollectionsError("Choose valid mapping fields and nonempty source headers (up to 150 characters).");
    const header = normalizeHeader(value);
    if (headers.has(header)) throw new CollectionsError("A source header may not be assigned to multiple fields.");
    headers.add(header);
    result[field] = value.trim();
  }
  return result;
}

/** Explicit header selection replaces, rather than supplements, implicit aliases. */
export function strictMappedProfile(kind: MigrationKind, mapping: Record<string, string>): ImportProfile {
  const profile = MAPPING_PROFILES[kind];
  return { ...profile, fields: profile.fields.map(f => mapping[f.field] ? { ...f, columns: [mapping[f.field]] } : f) };
}
