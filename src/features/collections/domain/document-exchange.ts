import { createHash } from "node:crypto";
import { CollectionsError } from "../config/permissions";
import { parseBusinessDate } from "./money-dates";
export { signatureRehearsal, SIGNATURE_RELEASE_LOCKED } from "./signature-provider-rehearsal";

export const REQUEST_CATEGORIES = ["INSURANCE", "IDENTITY", "INCOME", "PAYMENT_PROOF", "CONTRACT", "OTHER"] as const;
export const EXCHANGE_EVENT = "COLLECTIONS_DOCUMENT_EXCHANGE_V1";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = /^[a-f0-9]{64}$/;
export type BoundDocument = { id: string; fileName: string; checksum: string; version: number };
export type RequestState = { kind: "REQUEST"; id: string; customerId: string | null; createdAt: string; category: typeof REQUEST_CATEGORIES[number]; label: string; dueDate: string | null; status: "PREPARED" | "RECEIVED" | "COMPLETED" | "CANCELLED"; document: BoundDocument | null };
type ManualEvidence = { document: BoundDocument; reference: string; occurredDate: string };
export type DeliveryState = { kind: "DELIVERY"; id: string; customerId: string | null; createdAt: string; document: BoundDocument; channel: "PORTAL"; requiresSignature: boolean; status: "PREPARED" | "EXTERNAL_DELIVERY_RECORDED" | "EXTERNAL_ACKNOWLEDGMENT_RECORDED" | "EXTERNAL_SIGNATURE_RECORDED" | "CANCELLED"; externalDelivery: ManualEvidence | null; externalAcknowledgment: ManualEvidence | null; externalSignature: ManualEvidence | null };
export type ExchangeState = RequestState | DeliveryState;
type CommandBase = { operationId: string };
type RequestTransition = { requestId: string; expectedEventId: string };
type DeliveryTransition = { deliveryId: string; expectedEventId: string };
export type ExchangeCommand = CommandBase & (
  { action: "PREPARE_REQUEST"; category: RequestState["category"]; label: string; dueDate: string | null } |
  ({ action: "ATTACH_RECEIVED"; documentId: string } & RequestTransition) |
  ({ action: "COMPLETE_REQUEST" | "CANCEL_REQUEST"; reference: string } & RequestTransition) |
  { action: "PREPARE_DELIVERY"; documentId: string; channel: "PORTAL"; requiresSignature: boolean } |
  ({ action: "CANCEL_DELIVERY"; reference: string } & DeliveryTransition) |
  ({ action: "RECORD_EXTERNAL_DELIVERY" | "RECORD_EXTERNAL_ACKNOWLEDGMENT" | "RECORD_EXTERNAL_SIGNATURE"; evidenceDocumentId: string; reference: string; occurredDate: string } & DeliveryTransition)
);
export type ExchangeAction = ExchangeCommand["action"] | "CUSTOMER_FILE_SUBMITTED";
export type JournalEntry = { schemaVersion: 1; operationId: string; operationHash: string; previousEventId: string | null; action: ExchangeAction; state: ExchangeState; documentId: string | null; reference: string | null };
export type JournalRow = { id: string; occurredAt: Date; userId: string | null; after: unknown };

function string(value: unknown, name: string, max = 128, min = 1): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new CollectionsError(`Enter a valid ${name} (${min}-${max} characters).`);
  return text;
}
export function parseOperationId(value: unknown) {
  if (typeof value !== "string" || !uuid.test(value)) throw new CollectionsError("Refresh the action and try again (missing operation identifier).");
  return value.toLowerCase();
}
function date(value: unknown, title: string): string {
  if (typeof value !== "string" || parseBusinessDate(value) !== value) throw new CollectionsError(`Enter a valid ${title}.`);
  return value;
}
function allowed(input: Record<string, unknown>, expected: string[]) {
  if (Object.keys(input).some(key => !["action", "operationId", ...expected].includes(key))) throw new CollectionsError("This action contains unsupported fields. Refresh and try again.");
}
export function parseExchangeCommand(input: Record<string, unknown>, today: string): ExchangeCommand {
  const operationId = parseOperationId(input.operationId);
  const base = { operationId };
  const request = () => ({ requestId: string(input.requestId, "request"), expectedEventId: string(input.expectedEventId, "current review") });
  const delivery = () => ({ deliveryId: string(input.deliveryId, "delivery record"), expectedEventId: string(input.expectedEventId, "current review") });
  const reference = () => string(input.reference, "evidence reference or reason", 250, 5);
  switch (input.action) {
    case "PREPARE_REQUEST": {
      allowed(input, ["category", "label", "dueDate"]);
      const category = input.category as RequestState["category"];
      if (!REQUEST_CATEGORIES.includes(category)) throw new CollectionsError("Choose a document request category.");
      const dueDate = input.dueDate === null || input.dueDate === "" || input.dueDate === undefined ? null : date(input.dueDate, "request due date");
      if (dueDate && dueDate < today) throw new CollectionsError("The request due date cannot be in the past.");
      return { ...base, action: input.action, category, label: string(input.label, "request description", 160), dueDate };
    }
    case "ATTACH_RECEIVED":
      allowed(input, ["requestId", "expectedEventId", "documentId"]);
      return { ...base, action: input.action, ...request(), documentId: string(input.documentId, "account document") };
    case "COMPLETE_REQUEST": case "CANCEL_REQUEST":
      allowed(input, ["requestId", "expectedEventId", "reference"]);
      return { ...base, action: input.action, ...request(), reference: reference() };
    case "PREPARE_DELIVERY":
      allowed(input, ["documentId", "channel", "requiresSignature"]);
      if (input.channel !== "PORTAL" || typeof input.requiresSignature !== "boolean") throw new CollectionsError("Choose the intended secure portal channel and signature requirement.");
      return { ...base, action: input.action, documentId: string(input.documentId, "account document"), channel: "PORTAL", requiresSignature: input.requiresSignature };
    case "CANCEL_DELIVERY":
      allowed(input, ["deliveryId", "expectedEventId", "reference"]);
      return { ...base, action: input.action, ...delivery(), reference: reference() };
    case "RECORD_EXTERNAL_DELIVERY": case "RECORD_EXTERNAL_ACKNOWLEDGMENT": case "RECORD_EXTERNAL_SIGNATURE": {
      allowed(input, ["deliveryId", "expectedEventId", "evidenceDocumentId", "reference", "occurredDate"]);
      const occurredDate = date(input.occurredDate, "actual external event date");
      if (occurredDate > today) throw new CollectionsError("Record only external events that have already occurred.");
      return { ...base, action: input.action, ...delivery(), evidenceDocumentId: string(input.evidenceDocumentId, "uploaded external evidence"), reference: reference(), occurredDate };
    }
    default: throw new CollectionsError("Choose a supported document exchange action.");
  }
}

export const commandHash = (command: unknown) => createHash("sha256").update(JSON.stringify(command)).digest("hex");
export function requireDocument(document: BoundDocument | null): BoundDocument {
  if (!document || !sha256.test(document.checksum) || !Number.isSafeInteger(document.version) || document.version <= 0) throw new CollectionsError("A current private account file with a recorded checksum is required.", 409);
  return document;
}
export function isManagerCommand(command: ExchangeCommand) {
  return command.action === "PREPARE_DELIVERY" || "deliveryId" in command || command.action === "COMPLETE_REQUEST";
}
export function transitionExchange(command: ExchangeCommand, current: ExchangeState | null, document: BoundDocument | null, customerId: string | null, now: Date): ExchangeState {
  if (command.action === "PREPARE_REQUEST") {
    return { id: command.operationId, kind: "REQUEST", customerId, createdAt: now.toISOString(), status: "PREPARED", category: command.category, label: command.label, dueDate: command.dueDate, document: null };
  }
  if (command.action === "PREPARE_DELIVERY") {
    if (!customerId) throw new CollectionsError("Link the verified customer account before preparing a delivery record.", 409);
    return { id: command.operationId, kind: "DELIVERY", customerId, createdAt: now.toISOString(), document: requireDocument(document), channel: command.channel, requiresSignature: command.requiresSignature, status: "PREPARED", externalDelivery: null, externalAcknowledgment: null, externalSignature: null };
  }
  if (!current) throw new CollectionsError("This document exchange record is not available for the account.", 404);
  if (current.status === "CANCELLED") throw new CollectionsError("This record has been cancelled.", 409);
  const cancelling = command.action === "CANCEL_REQUEST" || command.action === "CANCEL_DELIVERY";
  if (!cancelling && current.customerId !== customerId) throw new CollectionsError("The linked customer has changed. Cancel the old preparation and create a new one.", 409);
  if ("requestId" in command && current.kind === "REQUEST") {
    if (current.status === "COMPLETED") throw new CollectionsError("This request is already complete.", 409);
    if (command.action === "CANCEL_REQUEST") return { ...current, status: "CANCELLED" };
    if (command.action === "ATTACH_RECEIVED" && current.status === "PREPARED") return { ...current, status: "RECEIVED", document: requireDocument(document) };
    if (command.action === "COMPLETE_REQUEST" && current.status === "RECEIVED" && current.document) return { ...current, status: "COMPLETED" };
    throw new CollectionsError("Attach a received file before reviewing the request as complete. Cancel and prepare a new request to replace a received file.", 409);
  }
  if ("deliveryId" in command && current.kind === "DELIVERY") {
    if (command.action === "CANCEL_DELIVERY") {
      if (current.status !== "PREPARED") throw new CollectionsError("Recorded external delivery evidence cannot be cancelled or erased.", 409);
      return { ...current, status: "CANCELLED" };
    }
    if (!customerId) throw new CollectionsError("Link the verified customer account before recording external delivery evidence.", 409);
    const evidenceDocument = requireDocument(document);
    if ([current.document, current.externalDelivery?.document, current.externalAcknowledgment?.document, current.externalSignature?.document].some(value => value?.id === evidenceDocument.id || value?.checksum === evidenceDocument.checksum)) throw new CollectionsError("Upload distinct evidence for this external event, separate from the intended document and previous evidence.", 409);
    const evidence = { document: evidenceDocument, occurredDate: command.occurredDate, reference: command.reference };
    if (command.action === "RECORD_EXTERNAL_DELIVERY" && current.status === "PREPARED") return { ...current, status: "EXTERNAL_DELIVERY_RECORDED", externalDelivery: evidence };
    if (!current.externalDelivery || evidence.occurredDate < current.externalDelivery.occurredDate) throw new CollectionsError("Record documented external delivery first, using actual event dates.", 409);
    if (command.action === "RECORD_EXTERNAL_ACKNOWLEDGMENT" && !current.externalAcknowledgment) return { ...current, status: current.externalSignature ? "EXTERNAL_SIGNATURE_RECORDED" : "EXTERNAL_ACKNOWLEDGMENT_RECORDED", externalAcknowledgment: evidence };
    if (command.action === "RECORD_EXTERNAL_SIGNATURE" && current.requiresSignature && !current.externalSignature) return { ...current, status: "EXTERNAL_SIGNATURE_RECORDED", externalSignature: evidence };
    throw new CollectionsError("That external event is already recorded or not required. No provider signature or delivery can be generated here.", 409);
  }
  throw new CollectionsError("The requested action does not match this document record.", 409);
}

function validBoundDocument(value: unknown): value is BoundDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const d = value as BoundDocument;
  return typeof d.id === "string" && typeof d.fileName === "string" && typeof d.checksum === "string" && sha256.test(d.checksum) && Number.isSafeInteger(d.version) && d.version > 0;
}
function validEvidence(value: unknown): value is ManualEvidence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as ManualEvidence;
  return validBoundDocument(e.document) && typeof e.reference === "string" && typeof e.occurredDate === "string" && parseBusinessDate(e.occurredDate) === e.occurredDate;
}
function validState(value: unknown): value is ExchangeState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as ExchangeState;
  if (typeof s.id !== "string" || !uuid.test(s.id) || !(s.customerId === null || typeof s.customerId === "string") || typeof s.createdAt !== "string" || !Number.isFinite(Date.parse(s.createdAt))) return false;
  if (s.kind === "REQUEST") return REQUEST_CATEGORIES.includes(s.category) && typeof s.label === "string" && (s.dueDate === null || (typeof s.dueDate === "string" && parseBusinessDate(s.dueDate) === s.dueDate)) && ["PREPARED", "RECEIVED", "COMPLETED", "CANCELLED"].includes(s.status) && (s.document === null || validBoundDocument(s.document));
  return s.kind === "DELIVERY" && validBoundDocument(s.document) && s.channel === "PORTAL" && typeof s.requiresSignature === "boolean" && ["PREPARED", "CANCELLED", "EXTERNAL_DELIVERY_RECORDED", "EXTERNAL_ACKNOWLEDGMENT_RECORDED", "EXTERNAL_SIGNATURE_RECORDED"].includes(s.status) && [s.externalDelivery, s.externalAcknowledgment, s.externalSignature].every(e => e === null || validEvidence(e));
}
const actions: ExchangeAction[] = ["PREPARE_REQUEST", "ATTACH_RECEIVED", "COMPLETE_REQUEST", "CANCEL_REQUEST", "PREPARE_DELIVERY", "CANCEL_DELIVERY", "RECORD_EXTERNAL_DELIVERY", "RECORD_EXTERNAL_ACKNOWLEDGMENT", "RECORD_EXTERNAL_SIGNATURE", "CUSTOMER_FILE_SUBMITTED"];
export function loadExchangeJournal(rows: JournalRow[]) {
  const byId = new Map<string, { row: JournalRow; entry: JournalEntry }>();
  const byOperation = new Map<string, { row: JournalRow; entry: JournalEntry }>();
  const history: { row: JournalRow; entry: JournalEntry }[] = [];
  const successors = new Map<string, { row: JournalRow; entry: JournalEntry }>();
  const genesis: { row: JournalRow; entry: JournalEntry }[] = [];
  const conflict = () => new CollectionsError("The document exchange history has conflicting revisions. Ask an administrator to review it.", 409);
  for (const row of rows) {
    const e = row.after as JournalEntry | null;
    if (!e || e.schemaVersion !== 1 || typeof e.operationId !== "string" || !uuid.test(e.operationId) || typeof e.operationHash !== "string" || !sha256.test(e.operationHash) || !validState(e.state) || !actions.includes(e.action) || !(e.documentId === null || typeof e.documentId === "string") || !(e.reference === null || typeof e.reference === "string")) throw new CollectionsError("The document exchange history needs administrator review before it can be used.", 409);
    const item = { row, entry: e };
    if (byOperation.has(e.operationId)) throw conflict();
    if (e.previousEventId === null) {
      if (e.state.id !== e.operationId || !["PREPARE_REQUEST", "PREPARE_DELIVERY"].includes(e.action)) throw conflict();
      genesis.push(item);
    } else {
      if (typeof e.previousEventId !== "string" || successors.has(e.previousEventId) || ["PREPARE_REQUEST", "PREPARE_DELIVERY"].includes(e.action)) throw conflict();
      successors.set(e.previousEventId, item);
    }
    byOperation.set(e.operationId, item); history.push(item);
  }
  // Transaction timestamps need not reflect commit order. Follow explicit immutable
  // predecessor references instead of assuming chronological order is authoritative.
  let visited = 0;
  for (const first of genesis) {
    if (byId.has(first.entry.state.id)) throw conflict();
    let current = first;
    for (;;) {
      if (++visited > rows.length) throw conflict();
      const next = successors.get(current.row.id);
      if (!next) break;
      if (next.entry.state.id !== first.entry.state.id || next.entry.state.kind !== first.entry.state.kind || next.entry.state.customerId !== first.entry.state.customerId || next.entry.state.createdAt !== first.entry.state.createdAt) throw conflict();
      current = next;
    }
    byId.set(first.entry.state.id, current);
  }
  if (visited !== rows.length) throw conflict();
  return { byId, byOperation, history };
}

