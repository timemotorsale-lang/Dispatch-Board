import { parseDiagnosticFee } from "@/lib/diagnostic-authorization-form";

// Retain only the printed fee, and only in this tab, for the same RO revision.
// The signed method, customer identity, acknowledgement and authorization are never restored.
const expiryMs = 60 * 60 * 1000;
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const draftKey = (repairOrderId: string) => `diagnostic-print-fee:${repairOrderId}`;

export function readPrintedDiagnosticFee(storage: DraftStorage, repairOrderId: string, version: number, now = Date.now()): string | null {
  try {
    const saved = JSON.parse(storage.getItem(draftKey(repairOrderId)) ?? "null");
    if (saved?.version !== version || typeof saved.fee !== "string" || parseDiagnosticFee(saved.fee) == null ||
      typeof saved.printedAt !== "number" || !Number.isFinite(saved.printedAt) || saved.printedAt > now || now - saved.printedAt >= expiryMs) return null;
    return saved.fee;
  } catch { return null; }
}

export function rememberPrintedDiagnosticFee(storage: DraftStorage, repairOrderId: string, version: number, fee: string, now = Date.now()) {
  if (parseDiagnosticFee(fee) == null) return;
  try { storage.setItem(draftKey(repairOrderId), JSON.stringify({ version, fee: fee.trim(), printedAt: now })); }
  catch { /* Browser storage is optional; the current form still works. */ }
}

export function forgetPrintedDiagnosticFee(storage: DraftStorage, repairOrderId: string) {
  try { storage.removeItem(draftKey(repairOrderId)); }
  catch { /* Browser storage is optional. */ }
}
