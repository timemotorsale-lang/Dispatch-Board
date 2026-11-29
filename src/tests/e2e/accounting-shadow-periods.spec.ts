import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";
import type { ShadowView } from "@/lib/accounting-console/shadow-journal";

test("reviewer locks through a completed month and reopens with durable evidence", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== "127.0.0.1" || url.port !== "55439" || url.pathname !== "/accounting_preview") throw new Error("Isolated accounting database required.");
  page.setDefaultTimeout(12_000);
  const db = new PrismaClient();
  const staff = "alex.advisor@local.test";
  const user = await db.user.findUniqueOrThrow({ where: { email: staff }, select: { id: true } });
  const duty = await db.duty.findUniqueOrThrow({ where: { name: "Accounting bookkeeping" }, select: { id: true } });
  const key = { userId: user.id, dutyId: duty.id };
  const prior = await db.userDuty.findUnique({ where: { userId_dutyId: key } });
  await db.userDuty.upsert({ where: { userId_dutyId: key }, create: key, update: {} });
  const preparer = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const endpoint = "/api/accounting-console";
  const reference = "Synthetic trial worksheet " + randomUUID().slice(0, 10);
  const month = "2026-07";
  let lockId: string | undefined;
  let draftId: string | undefined;
  const readView = async () => await (await page.request.get(endpoint + "?section=ledger")).json() as ShadowView;
  try {
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: SHARED_DEVELOPMENT_PASSWORD } })).ok()).toBe(true);
    expect((await preparer.request.post("/api/auth/login", { data: { email: staff, password: SHARED_DEVELOPMENT_PASSWORD } })).ok()).toBe(true);
    const lock = { action: "SHADOW_LOCK", month, reference, expectedRevision: (await readView()).periods.revision };
    expect((await preparer.request.post(endpoint, { data: lock })).status()).toBe(403);
    const draft = { action: "SHADOW_DRAFT", postingDate: "2026-07-12", description: reference, reference, requestKey: randomUUID(),
      lines: [{ code: "1000", side: "DEBIT", amount: "10" }, { code: "3000", side: "CREDIT", amount: "10" }] };
    const added = await preparer.request.post(endpoint, { data: draft });
    expect(added.ok(), await added.text()).toBe(true);
    draftId = (await added.json()).id;
    const denied = await page.request.post(endpoint, { data: lock });
    expect(denied.status()).toBe(409);
    expect((await denied.json()).error).toContain("awaiting review");
    expect((await page.request.post(endpoint, { data: { action: "SHADOW_POST", id: draftId } })).ok()).toBe(true);
    expect((await page.request.post(endpoint, { data: lock })).status()).toBe(409);
    await page.goto("/legal-accounting/accounting");
    await page.getByRole("button", { name: "Shadow ledger", exact: true }).click();
    await page.getByLabel("Lock through month").fill(month);
    await page.getByRole("button", { name: "Open month-end trial balance" }).click();
    await page.getByLabel("Review reference").fill(reference);
    let snapshotReady!: () => void;
    let continueAfterLock!: () => void;
    const hasSnapshot = new Promise<void>(resolve => { snapshotReady = resolve; });
    const lockCommitted = new Promise<void>(resolve => { continueAfterLock = resolve; });
    const stale = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "revision" FROM "AccountingShadowLedgerVersion" WHERE "organizationId"='org-time-motor-sales'`;
      snapshotReady();
      await lockCommitted;
      await tx.accountingShadowJournal.create({ data: {
        organizationId: "org-time-motor-sales", id: randomUUID(), requestKey: randomUUID(), fingerprint: "fixture",
        postingDate: new Date("2026-07-20"), description: "Stale writer must fail", reference: "Isolated fixture", createdBy: user.id
      } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20_000 }).then(() => null, error => error);
    await hasSnapshot;
    try {
      await page.getByRole("button", { name: "Lock reviewed dates" }).click();
      await expect(page.getByText("Locked through 2026-07-31", { exact: true })).toBeVisible();
    } finally { continueAfterLock(); }
    expect(String(await stale)).toMatch(/write conflict|serialize|40001/i);
    await expect(page.getByText("Locked through 2026-07-31", { exact: true })).toBeVisible();
    const data = await readView();
    lockId = data.periods.currentId ?? undefined;
    expect(lockId).toBeTruthy();
    const blocked = await preparer.request.post(endpoint, { data: { ...draft, requestKey: randomUUID() } });
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error).toContain("locked through 2026-07-31");
    const blockedReverse = await page.request.post(endpoint, { data: { action: "SHADOW_REVERSE", requestKey: randomUUID(), id: draftId, postingDate: "2026-07-20", reason: "Synthetic reversal request" } });
    expect(blockedReverse.status()).toBe(409);
    await expect(db.accountingShadowJournal.create({ data: {
      organizationId: "org-time-motor-sales", id: randomUUID(), requestKey: randomUUID(), fingerprint: "fixture",
      postingDate: new Date("2026-07-20"), description: "Should be locked", reference: "Isolated fixture", createdBy: user.id
    } })).rejects.toThrow(/shadow ledger period is locked/i);
    await page.reload();
    await expect(page.getByText("Locked through 2026-07-31", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Reopen latest lock" }).click();
    const correction = "Synthetic correction request " + reference;
    await page.getByLabel("Reopen reason").fill(correction);
    await page.getByRole("button", { name: "Confirm reopen" }).click();
    await expect(page.getByText("No shadow periods are locked.", { exact: true })).toBeVisible();
    await page.getByText("Period lock history", { exact: true }).click();
    await expect(page.getByText(correction, { exact: true })).toBeVisible();
    lockId = undefined;
    draftId = undefined;
    const expectedRevision = (await readView()).periods.revision;
    const [raceLock, raceDraft] = await Promise.all([
      page.request.post(endpoint, { data: { ...lock, reference: reference + " race", expectedRevision } }),
      preparer.request.post(endpoint, { data: { ...draft, requestKey: randomUUID(), description: reference + " race" } })
    ]);
    if (raceLock.ok()) lockId = (await raceLock.json()).id;
    if (raceDraft.ok()) draftId = (await raceDraft.json()).id;
    expect([raceLock.status(), raceDraft.status()].sort()).toEqual([200, 409]);
  } finally {
    if (lockId) await page.request.post(endpoint, { data: { action: "SHADOW_REOPEN", id: lockId, reason: "Synthetic cleanup after verification" } });
    if (draftId) await page.request.post(endpoint, { data: { action: "SHADOW_DISCARD", id: draftId } });
    if (!prior) await db.userDuty.deleteMany({ where: key });
    await preparer.close();
    await db.$disconnect();
  }
});
