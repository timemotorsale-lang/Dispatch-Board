import { beforeEach, describe, expect, it, vi } from "vitest";
import { allowedDisputeActions, disputeDeadline, parseDisputeCommand, replayDispute, transitionDispute } from "@/features/collections/domain/credit-disputes";
import { chicagoToday } from "@/features/collections/domain/money-dates";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const today = chicagoToday();
const intake = { action: "INTAKE", requestId: id(1), accountId: "acct", receivedDate: "2026-01-01", targetDate: "2026-01-15", source: "PHONE", reason: "Customer questions payment history", evidence: "Call log 15" };
const revision = (n: number, action: string, expectedId: string, additional = {}) => ({
  action, requestId: id(n), caseId: id(1), expectedId, reason: "Reviewed the supporting information", evidence: "Document reference 17", ...additional
});

describe("Collections credit disputes domain", () => {
  it("accepts a manually supplied date and identifies overdue cases without inferring a statutory deadline", () => {
    const state = transitionDispute(null, parseDisputeCommand(intake, today), "COLLECTOR");
    expect(state).toMatchObject({ status: "OPEN", targetDate: "2026-01-15" });
    expect(disputeDeadline(state, "2026-01-14")).toBe("UPCOMING");
    expect(disputeDeadline(state, "2026-01-15")).toBe("DUE_TODAY");
    expect(disputeDeadline(state, "2026-01-16")).toBe("OVERDUE");
    expect(() => parseDisputeCommand({ ...intake, targetDate: "2026-02-30" }, today)).toThrow(/valid review target/);
    expect(() => parseDisputeCommand({ ...intake, targetDate: "2025-12-31" }, today)).toThrow(/before intake/);
    expect(() => parseDisputeCommand({ ...intake, receivedDate: "2999-01-01" }, today)).toThrow(/future/);
    expect(() => parseDisputeCommand({ ...intake, targetDate: "" }, today)).toThrow(/review target/);
  });
  it("enforces investigation, manager closure, documented correction confirmation, and fresh review when new evidence arrives", () => {
    const opened = transitionDispute(null, parseDisputeCommand(intake, today), "COLLECTOR");
    const started = transitionDispute(opened, parseDisputeCommand(revision(2, "START", "e1"), today), "COLLECTOR");
    const submitted = transitionDispute(started, parseDisputeCommand(revision(3, "SUBMIT_REVIEW", "e2", { finding: "CORRECTION_NEEDED" }), today), "COLLECTOR");
    expect(submitted).toMatchObject({ status: "REVIEW", finding: "CORRECTION_NEEDED" });
    const close = parseDisputeCommand(revision(4, "CLOSE", "e3", { confirmed: true }), today);
    expect(() => transitionDispute(submitted, close, "COLLECTOR")).toThrow(/not available/);
    expect(() => transitionDispute(submitted, parseDisputeCommand(revision(4, "CLOSE", "e3"), today), "ADMIN")).toThrow(/Confirm/);
    const closed = transitionDispute(submitted, close, "ADMIN");
    expect(closed.status).toBe("CLOSED");
    expect(allowedDisputeActions(closed, "COLLECTOR")).toEqual([]);
    expect(transitionDispute(closed, parseDisputeCommand(revision(5, "REOPEN", "e4"), today), "ADMIN")).toMatchObject({ status: "INVESTIGATING", finding: null });
    expect(transitionDispute(submitted, parseDisputeCommand(revision(6, "ADD_EVIDENCE", "e3"), today), "COLLECTOR")).toMatchObject({ status: "INVESTIGATING", finding: null });
  });
  it("disallows closing unresolved findings and collector target rewrites", () => {
    const opened = transitionDispute(null, parseDisputeCommand(intake, today), "COLLECTOR");
    const started = transitionDispute(opened, parseDisputeCommand(revision(2, "START", "e1"), today), "COLLECTOR");
    const submitted = transitionDispute(started, parseDisputeCommand(revision(3, "SUBMIT_REVIEW", "e2", { finding: "INSUFFICIENT_EVIDENCE" }), today), "COLLECTOR");
    expect(allowedDisputeActions(submitted, "ADMIN")).not.toContain("CLOSE");
    expect(() => transitionDispute(submitted, parseDisputeCommand(revision(4, "CLOSE", "e3", { confirmed: true }), today), "ADMIN")).toThrow(/not available/);
    const target = parseDisputeCommand(revision(5, "CHANGE_TARGET", "e3", { targetDate: "2026-01-20" }), today);
    expect(() => transitionDispute(submitted, target, "COLLECTOR")).toThrow(/not available/);
    expect(transitionDispute(submitted, target, "ADMIN").targetDate).toBe("2026-01-20");
  });
  it("replays the exact append-only chain and rejects missing predecessor and forged state", () => {
    const a = parseDisputeCommand(intake, today), aState = transitionDispute(null, a, "COLLECTOR");
    const b = parseDisputeCommand(revision(2, "START", "e1"), today), bState = transitionDispute(aState, b, "COLLECTOR");
    const rows = [
      { id: "e1", after: { version: 1, role: "COLLECTOR", command: a, state: aState } },
      { id: "e2", after: { version: 1, role: "COLLECTOR", command: b, state: bState } }
    ];
    expect(replayDispute(id(1), "acct", rows)).toMatchObject({ priorId: "e2", state: { status: "INVESTIGATING" } });
    expect(() => replayDispute(id(1), "acct", [rows[1]])).toThrow(/event chain/);
    expect(() => replayDispute(id(1), "acct", [{ ...rows[0], after: { ...rows[0].after, state: { ...aState, targetDate: "2026-02-01" } } }])).toThrow(/event chain/);
    expect(() => replayDispute(id(1), "other-account", rows)).toThrow(/data review/);
  });
});

const db = vi.hoisted(() => ({
  $executeRaw: vi.fn(), $queryRaw: vi.fn(), $transaction: vi.fn(), collectionAccountEvent: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  collectionAccount: { update: vi.fn() }, ledgerTransaction: { create: vi.fn() }
}));
const scope = vi.hoisted(() => ({ collectionsAccess: vi.fn(), visibilityWhere: vi.fn(), findAccount: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/features/collections/server/access", () => ({ collectionsAccess: scope.collectionsAccess }));
vi.mock("@/features/collections/server/account-service", () => ({ visibilityWhere: scope.visibilityWhere, findAccount: scope.findAccount }));
vi.mock("@/features/collections/server/task-sync", () => ({ listEligibleCollectionsWorkers: vi.fn() }));
import { saveDisputeCase } from "@/features/collections/server/credit-disputes";

describe("Collections dispute mutations", () => {
  type Row = { id: string; reason: string; accountId: string; userId: string; occurredAt: Date; after: { command: { requestId: string } } };
  let history: Row[];
  beforeEach(() => {
    vi.clearAllMocks(); history = [];
    db.$transaction.mockImplementation(async (fn) => fn(db));
    db.$queryRaw.mockResolvedValue([{ id: "acct" }]);
    scope.collectionsAccess.mockResolvedValue({ organizationId: "org", actor: { id: "staff" }, role: "COLLECTOR" });
    scope.visibilityWhere.mockResolvedValue({ assignedCollectorUserId: "staff" });
    scope.findAccount.mockResolvedValue({ id: "acct" });
    db.collectionAccountEvent.findFirst.mockImplementation(async ({ where }) => {
      if (where.after) return history.find(row => row.after.command.requestId === where.after.equals) ?? null;
      return history.length ? { accountId: "acct", account: { id: "acct" } } : null;
    });
    db.collectionAccountEvent.findMany.mockImplementation(async () => history);
    db.collectionAccountEvent.create.mockImplementation(async ({ data }) => {
      const row = { id: `e${history.length + 1}`, ...data }; history.push(row); return row;
    });
  });
  it("writes an organization/account-scoped intake once and rejects conflicting replays", async () => {
    await expect(saveDisputeCase(null, intake)).resolves.toMatchObject({ caseId: id(1), duplicate: false });
    await expect(saveDisputeCase(null, intake)).resolves.toMatchObject({ duplicate: true });
    await expect(saveDisputeCase(null, { ...intake, reason: "Changed allegation" })).rejects.toThrow(/already used/);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledTimes(1);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "org", accountId: "acct", userId: "staff", type: "CREDIT_DISPUTE_CASE" }) }));
    expect(db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(db.collectionAccountEvent.create.mock.invocationCallOrder[0]);
    expect(db.collectionAccount.update).not.toHaveBeenCalled();
    expect(db.ledgerTransaction.create).not.toHaveBeenCalled();
  });
  it("rejects stale and out-of-scope mutations with no financial mutation", async () => {
    await saveDisputeCase(null, intake);
    await saveDisputeCase(null, revision(2, "START", "e1"));
    await expect(saveDisputeCase(null, revision(3, "ADD_EVIDENCE", "e1"))).rejects.toThrow(/case changed/);
    scope.findAccount.mockRejectedValueOnce(new Error("Account unavailable"));
    await expect(saveDisputeCase(null, revision(4, "ADD_EVIDENCE", "e2"))).rejects.toThrow(/Account unavailable/);
    expect(db.collectionAccountEvent.create).toHaveBeenCalledTimes(2);
    expect(db.collectionAccount.update).not.toHaveBeenCalled();
    expect(db.ledgerTransaction.create).not.toHaveBeenCalled();
  });
});
