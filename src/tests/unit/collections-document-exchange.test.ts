import { describe, expect, it } from "vitest";
import { commandHash, loadExchangeJournal, parseExchangeCommand, signatureRehearsal, transitionExchange, type BoundDocument, type ExchangeCommand, type JournalEntry, type JournalRow } from "@/features/collections/domain/document-exchange";

const now = new Date("2026-12-20T16:00:00Z");
const today = "2026-12-20";
const op = (number: number) => `00000000-0000-4000-8000-${number.toString().padStart(12, "0")}`;
const doc = (id: string): BoundDocument => ({ id, fileName: `${id}.pdf`, checksum: commandHash(id), version: 1 });
const parse = (input: Record<string, unknown>) => parseExchangeCommand(input, today);
const prepare = () => parse({ action: "PREPARE_REQUEST", operationId: op(1), category: "INSURANCE", label: "Current insurance card", dueDate: today });
const delivery = () => parse({ action: "PREPARE_DELIVERY", operationId: op(1), documentId: "target", channel: "PORTAL", requiresSignature: true });
const external = (action: string, number: number, evidenceDocumentId: string, occurredDate = today) => parse({ action, operationId: op(number), deliveryId: op(1), expectedEventId: "event", evidenceDocumentId, reference: "Evidence reviewed", occurredDate });

describe("Collections private document exchange rules", () => {
  it("rejects unsupported actions, invalid dates, invalid evidence and attempts to mark actual provider success", () => {
    expect(() => parse({ action: "SEND", operationId: op(1) })).toThrow();
    expect(() => parse({ ...prepare(), dueDate: "2026-12-19" })).toThrow();
    expect(() => parse({ ...prepare(), dueDate: "2026-02-31" })).toThrow();
    expect(() => parse({ ...prepare(), status: "SENT" })).toThrow();
    expect(() => external("RECORD_EXTERNAL_SIGNATURE", 2, "proof", "2026-12-21")).toThrow();
    expect(() => parse({ ...delivery(), providerEnvelope: "fake" })).toThrow();
    expect(parse({ ...prepare(), dueDate: null })).toMatchObject({ dueDate: null });
  });

  it("keeps requests unsent, requires an attached file before completion, and prevents mutation after completion", () => {
    const initial = transitionExchange(prepare(), null, null, "customer", now);
    expect(initial).toMatchObject({ status: "PREPARED", document: null });
    const complete = parse({ operationId: op(2), action: "COMPLETE_REQUEST", requestId: op(1), expectedEventId: "event", reference: "Reviewed the file" });
    expect(() => transitionExchange(complete, initial, null, "customer", now)).toThrow();
    const attach = parse({ operationId: op(3), action: "ATTACH_RECEIVED", requestId: op(1), expectedEventId: "event", documentId: "proof" });
    expect(() => transitionExchange(attach, initial, null, "customer", now)).toThrow();
    expect(() => transitionExchange(attach, initial, doc("proof"), "another-customer", now)).toThrow();
    const received = transitionExchange(attach, initial, doc("proof"), "customer", now);
    expect(received).toMatchObject({ status: "RECEIVED", document: doc("proof") });
    const completed = transitionExchange(complete, received, null, "customer", now);
    expect(completed.status).toBe("COMPLETED");
    expect(() => transitionExchange(attach, completed, doc("replacement"), "customer", now)).toThrow();
  });

  it("distinguishes external evidence from delivery/signature, blocks reused files, ordering violations and cancellation of history", () => {
    expect(() => transitionExchange(delivery(), null, doc("target"), null, now)).toThrow("Link the verified customer account");
    const initial = transitionExchange(delivery(), null, doc("target"), "customer", now);
    expect(initial).toMatchObject({ status: "PREPARED", externalDelivery: null, externalAcknowledgment: null, externalSignature: null });
    const sign = external("RECORD_EXTERNAL_SIGNATURE", 2, "signature");
    expect(() => transitionExchange(sign, initial, doc("signature"), "customer", now)).toThrow();
    const deliver = external("RECORD_EXTERNAL_DELIVERY", 3, "proof");
    expect(() => transitionExchange(deliver, initial, doc("target"), "customer", now)).toThrow();
    const delivered = transitionExchange(deliver, initial, doc("proof"), "customer", now);
    expect(delivered.status).toBe("EXTERNAL_DELIVERY_RECORDED");
    const cancelled = parse({ action: "CANCEL_DELIVERY", operationId: op(4), deliveryId: op(1), expectedEventId: "event", reference: "Customer request" });
    expect(() => transitionExchange(cancelled, delivered, null, "customer", now)).toThrow();
    expect(() => transitionExchange(sign, delivered, { ...doc("different"), checksum: doc("proof").checksum }, "customer", now)).toThrow();
    const signed = transitionExchange(sign, delivered, doc("signed"), "customer", now);
    expect(signed.status).toBe("EXTERNAL_SIGNATURE_RECORDED");
    const acknowledgment = external("RECORD_EXTERNAL_ACKNOWLEDGMENT", 5, "acknowledgment");
    const both = transitionExchange(acknowledgment, signed, doc("acknowledgment"), "customer", now);
    expect(both).toMatchObject({ status: "EXTERNAL_SIGNATURE_RECORDED", externalDelivery: { occurredDate: today }, externalSignature: { document: doc("signed") }, externalAcknowledgment: { document: doc("acknowledgment") } });
    expect(() => transitionExchange(acknowledgment, both, doc("another"), "customer", now)).toThrow();
  });

  it("reconstructs immutable chains irrespective of timestamp order, rejects missing predecessors and duplicate operations", () => {
    const create = prepare();
    const current = transitionExchange(create, null, null, "customer", now);
    const first: JournalEntry = { schemaVersion: 1, operationId: create.operationId, operationHash: commandHash(create), previousEventId: null, action: create.action, state: current, documentId: null, reference: null };
    const cancel: ExchangeCommand = parse({ operationId: op(2), action: "CANCEL_REQUEST", requestId: op(1), expectedEventId: "first", reference: "Duplicate request" });
    const second: JournalEntry = { schemaVersion: 1, operationId: cancel.operationId, operationHash: commandHash(cancel), previousEventId: "first", action: cancel.action, state: transitionExchange(cancel, current, null, "customer", now), documentId: null, reference: "Duplicate request" };
    const row = (id: string, after: JournalEntry): JournalRow => ({ id, occurredAt: now, after, userId: "staff" });
    expect(loadExchangeJournal([row("second", second), row("first", first)]).byId.get(op(1))?.entry.state.status).toBe("CANCELLED");
    expect(() => loadExchangeJournal([row("second", second)])).toThrow();
    expect(() => loadExchangeJournal([row("first", first), row("second", second), row("third", second)])).toThrow();
  });

  it("rehearses provider-neutral bound envelopes and callbacks without external activity", () => {
    const result = signatureRehearsal();
    expect(result).toMatchObject({ locked: true, provider: "OFF", syntheticOnly: true });
    expect(result.checks.length).toBe(7);
    expect(result.checks.every(check => check.passed)).toBe(true);
  });
});
