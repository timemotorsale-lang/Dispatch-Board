"use client";

import { useEffect, useRef, useState } from "react";
import { RepairOrderCorrections, type CorrectionKind } from "./repair-order-corrections";
import styles from "./repair-order-corrections.module.css";

const labels: Record<CorrectionKind, string> = {
  vehicle: "Vehicle identity",
  owner: "Responsible staff",
  stage: "Recorded stage / next action",
  target: "Internal RO target",
};

export function CorrectionValue({ kind, value, onEdit }: { kind: CorrectionKind; value: string; onEdit: (kind: CorrectionKind) => void }) {
  const pointerType = useRef("mouse");
  return <button type="button" className={styles.editValue}
    aria-label={`Edit ${labels[kind].toLowerCase()}: ${value}`}
    title={`Double-click to edit ${labels[kind].toLowerCase()}`}
    onPointerDown={event => { pointerType.current = event.pointerType; }}
    onClick={event => { if (event.detail === 0 || pointerType.current !== "mouse") { event.currentTarget.focus({ preventScroll: true }); onEdit(kind); } }}
    onDoubleClick={event => { if (pointerType.current === "mouse") { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); onEdit(kind); } }}>
    {value}
  </button>;
}

export function RepairOrderCorrectionDialog({ repairOrderId, repairOrderNumber, kind, onClose }: { repairOrderId: string; repairOrderNumber: string; kind: CorrectionKind; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    closeButton.current?.focus();
    return () => {
      element?.close();
      if (invoker?.isConnected) invoker.focus();
    };
  }, []);

  const close = () => {
    if (busy || (dirty && !window.confirm("Discard your unsaved changes?"))) return;
    onClose();
  };

  return <dialog ref={dialog} className={styles.editorDialog} aria-labelledby="repair-correction-title"
    data-repair-draft-owner data-repair-form-dirty={dirty || busy ? "true" : undefined} onCancel={event => { event.preventDefault(); close(); }}
    onChangeCapture={() => setDirty(true)}>
    <header className={styles.dialogHeading}>
      <div><h2 id="repair-correction-title">{labels[kind]}</h2><small>{repairOrderNumber}</small></div>
      <button ref={closeButton} type="button" className="button button-secondary" disabled={busy} onClick={close}>Close</button>
    </header>
    <RepairOrderCorrections repairOrderId={repairOrderId} repairOrderNumber={repairOrderNumber} backHref="" kind={kind}
      onBusyChange={setBusy} onSaved={() => setDirty(false)} />
  </dialog>;
}
