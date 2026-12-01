"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Camera,
  Crop,
  CheckCircle2,
  FileText,
  IdCard,
  RotateCcw,
  ScanBarcode,
  Send,
  UploadCloud,
  X
} from "lucide-react";

import styles from "./mobile-capture-tool.module.css";
import { idFromBarcode, vinFromBarcode } from "./barcode-review";
import { BarcodeScanner } from "./barcode-scanner";
import { PhotoCamera } from "./photo-camera";
import { photoReviewHints } from "./document-image";
import { DocumentScanner } from "./document-scanner";
import { IdFrontCapture } from "./id-front-capture";
import type { FrontIdFields } from "./id-capture-fields";
import { BUSINESS_CARD_INBOX_HREF, captureReturnHref, captureToolFromQuery, MOBILE_HOME_HREF } from "./capture-navigation";
import { MobileCustomerIntake } from "./mobile-customer-intake";
import { customerFieldsFromBarcode } from "./mobile-intake-utils";

import { CaptureDestinationPicker } from "./capture-destination-picker";
import { archiveFileHref, archiveKindLabel, captureBatchLimit, captureByteLimit, captureFileError, captureKinds, captureMimeTypes, type ArchiveKind, type ArchiveTarget } from "./capture-archive-contract";
import { printCapture } from "./print-capture";
import archiveStyles from "./capture-archive.module.css";

type CaptureKindKey = ArchiveKind | "AUTO";
type CaptureMode = "READY" | "CAMERA" | "PREVIEW" | "SENT";
type CaptureIntent = "PHOTO" | "BARCODE" | "DOCUMENT";
type BarcodeResult = { format: string; value: string };
type BatchFile = { id: string; file: File; kind: ArchiveKind; description: string; original?: File; beforeRetake?: { file: File; original?: File } };
type Receipt = { batchId: string; items: { id: string; fileName: string; kind: ArchiveKind; contentType: string }[] };

function BatchPreview({ file, showHints }: { file: File; showHints: boolean }) {
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const [hints, setHints] = useState<string[]>([]);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    let active = true;
    const timer = window.setTimeout(() => {
      setPreview({ file, url });
      setHints([]);
      setZoomed(false);
      if (!showHints) return;
      const image = new Image();
      image.src = url;
      void image.decode().then(() => {
        if (!active) return;
        const scale = Math.min(1, 240 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) return;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        setHints(photoReviewHints(context.getImageData(0, 0, canvas.width, canvas.height)));
      }).catch(() => { /* Visual review remains available if analysis fails. */ });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); URL.revokeObjectURL(url); };
  }, [file, showHints]);

  if (preview?.file !== file) return null;
  if (file.type === "application/pdf") return <a href={preview.url} target="_blank" rel="noreferrer">Open PDF for final review</a>;
  return <>
    <div className={archiveStyles.previewFrame} data-zoomed={zoomed} tabIndex={zoomed ? 0 : undefined} aria-label={zoomed ? "Scrollable zoomed photo" : undefined}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={preview.url} alt={`Preview of ${file.name}`} />
    </div>
    <div className={archiveStyles.actions}><button type="button" aria-pressed={zoomed} onClick={() => setZoomed(value => !value)}>{zoomed ? "Fit photo" : "Zoom photo"}</button></div>
    {showHints && hints.length > 0 && <ul className={archiveStyles.photoHints} aria-label="Photo quality suggestions">{hints.map(hint => <li key={hint}>{hint}</li>)}</ul>}
  </>;
}

function canAlign(item: BatchFile) {
  return (item.kind === "PHOTO" || item.kind === "BUSINESS_CARD") && item.file.type.startsWith("image/");
}

export function MobileCaptureTool({ canPrintId = false }: { canPrintId?: boolean }) {
  const searchParams = useSearchParams();
  // A destination switch must never carry a preview or unsent files into another customer's session.
  const session = JSON.stringify([searchParams.get("requireDestination"), searchParams.get("destination"), searchParams.get("ownerId"), searchParams.get("dealId")]);
  return <MobileCaptureSession key={session} canPrintId={canPrintId} searchParams={searchParams} />;
}

function MobileCaptureSession({ canPrintId, searchParams }: { canPrintId: boolean; searchParams: ReturnType<typeof useSearchParams> }) {
  const [customerDraft, setCustomerDraft] = useState<FrontIdFields | null>(null);
  const [customerIntakeOpen, setCustomerIntakeOpen] = useState(false);
  const [idMismatch, setIdMismatch] = useState(false);
  const [unreadIdBack, setUnreadIdBack] = useState(false);
  const requestedDestination = searchParams.get("destination");
  const requestedKind = searchParams.get("kind");
  const requestedTool = searchParams.get("tool");
  const [destination, setDestination] = useState<ArchiveTarget | null>(null);
  const [resolving, setResolving] = useState(() => Boolean(searchParams.get("ownerId") && ["CUSTOMER", "VEHICLE", "QUICK_UPDATE"].includes(requestedDestination ?? "")));
  const [captureKind, setCaptureKind] = useState<CaptureKindKey>(() => requestedKind === "BUSINESS_CARD" || requestedKind === "ID" ? requestedKind : "AUTO");
  const [batch, setBatch] = useState<BatchFile[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [photoEdit, setPhotoEdit] = useState<{ id: string; action: "crop" | "retake" } | null>(null);
  const photoEditFocus = useRef<HTMLButtonElement | null>(null);
  const editingPhoto = photoEdit ? batch.find(item => item.id === photoEdit.id && canAlign(item)) : undefined;
  const batchKey = useRef("");
  const sending = useRef(false);
  const userSelected = useRef(false);
  const [mode, setMode] = useState<CaptureMode>("READY");
  const [activeIntent, setActiveIntent] = useState<CaptureIntent>("PHOTO");
  const [notice, setNotice] = useState("Choose Photo or Barcode Scan to start capture.");
  const [busy, setBusy] = useState(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [capturedImageUrl, setCapturedImageUrl] = useState("");
  const [capturedFile, setCapturedFile] = useState<File | null>(null);
  const [knownIdPhoto, setKnownIdPhoto] = useState(false);
  const [barcode, setBarcode] = useState<BarcodeResult | null>(null);
  const [barcodeNotice, setBarcodeNotice] = useState("");
  const [readingBarcode, setReadingBarcode] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [documentScannerOpen, setDocumentScannerOpen] = useState(false);
  const [frontScannerOpen, setFrontScannerOpen] = useState(false);
  const [reviewedIdFields, setReviewedIdFields] = useState<FrontIdFields | null>(null);
  const [result, setResult] = useState<Receipt | null>(null);
  const [savedLocation, setSavedLocation] = useState("");
  const [savedTarget, setSavedTarget] = useState<ArchiveTarget | null>(null);
  const archiveDestination = batch.length > 0 && batch.every(item => item.kind === "BUSINESS_CARD") ? "Business Cards inbox" : "Capture Archive";
  const saveLabel = destination ? `Save to ${destination.label}` : `Save to ${archiveDestination}`;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const barcodeRequest = useRef(0);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const returnTo = searchParams.get("returnTo");
  const requestedOwnerId = searchParams.get("ownerId");
  const dealId = searchParams.get("dealId");
  const recordScoped = searchParams.get("requireDestination") === "1" || Boolean(dealId);
  const vehicleScoped = recordScoped && requestedDestination === "VEHICLE" && !dealId;
  const recordLabel = vehicleScoped ? "vehicle" : "customer";
  const recordReady = destination?.type === (vehicleScoped ? "VEHICLE" : "CUSTOMER") && destination.id === requestedOwnerId && destination.type === requestedDestination;
  const recordBlocked = recordScoped && (!recordReady || resolving);
  const [lookupAttempt, setLookupAttempt] = useState(0);

  useEffect(() => {
    const tool = captureToolFromQuery(requestedTool);
    if (!tool || recordBlocked || (vehicleScoped && tool.kind === "ID")) return;
    const timer = window.setTimeout(() => {
      setCaptureKind(tool.kind);
      if (tool.key === "document") { setActiveIntent("DOCUMENT"); setDocumentScannerOpen(true); }
      else if (tool.key === "id-front") { setActiveIntent("DOCUMENT"); setFrontScannerOpen(true); }
      else if (tool.key === "barcode" || tool.key === "id-barcode") { setActiveIntent("BARCODE"); setScannerOpen(true); }
      else { setActiveIntent("PHOTO"); setMode("CAMERA"); }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [requestedTool, recordBlocked, vehicleScoped]);

  useEffect(() => {
    if (!requestedOwnerId || !["CUSTOMER", "VEHICLE", "QUICK_UPDATE"].includes(requestedDestination ?? "")) return;
    const controller = new AbortController();
    void fetch(`/api/capture-archive?${new URLSearchParams({ lookup: "1", type: requestedDestination!, id: requestedOwnerId, ...(dealId ? { dealId } : {}) })}`, { signal: controller.signal })
      .then(async response => {
        const data = await response.json();
        if (controller.signal.aborted || userSelected.current) return;
        if (!response.ok || !data.items?.[0]) throw new Error(data.error ?? "The requested destination is unavailable.");
        setDestination(data.items[0]);
      }).catch(error => {
        if (!controller.signal.aborted && !userSelected.current) setNotice(recordScoped ? `Could not verify this ${recordLabel}. Retry or go back to the record.` : error instanceof Error ? error.message : "Choose a destination or send to the archive.");
      }).finally(() => { if (!controller.signal.aborted) setResolving(false); });
    return () => controller.abort();
  }, [requestedDestination, requestedOwnerId, recordScoped, recordLabel, dealId, lookupAttempt]);

  useEffect(() => {
    if (!batch.length && !capturedFile) return;
    function protect(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [batch.length, capturedFile]);

  useEffect(() => () => {
    if (capturedImageUrl) URL.revokeObjectURL(capturedImageUrl);
  }, [capturedImageUrl]);

  useEffect(() => {
    if (mode !== "PREVIEW") return;
    const dialog = previewDialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    return () => { dialog?.close(); if (previous?.isConnected) previous.focus(); };
  }, [mode]);

  function clearFileInputs() {
    if (fileUploadRef.current) fileUploadRef.current.value = "";
  }

  function resetCapturedImage() {
    barcodeRequest.current += 1;
    setReadingBarcode(false);
    setIdMismatch(false);
    setUnreadIdBack(false);
    setReviewedIdFields(null);
    if (capturedImageUrl) URL.revokeObjectURL(capturedImageUrl);
    setCapturedImageUrl("");
    setCapturedFile(null);
    setBarcode(null);
    setKnownIdPhoto(false);
    setBarcodeNotice("");
  }

  async function readBarcode(file = capturedFile) {
    if (!file?.type.startsWith("image/") || readingBarcode) return;
    const request = ++barcodeRequest.current;
    setReadingBarcode(true);
    setBarcodeNotice("Reading barcode...");
    try {
      const bitmap = await createImageBitmap(file);
      if (request !== barcodeRequest.current) { bitmap.close(); return; }
      const canvas = canvasRef.current;
      if (!canvas) { bitmap.close(); return; }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { BarcodeFormat, BrowserMultiFormatReader, BrowserPDF417Reader } = await import("@zxing/browser");
      if (request !== barcodeRequest.current) return;
      let result;
      try {
        result = (captureKind === "ID" ? new BrowserPDF417Reader() : new BrowserMultiFormatReader()).decodeFromCanvas(canvas);
      } catch {
        if (captureKind !== "ID") result = new BrowserPDF417Reader().decodeFromCanvas(canvas);
      }
      if (!result) { setBarcodeNotice("No barcode found. Retake with the barcode sharp and fully in frame."); return; }
      const decoded = { format: BarcodeFormat[result.getBarcodeFormat()], value: result.getText() };
      if (decoded.format === "PDF_417" && idFromBarcode(decoded.value)) setKnownIdPhoto(true);
      setBarcode(decoded);
      setBarcodeNotice("Barcode read. Confirm it against the physical document before using it.");
    } catch {
      if (request === barcodeRequest.current) setBarcodeNotice("No barcode found. Retake with the barcode sharp and fully in frame.");
    } finally {
      if (request === barcodeRequest.current) setReadingBarcode(false);
    }
  }

  const scannedVin = barcode ? vinFromBarcode(barcode.value) : null;
  const idFields = barcode && (captureKind === "ID" || barcode.format === "PDF_417") ? idFromBarcode(barcode.value) : null;

  async function copyIdNumber() {
    if (!idFields?.number) return;
    try {
      await navigator.clipboard.writeText(idFields.number);
      setBarcodeNotice("ID number copied for the intake form.");
    } catch {
      setBarcodeNotice("Copy is unavailable here. Enter the ID number from the card.");
    }
  }

  async function copyBarcode() {
    if (!barcode) return;
    try {
      await navigator.clipboard.writeText(barcode.value);
      setBarcodeNotice("Barcode value copied for the update.");
    } catch {
      setBarcodeNotice("Copy is unavailable here. Read the value from the label.");
    }
  }

  function previewPhoto(file: File) {
    const error = captureFileError(file);
    if (error) return error;
    resetCapturedImage();
    setCapturedFile(file);
    setCapturedImageUrl(URL.createObjectURL(file));
    setMode("PREVIEW");
    setNotice("Photo captured. Review it before adding it to the batch.");
    return "";
  }

  function startPhotoCapture(kind: "PHOTO" | "BUSINESS_CARD" = "PHOTO") {
    setCaptureKind(kind);
    setActiveIntent("PHOTO");
    setResult(null);
    setMode("CAMERA");
  }

  function startBarcodeCapture() {
    if (captureKind === "ID") setCaptureKind("AUTO");
    setActiveIntent("BARCODE");
    setScannerOpen(true);
  }

  function startDocumentCapture() {
    setCaptureKind("DOCUMENT");
    setActiveIntent("DOCUMENT");
    setDocumentScannerOpen(true);
  }

  function retake() {
    resetCapturedImage();
    clearFileInputs();
    if (activeIntent === "DOCUMENT" && captureKind === "ID") { setMode("READY"); setFrontScannerOpen(true); }
    else if (activeIntent === "DOCUMENT") { setMode("READY"); setDocumentScannerOpen(true); }
    else if (activeIntent === "BARCODE") { setMode("READY"); setScannerOpen(true); }
    else startPhotoCapture(captureKind === "BUSINESS_CARD" ? "BUSINESS_CARD" : "PHOTO");
  }

  function cancelPreview() {
    if (busy) return;
    resetCapturedImage();
    clearFileInputs();
    setMode("READY");
    setNotice("Capture canceled.");
  }

  function addFiles(files: File[], kind?: ArchiveKind, description = "") {
    if (!files.length) return false;
    const error = files.map(captureFileError).find(Boolean);
    if (error || batch.length + files.length > captureBatchLimit ||
      [...batch.map(item => item.file), ...files].reduce((total, file) => total + file.size, 0) > captureByteLimit) {
      setNotice(error || "Use up to 12 files totaling 25 MB per batch. Remove a file or send this batch first.");
      return false;
    }
    if (kind === "BUSINESS_CARD" && files.some(file => !file.type.startsWith("image/"))) {
      setNotice("Choose a JPEG, PNG, or WebP business-card image.");
      return false;
    }
    setBatch(current => [...current, ...files.map(file => ({
      file, kind: kind ?? (file.type === "application/pdf" ? "DOCUMENT" : "PHOTO"), id: crypto.randomUUID(), description
    }))]);
    setReviewing(false);
    setMode("READY");
    setNotice(`${files.length === 1 ? "File" : `${files.length} files`} added. Add another or review the batch.`);
    return true;
  }

  const previewKind: ArchiveKind = captureKind === "ID" || knownIdPhoto || idFields ? "ID" : captureKind === "BUSINESS_CARD" ? "BUSINESS_CARD" :
    capturedFile?.type === "application/pdf" ? "DOCUMENT" : "PHOTO";

  function closePhotoEdit() {
    setPhotoEdit(null);
    const trigger = photoEditFocus.current;
    photoEditFocus.current = null;
    window.requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus(); });
  }

  function replaceBatchPhoto(item: BatchFile, file: File, action: "crop" | "retake" | "restore" | "undo-retake") {
    if (busy || !canAlign(item)) return "This photo cannot be changed right now.";
    const error = captureFileError(file);
    if (error || !file.type.startsWith("image/")) return error || "Choose a supported photo.";
    if (file.size + batch.reduce((total, row) => total + (row.id === item.id ? 0 : row.file.size), 0) > captureByteLimit) return "This photo would take the batch over 25 MB. Choose a smaller photo or split the batch.";
    if (file !== item.file) {
      setBatch(items => items.map(row => row.id === item.id ? {
        ...row, file,
        original: action === "crop" ? row.original ?? row.file : action === "undo-retake" ? row.beforeRetake?.original : undefined,
        beforeRetake: action === "retake" ? { file: row.file, original: row.original } : action === "undo-retake" ? undefined : row.beforeRetake,
      } : row));
    }
    setNotice(action === "crop" ? "Crop applied. Review the updated photo before saving." : action === "retake" ? "Photo replaced. Review the new photo before saving." : action === "undo-retake" ? "Previous photo restored." : "Original photo restored.");
    return "";
  }

  function addCurrent() {
    const description = idMismatch ? "ID front/back mismatch. Manual review required." : unreadIdBack ? "Back photo kept. Barcode unread. Manual review required." : "";
    if (!capturedFile || !addFiles([capturedFile], previewKind, description)) return;
    resetCapturedImage();
    clearFileInputs();
  }

  async function sendCapture() {
    if (!reviewing || photoEdit || !batch.length || sending.current || resolving || recordBlocked) return;
    sending.current = true;
    setSaveConflict(false);
    setBusy(true);
    setNotice(`Saving to ${destination?.label ?? archiveDestination}…`);
    if (!batchKey.current) batchKey.current = crypto.randomUUID();
    try {
      const form = new FormData();
      form.append("manifest", JSON.stringify({
        key: batchKey.current, destination,
        ...(recordScoped ? vehicleScoped ? { requiredVehicleId: requestedOwnerId } : { requiredCustomerId: requestedOwnerId } : {}),
        ...(dealId ? { requiredDealId: dealId } : {}),
        items: batch.map(({ kind, description }) => ({ kind, description }))
      }));
      batch.forEach(item => form.append("file", item.file));
      const response = await fetch("/api/capture-archive", { method: "POST", body: form });
      const body = await response.json();
      if (response.status === 409) setSaveConflict(true);
      if (!response.ok) throw new Error(recordScoped && response.status === 403
        ? `This ${recordLabel} can no longer receive files with your access. Nothing was sent. Your batch is still here.`
        : body.error ?? "The batch could not be sent.");
      setResult(body);
      setSavedLocation(""); setSavedTarget(null);
      setBatch([]);
      batchKey.current = "";
      setReviewing(false);
        setMode("SENT");
      setNotice("Files saved. Open the saved batch to check filing.");
      // Confirm the current filing with a fresh, access-checked read. A retry may
      // return a saved batch that was refiled after the initial request.
      try {
        const check = await fetch(`/api/capture-archive?batch=${encodeURIComponent(body.batchId)}`, { cache: "no-store" });
        if (check.ok) {
          const { items } = await check.json() as { items: { id: string; destination: ArchiveTarget | null; originalAvailable: boolean }[] };
          const matches = items.filter(item => item.originalAvailable && (body as Receipt).items.some(saved => saved.id === item.id));
          if (matches.length && matches.length === (body as Receipt).items.length) {
            const first = matches[0].destination;
            if (matches.every(item => item.destination?.type === first?.type && item.destination?.id === first?.id)) {
              setSavedTarget(first);
              setSavedLocation(first?.label ?? archiveDestination);
            }
          }
        }
      } catch { /* The upload is durable even when the receipt lookup is unavailable. */ }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not send the batch. Your files are still here.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function printBeforeSending(file: File) {
    void printCapture(file, file.type).catch(error => setNotice(error.message));
  }

  if (customerIntakeOpen) return <MobileCustomerIntake initialFields={customerDraft ?? undefined} onSaved={() => setCustomerDraft(null)} onCancel={() => { if (window.confirm("Leave customer entry and return to capture? Any unsaved details will be discarded.")) { setCustomerDraft(null); setCustomerIntakeOpen(false); } }} />;

  return (
    <main className={styles.page} aria-labelledby="mobile-capture-title" inert={Boolean(editingPhoto)}>
      <Link href="/capture/documents">Read receipts, sales packets, titles, parts, transport and warranty documents</Link>
      <header className={styles.header}>
        {recordScoped
          ? <a href={captureReturnHref(returnTo)}>{dealId ? "Back to deal" : `Back to ${recordLabel}`}</a>
          : <Link href={captureReturnHref(returnTo)}>Back</Link>}
        <Link href={MOBILE_HOME_HREF}>Mobile home</Link>
      </header>

      <section className={styles.hero}>
        <div>
          <span><Camera size={16} /> Capture</span>
          <h1 id="mobile-capture-title">Scan or capture</h1>
        </div>
        <p aria-live="polite">{notice}</p>
      </section>

      <nav className={archiveStyles.actions} aria-label="Capture destinations">
        <Link href="/capture/archive">Capture Archive</Link>
        <Link href={BUSINESS_CARD_INBOX_HREF}>Business Cards inbox</Link>
      </nav>
      {recordScoped ? <section className={archiveStyles.panel} aria-label={vehicleScoped ? "Vehicle filing" : "Customer filing"}>
        {recordBlocked ? <>
          <p role="status">{resolving ? `Checking ${recordLabel} access…` : `The ${recordLabel} is unavailable. Nothing will be sent without the verified record link.`}</p>
          {!resolving && requestedOwnerId && requestedDestination === (vehicleScoped ? "VEHICLE" : "CUSTOMER") && <button type="button" onClick={() => { setResolving(true); setLookupAttempt(attempt => attempt + 1); }}>Retry {recordLabel} lookup</button>}
        </> : <p>Save to <strong>{destination?.label}</strong>. {vehicleScoped ? "Files stay with this vehicle." : dealId ? "These are shared customer files, not signed deal paperwork." : "Files stay with this customer and can be opened from linked deals."}</p>}
        {!recordBlocked && !vehicleScoped && !canPrintId && <p>You can collect an ID, but only authorized staff can open it after saving.</p>}
      </section> : <CaptureDestinationPicker
        value={destination} disabled={busy || resolving}
        initialType={requestedDestination === "CUSTOMER" || requestedDestination === "VEHICLE" ? requestedDestination : undefined}
        onChange={value => { userSelected.current = true; setDestination(value); }}
      />}

      {!recordBlocked && <section aria-busy={busy} className={styles.actions} aria-label="Capture actions">
        <button aria-pressed={activeIntent === "PHOTO" && mode !== "SENT"} disabled={busy} onClick={() => startPhotoCapture()} type="button"><Camera size={20} /> Photo</button>
        <button aria-pressed={activeIntent === "BARCODE" && mode !== "SENT"} disabled={busy} onClick={startBarcodeCapture} type="button"><ScanBarcode size={20} /> Scan barcode / QR</button>
        {!vehicleScoped && <>
          <button disabled={busy} onClick={() => { setCaptureKind("ID"); setActiveIntent("BARCODE"); setScannerOpen(true); }} type="button"><IdCard size={20} /> Scan ID barcode</button>
          <button disabled={busy} onClick={() => { setCaptureKind("ID"); setActiveIntent("DOCUMENT"); setFrontScannerOpen(true); }} type="button"><IdCard size={20} /> Capture ID front / back</button>
        </>}
        <button disabled={busy} onClick={startDocumentCapture} type="button"><FileText size={20} /> Scan document</button>
        <button disabled={busy} onClick={() => startPhotoCapture("BUSINESS_CARD")} type="button"><IdCard size={20} /> Capture business card</button>
        <button className={styles.uploadAction} disabled={busy} onClick={() => fileUploadRef.current?.click()} type="button"><UploadCloud size={20} /> Add files</button>
        <input accept={captureMimeTypes.join(",")} disabled={busy} hidden multiple onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          addFiles(files, requestedKind === "BUSINESS_CARD" || (!vehicleScoped && requestedKind === "ID") ? requestedKind : undefined);
        }} ref={fileUploadRef} type="file" />
      </section>}

      {frontScannerOpen ? <IdFrontCapture onClose={() => setFrontScannerOpen(false)} onComplete={(file, fields, mismatch) => {
        resetCapturedImage();
        setIdMismatch(mismatch);
        setReviewedIdFields(fields);
        setCapturedFile(file);
        setCapturedImageUrl(URL.createObjectURL(file));
        setFrontScannerOpen(false);
        setMode("PREVIEW");
        setNotice(recordScoped ? "ID ready. Add it to the customer batch." : "ID ready. Add it to the batch or copy the reviewed details for intake.");
      }} /> : null}

      {documentScannerOpen ? <DocumentScanner onClose={() => setDocumentScannerOpen(false)} onComplete={(file) => {
        resetCapturedImage();
        setCapturedFile(file);
        setCapturedImageUrl(URL.createObjectURL(file));
        setDocumentScannerOpen(false);
        setMode("PREVIEW");
        setNotice("PDF ready. Review it and add it to the batch.");
      }} /> : null}

      {scannerOpen ? <BarcodeScanner idOnly={captureKind === "ID"} onClose={() => setScannerOpen(false)} onUnreadablePhoto={captureKind === "ID" ? image => {
        resetCapturedImage();
        setUnreadIdBack(true);
        setCapturedFile(image);
        setCapturedImageUrl(URL.createObjectURL(image));
        setScannerOpen(false);
        setMode("PREVIEW");
        setNotice("Back photo retained without reading the barcode. Add it for manual review or retake it.");
      } : undefined} onConfirm={(scan, image) => {
        resetCapturedImage();
        setBarcode(scan);
        setBarcodeNotice(captureKind === "ID" ? "ID fields reviewed. Copy the ID number only when needed, or send the captured photo for customer-file review. No customer record has been changed." : "Code confirmed. Use the VIN, copy the value, or send the photo for review.");
        if (image) { setCapturedFile(image); setCapturedImageUrl(URL.createObjectURL(image)); }
        setScannerOpen(false);
        setMode("PREVIEW");
        setNotice("Code ready. Choose what to do next.");
      }} /> : null}

      {mode === "CAMERA" ? <PhotoCamera onClose={() => {
        setMode("READY");
        setNotice("Photo capture canceled.");
      }} {...(captureKind === "BUSINESS_CARD" ? { framing: "business" as const, titleText: "Capture a business card", shutterLabel: "Capture card" } : {})} onPhoto={previewPhoto} /> : null}

      {mode === "PREVIEW" ? createPortal(
        <dialog className={styles.previewOverlay} aria-label="Capture preview" onCancel={event => { event.preventDefault(); cancelPreview(); }} ref={previewDialog}>
          <header>
            <span>{activeIntent === "DOCUMENT" ? "Document review" : activeIntent === "BARCODE" ? "Barcode review" : "Photo review"}</span>
            <strong>Add this item, retake, or cancel</strong>
          </header>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {capturedFile?.type === "application/pdf" ? <iframe src={capturedImageUrl} title="Document PDF preview" style={{ width: "100%", height: "100%", minHeight: 0, border: 0, background: "white" }} /> : capturedImageUrl ? <img alt="Captured scan preview" src={capturedImageUrl} /> : <p>Code ready for review</p>}
          <div className={styles.barcodeReview} aria-live="polite">
            <p role="status">{notice}</p>
            {capturedFile?.type === "application/pdf" ? <a href={capturedImageUrl} target="_blank" rel="noreferrer">Open PDF preview</a> : capturedFile ? <button disabled={readingBarcode || busy} onClick={() => void readBarcode()} type="button">{readingBarcode ? "Reading..." : activeIntent === "BARCODE" ? "Read again" : "Read barcode"}</button> : null}
            {capturedFile && (previewKind !== "ID" || canPrintId) && <button type="button" onClick={() => printBeforeSending(capturedFile)}>Print now</button>}
            {barcodeNotice ? <p>{barcodeNotice}</p> : null}
            {reviewedIdFields ? <><p>Reviewed ID: {reviewedIdFields.fullName || "Name not entered"} · {reviewedIdFields.issuingState || "State not entered"} · ID ending {reviewedIdFields.licenseNumber.slice(-4) || "not entered"}</p><button onClick={async () => { try { await navigator.clipboard.writeText(JSON.stringify(Object.fromEntries((["fullName", "licenseNumber", "issuingState", "dateOfBirth", "expirationDate", "address"] as const).map(key => [key, reviewedIdFields[key]])), null, 2)); setBarcodeNotice("Reviewed fields copied. Paste only into the intended customer intake form."); } catch { setBarcodeNotice("Copy is unavailable in this browser."); } }} type="button">Copy reviewed ID fields</button></> : null}
            {scannedVin && !recordScoped ? <Link href={`/capture/vehicle?vin=${encodeURIComponent(scannedVin)}`}>Decode &amp; add vehicle · {scannedVin}</Link> : null}
            {!recordScoped && (reviewedIdFields || idFields) ? <button disabled={idMismatch} type="button" onClick={() => { const draft = reviewedIdFields ?? (barcode ? customerFieldsFromBarcode(barcode.value) : null); if (draft) { setCustomerDraft(draft); setCustomerIntakeOpen(true); resetCapturedImage(); setMode("READY"); } }}>Add customer · enter phone &amp; email</button> : null}
            {idMismatch ? <p>{recordScoped ? "The front and back do not match. Retake the ID or keep it for manual review." : "Resolve the front/back mismatch before creating a customer from this capture. Retake the ID or use manual customer entry."}</p> : null}
            {idFields?.number ? <p>ID: {idFields.name || "Name unavailable"} · {idFields.state || "State unavailable"} · ending {idFields.number.slice(-4)}</p> : null}
            {idFields?.number ? <button onClick={() => void copyIdNumber()} type="button">Copy ID number</button> : null}
            {barcode && !scannedVin && !idFields?.number && barcode.format !== "PDF_417" ? <><p>{barcode.format}: {barcode.value.slice(0, 80)}</p><button onClick={() => void copyBarcode()} type="button">Copy barcode</button></> : null}
            {barcode?.format === "PDF_417" && !idFields?.number ? <p>PDF417 read. Review the captured ID photo to confirm its details.</p> : null}
          </div>
          <footer>
            {vehicleScoped && previewKind === "ID" && <p>Save IDs from the customer record, not the vehicle record.</p>}
            <p>{destination ? `Current destination: ${destination.label}.` : recordScoped ? `Verify the ${recordLabel} before saving.` : `Current destination: ${previewKind === "BUSINESS_CARD" ? "Business Cards inbox" : "Capture Archive"} (unfiled unless you choose a record).`}</p>
            <button disabled={busy || !capturedFile || (vehicleScoped && previewKind === "ID")} onClick={addCurrent} type="button"><Send size={20} /> Add to batch</button>
            <button disabled={busy} onClick={retake} type="button"><RotateCcw size={20} /> Retake</button>
            <button disabled={busy} onClick={cancelPreview} type="button"><X size={20} /> Cancel</button>
          </footer>
        </dialog>, document.body
      ) : null}

      {!!batch.length && <section className={archiveStyles.panel} aria-label="Capture batch">
        <h2>{reviewing ? "Review batch" : "Current batch"} · {batch.length} {batch.length === 1 ? "file" : "files"}</h2>
        <p>{destination ? `Save the versions shown below to ${destination.label} and the archive.` : recordScoped ? `A verified ${recordLabel} is required before saving.` : `Unfiled files will go to the ${archiveDestination}. Choose a customer or vehicle above to file them directly.`}</p>
        <ul className={archiveStyles.items}>{batch.map((item, index) => <li className={archiveStyles.item} key={item.id}>
          <strong>{index + 1}. {item.file.name} · {archiveKindLabel[item.kind]}</strong>
          {reviewing && (item.kind === "ID" ? <details><summary>Review ID image</summary><BatchPreview file={item.file} showHints={false} /></details> :
            <BatchPreview file={item.file} showHints={canAlign(item)} />)}
          {reviewing && canAlign(item) && <div className={archiveStyles.actions}>
              <button type="button" disabled={busy || Boolean(photoEdit)} onClick={event => { photoEditFocus.current = event.currentTarget; setPhotoEdit({ id: item.id, action: "crop" }); }}><Crop size={18} /> Crop and align</button>
              <button data-retake type="button" disabled={busy || Boolean(photoEdit)} onClick={event => { photoEditFocus.current = event.currentTarget; setPhotoEdit({ id: item.id, action: "retake" }); }}><RotateCcw size={18} /> Retake</button>
              {item.original && <button type="button" disabled={busy || Boolean(photoEdit)} onClick={event => {
                const crop = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>("button");
                const error = replaceBatchPhoto(item, item.original!, "restore");
                if (error) setNotice(error); else crop?.focus();
              }}>Use original photo</button>}
              {item.beforeRetake && <button type="button" disabled={busy || Boolean(photoEdit)} onClick={event => {
                const retake = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>("[data-retake]");
                const error = replaceBatchPhoto(item, item.beforeRetake!.file, "undo-retake");
                if (error) setNotice(error); else retake?.focus();
              }}>Undo retake</button>}
            </div>}
          {reviewing && <><label>File type<select value={item.kind} disabled={busy || item.kind === "ID"} onChange={event => {
            setBatch(items => items.map(row => row.id === item.id ? { ...row, kind: event.target.value as ArchiveKind } : row));
          }}>{captureKinds.filter(kind => !vehicleScoped || kind !== "ID").filter(kind => item.file.type !== "application/pdf" || kind === "DOCUMENT" || kind === "ID").map(kind => <option key={kind} value={kind}>{archiveKindLabel[kind]}</option>)}</select></label>
          <label>{item.kind === "BUSINESS_CARD" ? "Business description (if unclear on card)" : "Description (optional)"}<input value={item.description} maxLength={240} disabled={busy} onChange={event => {
            setBatch(items => items.map(row => row.id === item.id ? { ...row, description: event.target.value } : row));
          }} /></label></>}
          <div className={archiveStyles.actions}>
            {(item.kind !== "ID" || canPrintId) && <button type="button" disabled={busy} onClick={() => printBeforeSending(item.file)}>Print now</button>}
            <button type="button" disabled={busy} onClick={() => { setBatch(items => items.filter(row => row.id !== item.id)); }}>Remove</button>
          </div>
        </li>)}</ul>
        <div className={archiveStyles.actions}>
          {!reviewing ? <button className={archiveStyles.primary} type="button" onClick={() => { setReviewing(true); setNotice("Check each preview and confirm the destination before saving."); }}>Review batch</button> :
            <button className={archiveStyles.primary} type="button" disabled={busy || resolving || recordBlocked || Boolean(photoEdit)} onClick={() => void sendCapture()}>{busy ? "Saving…" : saveLabel}</button>}
        </div>
        {reviewing && <p role="status">{notice}</p>}
        {reviewing && saveConflict && <Link href={archiveDestination === "Business Cards inbox" ? BUSINESS_CARD_INBOX_HREF : "/capture/archive"} target="_blank" rel="noreferrer">Check the archive in a new tab</Link>}
      </section>}
      {editingPhoto && photoEdit?.action === "crop" && <DocumentScanner initialImage={editingPhoto.file} onClose={closePhotoEdit} onImageComplete={file => {
        const error = replaceBatchPhoto(editingPhoto, file, "crop");
        if (error) setNotice(error);
        closePhotoEdit();
      }} />}
      {editingPhoto && photoEdit?.action === "retake" && <PhotoCamera titleText="Retake photo" autoCapture={false} onClose={closePhotoEdit}
        framing={editingPhoto.kind === "BUSINESS_CARD" ? "business" : undefined} onPhoto={file => {
          const error = replaceBatchPhoto(editingPhoto, file, "retake");
          if (!error) closePhotoEdit();
          return error;
        }} />}
      {mode === "SENT" && result ? <section className={styles.sentPanel} aria-label="Capture result">
        <CheckCircle2 size={26} /><h2>{result.items.length} {result.items.length === 1 ? "file" : "files"} saved</h2>
        {savedLocation ? <p>Saved to <strong>{savedLocation}</strong>.</p> : <p>Open the saved batch to see where each file is filed.</p>}
        {!canPrintId && result.items.some(item => item.kind === "ID") && <p>ID saved. Only authorized staff can reopen it.</p>}
        <div className={styles.sentActions}>
          <Link href={`/capture/archive?batch=${encodeURIComponent(result.batchId)}`}>Open saved batch</Link>
          <Link href="/capture/archive">Search archive</Link>
          {result.items.some(item => item.kind === "BUSINESS_CARD") && <Link href={BUSINESS_CARD_INBOX_HREF}>Open Business Cards inbox</Link>}
          {savedTarget && <Link href={`/capture/archive?${new URLSearchParams({ ownerType: savedTarget.type, ownerId: savedTarget.id })}`}>Open filed captures</Link>}
          <button type="button" disabled={busy} onClick={() => { setMode("READY"); setResult(null); setNotice("Choose a capture tool to start a new batch."); }}>Capture another</button>
        </div>
        <ul className={archiveStyles.items}>{result.items.filter(item => item.kind !== "ID" || canPrintId).map(item => <li key={item.id}>
          <button type="button" onClick={() => void printCapture(`${archiveFileHref(item.id)}&print=1`, item.contentType).catch(error => setNotice(error.message))}>Print {item.fileName}</button>
        </li>)}</ul>
      </section> : null}

      <canvas ref={canvasRef} />
    </main>
  );
}
