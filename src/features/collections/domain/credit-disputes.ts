import { CollectionsError } from "../config/permissions";
import { parseBusinessDate } from "./money-dates";

export const DISPUTE_SOURCES = ["PHONE", "IN_PERSON", "EMAIL", "WRITTEN", "OTHER_DIRECT"] as const;
export const DISPUTE_FINDINGS = ["INFORMATION_ACCURATE", "CORRECTION_NEEDED", "INSUFFICIENT_EVIDENCE", "CUSTOMER_WITHDREW"] as const;
export const DISPUTE_ACTIONS = ["INTAKE", "START", "ADD_EVIDENCE", "CHANGE_TARGET", "SUBMIT_REVIEW", "RETURN", "CLOSE", "REOPEN"] as const;
export type DisputeFinding = typeof DISPUTE_FINDINGS[number];
export type DisputeAction = typeof DISPUTE_ACTIONS[number];
export type DisputeRole = "ADMIN" | "COLLECTOR";
export type DisputeStatus = "OPEN" | "INVESTIGATING" | "REVIEW" | "CLOSED";
export type DisputeState = {
  caseId: string;
  accountId: string;
  receivedDate: string;
  targetDate: string;
  source: typeof DISPUTE_SOURCES[number];
  allegation: string;
  intakeReference: string;
  status: DisputeStatus;
  finding: DisputeFinding | null;
};

type Intake = { action: "INTAKE"; requestId: string; accountId: string; receivedDate: string; targetDate: string; source: DisputeState["source"]; reason: string; evidence: string };
type Revision = { action: Exclude<DisputeAction, "INTAKE">; requestId: string; caseId: string; expectedId: string; reason: string; evidence: string; targetDate: string | null; finding: DisputeFinding | null; confirmed: boolean };
export type DisputeCommand = Intake | Revision;

export const DISPUTE_CASE_PAGE_SIZE = 25;
export const MAX_DISPUTE_EVENTS = 250;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isDisputeId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
function field(value: unknown, label: string, min: number, max: number) {
  const cleaned = typeof value === "string" ? value.trim() : "";
  if (cleaned.length < min || cleaned.length > max) throw new CollectionsError(`${label} must have ${min ? `${min}–` : "at most "}${max} characters.`);
  return cleaned;
}
function member<T extends string>(value: unknown, options: readonly T[], label: string): T {
  if (typeof value === "string" && (options as readonly string[]).includes(value)) return value as T;
  throw new CollectionsError(`Choose a valid ${label}.`);
}
function day(value: unknown, label: string) {
  const date = typeof value === "string" ? parseBusinessDate(value) : null;
  if (!date || date !== value) throw new CollectionsError(`Enter a valid ${label}.`);
  return date;
}

export function parseDisputeCommand(input: Record<string, unknown>, today: string): DisputeCommand {
  const action = member(input.action, DISPUTE_ACTIONS, "dispute action");
  if (!isDisputeId(input.requestId)) throw new CollectionsError("Invalid request. Refresh and try again.");
  const requestId = input.requestId.toLowerCase();
  const reason = field(input.reason, "Discussion / reason", 5, 2000);
  const evidence = field(input.evidence, "Evidence reference", ["INTAKE", "ADD_EVIDENCE", "SUBMIT_REVIEW", "CLOSE"].includes(action) ? 3 : 0, 500);
  if (action === "INTAKE") {
    const receivedDate = day(input.receivedDate, "received date");
    const targetDate = day(input.targetDate, "review target");
    if (receivedDate > today) throw new CollectionsError("A received date cannot be in the future.");
    if (targetDate < receivedDate) throw new CollectionsError("The review target cannot be before intake.");
    return { action, requestId, accountId: field(input.accountId, "Account", 1, 100), receivedDate, targetDate, source: member(input.source, DISPUTE_SOURCES, "intake channel"), reason, evidence };
  }
  if (!isDisputeId(input.caseId)) throw new CollectionsError("Choose a dispute case.");
  return {
    action, requestId, caseId: input.caseId.toLowerCase(), expectedId: field(input.expectedId, "Current case revision", 1, 100), reason, evidence,
    targetDate: action === "CHANGE_TARGET" ? day(input.targetDate, "review target") : null,
    finding: action === "SUBMIT_REVIEW" ? member(input.finding, DISPUTE_FINDINGS, "proposed finding") : null,
    confirmed: action === "CLOSE" && input.confirmed === true
  };
}

export function allowedDisputeActions(state: DisputeState, role: DisputeRole): Revision["action"][] {
  if (state.status === "CLOSED") return role === "ADMIN" ? ["REOPEN"] : [];
  const manager = role === "ADMIN";
  switch (state.status) {
    case "OPEN": return ["START", "ADD_EVIDENCE", ...(manager ? ["CHANGE_TARGET" as const] : [])];
    case "INVESTIGATING": return ["ADD_EVIDENCE", "SUBMIT_REVIEW", ...(manager ? ["CHANGE_TARGET" as const] : [])];
    case "REVIEW": return ["ADD_EVIDENCE", ...(manager ? ["CHANGE_TARGET", "RETURN", ...(state.finding && state.finding !== "INSUFFICIENT_EVIDENCE" ? ["CLOSE"] : [])] as Revision["action"][] : [])];
  }
}

/** The case register is evidence only, never a credit submission or financial mutation. */
export function transitionDispute(previous: DisputeState | null, command: DisputeCommand, role: DisputeRole): DisputeState {
  if (command.action === "INTAKE") {
    if (previous) throw new CollectionsError("That case already exists.", 409);
    return { caseId: command.requestId, accountId: command.accountId, receivedDate: command.receivedDate, targetDate: command.targetDate,
      source: command.source, allegation: command.reason, intakeReference: command.evidence, status: "OPEN", finding: null };
  }
  if (!previous || previous.caseId !== command.caseId) throw new CollectionsError("This dispute is not available.", 404);
  if (!allowedDisputeActions(previous, role).includes(command.action)) throw new CollectionsError("This action is not available for the current case status or your staff role.", 409);
  switch (command.action) {
    case "START": return { ...previous, status: "INVESTIGATING" };
    case "ADD_EVIDENCE":
      // Additional facts submitted during review may change the recommendation.
      // Return it for fresh investigation instead of silently closing stale facts.
      return previous.status === "REVIEW" ? { ...previous, status: "INVESTIGATING", finding: null } : { ...previous };
    case "CHANGE_TARGET": {
      if (!command.targetDate || command.targetDate < previous.receivedDate) throw new CollectionsError("The review target cannot be before intake.");
      if (command.targetDate === previous.targetDate) throw new CollectionsError("Choose a different review target.");
      return { ...previous, targetDate: command.targetDate };
    }
    case "SUBMIT_REVIEW": return { ...previous, status: "REVIEW", finding: command.finding };
    case "RETURN":
    case "REOPEN": return { ...previous, status: "INVESTIGATING", finding: null };
    case "CLOSE": {
      if (!command.confirmed) throw new CollectionsError("Confirm that supporting evidence was reviewed and required corrections or follow-up were completed separately.");
      return { ...previous, status: "CLOSED" };
    }
  }
}

export function disputeDeadline(state: DisputeState, today: string) {
  if (state.status === "CLOSED") return "CLOSED";
  return state.targetDate < today ? "OVERDUE" : state.targetDate === today ? "DUE_TODAY" : "UPCOMING";
}

export function disputeNextAction(state: DisputeState) {
  switch (state.status) {
    case "OPEN": return "Start investigation";
    case "INVESTIGATING": return "Collect source evidence; submit finding";
    case "REVIEW": return state.finding === "INSUFFICIENT_EVIDENCE" ? "Manager review: return for further evidence" : "Manager review and resolution";
    case "CLOSED": return "Retain case history";
  }
}

type StoredEvent = { version: 1; role: DisputeRole; command: DisputeCommand; state: DisputeState };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function readDisputeEvent(value: unknown, eventCaseId: string, accountId: string): StoredEvent {
  const candidate = value as Partial<StoredEvent> | null;
  try {
    if (!candidate || candidate.version !== 1 || !candidate.command || !candidate.state || !["ADMIN", "COLLECTOR"].includes(candidate.role ?? "")) throw new Error();
    // Historical inputs were checked against their recorded local day on entry;
    // canonical validation here is independent of clock changes.
    const command = parseDisputeCommand(candidate.command as unknown as Record<string, unknown>, "9999-12-31");
    const s = candidate.state;
    if (s.caseId !== eventCaseId || s.accountId !== accountId ||
      (command.action === "INTAKE" ? command.requestId !== eventCaseId || command.accountId !== accountId : command.caseId !== eventCaseId) ||
      day(s.receivedDate, "received date") > day(s.targetDate, "target date") ||
      !field(s.allegation, "Allegation", 5, 2000) || !field(s.intakeReference, "Reference", 3, 500) ||
      !(DISPUTE_SOURCES as readonly string[]).includes(s.source) || !["OPEN", "INVESTIGATING", "REVIEW", "CLOSED"].includes(s.status) ||
      (["OPEN", "INVESTIGATING"].includes(s.status) ? s.finding !== null : !(DISPUTE_FINDINGS as readonly unknown[]).includes(s.finding))) throw new Error();
    const state: DisputeState = { caseId: s.caseId, accountId: s.accountId, receivedDate: s.receivedDate, targetDate: s.targetDate, source: s.source, allegation: s.allegation, intakeReference: s.intakeReference, status: s.status, finding: s.finding };
    return { version: 1, role: candidate.role as DisputeRole, command, state };
  } catch {
    throw new CollectionsError("A dispute record requires data review before use. Nothing was changed.", 409);
  }
}

/** Replay the immutable case chain rather than trusting a mutable status field. */
export function replayDispute(caseId: string, accountId: string, rows: readonly { id: string; after: unknown }[]) {
  let state: DisputeState | null = null;
  let priorId: string | null = null;
  if (rows.length > MAX_DISPUTE_EVENTS) throw new CollectionsError("This case exceeds the supported evidence history size. Request an administrator review.", 409);
  const used = new Set<string>();
  for (const row of rows) {
    const event = readDisputeEvent(row.after, caseId, accountId);
    if (used.has(event.command.requestId) || (event.command.action !== "INTAKE" && event.command.expectedId !== priorId)) throw new CollectionsError("The dispute event chain requires administrator review.", 409);
    used.add(event.command.requestId);
    const next: DisputeState = transitionDispute(state, event.command, event.role);
    if (!same(next, event.state)) throw new CollectionsError("The dispute event chain requires administrator review.", 409);
    state = next;
    priorId = row.id;
  }
  return { state, priorId };
}

export function sameDisputeCommand(a: DisputeCommand, b: DisputeCommand) { return same(a, b); }
