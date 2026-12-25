import type { Prisma } from "@prisma/client";

/** BoardDay is shared across organizations. Do not use an empty-update upsert:
 * Prisma can implement that as read then insert, racing another organization.
 * PostgreSQL's conflict-safe insert preserves the existing row and its metadata. */
export async function ensureCollectionsBoardDay(db: Prisma.TransactionClient, date: Date) {
  await db.boardDay.createMany({ data: [{ date }], skipDuplicates: true });
  return db.boardDay.findUniqueOrThrow({ where: { date }, select: { id: true } });
}
