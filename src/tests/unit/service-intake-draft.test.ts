import { describe, expect, it } from "vitest";
import { intakeDraftMatchesConcern } from "@/features/inventory/service-intake-draft";

describe("intake draft concern provenance", () => {
  it("rejects a prior request even if its editable concern happens to match the new one", () => {
    expect(intakeDraftMatchesConcern("Brake noise", { incomingConcern: "Oil leak", form: { concernSummary: "Brake noise" } })).toBe(false);
  });
  it("restores expanded notes for the same originating request", () => {
    expect(intakeDraftMatchesConcern(" Brake noise ", { incomingConcern: "Brake noise", form: { concernSummary: "Brake noise below 20 mph" } })).toBe(true);
  });
  it("only restores legacy drafts with an exact matching explicit concern", () => {
    expect(intakeDraftMatchesConcern("Brake noise", { form: { concernSummary: "Oil leak" } })).toBe(false);
    expect(intakeDraftMatchesConcern("Brake noise", { form: { concernSummary: "Brake noise" } })).toBe(true);
    expect(intakeDraftMatchesConcern("Brake noise", {})).toBe(false);
  });
  it("retains normal draft recovery without an explicit incoming concern", () => {
    expect(intakeDraftMatchesConcern("", { incomingConcern: "Oil leak", form: { concernSummary: "Oil leak" } })).toBe(true);
  });
});
