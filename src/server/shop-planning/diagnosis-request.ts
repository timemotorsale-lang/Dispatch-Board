import type { Prisma } from "@prisma/client";
import { findReconRepairPath } from "@/lib/recon-repair-paths";
import { reconRoutingActions, type DiagnosisRequest, type DiagnosisWorkAction, type ReconDiagnosisRouting, type ReconRoutingAction } from "@/lib/repair-diagnosis-request";

export const SAVE_DIAGNOSIS_REQUEST = "SAVE_DIAGNOSIS_REQUEST";
export const RECORD_DIAGNOSIS_FINDINGS = "RECORD_DIAGNOSIS_FINDINGS";
export const RECORD_DIAGNOSIS_UPDATE = "RECORD_DIAGNOSIS_UPDATE";
export const DIAGNOSIS_UPDATE_SUBJECT = "REPAIR_ORDER_DIAGNOSIS_UPDATE";

export const routingCommand = {
  inconclusive: "RECORD_RECON_DIAGNOSIS_INCONCLUSIVE",
  dropoff: "RECORD_RECON_DIAGNOSIS_DROPOFF",
  return: "RECORD_RECON_DIAGNOSIS_RETURN",
  "vendor-repair": "START_RECON_VENDOR_REPAIR_REVIEW",
  "change-route": "CHANGE_RECON_ROUTE",
} satisfies Record<ReconRoutingAction, string>;

export const diagnosisDropoffSource = "RECON_DIAGNOSIS_DROPOFF";
export const diagnosisReturnSource = "RECON_DIAGNOSIS_RETURN";

export async function latestDiagnosisRequest(db: Pick<Prisma.TransactionClient, "enterpriseDomainEvent">, organizationId: string, repairOrderId: string) {
  const event = await db.enterpriseDomainEvent.findFirst({
    where: { organizationId, domain: "SHOP_OPERATIONS", aggregateType: "REPAIR_ORDER", aggregateId: repairOrderId, eventType: `${SAVE_DIAGNOSIS_REQUEST}_COMPLETED` },
    orderBy: { aggregateVersion: "desc" },
    select: { payload: true },
  });
  return readRequest(event?.payload);
}

function readRequest(payload: unknown) {
  const result = object(object(payload).result);
  const { route, instructions, assigneeId, assigneeName, evidenceId } = result;
  if ((route !== "IN_HOUSE" && route !== "OUTSIDE_VENDOR") || typeof instructions !== "string" || typeof assigneeId !== "string" || typeof assigneeName !== "string") return null;
  return { route, instructions, assigneeId, assigneeName, evidenceId: typeof evidenceId === "string" ? evidenceId : undefined } satisfies DiagnosisRequest;
}

export async function readReconDiagnosisRouting(
  db: Pick<Prisma.TransactionClient, "enterpriseDomainEvent" | "vehicleCustodyEvent">,
  organizationId: string,
  repairOrderId: string,
  vehicleId: string,
): Promise<ReconDiagnosisRouting> {
  const kinds = [
    ["request", SAVE_DIAGNOSIS_REQUEST], ["findings", RECORD_DIAGNOSIS_FINDINGS],
    ...reconRoutingActions.filter(action => action !== "change-route").map((action) => [action, routingCommand[action]] as const),
  ] as const;
  const kindByEvent = new Map(kinds.map(([kind, command]) => [`${command}_COMPLETED`, kind]));
  const [request, custody, events, routeChanges] = await Promise.all([
    latestDiagnosisRequest(db, organizationId, repairOrderId),
    db.vehicleCustodyEvent.findFirst({
      where: { organizationId, vehicleId, sourceReference: repairOrderId, sourceCode: { in: [diagnosisDropoffSource, diagnosisReturnSource] } },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
      select: { sourceCode: true, occurredAt: true, custodianId: true },
    }),
    db.enterpriseDomainEvent.findMany({
      where: { organizationId, domain: "SHOP_OPERATIONS", aggregateType: "REPAIR_ORDER", aggregateId: repairOrderId, eventType: { in: [...kindByEvent.keys()] } },
      orderBy: { aggregateVersion: "desc" },
      take: 40,
      select: { eventType: true, payload: true, createdAt: true, aggregateVersion: true },
    }),
    db.enterpriseDomainEvent.findMany({
      where: { organizationId, domain: "SHOP_OPERATIONS", aggregateType: "REPAIR_ORDER", aggregateId: repairOrderId, eventType: `${routingCommand["change-route"]}_COMPLETED` },
      orderBy: { aggregateVersion: "desc" },
      take: 40,
      select: { payload: true, createdAt: true, aggregateVersion: true },
    }),
  ]);
  const history = events.flatMap((entry) => {
    const kind = kindByEvent.get(entry.eventType);
    if (!kind) return [];
    const data = object(entry.payload);
    const result = object(data.result);
    const saved = kind === "request" ? readRequest(entry.payload) : null;
    const vendor = typeof result.vendorName === "string" ? result.vendorName : undefined;
    const labels = {
      request: saved?.route === "OUTSIDE_VENDOR" ? "Outside diagnosis requested" : "In-house diagnosis requested",
      findings: "Diagnosis findings saved",
      inconclusive: "In-house diagnosis inconclusive",
      dropoff: "Dropped off for diagnosis",
      return: "Returned from diagnosis",
      "vendor-repair": "Vendor repair sent for review",
    };
    const note = kind === "findings" ? data.recommendation : data.note;
    return [{ kind, label: labels[kind], detail: [saved?.assigneeName ?? vendor, typeof note === "string" ? note : undefined].filter(Boolean).join(" · ") || undefined, at: entry.createdAt.toISOString(), version: entry.aggregateVersion }];
  });
  const latestHandoff = history.find((item) => item.kind === "request" || item.kind === "dropoff" || item.kind === "return");
  const dropoffResult = object(object(events.find((event) => event.eventType === `${routingCommand.dropoff}_COMPLETED`)?.payload).result);
  const custodyState = latestHandoff?.kind === "dropoff" && custody?.sourceCode === diagnosisDropoffSource ? "AT_VENDOR"
    : latestHandoff?.kind === "return" && custody?.sourceCode === diagnosisReturnSource ? "RETURNED" : "NONE";
  const changes = routeChanges.flatMap(entry => {
    const { result } = object(entry.payload);
    const { from, to, note } = object(result);
    const previous = findReconRepairPath(typeof from === "string" ? from : undefined);
    const next = findReconRepairPath(typeof to === "string" ? to : undefined);
    return previous && next && typeof note === "string" ? [{
      kind: "change-route" as const, path: next.value, label: `${previous.label} → ${next.label}`,
      detail: note, at: entry.createdAt.toISOString(), version: entry.aggregateVersion,
    }] : [];
  });
  return {
    plannedPath: changes[0]?.path,
    request, custody: custodyState, custodyVendorId: custody?.custodianId,
    sentAt: custodyState === "AT_VENDOR" ? custody?.occurredAt : undefined,
    sentFrom: custodyState === "AT_VENDOR" && typeof dropoffResult.sentFrom === "string" ? dropoffResult.sentFrom : undefined,
    inconclusive: history.find((item) => item.kind === "inconclusive" || item.kind === "request" || item.kind === "findings")?.kind === "inconclusive",
    history: [...history, ...changes].sort((a, b) => b.version - a.version),
  };
}

function object(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, label: string, max: number, optional = false) {
  const answer = typeof value === "string" ? value.trim() : "";
  if (!answer && !optional) throw new Error(`${label} is required.`);
  if (answer.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return answer;
}

export function normalizeDiagnosisCommunication(value: unknown) {
  const raw = object(value);
  if (raw.action !== "instructions" && raw.action !== "update") throw new Error("Choose a diagnosis communication action.");
  if (typeof raw.expectedVersion !== "number" || !Number.isInteger(raw.expectedVersion) || raw.expectedVersion < 0) throw new Error("Reload the repair order before saving.");
  return {
    action: raw.action,
    expectedVersion: raw.expectedVersion,
    idempotencyKey: text(raw.idempotencyKey, "Save reference", 200),
    text: text(raw.text, raw.action === "instructions" ? "Advisor instructions" : "Technician update", 1000),
  };
}

export function normalizeDiagnosisWork(action: DiagnosisWorkAction, value: unknown) {
  const raw = object(value);
  if (typeof raw.expectedVersion !== "number" || !Number.isInteger(raw.expectedVersion) || raw.expectedVersion < 0) throw new Error("Reload the repair order before saving.");
  const base = {
    expectedVersion: raw.expectedVersion,
    idempotencyKey: text(raw.idempotencyKey, "Save reference", 200),
    evidenceId: text(raw.evidenceId, "Attachment", 100, true) || undefined,
  };
  if (action === "request") {
    const route = raw.route;
    if (route !== "IN_HOUSE" && route !== "OUTSIDE_VENDOR") throw new Error("Choose in-house or outside vendor diagnosis.");
    const diagnosisRoute: DiagnosisRequest["route"] = route;
    return { kind: "request" as const, ...base, route: diagnosisRoute, instructions: text(raw.instructions, "What should be checked?", 1000), assigneeId: text(raw.assigneeId, route === "IN_HOUSE" ? "Technician" : "Vendor", 100) };
  }
  if (action === "inconclusive") return { ...base, kind: action, note: text(raw.note, "What was checked or ruled out?", 1000) };
  if (action === "dropoff" || action === "return") return { ...base, kind: action, note: text(raw.note, "Handoff note", 500, true) };
  if (action === "change-route") {
    const next = findReconRepairPath(typeof raw.path === "string" ? raw.path : undefined);
    if (!next) throw new Error("Choose a valid recon route.");
    return { ...base, kind: action, path: next.value, note: text(raw.note, "Reason for changing the route", 500, true) || "Recon path selected." };
  }
  if (action === "vendor-repair") {
    const rawEstimate = text(raw.estimate, "Vendor estimate", 16, true);
    if (rawEstimate && !/^\d{1,8}(?:\.\d{1,2})?$/.test(rawEstimate)) throw new Error("Enter the vendor estimate as a dollar amount.");
    const estimateAmountCents = rawEstimate ? Math.round(Number(rawEstimate) * 100) : null;
    if (estimateAmountCents !== null && (estimateAmountCents > 2147483647 || estimateAmountCents <= 0)) throw new Error("Enter a positive vendor estimate within the supported range.");
    return { ...base, kind: action, scope: text(raw.scope, "Proposed outside repair", 2000), estimateAmountCents };
  }
  const testName = text(raw.testName, "Test performed", 200, true);
  const testResult = text(raw.testResult, "Test result", 500, true);
  if (Boolean(testName) !== Boolean(testResult)) throw new Error("Enter both the test performed and its result.");
  return {
    kind: "findings" as const, ...base, findings: text(raw.findings, "What was found?", 1000),
    recommendation: text(raw.recommendation, "What work is recommended?", 500),
    cause: text(raw.cause, "Confirmed cause", 500, true), testName, testResult,
  };
}
