import { createHash } from "node:crypto";

export function importExportReviewToken(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export class InventoryExportConflict extends Error {
  constructor() {
    super("The export changed or has not been reviewed. Run Preview again before downloading.");
  }
}
