import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { ensureCollectionsBoardDay } from "@/features/collections/server/board-day";
import { assertCollectionsTestDatabase, RUN_COLLECTIONS_DB } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("Collections shared board-day concurrency", () => {
  it("concurrent transactions obtain one day without changing its metadata on retry", async () => {
    assertCollectionsTestDatabase();
    // Far-future synthetic date, chosen afresh; no operational date is touched.
    const date = new Date(Date.UTC(2200, 0, 1 + randomInt(36_500)));
    expect(await prisma.boardDay.count({ where: { date } })).toBe(0);
    const days = await Promise.all(Array.from({ length: 4 }, () => prisma.$transaction(tx => ensureCollectionsBoardDay(tx, date))));
    expect(new Set(days.map(day => day.id)).size).toBe(1);
    expect(await prisma.boardDay.count({ where: { date } })).toBe(1);
    const before = await prisma.boardDay.findUniqueOrThrow({ where: { date } });
    expect(await prisma.$transaction(tx => ensureCollectionsBoardDay(tx, date))).toEqual({ id: before.id });
    expect(await prisma.boardDay.findUniqueOrThrow({ where: { date } })).toEqual(before);
  });
});
