import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveCrmNextAccess } from "./access";
import { evaluateUnifiedCrmCapability } from "@/server/policies/unified-crm-access";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { parseCustomerDirectory, classifyDirectory, directorySummary } from "./customer-directory-import-parser";
import { persistDirectoryExceptions } from "@/server/migration/exception-write";

export class DirectoryImportError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export function canImportCustomerDirectory(actor: AuthenticatedUser | null) {
  const access = resolveCrmNextAccess(actor);
  return access.allowed && access.workspace === "MANAGEMENT" && access.mode === "DOGFOOD" && evaluateUnifiedCrmCapability(actor, "crm.mutate").allowed;
}
export async function resolveCustomerDirectoryImportScope(actor: AuthenticatedUser | null) {
  if (!actor) throw new DirectoryImportError("Sign in to Customer Records.", 401);
  if (!canImportCustomerDirectory(actor)) throw new DirectoryImportError("A manager in the active CRM workspace is required to import customers.", 403);
  const now = new Date();
  const assignments = await prisma.userLocationAccess.findMany({ where: { userId: actor.id, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }] }, select: { location: { select: { id: true, organizationId: true } } } });
  const orgs = [...new Set(assignments.map(a => a.location.organizationId))];
  if (orgs.length !== 1) throw new DirectoryImportError("A single company assignment is required for customer import.", 403);
  const organizationId = orgs[0];
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(actor.id, organizationId);
  const location = assignments.find(a => evaluateVehicleCapability({ actor, capability: "CUSTOMER_INTAKE_CREATE", grants, locationId: a.location.id, now, requestedFields: ["displayName", "phoneNumber", "email", "contactPoints"] }).allowed)?.location;
  if (!location) throw new DirectoryImportError("Customer creation permission is required for an assigned location.", 403);
  return { actor, organizationId, locationId: location.id };
}

export async function importCustomerDirectory(actor: AuthenticatedUser | null, input: { fileName: string; bytes: Uint8Array; sessionKey: string; confirmToken?: string }) {
  const access = await resolveCustomerDirectoryImportScope(actor);
  if (!input.sessionKey) throw new DirectoryImportError("Your session expired. Sign in and preview the file again.", 401);
  const { organizationId } = access;
  let parsed: Awaited<ReturnType<typeof parseCustomerDirectory>>;
  try { parsed = await parseCustomerDirectory(input.bytes, input.fileName); }
  catch (e) { throw new DirectoryImportError(e instanceof Error ? e.message : "Unable to read customer directory."); }
  const fileHash = createHash("sha256").update(input.bytes).digest("hex");
  const eventType = "CRM_CUSTOMER_DIRECTORY_IMPORTED";
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId + ":crm-customer-directory"}, 0))`;
    const saved = await tx.enterpriseAuditEvent.findFirst({ where: { organizationId, domain: "UNIFIED_CRM", subjectType: "CUSTOMER_DIRECTORY_IMPORT", subjectId: fileHash, eventType }, select: { newValue: true } });
    if (saved) return { status: "COMMITTED" as const, summary: saved.newValue, reportDate: parsed.reportDate, rows: [], token: null };
    if (input.confirmToken) {
      // Serialize against normal intake on the same normalized contacts. Sorting
      // and taking locks in batches keeps a large workbook inside parameter limits.
      const contacts = [...new Set(parsed.customers.flatMap(c => [c.phone, c.homePhone, c.email].filter((v): v is string => !!v)))].sort();
      for (let i = 0; i < contacts.length; i += 200) {
        const params = contacts.slice(i, i + 200).map(c => organizationId + ":" + c);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(key, 0)) FROM (SELECT unnest(ARRAY[${Prisma.join(params)}]::text[]) AS key ORDER BY key) AS ordered`;
      }
    }
    const existing = await tx.customer.findMany({ where: { organizationId }, select: { displayName: true, phoneNumber: true, email: true, contactPoints: { select: { type: true, normalizedValue: true } } } });
    const rows = classifyDirectory(parsed.customers, existing);
    const summary = directorySummary(rows);
    // Bind confirmation to the authenticated session and exact report decisions.
    // The session secret never leaves the server.
    const token = createHmac("sha256", input.sessionKey).update(JSON.stringify(["crm-directory-import/v1", organizationId, access.actor.id, fileHash, rows.map(r => [r.row, r.result, r.reason])])).digest("hex");
    if (!input.confirmToken) return { status: "PREVIEW" as const, summary, reportDate: parsed.reportDate, rows, token };
    if (!/^[a-f0-9]{64}$/.test(input.confirmToken) || !timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(input.confirmToken, "hex"))) throw new DirectoryImportError("Customer records or your session changed since preview. Preview this file again before confirming.", 409);
    const batchId = randomUUID();
    const toCreate = rows.filter(r => r.result === "NEW").map(r => ({ ...r, id: randomUUID() }));
    // Only basic CRM identities are created: no existing customer edit, account,
    // lead, deal, communication permission, or financial transaction.
    for (let i = 0; i < toCreate.length; i += 200) {
      const chunk = toCreate.slice(i, i + 200);
      await tx.customer.createMany({ data: chunk.map(r => ({ id: r.id, organizationId, customerNumber: `CUS-${r.id.toUpperCase()}`, displayName: r.name, phoneNumber: r.phone, email: r.email, sourceCode: "CUSTOMER_DIRECTORY_IMPORT" })) });
      const points = chunk.flatMap(r => [ ...[...new Set([r.phone, r.homePhone].filter((v): v is string => !!v))].map(v => ({ customerId: r.id, type: "PHONE", value: v, normalizedValue: v, isPrimary: v === r.phone, consentStatus: "UNKNOWN" })), ...(r.email ? [{ customerId: r.id, type: "EMAIL", value: r.email, normalizedValue: r.email, isPrimary: !r.phone, consentStatus: "UNKNOWN" }] : []) ]);
      if (points.length) await tx.customerContactPoint.createMany({ data: points });
      await tx.enterpriseAuditEvent.createMany({ data: chunk.map(r => ({ organizationId, locationId: access.locationId, actorUserId: access.actor.id, domain: "UNIFIED_CRM", subjectType: "CUSTOMER", subjectId: r.id, eventType: "CRM_CUSTOMER_DIRECTORY_RECORD_CREATED", reason: "Manager confirmed customer directory import", metadata: { fileHash, sourceRow: r.row, reportDate: parsed.reportDate }, correlationId: batchId })) });
    }
    const receipt = await tx.enterpriseAuditEvent.create({ data: { organizationId, locationId: access.locationId, actorUserId: access.actor.id, domain: "UNIFIED_CRM", subjectType: "CUSTOMER_DIRECTORY_IMPORT", subjectId: fileHash, eventType, reason: "Manager confirmed customer directory import; existing and ambiguous records skipped", newValue: summary, metadata: { reportDate: parsed.reportDate, fileName: input.fileName.slice(0, 200) }, correlationId: batchId } });
    if (summary.existing || summary.review) await persistDirectoryExceptions(tx, organizationId, receipt.id, rows);
    return { status: "COMMITTED" as const, summary, reportDate: parsed.reportDate, rows: [], token: null };
  }, { timeout: 120_000, maxWait: 10_000 });
}
