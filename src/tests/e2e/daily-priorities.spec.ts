import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";

const boardPath = "/board/repair-priorities";
const apiPath = "/api/dispatch/repair-priorities";
const checklistPath = "/vehicles/coo-workbook/checklist";

test("concurrent subtask additions preserve the group, identities and numbering", async ({ playwright, baseURL }) => {
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  const staff = await playwright.request.newContext({ baseURL });
  const manager = await playwright.request.newContext({ baseURL });
  try {
    for (const [session, email] of [[staff, "pat.parts@local.test"], [manager, "morgan.manager@local.test"]] as const) {
      expect((await session.post("/api/auth/login", { data: { email, password: "dispatch123!" } })).ok()).toBe(true);
    }
    const { today } = await (await staff.get(apiPath)).json();
    const title = `Parts ${randomUUID()}`;
    const created = await staff.post(apiPath, { data: { action: "create_group", requestId: randomUUID(), planDate: today, title, items: [{ summary: "Original" }] } });
    expect(created.ok(), await created.text()).toBe(true);
    const { groupId } = await created.json();
    const original = await prisma.repairPriority.findFirstOrThrow({ where: { groupId } });
    const entry = { action: "append_subtask", groupId, planDate: today, requestId: randomUUID(), summary: "Second", priority: 2, ownerUserId: null };
    const responses = await Promise.all([staff.post(apiPath, { data: entry }), staff.post(apiPath, { data: entry }), manager.post(apiPath, { data: { ...entry, requestId: randomUUID(), summary: "Third" } })]);
    for (const result of responses) expect(result.ok(), await result.text()).toBe(true);
    const [first, replay] = await Promise.all(responses.map(result => result.json()));
    expect(first.id).toBe(replay.id);
    const rows = await prisma.repairPriority.findMany({ where: { groupId }, orderBy: { groupPosition: "asc" } });
    expect(rows.map(row => row.groupPosition)).toEqual([0, 1, 2]);
    expect(rows[0]).toEqual(original);
    const rename = await manager.post(apiPath, { data: { action: "edit_group", groupId, planDate: today, expectedTitle: title, title: `${title} revised` } });
    expect(rename.ok(), await rename.text()).toBe(true);
    expect(await prisma.dailyPriorityGroup.findUnique({ where: { id: groupId } })).toMatchObject({ title: `${title} revised` });
    expect(await prisma.repairPriority.findMany({ where: { groupId }, orderBy: { groupPosition: "asc" } })).toEqual(rows);
  } finally { await Promise.all([staff.dispose(), manager.dispose()]); }
});

test("claiming a priority into personal focus is atomic and does not create a task", async ({ playwright, baseURL }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  const staff = await playwright.request.newContext({ baseURL });
  const teammate = await playwright.request.newContext({ baseURL });
  try {
    for (const [session, email] of [[staff, "pat.parts@local.test"], [teammate, "morgan.manager@local.test"]] as const) {
      expect((await session.post("/api/auth/login", { data: { email, password: "dispatch123!" } })).ok()).toBe(true);
    }
    const board = await (await staff.get(apiPath)).json();
    const queue = await (await teammate.get(apiPath)).json();
    const key = randomUUID();
    const title = `Camry estimate ${key}`;
    const created = await staff.post(apiPath, {
      data: { action: "create_group", requestId: key, planDate: board.today, title, items: [{ summary: title }] }
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { groupId } = await created.json();
    const row = await prisma.repairPriority.findFirstOrThrow({ where: { groupId } });
    const data = { action: "add_focus", id: row.id, planDate: board.today, claim: true, mustCloseToday: true };
    expect((await staff.post(apiPath, { data: { ...data, claim: false } })).status()).toBe(409);
    const boardDay = await prisma.boardDay.findUniqueOrThrow({ where: { date: new Date(board.today) } });
    const workbook = await prisma.workdayWorkbook.upsert({
      where: { boardDayId_userId_scope: { boardDayId: boardDay.id, userId: board.viewerId, scope: "STAFF" } },
      create: { boardDayId: boardDay.id, userId: board.viewerId, scope: "STAFF" }, update: {}
    });
    await prisma.workdayWorkbook.update({ where: { id: workbook.id }, data: { status: "CLOSED" } });
    try {
      expect((await staff.post(apiPath, { data })).status()).toBe(409);
      expect(await prisma.repairPriority.findUnique({ where: { id: row.id } })).toMatchObject({ ownerUserId: null });
    } finally {
      await prisma.workdayWorkbook.update({ where: { id: workbook.id }, data: { status: workbook.status } });
    }
    const responses = await Promise.all([staff.post(apiPath, { data }), staff.post(apiPath, { data })]);
    for (const response of responses) expect(response.status(), await response.text()).toBe(200);
    const [first, second] = await Promise.all(responses.map((response) => response.json()));
    expect(second.focusItemId).toBe(first.focusItemId);
    expect((await teammate.post(apiPath, { data })).status()).toBe(409);
    const personal = await (await staff.get(`/api/coo-workbook/staff?date=${board.today}`)).json();
    expect(personal.workbook.dailyFocusItems.find(({ id }: { id: string }) => id === first.focusItemId))
      .toMatchObject({ outcome: title, sourceId: row.id, mustCloseToday: true, convertedTaskId: null });
    const otherBoard = await (await teammate.get(apiPath)).json();
    expect(otherBoard.rows.find(({ id }: { id: string }) => id === row.id)).toMatchObject({ focusItemId: null, ownerUserId: board.viewerId });
    expect(queue.viewerId).not.toBe(board.viewerId);
    expect(await prisma.task.count({ where: { title } })).toBe(0);
    const edit = await staff.patch(`/api/coo-workbook/daily-focus/${first.focusItemId}`, {
      data: { outcome: `Get an ETA for ${title}`, replaceOutcome: true, status: "PLANNED" }
    });
    expect(edit.ok(), await edit.text()).toBe(true);
    expect(await prisma.workdayDailyFocusItem.findUnique({ where: { id: first.focusItemId } }))
      .toMatchObject({ outcome: `Get an ETA for ${title}`, sourceId: row.id });
    expect(await prisma.repairPriority.findUnique({ where: { id: row.id } })).toMatchObject({ summary: title });
    expect((await staff.delete(`/api/coo-workbook/daily-focus/${first.focusItemId}`)).ok()).toBe(true);
    expect(await prisma.repairPriority.findUnique({ where: { id: row.id } })).toMatchObject({ ownerUserId: board.viewerId });

    const manual = await staff.post(`/api/coo-workbook/daily-focus?scope=STAFF&date=${board.today}`, {
      data: { outcome: `Manual focus ${key}`, steps: ["Call the shop", "Share the ETA"] }
    });
    expect(manual.ok(), await manual.text()).toBe(true);
    expect(await prisma.workdayDailyFocusItem.findFirstOrThrow({ where: { outcome: `Manual focus ${key}`, workbookId: workbook.id } }))
      .toMatchObject({ steps: ["Call the shop", "Share the ETA"] });
  } finally { await Promise.all([staff.dispose(), teammate.dispose()]); }
});

test("staff add shared and manual outcomes in Start Your Day", async ({ page }) => {
  test.setTimeout(100_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  await signIn(page, "pat.parts@local.test");
  const { today } = await (await page.request.get(apiPath)).json();
  const token = randomUUID();
  const heading = `Personal focus browser ${token}`;
  const fromBoard = `Call engine supplier ${token}`;
  const fromPicker = `Confirm repair ETA ${token}`;
  const published = await page.request.post(apiPath, { data: {
    action: "create_group", requestId: token, planDate: today, title: heading,
    items: [{ summary: fromBoard }, { summary: fromPicker }]
  } });
  expect(published.ok(), await published.text()).toBe(true);
  const { groupId } = await published.json();
  const [boardItem, pickerItem] = await prisma.repairPriority.findMany({ where: { groupId }, orderBy: { groupPosition: "asc" } });
  await page.goto(boardPath);
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: fromBoard }) });
  await card.getByRole("button", { name: fromBoard, exact: true }).click();
  await card.getByRole("button", { name: "Claim priority" }).click();
  await card.getByRole("link", { name: "Open in my focus" }).click();
  await expect(page.getByText(fromBoard, { exact: true }).first()).toBeVisible();
  await page.getByText("Choose from Daily Priorities", { exact: true }).click();
  const picker = page.locator("details").filter({ has: page.getByText("Choose from Daily Priorities", { exact: true }) });
  await picker.getByLabel("Shared priority").selectOption(pickerItem.id);
  await picker.getByLabel("Must close today").check();
  await picker.getByRole("button", { name: "Claim & add to my focus" }).click();
  await expect(page.getByText(fromPicker, { exact: true }).first()).toBeVisible();
  await page.getByText("Write my own", { exact: true }).click();
  const manual = `Send customer update ${token}`;
  await page.getByLabel("Daily Focus outcome").fill(manual);
  await page.getByLabel("Steps (optional, one per line)").fill("Check the shop schedule\nSend new ETA");
  await page.getByRole("button", { name: "Add outcome", exact: true }).click();
  await expect(page.getByText(manual, { exact: true }).first()).toBeVisible();
  await page.reload();
  const manualCard = page.getByRole("article").filter({ has: page.getByText(manual, { exact: true }) });
  await manualCard.getByLabel(`Read details: ${manual}`, { exact: true }).click();
  await expect(manualCard.getByText("Check the shop schedule", { exact: true })).toBeVisible();
  const linked = page.getByRole("article").filter({ has: page.getByText(fromBoard, { exact: true }) });
  await linked.getByRole("button", { name: "Remove from my focus" }).click();
  await expect(linked).toHaveCount(0);
  expect((await prisma.repairPriority.findUniqueOrThrow({ where: { id: boardItem.id } })).ownerUserId).toBeTruthy();
});

async function signIn(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
  expect(response.ok()).toBe(true);
}

async function withoutLocationAccess(userId: string, locationId: string, check: () => Promise<void>) {
  const where = { userId_locationId: { userId, locationId } };
  const original = await prisma.userLocationAccess.findUniqueOrThrow({
    where, select: { validFrom: true, validTo: true }
  });
  const expired = new Date("2020-01-01T00:00:00.000Z");
  await prisma.userLocationAccess.update({ where, data: { validFrom: expired, validTo: expired } });
  try { await check(); }
  finally { await prisma.userLocationAccess.update({ where, data: original }); }
}

async function addChecklistEntry(page: Page, title: string, scope: "COO" | "MY") {
  await page.goto(`${checklistPath}?workbookScope=${scope}`);
  const checklist = page.getByRole("region", { name: "Daily Checklist tool" });
  await checklist.getByRole("textbox", { name: "Add Daily Checklist item" }).fill(title);
  await checklist.getByRole("button", { name: "Add", exact: true }).click();
  const item = checklist.locator(".advisor-coo-checklist-item").filter({
    has: page.getByRole("textbox", { name: `Checklist item for ${title}`, exact: true })
  });
  await expect(item).toBeVisible();
  return checklist.locator(`[id="${await item.getAttribute("id")}"]`);
}

test("manager and staff publish, refine, claim, and explicitly carry Daily Priorities", async ({ page, browser }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(12_000);
  const databaseSchema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!databaseSchema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated browser test schema.");
  const tag = Date.now();
  const managerTitle = `Synthetic manager checklist ${tag}`;
  const staffTitle = `Synthetic staff priority ${tag}`;
  const staffDraftTitle = `Synthetic staff checklist draft ${tag}`;
  const savedUpdate = `Confirm synthetic parts return ${tag}`;
  const revisedUpdate = `Confirm synthetic parts pickup ${tag}`;
  await signIn(page, "morgan.manager@local.test");
  const staffContext = await browser.newContext();
  try {
    const staff = await staffContext.newPage();
    staff.setDefaultTimeout(12_000);
    staff.setDefaultNavigationTimeout(35_000);
    await signIn(staff, "pat.parts@local.test");
    const initial = await (await page.request.get(apiPath)).json();
    const today: string = initial.date;
    const nextDay = new Date(`${today}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const tomorrow = nextDay.toISOString().slice(0, 10);

    const managerItem = await addChecklistEntry(page, managerTitle, "COO");
    await managerItem.getByRole("textbox", { name: `Update for ${managerTitle}` }).fill(savedUpdate);
    await managerItem.getByRole("button", { name: "Save update", exact: true }).click();
    await expect(managerItem.getByText(savedUpdate)).toBeVisible();
    await managerItem.getByRole("button", { name: "Publish to Dispatch Board" }).click();
    await managerItem.getByRole("button", { name: "Edit saved update" }).click();
    await managerItem.getByRole("textbox", { name: "Revised checklist update" }).fill(revisedUpdate);
    await managerItem.getByRole("button", { name: "Save checklist update" }).click();
    await expect(managerItem.getByText("Checklist update saved.", { exact: false })).toBeVisible();
    await managerItem.getByRole("checkbox", { name: revisedUpdate }).check();
    await managerItem.getByRole("button", { name: "Publish selected priorities" }).click();
    await expect(managerItem.getByText("Published 1 to Daily Priorities.")).toBeVisible();
    await managerItem.getByRole("button", { name: "Publish selected priorities" }).click();
    await expect(managerItem.getByText("The selected entries are already published.")).toBeVisible();

    const staffItem = await addChecklistEntry(staff, staffDraftTitle, "MY");
    await staffItem.getByRole("button", { name: "Publish to Dispatch Board" }).click();
    await staffItem.getByRole("checkbox", { name: staffDraftTitle }).check();
    await staffItem.getByRole("textbox", { name: `Checklist item for ${staffDraftTitle}` }).fill(staffTitle);
    await staffItem.getByRole("button", { name: "Save item" }).click();
    await expect(staffItem.getByRole("textbox", { name: `Checklist item for ${staffTitle}` })).toBeVisible();
    await staff.reload();
    await staffItem.getByRole("button", { name: "Publish to Dispatch Board" }).click();
    await expect(staffItem.getByRole("checkbox", { name: staffTitle })).toBeVisible();
    await expect(staffItem.getByRole("checkbox", { name: staffTitle })).not.toBeChecked();
    await staffItem.getByRole("checkbox", { name: staffTitle }).check();
    await staffItem.getByRole("button", { name: "Publish selected priorities" }).click();
    await expect(staffItem.getByText("Published 1 to Daily Priorities.")).toBeVisible();

    await staff.goto(boardPath);
    const staffCard = staff.getByRole("article").filter({ has: staff.getByRole("heading", { name: revisedUpdate }) });
    await expect(staffCard).toBeVisible();
    await staffCard.getByRole("button", { name: revisedUpdate, exact: true }).click();
    await expect(staffCard.getByRole("link", { name: "Open originating checklist item" })).toHaveCount(0);
    await staffCard.getByRole("button", { name: "Claim priority" }).click();
    await expect(staffCard.getByRole("button", { name: "Claim priority" })).toHaveCount(0);
    await staff.reload();
    await expect(staffCard.getByText(/Pat/)).toBeVisible();

    const staffPriority = await prisma.repairPriority.findFirstOrThrow({ where: { summary: staffTitle } });
    const claim = { action: "claim", id: staffPriority.id, version: staffPriority.version };
    const competingClaims = await Promise.all([
      page.request.post(apiPath, { data: claim }),
      staff.request.post(apiPath, { data: claim })
    ]);
    expect(competingClaims.map((response) => response.status()).sort()).toEqual([200, 409]);
    const claimed = await prisma.repairPriority.findUniqueOrThrow({ where: { id: staffPriority.id } });
    expect(claimed.ownerUserId).toBeTruthy();
    expect(claimed.version).toBe(staffPriority.version + 1);
    expect(await prisma.activityEvent.count({ where: {
      eventType: "daily_priority.claimed", metadata: { path: ["priorityId"], equals: staffPriority.id }
    } })).toBe(1);

    await page.goto(`${boardPath}?date=${tomorrow}`);
    await expect(page.getByRole("heading", { name: "Daily Priorities", exact: true })).toBeVisible();
    await expect(page.getByText("Loading Daily Priorities…")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: revisedUpdate })).toHaveCount(0);
    await page.goto(boardPath);
    await expect(page.getByRole("link", { name: "Daily Priorities", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Today’s Daily Priorities", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: staffTitle })).toBeVisible();
    const managerCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: revisedUpdate }) });
    await managerCard.getByRole("button", { name: revisedUpdate, exact: true }).click();
    await expect(managerCard.getByRole("link", { name: "Open originating checklist item" })).toBeVisible();
    await managerCard.getByText("Carry forward", { exact: true }).click();
    await managerCard.getByRole("button", { name: "Move priority" }).click();
    await page.getByRole("link", { name: `Open ${tomorrow}` }).click();
    await expect(page).toHaveURL(new RegExp(`/board/repair-priorities\\?date=${tomorrow}$`));
    await expect(managerCard).toBeVisible();
    await page.reload();
    await expect(managerCard).toBeVisible();
    await expect(page.getByRole("heading", { name: staffTitle })).toHaveCount(0);

    const rows = await prisma.repairPriority.findMany({ where: { summary: revisedUpdate } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ planDate: tomorrow, taskId: null, version: 3 });
    const checklistLogs = await prisma.activityEvent.findMany({
      where: { eventType: { in: ["daily_priority.source_refined", "daily_priority.published"] },
        metadata: { path: ["checklistItemId"], equals: rows[0].checklistItemId } },
      orderBy: { createdAt: "asc" }
    });
    expect(checklistLogs.map(({ eventType }) => eventType)).toEqual(["daily_priority.source_refined", "daily_priority.published"]);
    const logs = await prisma.activityEvent.findMany({
      where: { metadata: { path: ["priorityId"], equals: rows[0].id } },
      orderBy: { createdAt: "asc" }
    });
    expect(logs.map(({ eventType }) => eventType)).toEqual(["daily_priority.claimed", "daily_priority.carried"]);
    await managerCard.getByRole("button", { name: revisedUpdate, exact: true }).click();
    await managerCard.getByRole("button", { name: "Mark done" }).click();
    await expect(managerCard.getByText("Done", { exact: true }).filter({ visible: true })).toBeVisible();
    await page.reload();
    await managerCard.getByRole("button", { name: revisedUpdate, exact: true }).click();
    await expect(managerCard.getByText("Done", { exact: true }).filter({ visible: true })).toBeVisible();
  } finally {
    await staffContext.close();
  }
});

test("staff save handoffs and create exactly one linked task that drives completion", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated browser test schema.");
  await signIn(page, "pat.parts@local.test");
  const anotherSession = await browser.newContext();
  const tag = randomUUID();
  try {
    const manager = await anotherSession.newPage();
    await signIn(manager, "morgan.manager@local.test");
    const queue = await (await page.request.get(apiPath)).json();
    const nextDay = new Date(queue.today + "T00:00:00.000Z");
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const tomorrow = nextDay.toISOString().slice(0, 10);
    const title = `Insurer follow-up ${tag}`;
    const row = await prisma.repairPriority.create({ data: {
      locationId: "loc-time-motor-sales-minneapolis", checklistItemId: tag,
      sourceKey: tag, planDate: queue.today, summary: title
    } });
    const request = { id: row.id, version: row.version };
    expect((await page.request.post(apiPath, { data: { ...request, action: "follow_up", title, dueDate: tomorrow } })).status()).toBe(403);
    await withoutLocationAccess(queue.viewerId, row.locationId, async () => {
      expect((await page.request.get(`${apiPath}?linkRow=${row.id}`)).status()).toBe(403);
      expect((await page.request.post(apiPath, { data: { ...request, action: "comment", comment: "Location denied", requestId: tag } })).status()).toBe(403);
    });
    const denied = await browser.newContext();
    try {
      expect((await denied.request.post(apiPath, { data: { ...request, action: "comment", comment: "Not allowed", requestId: tag } })).status()).toBe(401);
    } finally { await denied.close(); }

    await page.goto(boardPath);
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
    const toggle = card.getByRole("button", { name: title, exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(card.getByRole("button", { name: "Add comment" })).toHaveCount(0);
    await toggle.press("Enter");
    await card.getByRole("button", { name: "Add comment" }).click();
    await card.getByRole("textbox", { name: "Comment" }).fill("Called insurer; awaiting the estimate.");
    await toggle.press("Space");
    await expect(card.getByRole("textbox", { name: "Comment" })).toHaveCount(0);
    await toggle.press("Enter");
    await expect(card.getByRole("textbox", { name: "Comment" })).toHaveValue("Called insurer; awaiting the estimate.");
    await card.getByRole("button", { name: "Post comment" }).click();
    await expect(card.getByText("Called insurer; awaiting the estimate.")).toBeVisible();
    const comment = { ...request, action: "comment", requestId: randomUUID(), comment: "Estimate arrived." };
    const replays = await Promise.all([manager.request.post(apiPath, { data: comment }), manager.request.post(apiPath, { data: comment })]);
    expect(replays.map((response) => response.status())).toEqual([200, 200]);
    expect(await prisma.repairPriorityComment.count({ where: { priorityId: row.id } })).toBe(2);

    await card.getByRole("button", { name: "Claim priority" }).click();
    await expect(card.getByText(/Assigned to you/)).toBeVisible();
    const conflict = await manager.request.post(apiPath, { data: { ...request, action: "claim" } });
    expect(conflict.status()).toBe(409);
    expect((await conflict.json()).error).toContain("Pat");
    await card.getByRole("button", { name: "Blocked", exact: true }).click();
    await card.getByRole("textbox", { name: "What’s blocking this?" }).fill("Need the repair invoice");
    await card.getByRole("textbox", { name: "What needs to happen next?" }).fill("Call the shop");
    await card.getByRole("button", { name: "Save blocker" }).click();
    await expect(card.getByText(/Need the repair invoice/)).toBeVisible();

    const beforeFollowUp = await prisma.repairPriority.findUniqueOrThrow({ where: { id: row.id } });
    const followUpData = { ...request, version: beforeFollowUp.version, action: "follow_up", title, dueDate: tomorrow };
    await card.getByRole("button", { name: "Create follow-up task" }).click();
    await expect(card.getByRole("textbox", { name: "Task title" })).toHaveValue(title);
    await card.getByLabel("Due date").fill(tomorrow);
    const concurrent = page.request.post(apiPath, { data: followUpData });
    await card.getByRole("button", { name: "Create task", exact: true }).click();
    expect((await concurrent).status()).toBe(200);
    await expect(card.getByRole("link", { name: "Open task" })).toBeVisible();
    const linked = await prisma.repairPriority.findUniqueOrThrow({ where: { id: row.id }, include: { task: { include: { boardDay: true } } } });
    expect(linked.task?.assignedUserId).toBe(queue.viewerId);
    expect(linked.task?.boardDay.date.toISOString().slice(0, 10)).toBe(tomorrow);
    expect(await prisma.task.count({ where: { title } })).toBe(1);
    expect((await (await page.request.post(apiPath, { data: followUpData })).json()).taskId).toBe(linked.taskId);
    expect((await page.request.post(apiPath, { data: { ...request, version: linked.version, action: "progress", status: "DONE" } })).status()).toBe(409);

    await card.getByText("Carry forward", { exact: true }).click();
    await card.getByRole("button", { name: "Move priority" }).click();
    await page.getByRole("link", { name: `Open ${tomorrow}` }).click();
    await expect(page).toHaveURL(new RegExp(`/board/repair-priorities\\?date=${tomorrow}$`));
    await page.reload();
    await toggle.click();
    await expect(card.getByText("Estimate arrived.")).toBeVisible();
    await card.getByText("Earlier comments (1)", { exact: true }).click();
    await expect(card.getByText("Called insurer; awaiting the estimate.")).toBeVisible();
    await expect(card.getByRole("link", { name: "Open task" })).toHaveAttribute("href", `/tasks/${linked.taskId}`);
    const taskResult = await page.request.get(`/api/tasks/${linked.taskId}`);
    expect((await taskResult.json()).task.sourceContext.href).toBe(`${boardPath}?linkRow=${row.id}`);
    await page.goto(`/my-tasks?date=${tomorrow}`);
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    const completion = await page.request.post(`/api/tasks/${linked.taskId}/status`, { data: { status: "COMPLETED" } });
    expect(completion.status(), await completion.text()).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${boardPath}?linkRow=${row.id}`);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByText("Done", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Mark done" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Add comment" })).toBeInViewport();
  } finally {
    await anotherSession.close();
  }
});

test("Daily Priorities saves concurrent requests and enforces ownership", async ({ playwright, baseURL }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated browser test schema.");
  const staff = await playwright.request.newContext({ baseURL });
  const manager = await playwright.request.newContext({ baseURL });
  const outsider = await playwright.request.newContext({ baseURL });
  try {
    for (const [context, email] of [[staff, "pat.parts@local.test"], [manager, "morgan.manager@local.test"]] as const) {
      const login = await context.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
      expect(login.ok(), await login.text()).toBe(true);
    }
    const queue = await (await staff.get(apiPath)).json();
    const key = randomUUID();
    const title = `Verify daily follow-up ${key}`;
    const row = await prisma.repairPriority.create({ data: {
      locationId: "loc-time-motor-sales-minneapolis", checklistItemId: key,
      sourceKey: key, planDate: queue.today, summary: title
    } });
    const submit = (context: typeof staff, data: Record<string, unknown>) =>
      context.post(apiPath, { data: { id: row.id, version: row.version, ...data } });
    const comment = { action: "comment", comment: "Waiting for the estimate.", requestId: randomUUID() };
    expect((await submit(outsider, comment)).status()).toBe(401);
    const withoutOwnership = await submit(staff, { action: "follow_up", title, dueDate: queue.today });
    expect(withoutOwnership.status()).toBe(403);
    const comments = await Promise.all([submit(staff, comment), submit(staff, comment)]);
    expect(comments.map((response) => response.status())).toEqual([200, 200]);
    expect(await prisma.repairPriorityComment.count({ where: { priorityId: row.id } })).toBe(1);
    const claim = await submit(staff, { action: "claim" });
    expect(claim.status(), await claim.text()).toBe(200);
    const competingClaim = await submit(manager, { action: "claim" });
    expect(competingClaim.status()).toBe(409);
    expect((await competingClaim.json()).error).toContain("Pat");
    const current = await prisma.repairPriority.findUniqueOrThrow({ where: { id: row.id } });
    const block = { action: "progress", status: "BLOCKED", version: current.version, blocker: "No estimate", nextAction: "" };
    expect((await submit(staff, block)).status()).toBe(400);
    expect((await submit(staff, { ...block, nextAction: "Call the shop" })).status()).toBe(200);
    const conversion = { action: "follow_up", version: current.version + 1, title, dueDate: queue.today };
    const attempts = await Promise.all([submit(staff, conversion), submit(staff, conversion)]);
    for (const attempt of attempts) expect(attempt.status(), await attempt.text()).toBe(200);
    const [first, second] = await Promise.all(attempts.map((response) => response.json()));
    expect(second.taskId).toBe(first.taskId);
    expect(await prisma.task.count({ where: { title, assignedUserId: queue.viewerId } })).toBe(1);
    const linked = await prisma.repairPriority.findUniqueOrThrow({ where: { id: row.id } });
    expect((await submit(staff, { action: "progress", status: "DONE", version: linked.version })).status()).toBe(409);
    const nextDay = new Date(queue.today + "T00:00:00.000Z");
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const tomorrow = nextDay.toISOString().slice(0, 10);
    const carry = await submit(staff, { action: "carry", version: linked.version, planDate: tomorrow });
    expect(carry.status(), await carry.text()).toBe(200);
    const task = await (await staff.get(`/api/tasks/${first.taskId}`)).json();
    expect(task.task.sourceContext.href).toBe(`${boardPath}?linkRow=${row.id}`);
    const done = await staff.post(`/api/tasks/${first.taskId}/status`, { data: { status: "COMPLETED" } });
    expect(done.status(), await done.text()).toBe(200);
    const persisted = await (await staff.get(`${apiPath}?linkRow=${row.id}`)).json();
    expect(persisted.date).toBe(tomorrow);
    expect(persisted.rows.find((entry: { id: string }) => entry.id === row.id)).toMatchObject({
      comments: [{ body: comment.comment }], task: { id: first.taskId, status: "COMPLETED" }
    });
    await withoutLocationAccess(queue.viewerId, row.locationId, async () => {
      expect((await staff.get(`${apiPath}?linkRow=${row.id}`)).status()).toBe(403);
      expect((await submit(staff, comment)).status()).toBe(403);
      expect((await submit(staff, conversion)).status()).toBe(403);
    });
  } finally {
    await Promise.all([staff.dispose(), manager.dispose(), outsider.dispose()]);
  }
});

test("staff post a grouped priority and the whole location can claim its items independently", async ({ playwright, baseURL }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  const staff = await playwright.request.newContext({ baseURL });
  const teammate = await playwright.request.newContext({ baseURL });
  try {
    for (const [session, email] of [[staff, "pat.parts@local.test"], [teammate, "morgan.manager@local.test"]] as const) {
      expect((await session.post("/api/auth/login", { data: { email, password: "dispatch123!" } })).ok()).toBe(true);
    }
    const board = await (await staff.get(apiPath)).json();
    const requestId = randomUUID();
    const title = `Repair priority ${requestId}`;
    const items = [{ vehicle: "2022 Toyota Camry", summary: "Replace engine" }, { vehicle: "2021 Ford Escape Black", summary: "Replace spark plugs" }];
    const payload = { action: "create_group", requestId, planDate: board.today, title, items };
    const invalid = await staff.post(apiPath, { data: { ...payload, items: [...items, { summary: "   " }] } });
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error).toContain("item 3");
    expect(await prisma.dailyPriorityGroup.count({ where: { requestId } })).toBe(0);
    const responses = await Promise.all([staff.post(apiPath, { data: payload }), staff.post(apiPath, { data: payload })]);
    for (const response of responses) expect(response.status(), await response.text()).toBe(200);
    const [first, second] = await Promise.all(responses.map((response) => response.json()));
    expect(second.groupId).toBe(first.groupId);
    expect(await prisma.dailyPriorityGroup.count({ where: { requestId } })).toBe(1);
    expect((await staff.post(apiPath, { data: { ...payload, title: "Changed replay" } })).status()).toBe(409);
    const shared = await (await teammate.get(apiPath)).json();
    const children = shared.rows.filter((row: { group?: { id: string } }) => row.group?.id === first.groupId);
    expect(children).toHaveLength(2);
    for (const [i, item] of items.entries()) {
      expect(children.find((row: { groupPosition: number }) => row.groupPosition === i)).toMatchObject({
        ...item, ownerUserId: null, sourceHref: null, status: "READY",
        group: { title, authorId: board.viewerId }
      });
    }
    const [camry, escape] = [...children].sort((a, b) => a.groupPosition - b.groupPosition);
    expect((await teammate.post(apiPath, { data: { action: "claim", id: camry.id, version: camry.version } })).status()).toBe(200);
    expect((await staff.post(apiPath, { data: { action: "claim", id: camry.id, version: camry.version } })).status()).toBe(409);
    const saved = await prisma.repairPriority.findMany({ where: { groupId: first.groupId }, orderBy: { groupPosition: "asc" } });
    expect(saved.map((row) => row.ownerUserId)).toEqual([shared.viewerId, null]);
    const next = new Date(board.today + "T00:00:00.000Z");
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    const carried = await staff.post(apiPath, { data: { action: "carry", id: escape.id, version: escape.version, planDate: tomorrow } });
    expect(carried.status(), await carried.text()).toBe(200);
    expect((await (await teammate.get(`${apiPath}?date=${tomorrow}`)).json()).rows.find((row: { id: string }) => row.id === escape.id))
      .toMatchObject({ planDate: tomorrow, group: { id: first.groupId, title }, ownerUserId: null });
    await withoutLocationAccess(board.viewerId, "loc-time-motor-sales-minneapolis", async () => {
      expect((await staff.get(apiPath)).status()).toBe(403);
      expect((await staff.post(apiPath, { data: payload })).status()).toBe(403);
    });
  } finally { await Promise.all([staff.dispose(), teammate.dispose()]); }
});

test("a regular staff member can compose a priority from the board", async ({ page }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  await signIn(page, "pat.parts@local.test");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(boardPath);
  const title = `Daily repair queue ${randomUUID()}`;
  const compose = async () => {
    await page.getByRole("button", { name: "Add priority", exact: true }).click();
    await expect(page.getByLabel("Plan date", { exact: true })).toBeDisabled();
    await page.getByLabel("Priority name").fill(title);
    await page.getByLabel("Vehicle (optional)").first().fill("2022 Toyota Camry");
    await page.getByLabel("Work to do").first().fill("Replace engine");
    await page.getByRole("button", { name: "Add work item" }).click();
    await page.getByLabel("Vehicle (optional)").nth(1).fill("2021 Ford Escape Black");
    await page.getByLabel("Work to do").nth(1).fill("Replace spark plugs");
  };
  await compose();
  await page.route(`**${apiPath}`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await page.getByRole("button", { name: "Post priority" }).click();
  await expect(page.getByRole("form", { name: "Add a team priority" }).getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry same post" })).toBeVisible();
  await page.unroute(`**${apiPath}`);
  await page.reload();
  await compose();
  await page.getByRole("button", { name: "Post priority" }).click();
  const section = page.getByRole("region", { name: title, exact: true });
  const camry = section.getByRole("button", { name: "2022 Toyota Camry · Replace engine", exact: true });
  const escape = section.getByRole("button", { name: "2021 Ford Escape Black · Replace spark plugs", exact: true });
  await expect(camry).toHaveAttribute("aria-expanded", "false");
  await expect(escape).toHaveAttribute("aria-expanded", "false");
  await expect(camry).toContainText("(i)");
  await expect(escape).toContainText("(ii)");
  await expect(section.getByText("Ready", { exact: true }).first()).toBeVisible();
  await camry.click();
  await expect(camry).toHaveAttribute("aria-expanded", "true");
  await expect(escape).toHaveAttribute("aria-expanded", "false");
  await expect(section.getByRole("button", { name: "Claim priority" })).toHaveCount(1);
  await expect(section.getByText("Ready", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(section.getByRole("heading", { name: "2022 Toyota Camry · Replace engine" })).toBeVisible();
  await expect(section.getByRole("heading", { name: "2021 Ford Escape Black · Replace spark plugs" })).toBeVisible();
  expect(await prisma.dailyPriorityGroup.count({ where: { title } })).toBe(1);

  const queue = await (await page.request.get(apiPath)).json();
  const myName = queue.staff.find((member: { id: string; name: string }) => member.id === queue.viewerId).name;
  const worksheets = page.getByRole("group", { name: "Priority worksheets" });
  await camry.click();
  await section.getByRole("button", { name: "Claim priority" }).click();
  await expect(section.getByText(/Assigned to you/)).toBeVisible();
  await worksheets.getByRole("button", { name: myName, exact: true }).click();
  await expect(camry).toBeVisible();
  await expect(escape).toHaveCount(0);
  await worksheets.getByRole("button", { name: "Unassigned", exact: true }).click();
  await expect(camry).toHaveCount(0);
  await expect(escape).toBeVisible();
  await expect(escape).toContainText("(ii)");
  await worksheets.getByRole("button", { name: myName, exact: true }).click();
  await page.getByRole("button", { name: "Add priority", exact: true }).click();
  const personalTitle = `Personal priority ${randomUUID()}`;
  await page.getByLabel("Priority name").fill(personalTitle);
  await page.getByLabel("Work to do").fill("Check parts availability");
  await page.getByRole("button", { name: "Post priority" }).click();
  await expect(page.getByRole("region", { name: personalTitle, exact: true })).toBeVisible();
  const personalRows = await prisma.repairPriority.findMany({ where: { group: { title: personalTitle } } });
  expect(personalRows).toHaveLength(1);
  expect(personalRows[0].ownerUserId).toBe(queue.viewerId);
  await worksheets.getByRole("button", { name: "Unassigned", exact: true }).click();
  await expect(page.getByRole("region", { name: personalTitle, exact: true })).toHaveCount(0);
  await page.reload();
  await worksheets.getByRole("button", { name: myName, exact: true }).click();
  await expect(page.getByRole("region", { name: personalTitle, exact: true })).toBeVisible();
});

test("a whole priority can be claimed and carried forward without moving completed work", async ({ page }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  await signIn(page, "pat.parts@local.test");
  const { today, viewerId } = await (await page.request.get(apiPath)).json();
  const next = new Date(`${today}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const tomorrow = next.toISOString().slice(0, 10);
  const title = `Grouped carry preview ${randomUUID()}`;
  const created = await page.request.post(apiPath, { data: {
    action: "create_group", requestId: randomUUID(), planDate: today, title,
    items: [{ summary: "Confirm arrival" }, { summary: "Order parts" }, { summary: "Check delivery ETA" }]
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const { groupId } = await created.json();
  await page.goto(`${boardPath}?date=${today}&linkGroup=${groupId}`);
  const group = page.getByRole("region", { name: title, exact: true });
  await expect(group).toBeVisible();
  await group.getByRole("button", { name: "Collapse priority work items" }).click();
  await expect(group.getByRole("button", { name: "Confirm arrival", exact: true })).toBeHidden();
  await group.getByRole("button", { name: "Expand priority work items" }).click();
  await group.getByRole("button", { name: "Take priority", exact: true }).click();
  const take = group.getByRole("form", { name: "Take priority" });
  await take.getByRole("button", { name: "Preview changes" }).click();
  await expect(take.getByText("3 eligible")).toBeVisible();
  await take.getByRole("button", { name: "Confirm take priority" }).click();
  await expect(page.getByText("3 work items assigned.")).toBeVisible();
  expect(await prisma.repairPriority.count({ where: { groupId, ownerUserId: viewerId } })).toBe(3);

  const done = group.getByRole("article").filter({ has: page.getByRole("heading", { name: "Confirm arrival", exact: true }) });
  await done.getByRole("button", { name: "Confirm arrival", exact: true }).click();
  await done.getByRole("button", { name: "Mark done" }).click();
  await expect(group.getByText(/1 of 3 done/)).toBeVisible();
  await group.getByRole("button", { name: "Carry forward", exact: true }).click();
  const carry = group.getByRole("form", { name: "Carry forward" });
  await expect(carry.getByLabel("New plan date")).toHaveValue(tomorrow);
  await carry.getByRole("button", { name: "Preview changes" }).click();
  await expect(carry.getByText("2 eligible")).toBeVisible();
  await expect(carry.getByText("1 completed")).toBeVisible();
  await carry.getByRole("button", { name: "Cancel" }).click();
  expect(await prisma.repairPriority.count({ where: { groupId, planDate: today } })).toBe(3);
  await group.getByRole("button", { name: "Carry forward", exact: true }).click();
  await carry.getByRole("button", { name: "Preview changes" }).click();
  await carry.getByRole("button", { name: "Confirm carry forward" }).click();
  await expect(page.getByText("2 work items carried forward.")).toBeVisible();
  const rows = await prisma.repairPriority.findMany({ where: { groupId }, orderBy: { groupPosition: "asc" } });
  expect(rows.map((row) => [row.planDate, row.status, row.ownerUserId])).toEqual([
    [today, "DONE", viewerId], [tomorrow, "READY", viewerId], [tomorrow, "READY", viewerId]
  ]);
  await page.getByRole("link", { name: `Open ${tomorrow}`, exact: true }).click();
  await expect(group.getByText(/1 of 3 done/)).toBeVisible();
  await expect(group.getByRole("button", { name: "Order parts", exact: true })).toContainText("(ii)");
  await expect(group.getByRole("button", { name: "Check delivery ETA", exact: true })).toContainText("(iii)");
  await expect(group.getByRole("button", { name: "Confirm arrival", exact: true })).toHaveCount(0);
});

test("assigned work is visible to the team and can prepare a staff member's daily plan once", async ({ page, playwright, baseURL }) => {
  test.setTimeout(90_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Daily Priorities needs an isolated test schema.");
  const planner = await playwright.request.newContext({ baseURL });
  try {
    expect((await planner.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
    await signIn(page, "pat.parts@local.test");
    const { today, viewerId } = await (await page.request.get(apiPath)).json();
    const title = `Assigned plan ${randomUUID()}`;
    const created = await planner.post(apiPath, { data: {
      action: "create_group", requestId: randomUUID(), planDate: today, title, ownerUserId: viewerId,
      items: [{ summary: "Order assigned parts" }, { summary: "Confirm assigned ETA" }]
    } });
    expect(created.ok(), await created.text()).toBe(true);
    const { groupId } = await created.json();
    const rows = await prisma.repairPriority.findMany({ where: { groupId } });
    expect(rows.every(row => row.ownerUserId === viewerId)).toBe(true);
    const managerBoard = await (await planner.get(apiPath)).json();
    expect(managerBoard.rows.filter((row: { group: { id: string } | null }) => row.group?.id === groupId)).toHaveLength(2);
    expect((await planner.post(apiPath, { data: { action: "release", id: rows[0].id, version: rows[0].version } })).status()).toBe(403);
    await page.goto(boardPath);
    const group = page.getByRole("region", { name: title, exact: true });
    await expect(group).toBeVisible();
    const summary = page.getByRole("region", { name: "My day today" });
    await expect(summary.getByText(/assigned .* to review for your plan/)).toBeVisible();
    await summary.getByRole("button", { name: /Review & Start My Day|Review updated plan/ }).click();
    await expect(page).toHaveURL(/effectiveness-pilot/);
    const focus = await prisma.workdayDailyFocusItem.findMany({
      where: { sourceId: `group:${groupId}`, workbook: { userId: viewerId, scope: "STAFF", boardDay: { date: new Date(today) } } }
    });
    expect(focus).toHaveLength(1);
    expect(new Set(focus[0].steps)).toEqual(new Set(rows.map(row => row.id)));
    await page.reload();
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    expect((await page.request.post(apiPath, { data: { action: "prepare_my_plan", planDate: today } })).ok()).toBe(true);
    expect(await prisma.workdayDailyFocusItem.count({ where: { sourceId: `group:${groupId}`, workbook: { userId: viewerId, scope: "STAFF", boardDay: { date: new Date(today) } } } })).toBe(1);
    expect((await page.request.post(apiPath, { data: { action: "release", id: rows[0].id, version: rows[0].version } })).ok()).toBe(true);
    expect((await prisma.repairPriority.findUniqueOrThrow({ where: { id: rows[0].id } })).ownerUserId).toBeNull();
    expect((await prisma.workdayDailyFocusItem.findUniqueOrThrow({ where: { id: focus[0].id } })).steps).toEqual([rows[1].id]);
  } finally {
    await planner.dispose();
  }
});
