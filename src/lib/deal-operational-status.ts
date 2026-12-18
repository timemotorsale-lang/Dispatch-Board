import type { RentalWork } from "./rental-operations";

export type DealOperationalStatus = { label: string; tone: "neutral" | "active" | "success" | "warning" | "danger" };
type Booking = { status: string; checkedOutAt: Date | null; returnedAt: Date | null; expectedReturnAt: Date };

/** Operational state is separate from the document packet's progress. */
export function dealOperationalStatus(deal: { pathway: string; status: string; packetState?: string | null; stage?: string; rental?: RentalWork | null }, bookings: Booking[] = [], now = new Date()): DealOperationalStatus {
  if (deal.pathway === "test-drive") {
    // An active custody record takes precedence even if paperwork was closed.
    const booking = bookings.find(item => item.status === "CHECKED_OUT") ?? bookings[0];
    if (booking?.status === "CHECKED_OUT") {
      if (!booking.checkedOutAt) return { label: "Handoff unconfirmed", tone: "warning" };
      return booking.expectedReturnAt <= now ? { label: "Test drive overdue", tone: "danger" } : { label: "Test drive out", tone: "active" };
    }
    if (booking && ["RETURNED", "RETURNED_REVIEW"].includes(booking.status)) {
      if (!booking.returnedAt || !booking.checkedOutAt) return { label: "Return unconfirmed", tone: "warning" };
      if (booking.status === "RETURNED_REVIEW") return { label: "Returned · review", tone: "warning" };
      return deal.packetState === "CLOSED" ? { label: "Completed", tone: "success" } : { label: "Returned", tone: "success" };
    }
    if (!["ARCHIVED", "CANCELLED", "LOST"].includes(deal.status)) {
      if (deal.packetState === "CHECKED_OUT" || deal.packetState === "CLOSED") return { label: "Handoff unconfirmed", tone: "warning" };
      if (booking?.status === "RESERVED") return { label: "Reserved", tone: "neutral" };
      if (booking?.status === "CANCELLED") return { label: "Cancelled", tone: "danger" };
      if (deal.stage === "Ready to finalize") return { label: "Ready for checkout", tone: "warning" };
    }
  }
  if (deal.rental) {
    const tones = { DRAFT: "neutral", RESERVED: "neutral", ACTIVE: "active", OVERDUE: "danger", RETURNED_REVIEW: "warning", COMPLETE: "success", CANCELLED: "danger", EVIDENCE_REVIEW: "warning" } as const;
    return { label: deal.rental.status, tone: tones[deal.rental.stage] };
  }
  switch (deal.status) {
    case "SOLD": return { label: "Sold", tone: "success" };
    case "COMPLETED": return { label: "Completed", tone: "success" };
    case "PENDING": return { label: "Pending", tone: "warning" };
    case "CANCELLED": return { label: "Cancelled", tone: "danger" };
    case "LOST": return { label: "Lost", tone: "danger" };
    case "ARCHIVED": return { label: "Archived", tone: "neutral" };
    case "IN_PROGRESS": return { label: "Working", tone: "neutral" };
    default: return { label: "Unknown", tone: "warning" };
  }
}
