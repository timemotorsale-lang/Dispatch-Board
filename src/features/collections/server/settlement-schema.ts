import { Prisma } from "@prisma/client";

/** Specific deployment mismatch observed when standalone close reads its contract register.
 * Other Prisma errors (including permissions or a missing unrelated table) must still propagate. */
export function isMissingSettlementContractRegister(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2021") return false;
  const table = error.meta?.table;
  return table === "public.CollectionContractOpening" || table === "CollectionContractOpening";
}
