import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { CollectionsError } from "../config/permissions";
import { noteMetadata } from "../domain/account-activity";
import type { CollectionsAccess } from "./access";

export const ACCOUNT_NOTE = "INTERNAL_ACCOUNT_NOTE";

/** Called only inside the account action transaction, after account access is verified. */
export async function appendAccountNote(db: Prisma.TransactionClient, access: CollectionsAccess, accountId: string, input: Record<string, unknown>) {
  const reason = typeof input.note === "string" ? input.note.trim() : "";
  if (!reason || reason.length > 4000) throw new CollectionsError("Enter a note of 1 to 4,000 characters.");
  if (typeof input.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.requestId)) throw new CollectionsError("Invalid note request. Reopen the account and try again.");
  const id = "account-note-" + createHash("sha256").update(JSON.stringify([access.organizationId, accountId, access.actor.id, input.requestId.toLowerCase()])).digest("hex");
  const correctionOf = typeof input.correctionOf === "string" && input.correctionOf ? input.correctionOf : null;
  const important = input.important === true;
  const scope = { accountId, organizationId: access.organizationId, type: ACCOUNT_NOTE };
  const prior = await db.collectionAccountEvent.findFirst({ where: { ...scope, id } });
  if (prior) {
    const meta = noteMetadata(prior.after);
    if (prior.reason !== reason || meta.important !== important || meta.correctionOf !== correctionOf) throw new CollectionsError("This note request was already saved with different details. Reopen the history before adding another note.", 409);
    return prior;
  }
  if (correctionOf && !await db.collectionAccountEvent.findFirst({ where: { ...scope, id: correctionOf }, select: { id: true } })) throw new CollectionsError("The original note is not available on this account.", 404);
  return db.collectionAccountEvent.create({ data: { ...scope, id, userId: access.actor.id, reason, after: { important, correctionOf } } });
}
