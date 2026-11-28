import type { PacketPhase, SalesDocumentRequirement } from "@/lib/sales-document-pathways";

export type JacketDocument = { id: string; type: string; reviewed: boolean; signed: boolean; source: string; versionId: string; checksum: string; fileName: string; contentType: string };

export function currentRepairInvoice(documents: JacketDocument[]) {
  const invoice = documents.find(doc => doc.type === "repair-invoice" && doc.source !== "GENERATED");
  return invoice?.reviewed && invoice.versionId ? invoice : null;
}

export function closingChecklist(requirements: SalesDocumentRequirement[], documents: JacketDocument[], phase: PacketPhase) {
  return requirements.filter((item) => item.phase === phase).map((item) => {
    const latest = documents.find((doc) => doc.type === item.id && doc.source !== "GENERATED") ?? documents.find((doc) => doc.type === item.id);
    const document = latest?.reviewed && (!item.signed || (latest.signed && latest.source !== "GENERATED")) ? latest : undefined;
    const invoice = item.id === "payment-proof" && item.noChargeRepair && !latest ? currentRepairInvoice(documents) : null;
    const noCharge = invoice && invoice.id === item.noChargeRepair?.invoiceId && invoice.versionId === item.noChargeRepair.invoiceVersionId ? invoice : null;
    const ready = Boolean(item.waiver || document || noCharge);
    return { ...item, noChargeInvoiceId: noCharge?.id ?? null, ready, documentId: document?.id ?? null, blocker: ready || !item.required ? null : !latest ? item.signed ? "Upload a signed copy, then review it." : "Upload proof, then review it." : item.signed && latest.source === "GENERATED" ? "Upload the signed copy. A prepared form is not signed proof." : "Review and accept the saved proof." };
  });
}

export class SalesDocumentsError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
