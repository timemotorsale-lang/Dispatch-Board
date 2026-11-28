import type { Prisma } from "@prisma/client";
import { record } from "@/lib/deal-dashboard-enterprise";
import { SalesDocumentsError } from "./domain";

type PacketDraft = { id: string; pathway: string; snapshot: unknown; customerId: string | null; customerName: string; vehicleReference: string };
const clean = (value: unknown) => typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
const nameKey = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

export async function resolveSoldPaperworkPacket(db: Prisma.TransactionClient, organizationId: string, draft: PacketDraft, requestedId?: string) {
  const snapshot = record(draft.snapshot), linked = record(snapshot.jackets)[draft.pathway];
  const options = { include: { versions: { orderBy: { version: "asc" }, select: { disposition: true, finalizedAt: true } } } } as const;
  const scope = { organizationId, pathway: draft.pathway };
  const refs = [...new Set([draft.id, ...Object.values(record(snapshot.references)).filter((value): value is string => typeof value === "string" && Boolean(value))])];
  const found = typeof linked === "string" && linked ? await db.salesDocumentJacket.findFirst({ where: { ...scope, id: linked }, ...options }) : null;
  if (linked && found?.id !== linked) throw new SalesDocumentsError("The packet linked to this deal is unavailable.", 409);
  const matches = !found && refs.length ? await db.salesDocumentJacket.findMany({ where: { ...scope, dealReference: { in: refs } }, take: 2, ...options }) : [];
  if (matches.length > 1) throw new SalesDocumentsError("Multiple packets match this deal. Have a manager verify the correct packet before continuing.", 409);
  const packet = found ?? matches[0] ?? null;
  if (requestedId && packet?.id !== requestedId) throw new SalesDocumentsError("Open the packet linked to this existing deal.", 409);
  if (!packet) return null;
  const facts = record(snapshot[`${draft.pathway}:vehicleFacts`]);
  const draftVehicle = clean(draft.vehicleReference), packetVehicle = clean(packet.vehicleReference);
  const vin = clean(packet.vin), stock = clean(packet.stockNumber);
  const draftVin = clean(facts.vin) || clean(draft.vehicleReference.match(/\b[A-HJ-NPR-Z0-9]{17}\b/i)?.[0]);
  const packetVin = vin || clean(packet.vehicleReference.match(/\b[A-HJ-NPR-Z0-9]{17}\b/i)?.[0]);
  if (draftVin && packetVin && draftVin !== packetVin) throw new SalesDocumentsError("The linked packet does not match this deal's VIN.", 409);
  const vehicleMatches = Boolean(
    (draftVehicle && draftVehicle === packetVehicle) ||
    (packetVin && (draftVin === packetVin || draftVehicle.includes(packetVin))) ||
    (stock && (clean(facts.stockNumber) === stock || draftVehicle === stock)) ||
    // An explicit link can predate a recorded vehicle description. A reference-only match cannot.
    (found && (!draftVehicle || !packetVehicle))
  );
  const customerMatches = draft.customerId ? packet.customerId === draft.customerId
    : nameKey(draft.customerName) === nameKey(packet.customerName);
  if (!customerMatches || !vehicleMatches) throw new SalesDocumentsError("The linked packet does not match this deal's customer or vehicle.", 409);
  return packet;
}
