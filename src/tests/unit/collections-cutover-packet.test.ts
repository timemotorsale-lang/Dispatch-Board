import { describe, expect, it } from "vitest";
import { cutoverPacketChecks, packetState, parseCutoverPacketInput, type PacketFacts } from "@/features/collections/domain/cutover-packet";

const today = "2026-12-20";
const fingerprint = "a".repeat(64);
const facts: PacketFacts = { currentImportDate: "2026-12-19", reconciliationMet: true, coveredDays: 52, requiredDays: 52, unreconciled: 0, missingProvenance: 0, portfolioExceptions: 0, priorAccounts: 0, standaloneAccounts: 2, standaloneKnown: 2, policyReviewed: 7, policyRequired: 7, frozenThrough: "2026-11-30", lastRequiredDate: "2026-11-30", migrationMatched: 2, migrationRequired: 2 };
const input = { action: "CAPTURE", expectedId: null, fingerprint, targetDate: today, backupReference: "Backup plan 1", restoreReference: "Restore test 1", overlapReference: "Notice plan 1", reason: "Planning review", confirmed: true };

describe("Collections cutover planning packet", () => {
  it("reports checks without granting financial activation", () => {
    expect(cutoverPacketChecks(facts).every(c => c.passed)).toBe(true);
    expect(parseCutoverPacketInput(input, today)).toMatchObject({ action: "CAPTURE" });
    expect(() => parseCutoverPacketInput({ ...input, action: "APPROVE_CUTOVER" }, today)).toThrow(/cannot activate/);
  });
  it("never mistakes missing evidence for a complete check", () => {
    const checks = cutoverPacketChecks({ ...facts, currentImportDate: null, requiredDays: 0, coveredDays: 0, policyRequired: 0, policyReviewed: 0, migrationMatched: 0, migrationRequired: 0, frozenThrough: null, portfolioExceptions: 1 });
    expect(checks.every(c => !c.passed)).toBe(true);
  });
  it("flags overlap, prior data, unknown native balance and inadequate freeze", () => {
    for (const changed of [{ portfolioExceptions: 1 }, { priorAccounts: 1 }, { standaloneKnown: 1 }]) expect(cutoverPacketChecks({ ...facts, ...changed }).find(c => c.key === "portfolio")?.passed).toBe(false);
    expect(cutoverPacketChecks({ ...facts, frozenThrough: "2026-11-29" }).find(c => c.key === "freeze")?.passed).toBe(false);
  });
  it("requires a valid future date, acknowledgment and all plan references", () => {
    for (const changed of [{ targetDate: "2026-12-19" }, { targetDate: "2026-02-30" }, { confirmed: false }, { backupReference: "" }, { restoreReference: " " }, { overlapReference: "" }, { fingerprint: "bad" }]) expect(() => parseCutoverPacketInput({ ...input, ...changed }, today)).toThrow();
  });
  it("retains withdrawal and marks changed evidence stale", () => {
    expect(packetState("CAPTURE", fingerprint, fingerprint)).toBe("CURRENT");
    expect(packetState("CAPTURE", fingerprint, "b".repeat(64))).toBe("STALE");
    expect(packetState("CAPTURE", fingerprint, fingerprint, false)).toBe("SUPERSEDED");
    expect(packetState("WITHDRAW", fingerprint, "b".repeat(64))).toBe("WITHDRAWN");
    expect(parseCutoverPacketInput({ action: "WITHDRAW", expectedId: "prior", fingerprint, reason: "Plan replaced", confirmed: true }, today)).toMatchObject({ action: "WITHDRAW", targetDate: "" });
  });
});
