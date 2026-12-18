"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { DealWorkspaceSection } from "@/lib/deal-workspace-navigation";
import { dealDocumentHref } from "@/lib/deal-dashboard-enterprise";
import { normalizeVehicleUseCommand } from "@/lib/deal-continuity";
import { RENTAL_TIMEZONE, rentalCheckoutDefaults, rentalLocalTime, rentalTimeChoices, rentalTimeIso } from "@/lib/rental-checkout";
import { RENTAL_OPERATIONS_CHANGED, rentalOperationsSummary, type RentalBooking } from "@/lib/rental-operations";
import { validateRentalCoverage } from "@/lib/rental-lifecycle";
import { SALES_DOCUMENT_CHECKOUT_FINALIZED } from "@/lib/sales-document-pathways";
import { useDealDraft, useDealDraftState, useDealSaveState } from "./deal-draft-workspace";
import { finalizePacketReview, RentalPacketChecklist, type CheckoutPacketReview } from "./rental-packet-checklist";
import { RentalReturnChecklist } from "./rental-return-checklist";
import { LoanerReturnCondition } from "./loaner-return-condition";
import type { LoanerConditionCheck } from "@/lib/loaner-return-inspection";
import { isTemporaryVehicleConflict, RentalVehicleConflictActions, type ConflictingRentalAssignment } from "./rental-vehicle-conflict";
import styles from "./shared-deal-identities.module.css";

type RentalAction = "RESERVE" | "HANDOFF" | "RETURN" | "EXTEND" | "COMPLETE" | "CANCEL";
type Model = {
  conflictingAssignment?: ConflictingRentalAssignment | null;
  agreements: { id: string; dealNumber: string }[];
  agreementHref: string | null;
  insuranceProofs?: Array<{ id: string; fileName: string }>;
  vehicleId: string | null;
  vehicleReadiness?: { eligible: boolean; detail: string; inventoryUnitId: string | null; noRepairsConfirmed?: boolean; review?: { vehicleId: string; inventoryUnitId: string; unitVersion: number; intakeRevisionId: string } | null } | null;
  bookings: RentalBooking[];
  packetClosed: boolean;
  settlementReceiptOnFile: boolean;
  settlementReceiptReference?: string | null;
  settlementReceiptLabel?: string | null;
  conditionIssue?: { bookingId: string; inspection: { checks: LoanerConditionCheck; notes: string } } | null;
  canManageExceptions: boolean;
  draftStatus: string;
  source: { sourceDraftId: string; sourceJacketId: string } | null;
  events: { id: string; action: string; occurredAt: string }[];
};

const emptyFields = {
  startsAt: null as string | null, expectedReturnAt: null as string | null, occurredAt: "", reason: "", odometer: "", fuel: "", condition: "", recipient: "",
  evidence: "", keysVerified: false, driverVerified: false, physicalHandover: false, insuranceVerified: false,
  insuranceValidUntil: "", insuranceDocumentId: "", historicalHandoff: false, inspected: false, settlementReference: "", settlementException: false, noHandoffConfirmed: false, conditionIssueResolved: false
};
const emptyCheckoutDraft = {
  scope: "",
  hasDueBackOverride: false,
  fields: { expectedReturnAt: "", occurredAt: "", odometer: "", fuel: "", condition: "", recipient: "", insuranceValidUntil: "", insuranceDocumentId: "", reason: "", evidence: "" },
  occurrences: {} as Record<string, string>
};
const actionLabels: Record<RentalAction, string> = {
  RESERVE: "Reserve Vehicle", HANDOFF: "Prepare / Checkout", RETURN: "Record Return", EXTEND: "Extend",
  COMPLETE: "Complete Rental", CANCEL: "Cancel"
};

function selectedBooking(model: Model | null) {
  return rentalOperationsSummary(model?.bookings ?? []).booking;
}

function availableActions(model: Model | null, returnOnly: boolean): RentalAction[] {
  const summary = rentalOperationsSummary(model?.bookings ?? [], { cancelled: model?.draftStatus === "CANCELLED" });
  const inactive = ["CANCELLED", "ARCHIVED", "LOST"].includes(model?.draftStatus ?? "");
  if (inactive) return model?.canManageExceptions ? summary.actions.filter(action => action === "RETURN" || action === "COMPLETE") : [];
  if (returnOnly) return summary.booking ? summary.actions.filter(action => action !== "HANDOFF") : [];
  if (summary.stage === "DRAFT" && model?.vehicleId) return ["HANDOFF", "RESERVE", "CANCEL"];
  return summary.actions;
}

async function loadAssignment(id: string, signal?: AbortSignal, proposed?: { startsAt: string; expectedReturnAt: string }): Promise<Model | null> {
  const query = proposed ? `?${new URLSearchParams(proposed)}` : "";
  const response = await fetch(`/api/crm/v1/deal-continuity/${encodeURIComponent(id)}${query}`, { cache: "no-store", signal });
  const result = await response.json();
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(result.error || "Unable to load the assignment.");
  return result as Model;
}

function RentalTimeField({ label, value, occurrence, onChange, onOccurrence, id, invalid, describedBy }: {
  label: string; value: string; occurrence: string; onChange: (value: string) => void; onOccurrence: (value: string) => void;
  id?: string; invalid?: boolean; describedBy?: string;
}) {
  const repeated = rentalTimeChoices(value).length > 1;
  return <>
    <label>{label}<input id={id} aria-invalid={invalid || undefined} aria-describedby={describedBy} type="datetime-local" value={value} onChange={event => {
      onChange(event.target.value);
      onOccurrence("");
    }} /></label>
    {repeated && <label>{label} repeated hour<select value={occurrence} onChange={event => onOccurrence(event.target.value)}>
      <option value="">Choose the actual occurrence</option><option value="first">First (CDT)</option><option value="second">Second (CST)</option>
    </select></label>}
  </>;
}

export function VehicleUseTool({ pathway, onNavigate, onPrepareCheckoutPacket, onHandoffSaved, returnOnly = false }: {
  pathway: string; returnOnly?: boolean; onNavigate?: (section: DealWorkspaceSection) => void; onPrepareCheckoutPacket?: () => void;
  onHandoffSaved?: (message: string) => void;
}) {
  const draft = useDealDraft(), saveState = useDealSaveState(), draftId = draft?.draftId();
  const [model, setModel] = useState<Model | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<RentalAction | null>(null);
  const [intent, setIntent] = useState<{ id?: string; version?: number } | null>(null);
  const [retryAvailable, setRetryAvailable] = useState(false);
  const [operationValues, setValues] = useState(emptyFields);
  const [operationOccurrences, setOccurrences] = useState<Record<string, string>>({});
  const [checkoutDraft, setCheckoutDraft] = useDealDraftState("rentalCheckoutDraft", emptyCheckoutDraft);
  const [checkoutSaveMessage, setCheckoutSaveMessage] = useState("");
  const [packetChecklist, setPacketChecklist] = useState(false);
  const [returnPaperwork, setReturnPaperwork] = useState(false);
  const [packetRefresh, setPacketRefresh] = useState(0);
  const [cancelled, setCancelled] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const form = useRef<HTMLFormElement>(null);
  const handoffFeedback = useRef<HTMLDivElement>(null);
  const focusHandoffAfterPacket = useRef(false);
  const fieldId = useId();
  const coverageId = `${fieldId}-coverage`;
  const dueBackId = `${fieldId}-due-back`;
  const checkoutTimeId = `${fieldId}-checkout-time`;
  const checklistId = `${fieldId}-checklist`;
  const handoffStepId = `${fieldId}-handoff-step`;
  const handoffId = `${fieldId}-handoff`;
  const inputId = (name: string) => `${fieldId}-${name}`;
  const feedbackId = `${fieldId}-activation-feedback`;
  const pending = useRef<{ signature: string; payload: Record<string, unknown> } | null>(null);
  const readSequence = useRef(0);
  const readinessRequest = useRef<{ key: string; operationKey: string } | null>(null);
  const [readinessConfirmation, setReadinessConfirmation] = useState("");
  const deepLinkConsumed = useRef(false);
  const booking = selectedBooking(model);
  const checkoutScope = model?.vehicleId ? JSON.stringify([pathway, model.vehicleId, booking?.id, booking?.version]) : "";
  const handoffForm = action === "HANDOFF" && Boolean(checkoutScope);
  const prepared = checkoutDraft.scope === checkoutScope ? checkoutDraft : emptyCheckoutDraft;
  const values = handoffForm ? { ...operationValues, ...prepared.fields } : operationValues;
  const occurrences = handoffForm ? prepared.occurrences : operationOccurrences;
  const agreementHref = model?.agreementHref;
  const loaner = pathway === "vehicle-loaner";
  const kind = loaner ? "Loaner" : "Rental";
  const isCancelled = cancelled || draft?.saleStatus === "CANCELLED" || model?.draftStatus === "CANCELLED";
  const actions = cancelled || draft?.saleStatus === "CANCELLED" && !model?.canManageExceptions ? [] : availableActions(model, returnOnly);

  useEffect(() => {
    if (!draftId) return;
    const controller = new AbortController();
    const reload = async () => {
      const sequence = ++readSequence.current;
      try {
        const result = await loadAssignment(draftId, controller.signal);
        if (controller.signal.aborted || sequence !== readSequence.current) return;
        const requested = new URLSearchParams(window.location.search).get("rentalAction") as RentalAction | null;
        const allowed = availableActions(result, returnOnly);
        if (!deepLinkConsumed.current && window.location.hash === "#rental-checkout") {
          const opened = selectedBooking(result);
          setIntent({ id: opened?.id, version: opened?.version });
          setAction(requested && allowed.includes(requested) ? requested : allowed[0] ?? null);
        }
        deepLinkConsumed.current = true;
        setModel(result);
        setLoaded(true);
      } catch (error) {
        if (!controller.signal.aborted && sequence === readSequence.current) setNotice(error instanceof Error ? error.message : "Unable to load the assignment.");
      }
    };
    void reload();
    const onFocus = () => { void reload(); };
    const onVisibility = () => { if (document.visibilityState === "visible") void reload(); };
    const packetChannel = agreementHref && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(SALES_DOCUMENT_CHECKOUT_FINALIZED) : null;
    packetChannel?.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (typeof event.data === "string" && agreementHref === `/sales-documents?jacketId=${encodeURIComponent(event.data)}`) void reload();
    });
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      packetChannel?.close();
    };
  }, [draftId, returnOnly, saveState.record?.revision, agreementHref]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (action) form.current?.focus({ preventScroll: true });
  }, [action]);

  const defaults = rentalCheckoutDefaults(key => draft?.read(key), pathway);
  const pickupTime = values.startsAt ?? defaults.startsAt;
  const dueBackOverride = handoffForm && !prepared.hasDueBackOverride ? null : values.expectedReturnAt;
  const dueTime = dueBackOverride ?? (booking ? rentalLocalTime(booking.expectedReturnAt) : defaults.expectedReturnAt);
  let coverageIssue = "";
  let dueBackAt: Date | undefined;
  let coverageEndAt: Date | undefined;
  if (handoffForm && dueTime && values.insuranceValidUntil) {
    try {
      dueBackAt = new Date(rentalTimeIso(dueTime, occurrences.expectedReturnAt));
      const coverageEnd = rentalTimeIso(values.insuranceValidUntil, occurrences.insuranceValidUntil);
      coverageEndAt = new Date(coverageEnd);
      validateRentalCoverage({ insuranceValidUntil: coverageEnd }, dueBackAt, dueBackAt);
    } catch (error) {
      coverageIssue = error instanceof Error ? error.message : "Check the coverage and due-back times.";
    }
  }
  function focusCheckoutField(id: string) {
    document.getElementById(id)?.focus();
  }
  const update = <Key extends keyof typeof emptyFields>(key: Key, value: typeof emptyFields[Key]) => {
    if (handoffForm && !retryAvailable) setNotice("");
    if (handoffForm && Object.hasOwn(emptyCheckoutDraft.fields, key)) {
      setCheckoutSaveMessage("");
      setCheckoutDraft(current => {
        const previous = current.scope === checkoutScope ? current : emptyCheckoutDraft;
        return { ...previous, scope: checkoutScope, hasDueBackOverride: key === "expectedReturnAt" || previous.hasDueBackOverride, fields: { ...previous.fields, [key]: value } };
      });
    } else {
      setValues(current => ({ ...current, [key]: value }));
    }
  };
  function updateOccurrence(key: string, value: string) {
    if (!handoffForm) {
      setOccurrences(current => ({ ...current, [key]: value }));
      return;
    }
    setCheckoutSaveMessage("");
    if (!retryAvailable) setNotice("");
    setCheckoutDraft(current => {
      const previous = current.scope === checkoutScope ? current : emptyCheckoutDraft;
      return { ...previous, scope: checkoutScope, occurrences: { ...previous.occurrences, [key]: value } };
    });
  }
  const label = (choice: RentalAction) => choice === "COMPLETE" ? `Complete ${kind}` : actionLabels[choice];
  const work = rentalOperationsSummary(model?.bookings ?? [], { pathway, cancelled: isCancelled, now: new Date(clock) });
  const status = work.status;
  const stale = Boolean(action && intent && (intent.id !== booking?.id || intent.version !== booking?.version));
  const checkoutTimes = action === "HANDOFF" ? rentalTimeChoices(values.occurredAt) : [];
  const occurrence = occurrences.occurredAt;
  const selectedCheckoutTime = occurrence ? checkoutTimes[occurrence === "second" ? 1 : 0] : undefined;
  const needsHistoricalHandoff = selectedCheckoutTime ? selectedCheckoutTime.getTime() < clock - 86400000
    : checkoutTimes.length > 0 && checkoutTimes.every(time => time.getTime() < clock - 86400000);
  const historicalHandoff = needsHistoricalHandoff && values.historicalHandoff;
  const checkoutBlockers = [
    !model?.vehicleId ? "Save the shared customer and vehicle before checkout."
      : model.vehicleReadiness?.eligible === false ? model.vehicleReadiness.inventoryUnitId
        ? `The vehicle is unavailable for checkout. ${model.vehicleReadiness.detail}.`
        : "This VIN is registered. Complete Inventory Intake before reviewing rental readiness."
        : "",
    model?.vehicleId && !model.agreements.length
      ? model.agreementHref ? "Review the checkout checklist before activating." : "Prepare and finalize the checkout packet before handing over the vehicle."
      : ""
  ].filter(Boolean);
  const checkoutBlocked = action === "HANDOFF" && checkoutBlockers.length > 0;
  const returnJacketId = booking?.agreementJacketId;
  const returnedReview = actions.includes("COMPLETE");
  const conditionIssue = Boolean(model?.conditionIssue && model.conditionIssue.bookingId === booking?.id);
  const showCondition = loaner && action === "COMPLETE" && returnedReview && !returnPaperwork && Boolean(draftId && booking);
  const settlementReference = values.settlementReference.trim() || model?.settlementReceiptReference || "";
  const usingSettlementException = model?.canManageExceptions === true && values.settlementException && !model.settlementReceiptOnFile;
  const completionBlockers = [
    !returnJacketId ? "This return has no linked checkout agreement. Ask a manager to reconcile the original assignment in Sales Documents."
      : !model?.packetClosed ? "Review and finalize the return paperwork below." : "",
    model?.packetClosed && !model.settlementReceiptOnFile && !usingSettlementException
      ? "The closed packet has no reviewed settlement or no-charge receipt. Ask a manager to reopen the paperwork or document an exception." : "",
    model?.packetClosed && !values.inspected ? "Confirm the return inspection is complete." : "",
    usingSettlementException && !values.reason.trim() ? "Enter the reason for the settlement exception." : "",
    model?.settlementReceiptOnFile && !settlementReference ? "Enter the settlement or no-charge record reference." : "",
    conditionIssue && !values.conditionIssueResolved ? "A manager must confirm the condition issue is resolved and the vehicle is safe." : "",
  ].filter(Boolean);
  const returnCorrections = action !== "RETURN" ? [] : [
    !values.occurredAt && ["Enter the actual return time", checkoutTimeId],
    (!values.odometer || !Number.isSafeInteger(Number(values.odometer)) || Number(values.odometer) < 0) && ["Enter return mileage", inputId("odometer")],
    !values.fuel.trim() && ["Enter the return fuel level", inputId("fuel")],
    !values.condition.trim() && ["Enter the vehicle condition", inputId("condition")],
    !values.recipient.trim() && ["Enter who received the vehicle", inputId("recipient")],
    !values.keysVerified && ["Confirm the keys were received", inputId("keys")],
    !values.evidence.trim() && ["Enter the inspection or receiving record reference", inputId("evidence")],
  ].filter((correction): correction is string[] => Array.isArray(correction));
  const vehicleConflict = (action === "HANDOFF" || action === "RESERVE") &&
    (Boolean(model?.conflictingAssignment) || isTemporaryVehicleConflict(`${model?.vehicleReadiness?.detail ?? ""} ${notice}`));
  const readinessReview = model?.vehicleReadiness?.review;
  const readinessKey = readinessReview ? JSON.stringify([draftId, readinessReview.vehicleId, readinessReview.inventoryUnitId, readinessReview.unitVersion, readinessReview.intakeRevisionId]) : "";
  const timeField = (key: "startsAt" | "expectedReturnAt" | "occurredAt" | "insuranceValidUntil", fieldLabel: string, value = values[key] ?? "") =>
    <RentalTimeField label={fieldLabel} value={value} occurrence={occurrences[key] ?? ""} onChange={value => update(key, value)} onOccurrence={value => updateOccurrence(key, value)}
      id={key === "insuranceValidUntil" ? coverageId : key === "expectedReturnAt" ? dueBackId : key === "occurredAt" ? checkoutTimeId : undefined}
      invalid={key === "insuranceValidUntil" && Boolean(coverageIssue)}
      describedBy={key === "insuranceValidUntil" && coverageIssue ? feedbackId : undefined} />;
  const displayTime = (value: string) => new Intl.DateTimeFormat("en-US", { timeZone: RENTAL_TIMEZONE, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

  async function refresh(preserveNotice = false) {
    if (!draftId) return;
    setBusy(true);
    try {
      const sequence = ++readSequence.current;
      const result = await loadAssignment(draftId);
      if (sequence !== readSequence.current) return;
      setModel(result);
      setLoaded(true);
      if (!preserveNotice) setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to load the assignment.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmReadiness() {
    if (!draftId || busy || !readinessReview || readinessConfirmation !== readinessKey) return;
    setBusy(true);
    setNotice("");
    try {
      if (saveState.dirty && !await draft?.save()) throw new Error(draft?.saveError() || "Save the deal before confirming readiness.");
      if (readinessRequest.current?.key !== readinessKey) readinessRequest.current = { key: readinessKey, operationKey: crypto.randomUUID() };
      const response = await fetch(`/api/crm/v1/deal-continuity/${encodeURIComponent(draftId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CONFIRM_RENTAL_READINESS", ...readinessReview, confirmed: true, operationKey: readinessRequest.current.operationKey })
      });
      if (!response.ok) throw new Error((await response.json()).error || "Rental readiness could not be saved.");
      const sequence = ++readSequence.current;
      const updated = await loadAssignment(draftId);
      if (sequence === readSequence.current) setModel(updated);
      setReadinessConfirmation("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Rental readiness could not be saved. Retry to recover the confirmation.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCheckoutDraft() {
    if (!draft || !handoffForm || busy) return;
    setBusy(true);
    setNotice("");
    setCheckoutSaveMessage("");
    try {
      if (await draft.save()) setCheckoutSaveMessage(`Checkout draft saved. Verify handoff when you activate the ${kind.toLowerCase()}.`);
      else setNotice(draft.saveError() || "The checkout draft could not be saved. Your entries are still here.");
    } finally {
      setBusy(false);
    }
  }

  async function finalizePacket(review: CheckoutPacketReview) {
    if (!draftId || !draft || !handoffForm || busy || stale || !model?.vehicleReadiness?.eligible ||
      agreementHref !== `/sales-documents?jacketId=${encodeURIComponent(review.packet.id)}`) return;
    setBusy(true);
    setNotice("");
    try {
      const proofChanged = values.insuranceDocumentId !== review.insuranceId;
      if (proofChanged) update("insuranceDocumentId", review.insuranceId);
      if ((proofChanged || saveState.dirty) && !await draft.save()) throw new Error(draft.saveError() || "Save the checkout details before finalizing the packet.");
      await finalizePacketReview(review);
      const sequence = ++readSequence.current;
      const result = await loadAssignment(draftId);
      if (!result?.agreements.some(agreement => agreement.id === review.packet.id)) throw new Error("Checkout paperwork was saved. Refresh checkout status to continue to handoff.");
      focusHandoffAfterPacket.current = true;
      if (sequence === readSequence.current) setModel(result);
      setPacketChecklist(false);
    } catch (error) {
      setPacketRefresh(current => current + 1);
      setNotice(error instanceof Error ? error.message : "Checkout paperwork could not be confirmed. Refresh checkout status and try again.");
      window.requestAnimationFrame(() => handoffFeedback.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  async function save(retryPrevious = false) {
    if (!action || busy || !retryPrevious && (stale || checkoutBlocked || retryAvailable && handoffForm)) return;
    if (!retryPrevious && action === "COMPLETE" && completionBlockers.length) {
      setNotice(completionBlockers[0]);
      return;
    }
    if (!retryPrevious && action === "RETURN" && returnCorrections.length) {
      setNotice(returnCorrections[0][0]);
      focusCheckoutField(returnCorrections[0][1]);
      return;
    }
    if (handoffForm && !retryPrevious && (coverageIssue || !values.insuranceValidUntil || !values.physicalHandover)) {
      setNotice(coverageIssue || (!values.insuranceValidUntil ? "Enter the coverage end time shown on the accepted insurance proof." : "Confirm the physical handoff after the driver receives the vehicle and keys."));
      window.requestAnimationFrame(() => handoffFeedback.current?.focus());
      return;
    }
    setBusy(true);
    setNotice("");
    setRetryAvailable(false);
    let outcomeUnknown = false;
    try {
      const id = draft?.draftId();
      if (!id) throw new Error("Save the deal before recording this action.");
      if (!retryPrevious) {
        const custodyAction = action === "HANDOFF" || action === "RETURN";
        const payload = {
          ...values,
          historicalHandoff,
          reason: action === "HANDOFF" && !historicalHandoff ? "" : values.reason.trim() ||
            (action === "RETURN" ? "Recorded actual vehicle return" : action === "COMPLETE" && !usingSettlementException ? "Completed return inspection and settlement review" : ""),
          ...(action === "COMPLETE" ? { settlementReference, settlementException: usingSettlementException } : {}),
          insuranceDocumentId: (model?.insuranceProofs?.length ?? 0) > 1 ? values.insuranceDocumentId : "",
          action: action === "HANDOFF" && !intent?.id ? "ACTIVATE" : action,
          bookingId: intent?.id ?? "", expectedVersion: intent?.version,
          ...(action === "CANCEL" && !intent?.id ? { draftRevision: saveState.record?.revision } : {}),
          agreementJacketId: model?.agreements[0]?.id ?? "",
          timezone: RENTAL_TIMEZONE,
          startsAt: action === "RESERVE" ? rentalTimeIso(pickupTime, occurrences.startsAt) : "",
          insuranceValidUntil: action === "HANDOFF" ? rentalTimeIso(values.insuranceValidUntil, occurrences.insuranceValidUntil) : "",
          expectedReturnAt: ["HANDOFF", "EXTEND", "RESERVE"].includes(action) ? rentalTimeIso(dueTime, occurrences.expectedReturnAt) : "",
          occurredAt: custodyAction ? rentalTimeIso(values.occurredAt, occurrences.occurredAt) : "",
          odometer: action === "HANDOFF" ? values.odometer || defaults.odometer : values.odometer,
          fuel: action === "HANDOFF" ? values.fuel || defaults.fuel : values.fuel,
          evidence: action === "RETURN" || historicalHandoff ? values.evidence.split("\n") : []
        };
        const signature = JSON.stringify({ id, ...payload });
        if (pending.current?.signature !== signature) pending.current = { signature, payload: { ...payload, operationKey: crypto.randomUUID() } };
      }
      if (!pending.current) return;
      const command = normalizeVehicleUseCommand(pending.current.payload);
      if (!retryPrevious && action === "HANDOFF") {
        if (needsHistoricalHandoff && !historicalHandoff) throw new Error("A manager must confirm checkout more than 24 hours ago using a dated handoff record.");
        if (!command.expectedReturnAt) throw new Error("Enter the due-back time.");
        if (command.expectedReturnAt <= command.occurredAt!) throw new Error("Due back must be after actual checkout.");
        validateRentalCoverage(pending.current.payload, command.occurredAt!, command.expectedReturnAt);
        if ((model?.insuranceProofs?.length ?? 0) > 1 && !pending.current.payload.insuranceDocumentId) throw new Error("Choose the accepted insurance proof you verified for this checkout.");
        if (!values.insuranceVerified) throw new Error("Confirm that the accepted insurance covers this driver and vehicle.");
        if (!values.physicalHandover) throw new Error("Confirm that the vehicle was actually handed over.");
      }
      if (!retryPrevious && (!saveState.saved || ["HANDOFF", "RESERVE"].includes(action) && saveState.dirty) && !await draft?.save()) throw new Error(draft?.saveError() || "Save the deal before recording this action.");
      outcomeUnknown = true;
      const response = await fetch(`/api/crm/v1/deal-continuity/${encodeURIComponent(id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current.payload)
      });
      const result = await response.json();
      outcomeUnknown = response.status >= 500;
      if (!response.ok) throw new Error(result.error || "The action could not be saved.");
      pending.current = null;
      setIntent(null);
      setAction(null);
      setPacketChecklist(false);
      setValues(emptyFields);
      setOccurrences({});
      if (result.result.status === "CANCELLED") setCancelled(true);
      window.dispatchEvent(new CustomEvent(RENTAL_OPERATIONS_CHANGED, { detail: { draftId: id } }));
      if (action === "HANDOFF") onHandoffSaved?.(`${kind} activated. ${loaner ? "Loaner Active" : "Rented Out"}.`);
      try {
        const sequence = ++readSequence.current;
        const updated = await loadAssignment(id);
        if (sequence === readSequence.current) {
          setModel(updated);
          const returned = selectedBooking(updated);
          if (action === "RETURN" && availableActions(updated, returnOnly).includes("COMPLETE") && returned?.id === result.result.id) {
            setIntent({ id: returned?.id, version: returned?.version });
            setAction("COMPLETE");
          }
        }
        setLoaded(true);
        setNotice(`Saved. ${result.result.lifecycle ?? label(action)}.`);
      } catch {
        setLoaded(false);
        setModel(null);
        setNotice("Action saved. Refresh checkout status to see the updated assignment.");
      }
    } catch (error) {
      if (outcomeUnknown) setRetryAvailable(true);
      const message = error instanceof Error ? error.message : "The request was interrupted.";
      setNotice(outcomeUnknown && action === "HANDOFF" ? `Retry the previous submission to check whether checkout was saved. ${message}` : message);
      if (draftId && isTemporaryVehicleConflict(message) && (action === "HANDOFF" || action === "RESERVE")) {
        const startsAt = pending.current?.payload[action === "RESERVE" ? "startsAt" : "occurredAt"];
        const expectedReturnAt = pending.current?.payload.expectedReturnAt;
        const proposed = typeof startsAt === "string" && startsAt && typeof expectedReturnAt === "string" && expectedReturnAt ? { startsAt, expectedReturnAt } : undefined;
        const sequence = ++readSequence.current;
        void loadAssignment(draftId, undefined, proposed).then(current => { if (sequence === readSequence.current) setModel(current); }).catch(() => {});
      }
      if (action === "HANDOFF") window.requestAnimationFrame(() => handoffFeedback.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  const original = model?.source?.sourceJacketId
    ? `/sales-documents?jacketId=${encodeURIComponent(model.source.sourceJacketId)}`
    : model?.source?.sourceDraftId ? `/crm-next/deals/start?draftId=${encodeURIComponent(model.source.sourceDraftId)}` : null;
  const canShowActions = loaded || !draftId;
  const handoffAvailable = handoffForm && !checkoutBlocked;
  useEffect(() => {
    if (!handoffAvailable || busy || !focusHandoffAfterPacket.current) return;
    const step = document.getElementById(handoffStepId);
    if (step) {
      focusHandoffAfterPacket.current = false;
      step.focus();
    }
  }, [handoffAvailable, busy, handoffStepId]);
  const odometer = values.odometer || defaults.odometer;
  const acceptedProofs = model?.insuranceProofs ?? [];
  const selectedProof = acceptedProofs.length === 1 ? acceptedProofs[0] : acceptedProofs.find(proof => proof.id === values.insuranceDocumentId);
  const agreementId = model?.agreements[0]?.id;
  const coverageProofHref = selectedProof && agreementId ? `/api/sales-documents/${encodeURIComponent(agreementId)}/documents/${encodeURIComponent(selectedProof.id)}` : agreementHref;
  const checkoutJacketId = new URLSearchParams(agreementHref?.split("?")[1]).get("jacketId");
  const coverageBlocked = Boolean(coverageIssue || !values.insuranceValidUntil);
  const openCoverageRequirement = coverageBlocked && !selectedProof && checkoutJacketId;
  const handoffCorrections = [
    !dueTime && ["Enter the due-back time", dueBackId],
    !values.occurredAt && ["Enter the actual checkout time after handoff", checkoutTimeId],
    (!odometer || !Number.isSafeInteger(Number(odometer)) || Number(odometer) < 0) && ["Enter the odometer reading", inputId("odometer")],
    !(values.fuel || defaults.fuel).trim() && ["Enter the fuel level", inputId("fuel")],
    !values.condition.trim() && ["Enter the vehicle condition", inputId("condition")],
    !values.recipient.trim() && ["Enter the driver receiving the vehicle", inputId("recipient")],
    !values.keysVerified && ["Verify the keys", inputId("keys")],
    !values.driverVerified && ["Verify the driver", inputId("driver")],
    acceptedProofs.length > 1 && !selectedProof && ["Choose the verified insurance proof", inputId("proof")],
    !values.insuranceVerified && ["Confirm the insurance applies to this renter and vehicle", inputId("insurance-verified")],
    !values.physicalHandover && ["Confirm the physical handoff after the driver receives the vehicle and keys", handoffId]
  ].filter((correction): correction is string[] => Array.isArray(correction));
  const readyToHandOff = handoffAvailable && model?.vehicleReadiness?.eligible && !stale && !coverageIssue && !retryAvailable &&
    !needsHistoricalHandoff && dueBackAt && dueBackAt.getTime() > clock &&
    values.insuranceVerified && values.driverVerified && values.keysVerified && odometer && Number.isSafeInteger(Number(odometer)) && Number(odometer) >= 0 &&
    (values.fuel || defaults.fuel).trim() && values.condition.trim() && values.recipient.trim() && selectedProof;
  const activationFeedback = handoffForm ? <div id={feedbackId} ref={handoffFeedback} tabIndex={-1} className={styles.activationFeedback}>
    {(coverageIssue || notice) ? <div role="alert">
      <strong>{retryAvailable ? "Checkout status unconfirmed" : coverageIssue ? "Resolve coverage before activation" : handoffAvailable ? `${kind} activation hasn’t been saved` : "Checkout paperwork needs attention"}</strong>
      <p>{retryAvailable ? notice : coverageIssue || notice}</p>
      {!retryAvailable && coverageIssue && notice && notice !== coverageIssue && <p>{notice}</p>}
    </div> : !handoffAvailable && <p>Finalize the checkout packet to open the physical handoff step.</p>}
    {(coverageIssue || !values.insuranceValidUntil) && <>
      {!values.insuranceValidUntil && <p>Enter the coverage end time shown on the insurance proof before activating.</p>}
      {coverageIssue && coverageEndAt && dueBackAt && Number.isFinite(coverageEndAt.getTime()) && Number.isFinite(dueBackAt.getTime()) && <p>Coverage ends {displayTime(coverageEndAt.toISOString())}. Due back {displayTime(dueBackAt.toISOString())}. Chicago time.</p>}
      {coverageIssue && <p>Use the end time on proof that covers the full rental, or correct the due-back time if it was entered incorrectly.</p>}
      {openCoverageRequirement && <a className={styles.rentalPrimary} href={dealDocumentHref(openCoverageRequirement, "insurance-proof")} target="_blank" rel="noopener noreferrer">Open insurance proof requirement</a>}
      <button type="button" className={!openCoverageRequirement ? styles.rentalPrimary : undefined} onClick={() => focusCheckoutField(coverageId)}>Review coverage end time</button>
      {coverageIssue && <button type="button" onClick={() => focusCheckoutField(dueBackId)}>Review due-back time</button>}
      {coverageProofHref && !openCoverageRequirement && <a href={coverageProofHref} target="_blank" rel="noopener noreferrer">{selectedProof ? "Open accepted insurance proof" : "Open insurance paperwork"}</a>}
    </>}
    {retryAvailable && <button type="button" disabled={busy} onClick={() => void save(true)}>Retry previous submission</button>}
  </div> : null;
  return <section id="rental-checkout" className={styles.useTool} aria-label={`${kind} checkout and return`}>
    <h2>{kind} checkout &amp; return</h2>
    <div className={styles.rentalHeading}><strong role="status">{loaded || !draftId || cancelled ? status : "Loading checkout status"}</strong></div>
    {work.stage === "EVIDENCE_REVIEW" && <p role="status">{work.warnings.join(" ")} Ask a manager to reconcile the custody record before continuing.</p>}
    {!isCancelled && !booking?.checkedOutAt && model?.vehicleReadiness?.noRepairsConfirmed && <p role="status">Rental readiness confirmed for this deal.</p>}
    {!booking && Boolean(model?.agreements.length) && !isCancelled && <p>Checkout paperwork is ready. Confirm whether the vehicle was handed over before recording checkout.</p>}
    {booking && <p>
      Due back {displayTime(booking.expectedReturnAt)}
      {booking.checkedOutAt && ` · Checked out ${displayTime(booking.checkedOutAt)}`}
      {booking.returnedAt && ` · Returned ${displayTime(booking.returnedAt)}`}
      {" · Chicago time"}
    </p>}
    {booking?.status === "CHECKED_OUT" && booking.checkedOutAt && <p className={styles.handoffConfirmation}>Activation saved · {displayTime(booking.checkedOutAt)} Chicago time.</p>}
    {!action && canShowActions && actions.includes("HANDOFF") && !model?.agreements.length && <>
      <p>{model ? "Finalize the signed checkout packet before handing over the vehicle." : "Save the shared customer and vehicle to load checkout requirements."}</p>
      {onNavigate && <div className={styles.rentalSteps}>
        <button type="button" onClick={() => onNavigate("identity")}>Customer &amp; vehicle</button>
        <button type="button" onClick={() => onNavigate("terms")}>Terms &amp; dates</button>
        <button type="button" onClick={() => onNavigate("documents")}>Signed agreement &amp; coverage</button>
      </div>}
    </>}
    <div className={styles.rentalHeading}>
      {canShowActions && actions.filter(choice => (choice !== "CANCEL" || saveState.saved) && !(choice === "COMPLETE" && action === "COMPLETE")).map((choice, index) => <button key={choice} type="button" disabled={busy}
        className={index === 0 ? styles.rentalPrimary : undefined} aria-expanded={action === choice}
        onClick={() => { setIntent({ id: booking?.id, version: booking?.version }); setAction(choice); setReturnPaperwork(false); setValues(emptyFields); setOccurrences({}); setNotice(""); setRetryAvailable(false); }}>{choice === "COMPLETE" && loaner ? "Return condition check" : choice === "COMPLETE" && !model?.packetClosed ? "Review return paperwork" : label(choice)}</button>)}
      <button type="button" disabled={busy || !draftId} onClick={() => void refresh()}>{returnedReview ? "Refresh return status" : "Refresh checkout status"}</button>
    </div>
    {showCondition && draftId && booking && <LoanerReturnCondition key={`${booking.id}:${booking.version}`} draftId={draftId} booking={booking} issue={model?.conditionIssue} busy={busy} onBusy={setBusy}
      onPaperwork={() => setReturnPaperwork(true)} onClose={() => setAction(null)} onRefresh={async () => {
        setAction(null);
        await refresh();
        window.dispatchEvent(new CustomEvent(RENTAL_OPERATIONS_CHANGED, { detail: { draftId } }));
      }} />}
    {action && canShowActions && !showCondition && <form data-rental-operation noValidate ref={form} tabIndex={-1} aria-label={label(action)} onSubmit={event => { event.preventDefault(); void save(); }}>
      {stale && <div role="alert">
        <p>The saved assignment changed. Review its updated status and dates before continuing.</p>
        {intent?.id === booking?.id && actions.includes(action) && <button type="button" disabled={busy} onClick={() => {
          setIntent({ id: booking?.id, version: booking?.version });
          setNotice("");
        }}>Use updated assignment</button>}
      </div>}
      <fieldset disabled={busy} className={styles.fields}>
        <legend>{label(action)}</legend>
        {action === "RESERVE" && timeField("startsAt", "Scheduled pickup (Chicago)", pickupTime)}
        {["HANDOFF", "EXTEND", "RESERVE"].includes(action) && timeField("expectedReturnAt", "Due back (Chicago)", dueTime)}
        {(action === "HANDOFF" || action === "RETURN") && <>
          {timeField("occurredAt", action === "HANDOFF" ? "Actual checkout (Chicago)" : "Actual return (Chicago)")}
          {action === "RETURN" && <button type="button" onClick={() => {
            const instant = new Date(), local = rentalLocalTime(instant);
            const choices = rentalTimeChoices(local);
            const second = choices.length === 2 && instant.getTime() >= choices[1].getTime();
            update("occurredAt", local);
            updateOccurrence("occurredAt", choices.length === 2 ? second ? "second" : "first" : "");
          }}>Use current time</button>}
          <label>Odometer<input id={inputId("odometer")} type="number" min="0" value={values.odometer || (action === "HANDOFF" ? defaults.odometer : "")} onChange={event => update("odometer", event.target.value)} /></label>
          <label>Fuel<input id={inputId("fuel")} value={values.fuel || (action === "HANDOFF" ? defaults.fuel : "")} onChange={event => update("fuel", event.target.value)} /></label>
          <label>Condition<textarea id={inputId("condition")} value={values.condition} onChange={event => update("condition", event.target.value)} /></label>
          <label>{action === "HANDOFF" ? "Driver receiving the vehicle" : "Staff member receiving the vehicle"}<input id={inputId("recipient")} value={values.recipient} onChange={event => update("recipient", event.target.value)} /></label>
          {(action === "RETURN" || historicalHandoff) && <label>{historicalHandoff ? "Dated handoff record" : "Return inspection record reference"}<textarea id={inputId("evidence")} rows={2} placeholder={historicalHandoff ? "Example: signed pickup record number and date" : "Example: return inspection report number"} value={values.evidence} onChange={event => update("evidence", event.target.value)} /></label>}
          <label><input id={inputId("keys")} type="checkbox" checked={values.keysVerified} onChange={event => update("keysVerified", event.target.checked)} />Keys verified</label>
        </>}
        {action === "HANDOFF" && <>
          {(model?.insuranceProofs?.length ?? 0) > 1 && <label>Insurance proof verified<select id={inputId("proof")} aria-label="Insurance proof verified" value={values.insuranceDocumentId} onChange={event => update("insuranceDocumentId", event.target.value)}>
            <option value="">Choose the proof you verified</option>
            {model?.insuranceProofs?.map(proof => <option key={proof.id} value={proof.id}>{proof.fileName}</option>)}
          </select></label>}
          {timeField("insuranceValidUntil", "Coverage ends (Chicago)")}
          <p>Use the end time on the accepted insurance proof. It must cover the {kind.toLowerCase()} through the due-back time.</p>
          <label><input id={inputId("insurance-verified")} type="checkbox" checked={values.insuranceVerified} onChange={event => update("insuranceVerified", event.target.checked)} />Insurance verified for this customer and vehicle</label>
          <label><input id={inputId("driver")} type="checkbox" checked={values.driverVerified} onChange={event => update("driverVerified", event.target.checked)} />Driver verified</label>
          {needsHistoricalHandoff && (model?.canManageExceptions
            ? <label><input type="checkbox" checked={values.historicalHandoff} onChange={event => update("historicalHandoff", event.target.checked)} />Confirm checkout more than 24 hours ago from a dated record</label>
            : <p>Ask a manager to record checkout from more than 24 hours ago.</p>)}
        </>}
        {action === "COMPLETE" && <>
          {loaner && <button type="button" onClick={() => setReturnPaperwork(false)}>Back to condition check</button>}
          <p>Vehicle return recorded. {model?.packetClosed ? "Confirm inspection and settlement to close this assignment." : "The assignment remains open until the return paperwork is finalized."}</p>
          {model?.packetClosed && <label><input type="checkbox" checked={values.inspected} onChange={event => update("inspected", event.target.checked)} />Return inspection complete</label>}
          {model?.packetClosed && conditionIssue && model.canManageExceptions && <label><input type="checkbox" checked={values.conditionIssueResolved}
            onChange={event => update("conditionIssueResolved", event.target.checked)} />Condition issue resolved and vehicle is safe to release</label>}
          {model?.packetClosed && model.settlementReceiptReference && <p>Settlement or no-charge receipt on file{model.settlementReceiptLabel && ` · ${model.settlementReceiptLabel}`}</p>}
          {model?.packetClosed && model.settlementReceiptOnFile && !model.settlementReceiptReference && <label>Settlement or no-charge record reference<input value={values.settlementReference} onChange={event => update("settlementReference", event.target.value)} /></label>}
          {model?.packetClosed && !model.settlementReceiptOnFile && returnJacketId &&
            <a href={`${dealDocumentHref(returnJacketId)}#paperwork-checklist`} target="_blank" rel="noreferrer">Open the exact return packet</a>}
          {model?.packetClosed && !model.settlementReceiptOnFile && model.canManageExceptions && <details>
            <summary>Manager settlement exception</summary>
            <label><input type="checkbox" checked={values.settlementException} onChange={event => update("settlementException", event.target.checked)} />Authorize settlement exception</label>
            {usingSettlementException && <label>Exception reason<input required maxLength={500} value={values.reason} onChange={event => update("reason", event.target.value)} /></label>}
          </details>}
        </>}
        {action === "CANCEL" && <label><input type="checkbox" checked={values.noHandoffConfirmed} onChange={event => update("noHandoffConfirmed", event.target.checked)} />I confirmed the vehicle was never handed over</label>}
        {action !== "COMPLETE" && (action !== "HANDOFF" || historicalHandoff) && <label>{historicalHandoff ? "Why checkout is being recorded late" : action === "RETURN" ? "Return note (optional)" : "Reason"}<input required={action !== "RETURN"} maxLength={500} value={values.reason} onChange={event => update("reason", event.target.value)} /></label>}
      </fieldset>
      {action === "COMPLETE" && !model?.packetClosed && returnJacketId && !stale && <RentalReturnChecklist
        key={returnJacketId} jacketId={returnJacketId} busy={busy} onBusy={setBusy}
        onFinalized={() => refresh(true)} />}
      {action === "COMPLETE" && completionBlockers.length > 0 && <div className={styles.checkoutBlocked} role="status">
        <strong>Before you can complete</strong><ul>{completionBlockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul>
      </div>}
      {action === "RETURN" && returnCorrections.length > 0 && <details>
        <summary>{returnCorrections.length} return {returnCorrections.length === 1 ? "detail" : "details"} still needed</summary>
        <ul>{returnCorrections.map(([message, id]) => <li key={id}><button type="button" onClick={() => focusCheckoutField(id)}>{message}</button></li>)}</ul>
      </details>}
      {checkoutBlocked && <div className={styles.checkoutBlocked}>
        <div role="status"><strong>Checkout pending</strong><ul>{checkoutBlockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul></div>
        {!model?.vehicleId && onNavigate && <button className={styles.rentalPrimary} type="button" onClick={() => onNavigate("identity")}>Review customer and vehicle</button>}
        {vehicleConflict && onNavigate && <RentalVehicleConflictActions conflict={model?.conflictingAssignment} onChooseVehicle={() => onNavigate("identity")} />}
        {!vehicleConflict && model?.vehicleId && model.vehicleReadiness?.eligible === false && !readinessReview && <p><a className={styles.rentalPrimary} target="_blank" rel="noopener noreferrer" href={model.vehicleReadiness.inventoryUnitId ? `/vehicles/registry?vehicleId=${encodeURIComponent(model.vehicleId)}` : `/prototype/inventory-intake?vehicleId=${encodeURIComponent(model.vehicleId)}`}>{model.vehicleReadiness.inventoryUnitId ? "Review vehicle in Vehicle Registry" : "Open Inventory Intake for this vehicle"}</a></p>}
        {model?.vehicleId && !model.agreements.length && (model.agreementHref
          ? <button type="button" className={styles.rentalPrimary} aria-expanded={packetChecklist} aria-controls={checklistId} onClick={() => {
            setPacketChecklist(true);
            window.requestAnimationFrame(() => focusCheckoutField(checklistId));
          }}>Review &amp; finalize checkout packet</button>
          : (onPrepareCheckoutPacket || onNavigate) && <button type="button" className={styles.rentalPrimary} onClick={onPrepareCheckoutPacket ?? (() => onNavigate?.("documents"))}>Prepare checkout packet</button>)}
      </div>}
      {action === "HANDOFF" && packetChecklist && model?.agreementHref && !model.agreements.length && <RentalPacketChecklist
        id={checklistId} href={model.agreementHref} busy={busy} canFinalize={Boolean(model.vehicleReadiness?.eligible) && !stale && !retryAvailable}
        onFinalize={review => void finalizePacket(review)} onClose={() => setPacketChecklist(false)} refreshKey={packetRefresh}
        activationFeedback={activationFeedback} activationFeedbackId={feedbackId} coverageBlocked={coverageBlocked}
      />}
      {(action === "HANDOFF" || action === "RESERVE") && readinessReview && <fieldset>
        <legend>Ready to rent without repairs</legend>
        <label><input type="checkbox" disabled={busy} checked={readinessConfirmation === readinessKey} onChange={event => setReadinessConfirmation(event.target.checked ? readinessKey : "")} />The vehicle is on site, safe to rent, and needs no repairs.</label>
        <button className={styles.rentalPrimary} type="button" disabled={busy || readinessConfirmation !== readinessKey} onClick={() => void confirmReadiness()}>Confirm ready to rent</button>
      </fieldset>}
      {notice && !handoffForm && <p role="alert">{notice}</p>}
      {handoffAvailable && <fieldset id={handoffStepId} tabIndex={-1} disabled={busy} className={styles.checkoutChecklist}>
        <legend>Physical handoff</legend>
        <p role="status">{readyToHandOff ? "Ready for handoff. Give the verified driver the vehicle and keys." : "Checkout packet finalized. Verify the checkout details and coverage above before releasing the vehicle."}</p>
        <p>Once the driver receives the vehicle and keys, record the actual checkout time and confirm the handoff to activate.</p>
        <button type="button" onClick={() => focusCheckoutField(checkoutTimeId)}>Review actual checkout time</button>
        <label><input id={handoffId} type="checkbox" checked={values.physicalHandover} onChange={event => update("physicalHandover", event.target.checked)} />Vehicle physically handed over</label>
      </fieldset>}
      {(!packetChecklist || !checkoutBlocked) && activationFeedback}
      {!checkoutBlocked && vehicleConflict && onNavigate && <RentalVehicleConflictActions conflict={model?.conflictingAssignment} onChooseVehicle={() => onNavigate("identity")} />}
      {handoffAvailable && handoffCorrections.length > 0 && <div className={styles.checkoutBlocked}>
        <strong>To activate</strong>
        <ul aria-label="Items to complete before activation">{handoffCorrections.map(([message, id]) => <li key={id}><button type="button" onClick={() => focusCheckoutField(id)}>{message}</button></li>)}</ul>
      </div>}
      {!checkoutBlocked && (action !== "COMPLETE" || model?.packetClosed) && <button type="submit" className={handoffForm && coverageBlocked ? undefined : styles.rentalPrimary} aria-describedby={handoffForm ? feedbackId : undefined} disabled={busy || !actions.includes(action) || stale || handoffForm && retryAvailable}>
        {busy ? "Saving…" : action === "HANDOFF" ? `Activate ${kind}` : action === "EXTEND" ? "Save new due-back time" : action === "CANCEL" ? "Confirm cancellation" : label(action)}
      </button>}
      {handoffForm && <button type="button" disabled={busy || saveState.busy || stale} onClick={() => void saveCheckoutDraft()}>Save checkout draft</button>}
      {retryAvailable && !handoffForm && <button type="button" disabled={busy} onClick={() => void save(true)}>Retry previous submission</button>}
      <button type="button" disabled={busy} onClick={() => setAction(null)}>Close form</button>
      {handoffForm && checkoutSaveMessage && <p role="status">{checkoutSaveMessage}</p>}
    </form>}
    {notice && (!action || !canShowActions) && <p role="status">{notice}</p>}
    {original && <a href={original}>Open original deal or agreement</a>}
    {Boolean(model?.events.length) && <details><summary>Assignment history</summary>
      <ul>{model?.events.map(event => <li key={event.id}>{event.action} · {displayTime(event.occurredAt)}</li>)}</ul>
    </details>}
  </section>;
}
