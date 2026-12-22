import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { appendAccountNote, ACCOUNT_NOTE } from "@/features/collections/server/account-notes";
import type { CollectionsAccess } from "@/features/collections/server/access";
import { activityFilter, compareActivity, contactActivityKind, noteMetadata, type AccountActivity } from "@/features/collections/domain/account-activity";

const access = { organizationId: "org", actor: { id: "staff" } } as CollectionsAccess;
const request = { note: " Customer asked for a later appointment. ", important: true, requestId: "b2e647e2-31d0-464b-95f8-c7debe6ddfee" };
function setup() {
  const findFirst = vi.fn().mockResolvedValue(null);
  const create = vi.fn().mockImplementation(async ({ data }) => data);
  const db = { collectionAccountEvent: { findFirst, create } } as unknown as Prisma.TransactionClient;
  return { db, findFirst, create };
}
describe("internal account notes", () => {
  it("appends scoped author evidence without requiring any account or contact writes", async () => {
    const { db, create } = setup();
    const result = await appendAccountNote(db, access, "account", request);
    expect(result).toMatchObject({ organizationId: "org", accountId: "account", type: ACCOUNT_NOTE, userId: "staff", reason: request.note.trim(), after: { important: true, correctionOf: null } });
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("returns original for retry and rejects changed content under the same key", async () => {
    const { db, create, findFirst } = setup();
    const first = await appendAccountNote(db, access, "account", request);
    findFirst.mockResolvedValue(first);
    expect(await appendAccountNote(db, access, "account", request)).toEqual(first);
    await expect(appendAccountNote(db, access, "account", { ...request, note: "Different" })).rejects.toThrow(/already saved/);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("rejects empty, oversized, malformed and foreign corrections", async () => {
    const { db, create, findFirst } = setup();
    for (const note of [" ", "x".repeat(4001)]) await expect(appendAccountNote(db, access, "account", { ...request, note })).rejects.toThrow(/characters/);
    await expect(appendAccountNote(db, access, "account", { ...request, requestId: "bad" })).rejects.toThrow(/request/);
    await expect(appendAccountNote(db, access, "account", { ...request, correctionOf: "foreign" })).rejects.toThrow(/not available/);
    expect(findFirst).toHaveBeenLastCalledWith({ where: { organizationId: "org", accountId: "account", type: ACCOUNT_NOTE, id: "foreign" }, select: { id: true } });
    expect(create).not.toHaveBeenCalled();
  });
});
describe("activity classification", () => {
  it("distinguishes actual contact, notes and filters", () => {
    expect(contactActivityKind("VOICEMAIL")).toBe("phone");
    expect(contactActivityKind("TEXT_IN")).toBe("sms");
    expect(contactActivityKind("EMAIL_OUT")).toBe("email");
    expect(contactActivityKind("LETTER")).toBe("other");
    expect(activityFilter("bad")).toBe("all");
    expect(noteMetadata({ important: true, correctionOf: "previous" })).toEqual({ important: true, correctionOf: "previous" });
  });
  it("sorts stable descending by timestamp, id, then source", () => {
    const base: AccountActivity = { id: "a", source: "event", at: "2026-12-20T00:00:00.000Z", kind: "note", title: "Note" };
    const rows = [base, { ...base, id: "b" }, { ...base, source: "promise" }, { ...base, at: "2026-12-21T00:00:00.000Z" }].sort(compareActivity);
    expect(rows.map(r => `${r.at}:${r.id}:${r.source}`)).toEqual(["2026-12-21T00:00:00.000Z:a:event", "2026-12-20T00:00:00.000Z:b:event", "2026-12-20T00:00:00.000Z:a:promise", "2026-12-20T00:00:00.000Z:a:event"]);
  });
});
