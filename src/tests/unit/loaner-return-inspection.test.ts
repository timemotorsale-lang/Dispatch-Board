import { describe, expect, it } from "vitest";
import { normalizeVehicleUseCommand } from "@/lib/deal-continuity";
import { loanerAcknowledgmentHref, normalizeLoanerCondition } from "@/lib/loaner-return-inspection";

const checks = { exterior: "OK", interior: "OK", wheelsGlass: "OK", keys: "OK" };
const base = { action: "COMPLETE", bookingId: "booking", expectedVersion: 3, operationKey: "operation-123", reason: "Return inspected" };

describe("loaner return inspection", () => {
  it("never assumes an unmarked item is OK", () => {
    expect(() => normalizeLoanerCondition({ checks: { exterior: "OK" } })).toThrow("Mark each");
  });
  it("requires a note for an issue and forbids rapid closeout", () => {
    const issues = { ...checks, keys: "ISSUE" };
    expect(() => normalizeLoanerCondition({ checks: issues })).toThrow("Describe");
    expect(() => normalizeVehicleUseCommand({ ...base, noChargeConfirmed: true, loanerInspection: { checks: issues, notes: "Second key is missing." } })).toThrow("all condition items");
    expect(normalizeVehicleUseCommand({ ...base, action: "INSPECT_RETURN", loanerInspection: { checks: issues, notes: "Second key is missing." } }).loanerInspection?.hasIssue).toBe(true);
  });
  it("requires explicit no-charge confirmation and preserves the structured inspection", () => {
    expect(() => normalizeVehicleUseCommand({ ...base, loanerInspection: { checks } })).toThrow("charges or deposits");
    expect(normalizeVehicleUseCommand({ ...base, noChargeConfirmed: true, loanerInspection: { checks } }).loanerInspection).toMatchObject({ checks, hasIssue: false });
  });
  it("links the exact booking in the printable acknowledgment", () => {
    expect(loanerAcknowledgmentHref("draft/a", "booking/b")).toBe("/loaner-return-acknowledgment?draftId=draft%2Fa&bookingId=booking%2Fb");
  });
});
