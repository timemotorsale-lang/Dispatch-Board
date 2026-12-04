"use client";

import { Activity, ArrowLeft, ChevronDown, ClipboardCheck, Download, ExternalLink, Eye, FileText, LockKeyhole, MessageSquarePlus, PackageCheck, Save, ShieldCheck, Upload, Wallet, X } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useRef, useState } from "react";

import type { VendorPurchaseIntent } from "@/lib/accounting-console/purchases";
import { VendorBilling, type VendorBillingHandle } from "./vendor-billing";
import { VendorInvoiceIntake, type VendorInvoiceIntakeHandle } from "./vendor-invoice-intake";
import { VendorBatchInvoices } from "./vendor-batch-invoices";
import { vendorLinkedWorkLabel } from "@/lib/vendor-readable-references";
import { vendorBatchCloseFields, type BatchCloseDraft, type BatchCloseFields, type BatchReviewedTotals } from "@/lib/vendor-batch-close";

import { vendorBillingInitiallyOpen, vendorNoteLabels, type VendorNoteKind } from "@/lib/vendor-profile-layout";
import layout from "./vendor-profile-layout.module.css";

import type { VendorProfile, VendorProfileReadModel } from "@/server/vendors/vendor-service";

type VendorEditForm = {
  accountReference: string;
  billingExpandedByDefault: boolean | null;
  addressSummary: string;
  category: string;
  name: string;
  notes: string;
  ownerUserId: string;
  primaryContactName: string;
  primaryEmail: string;
  primaryPhone: string;
  status: string;
  websiteOrPortalUrl: string;
};

function formFromVendor(vendor: VendorProfile): VendorEditForm {
  return {
    accountReference: vendor.accountReference ?? "",
    billingExpandedByDefault: vendor.billingExpandedByDefault,
    addressSummary: vendor.addressSummary ?? "",
    category: vendor.category,
    name: vendor.name,
    notes: vendor.notes ?? "",
    ownerUserId: vendor.ownerUser?.id ?? "",
    primaryContactName: vendor.primaryContactName ?? "",
    primaryEmail: vendor.primaryEmail ?? "",
    primaryPhone: vendor.primaryPhone ?? "",
    status: vendor.status,
    websiteOrPortalUrl: vendor.websiteOrPortalUrl ?? ""
  };
}

async function readVendorJson(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof payload.error === "string" ? payload.error : "Vendor action failed.");
  }
  return payload;
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

function defaultDueAt(date: string) {
  return new Date(`${date}T12:00:00`).toISOString();
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMoney(value: number | null) {
  if (value === null) return "Amount TBD";
  return new Intl.NumberFormat([], { currency: "USD", style: "currency" }).format(value);
}

function normalizeWebsiteHref(value: string) {
  const trimmedValue = value.trim();
  if (!trimmedValue) return "";
  if (/^https?:\/\//i.test(trimmedValue)) return trimmedValue;
  return `https://${trimmedValue}`;
}

type ProtectedVendorNote = {
  id: string;
  body: string;
  authorUser: { id: string; name: string; email?: string } | null;
  createdAt: string;
};

type VendorBatchTickets = {
  batch: VendorProfile["invoiceBatches"][number];
  jobs: VendorProfile["workJobs"];
  generatedAt: string;
};

type VendorJobEditForm = {
  amount: string;
  notes: string;
  serviceDate: string;
  vehicleReference: string;
  workDescription: string;
  workType: string;
};

function editFormFromJob(job: VendorProfile["workJobs"][number]): VendorJobEditForm {
  return {
    amount: job.amount === null ? "" : String(job.amount),
    notes: job.notes ?? "",
    serviceDate: job.serviceDate,
    vehicleReference: job.vehicleReference,
    workDescription: job.workDescription ?? "",
    workType: job.workType
  };
}

export function VendorProfilePage({ initialReadModel, purchaseIntent }: { initialReadModel: VendorProfileReadModel; purchaseIntent?: VendorPurchaseIntent }) {
  const [vendor, setVendor] = useState(initialReadModel.vendor);
  const invoiceIntake = useRef<VendorInvoiceIntakeHandle>(null);
  const billing=useRef<VendorBillingHandle>(null);
  const [invoiceRefresh, setInvoiceRefresh] = useState(0);
  const [invoiceIntakeRefresh, setInvoiceIntakeRefresh] = useState(0);
  const [form, setForm] = useState(() => formFromVendor(initialReadModel.vendor));
  const [noteBody, setNoteBody] = useState("");
  const [noteEditor, setNoteEditor] = useState<"COMMENT" | "COMMUNICATION" | null>(null);
  const [noteKind, setNoteKind] = useState<VendorNoteKind>("EMAIL");
  const [showNotes, setShowNotes] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [showDocuments, setShowDocuments] = useState(false);
  const [billingOverride, setBillingOverride] = useState<boolean | null>(null);
  const [billingAttention, setBillingAttention] = useState<boolean | "unavailable" | null>(null);
  // Keep the document subtree in place while invoice review is open, even if a save creates the first batch.
  const [billingFirst] = useState(() => vendorBillingInitiallyOpen(initialReadModel.vendor, Boolean(purchaseIntent)));
  const billingOpen = billingOverride ?? billingFirst;
  const [workOpen, setWorkOpen] = useState<boolean | null>(null);
  const workExpanded = workOpen ?? (vendor.billingExpandedByDefault !== false && vendorBillingInitiallyOpen({ ...vendor, billingExpandedByDefault: null }));
  const [detailsOpen, setDetailsOpen] = useState(false);
  const taskDisclosure = useRef<HTMLDetailsElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadToggle = useRef<HTMLButtonElement>(null);
  const logCommunicationToggle = useRef<HTMLButtonElement>(null);
  const addCommentToggle = useRef<HTMLButtonElement>(null);
  const invoiceReturnToUpload = useRef(false);

  function openFollowUp() {
    if (taskDisclosure.current) taskDisclosure.current.open = true;
    taskDisclosure.current?.querySelector("input")?.focus();
  }
  const [taskForm, setTaskForm] = useState({
    boardDate: todayDate(),
    description: `Follow up with ${initialReadModel.vendor.name}.`,
    dueAt: defaultDueAt(todayDate()),
    title: `Vendor follow-up: ${initialReadModel.vendor.name}`
  });
  const [documentForm, setDocumentForm] = useState({
    documentType: "GENERAL",
    file: null as File | null,
    notes: "",
    title: ""
  });
  const [workJobForm, setWorkJobForm] = useState({
    additionalVehicleReferences: "",
    amount: "",
    notes: "",
    serviceDate: todayDate(),
    vehicleReference: "",
    workDescription: "",
    workType: "Windshield replacement"
  });
  const [batchForm, setBatchForm] = useState({
    notes: "",
    title: ""
  });
  const [batchCloseDrafts, setBatchCloseDrafts] = useState<Record<string,BatchCloseDraft>>({});
  const [batchReviewedTotals,setBatchReviewedTotals]=useState<Record<string,BatchReviewedTotals&{revision:number;jobKey:string}>>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [activityDrawerOpen, setActivityDrawerOpen] = useState(false);
  const [protectedDrawerOpen, setProtectedDrawerOpen] = useState(false);
  const [protectedAccessCode, setProtectedAccessCode] = useState("");
  const [protectedUnlocked, setProtectedUnlocked] = useState(false);
  const [protectedNotes, setProtectedNotes] = useState<ProtectedVendorNote[]>([]);
  const [protectedNoteBody, setProtectedNoteBody] = useState("");
  const [batchTicketsDrawerOpen, setBatchTicketsDrawerOpen] = useState(false);
  const [batchTickets, setBatchTickets] = useState<VendorBatchTickets | null>(null);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobEditForm, setJobEditForm] = useState<VendorJobEditForm | null>(null);

  const saveVendor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}`, {
        body: JSON.stringify({ ...form, ownerUserId: form.ownerUserId || undefined }),
        headers: { "content-type": "application/json" },
        method: "PATCH"
      });
      const payload = (await readVendorJson(response)) as { vendor: VendorProfile };
      setVendor(payload.vendor);
      setForm(formFromVendor(payload.vendor));
      if (payload.vendor.billingExpandedByDefault !== vendor.billingExpandedByDefault) {
        // The new order takes effect on reopening. The section can change visibility now without moving open tools.
        setBillingOverride(vendorBillingInitiallyOpen(payload.vendor, Boolean(purchaseIntent)));
      }
      setNotice(`Vendor saved ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to save vendor.");
    } finally {
      setBusy(false);
    }
  };

  const addNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/notes`, {
        body: JSON.stringify({ body: noteBody, kind: noteEditor === "COMMENT" ? "COMMENT" : noteKind }),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { note: VendorProfile["vendorNotes"][number]; activity: VendorProfile["activities"][number] };
      setVendor(current => ({ ...current, noteCount: current.noteCount + 1, vendorNotes: [payload.note, ...current.vendorNotes].slice(0, 25), activities: [payload.activity, ...current.activities].slice(0, 25) }));
      setNoteBody("");
      setNoteEditor(null);
      const trigger = noteEditor === "COMMENT" ? addCommentToggle : logCommunicationToggle;
      requestAnimationFrame(() => trigger.current?.focus());
      setNotice(`Update saved ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to save update.");
    } finally {
      setBusy(false);
    }
  };

  const createTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/tasks`, {
        body: JSON.stringify(taskForm),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { task: { id: string; title: string } };
      setVendor({
        ...vendor,
        linkedRecordCount: vendor.linkedRecordCount + 1,
        recordLinks: [{
          id: payload.task.id,
          labelSnapshot: payload.task.title,
          recordId: payload.task.id,
          recordType: "TASK",
          relationshipType: "CREATED_FROM_VENDOR",
          createdAt: new Date().toISOString()
        }, ...vendor.recordLinks]
      });
      setNotice(`Task created ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to create task.");
    } finally {
      setBusy(false);
    }
  };

  const uploadDocument = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!documentForm.file) {
      setNotice("Choose a file to upload.");
      return;
    }

    if (documentForm.documentType === "BILL_STATEMENT") {
      invoiceReturnToUpload.current = true;
      invoiceIntake.current?.open([documentForm.file]);
      return;
    }
    setBusy(true);
    try {
      const formData = new FormData();
      formData.set("file", documentForm.file);
      formData.set("title", documentForm.title || documentForm.file.name);
      formData.set("documentType", documentForm.documentType);
      formData.set("notes", documentForm.notes);
      const response = await fetch(`/api/vendors/${vendor.id}/documents`, {
        body: formData,
        method: "POST"
      });
      const payload = await readVendorJson(response) as { document: VendorProfile["documents"][number] };
      setVendor({
        ...vendor,
        documents: [payload.document, ...vendor.documents]
      });
      setDocumentForm({ documentType: "GENERAL", file: null, notes: "", title: "" });
      if (fileInput.current) fileInput.current.value = "";
      setUploadOpen(false);
      requestAnimationFrame(() => uploadToggle.current?.focus());
      setNotice(`Document uploaded ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to upload document.");
    } finally {
      setBusy(false);
    }
  };

  const unlockProtectedNotes = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/protected-notes`, {
        body: JSON.stringify({ accessCode: protectedAccessCode }),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { notes: ProtectedVendorNote[]; unlockedAt: string };
      setProtectedNotes(payload.notes);
      setProtectedUnlocked(true);
      setNotice(`Protected drawer unlocked ${formatDateTime(payload.unlockedAt)}.`);
    } catch (error) {
      setProtectedUnlocked(false);
      setProtectedNotes([]);
      setNotice(error instanceof Error ? error.message : "Unable to unlock protected drawer.");
    } finally {
      setBusy(false);
    }
  };

  const addProtectedNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/protected-notes`, {
        body: JSON.stringify({ accessCode: protectedAccessCode, body: protectedNoteBody }),
        headers: { "content-type": "application/json" },
        method: "PUT"
      });
      const payload = await readVendorJson(response) as { note: ProtectedVendorNote };
      setProtectedNotes([payload.note, ...protectedNotes]);
      setProtectedNoteBody("");
      setVendor({ ...vendor, protectedNoteCount: vendor.protectedNoteCount + 1 });
      setNotice(`Protected note saved ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to save protected note.");
    } finally {
      setBusy(false);
    }
  };

  const closeProtectedDrawer = () => {
    setProtectedDrawerOpen(false);
    setProtectedUnlocked(false);
    setProtectedAccessCode("");
    setProtectedNoteBody("");
    setProtectedNotes([]);
  };

  const websiteHref = normalizeWebsiteHref(form.websiteOrPortalUrl);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const openBatches = vendor.invoiceBatches.filter(batch => batch.status === "OPEN");
  const openBatch = selectedBatchId === "__NONE__" ? null : openBatches.find(batch => batch.id === selectedBatchId) ?? openBatches[0] ?? null;
  const batchCloseDraft=openBatch?batchCloseDrafts[openBatch.id]:undefined;
  const batchWorkIds=openBatch?vendor.workJobs.filter(j=>j.batchId===openBatch.id&&j.status!=="CANCELLED").map(j=>j.id):[];
  const storedReviewedTotal=openBatch?batchReviewedTotals[openBatch.id]:undefined;
  const reviewedTotal=storedReviewedTotal?.revision===invoiceRefresh&&storedReviewedTotal.jobKey===[...batchWorkIds].sort().join(",")?storedReviewedTotal:undefined;
  const batchCloseForm=vendorBatchCloseFields(openBatch?{...openBatch,reviewedSubtotalCents:reviewedTotal?.complete?reviewedTotal.subtotalCents:undefined}:null,batchCloseDraft,todayDate());
  function editBatchInvoice(id:string){setBillingOverride(true);void billing.current?.editInvoice(id).catch(error=>setNotice(error instanceof Error?error.message:"Could not open invoice correction."));}
  function updateBatchCloseForm(fields:Partial<BatchCloseFields>,totalSource?:BatchCloseDraft["totalSource"]){
    if(!openBatch)return;const batchId=openBatch.id;
    setBatchCloseDrafts(current=>({...current,[batchId]:{...current[batchId],...fields,...(fields.totalAmount!==undefined?{totalSource:totalSource||"MANUAL"}:{})}}));
  }

  const recordWorkJob = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/work-jobs`, {
        body: JSON.stringify({ ...workJobForm, batchId: openBatch?.id ?? null }),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { vendor: VendorProfile };
      setVendor(payload.vendor);
      setWorkJobForm({
        additionalVehicleReferences: "",
        amount: "",
        notes: "",
        serviceDate: todayDate(),
        vehicleReference: "",
        workDescription: "",
        workType: workJobForm.workType
      });
      setNotice(`Vendor job recorded ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to record vendor job.");
    } finally {
      setBusy(false);
    }
  };

  const openInvoiceBatch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/invoice-batches`, {
        body: JSON.stringify(batchForm),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { vendor: VendorProfile };
      setVendor(payload.vendor);
      setBatchForm({ notes: "", title: "" });
      setNotice(`Batch opened ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to open batch.");
    } finally {
      setBusy(false);
    }
  };

  const closeInvoiceBatch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!openBatch) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/invoice-batches/${openBatch.id}/close`, {
        body: JSON.stringify(batchCloseForm),
        headers: { "content-type": "application/json" },
        method: "POST"
      });
      const payload = await readVendorJson(response) as { vendor: VendorProfile };
      setVendor(payload.vendor);
      setBatchCloseDrafts(current=>{const next={...current};delete next[openBatch.id];return next;});
      setNotice(`Batch closed ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to close batch.");
    } finally {
      setBusy(false);
    }
  };

  const openBatchTickets = async (batchId: string) => {
    setBusy(true);
    setBatchTicketsDrawerOpen(true);
    setEditingJobId(null);
    setJobEditForm(null);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/invoice-batches/${batchId}`);
      const payload = await readVendorJson(response) as VendorBatchTickets;
      setBatchTickets(payload);
      setNotice(`Batch tickets loaded ${formatDateTime(payload.generatedAt)}.`);
    } catch (error) {
      setBatchTickets(null);
      setNotice(error instanceof Error ? error.message : "Unable to load batch tickets.");
    } finally {
      setBusy(false);
    }
  };

  const closeBatchTicketsDrawer = () => {
    setBatchTicketsDrawerOpen(false);
    setBatchTickets(null);
    setEditingJobId(null);
    setJobEditForm(null);
  };

  const startEditingJob = (job: VendorProfile["workJobs"][number]) => {
    setEditingJobId(job.id);
    setJobEditForm(editFormFromJob(job));
  };

  const saveEditedJob = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingJobId || !jobEditForm) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/vendors/${vendor.id}/work-jobs/${editingJobId}`, {
        body: JSON.stringify({ ...jobEditForm, additionalVehicleReferences: [] }),
        headers: { "content-type": "application/json" },
        method: "PATCH"
      });
      const payload = await readVendorJson(response) as { job: VendorProfile["workJobs"][number]; vendor: VendorProfile };
      setVendor(payload.vendor);
      if (batchTickets) {
        const refreshedResponse = await fetch(`/api/vendors/${vendor.id}/invoice-batches/${batchTickets.batch.id}`);
        const refreshedPayload = await readVendorJson(refreshedResponse) as VendorBatchTickets;
        setBatchTickets(refreshedPayload);
      }
      setEditingJobId(null);
      setJobEditForm(null);
      setNotice(`Ticket updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Unable to update ticket.");
    } finally {
      setBusy(false);
    }
  };

  const relationshipCards = (
    <div key="relationship" className={layout.cards}>
          <section className={`vendor-profile-section ${layout.communications}`}>
            <header className={layout.cardHeader}>
              <h2>Communications &amp; comments</h2>
              <div className={layout.actions}>
                <button ref={logCommunicationToggle} type="button" className={layout.primary} aria-controls="vendor-note-form" aria-expanded={noteEditor === "COMMUNICATION"} onClick={() => setNoteEditor(noteEditor === "COMMUNICATION" ? null : "COMMUNICATION")}><MessageSquarePlus size={16} /> Log communication</button>
                <button ref={addCommentToggle} type="button" aria-controls="vendor-note-form" aria-expanded={noteEditor === "COMMENT"} onClick={() => setNoteEditor(noteEditor === "COMMENT" ? null : "COMMENT")}>Add comment</button>
              </div>
            </header>
            <div id="vendor-note-form" hidden={!noteEditor}>
              <form className={`vendor-note-form ${layout.noteComposer}`} onSubmit={addNote}>
                {noteEditor === "COMMUNICATION" && (
                  <label>Communication type
                    <select value={noteKind} onChange={event => setNoteKind(event.target.value as VendorNoteKind)}>
                      {Object.entries(vendorNoteLabels).filter(([kind]) => kind !== "COMMENT").map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                    </select>
                  </label>
                )}
                <label>{noteEditor === "COMMUNICATION" ? "Communication summary (internal only)" : "Internal comment"}
                  <textarea required maxLength={2000} onChange={event => setNoteBody(event.target.value)} value={noteBody} />
                </label>
                <button disabled={busy || !noteBody.trim()} type="submit">{noteEditor === "COMMUNICATION" ? "Save communication" : "Save comment"}</button>
              </form>
            </div>
            <div className="vendor-timeline" id="vendor-communication-list">
              {vendor.vendorNotes.length ? (showNotes ? vendor.vendorNotes : vendor.vendorNotes.slice(0, 3)).map(note => (
                <article key={note.id}>
                  <strong>{vendorNoteLabels[note.kind]}{note.authorUser?.name ? " \u00b7 " + note.authorUser.name : ""}</strong>
                  <time dateTime={note.createdAt}>{formatDateTime(note.createdAt)}</time>
                  <p className={showNotes ? undefined : layout.previewText}>{note.body}</p>
                </article>
              )) : <p>No communications or comments yet.</p>}
            </div>
            <div className={layout.actions}>
              {vendor.vendorNotes.length > 0 && <button className={layout.textAction} type="button" aria-expanded={showNotes} aria-controls="vendor-communication-list" onClick={() => setShowNotes(!showNotes)}>{showNotes ? "Show activity preview" : "View recent entries"}</button>}
              <button className={layout.textAction} type="button" aria-expanded={activityDrawerOpen} aria-controls="vendor-activity-drawer" onClick={() => setActivityDrawerOpen(true)}><Activity size={16} /> View activity history</button>
            </div>
          </section>
          <section className="vendor-profile-section vendor-document-card">
            <header className={layout.cardHeader}>
              <h2>Documents</h2>
              <button ref={uploadToggle} aria-controls="vendor-upload-form" aria-expanded={uploadOpen} type="button" onClick={() => setUploadOpen(!uploadOpen)}><Upload size={16} /> Upload file</button>
            </header>
            <VendorInvoiceIntake ref={invoiceIntake} vendorId={vendor.id} showActions={uploadOpen} onClosed={() => {
              if (invoiceReturnToUpload.current || !uploadOpen) requestAnimationFrame(() => uploadToggle.current?.focus());
              invoiceReturnToUpload.current = false;
            }} batches={openBatches} defaultBatchId={openBatch?.id||""} onSaved={async batchId => {
              if (batchId) { setSelectedBatchId(batchId); setWorkOpen(true); }
              setBillingOverride(true);
              setInvoiceIntakeRefresh(current => current + 1);
              setInvoiceRefresh(current => current + 1);
              const response = await fetch(`/api/vendors/${vendor.id}`, { cache: "no-store" });
              const payload = await readVendorJson(response) as VendorProfileReadModel;
              setVendor(payload.vendor);
              setDocumentForm({ documentType: "GENERAL", file: null, notes: "", title: "" });
              if (fileInput.current) fileInput.current.value = "";
              setUploadOpen(false);
            }} />
            <div id="vendor-upload-form" hidden={!uploadOpen}>
            <form className="vendor-document-form" onSubmit={uploadDocument}>
              <input aria-label="Document title" onChange={(event) => setDocumentForm({ ...documentForm, title: event.target.value })} placeholder="Document title" value={documentForm.title} />
              <select aria-label="Document type" onChange={(event) => setDocumentForm({ ...documentForm, documentType: event.target.value })} value={documentForm.documentType}>
                <option value="GENERAL">General</option>
                <option value="BILL_STATEMENT">Bill / statement</option>
                <option value="CONTRACT">Contract</option>
                <option value="ACCOUNT_SETUP">Account setup</option>
                <option value="INSURANCE">Insurance</option>
                <option value="W9_TAX">W-9 / tax</option>
                <option value="PORTAL_SCREENSHOT">Portal screenshot</option>
                <option value="COMPLIANCE">Compliance</option>
              </select>
              <label className="vendor-file-picker">
                <Upload size={16} />
                <span>{documentForm.file ? documentForm.file.name : "Choose file"}</span>
                <input ref={fileInput} aria-label="Choose vendor document" onChange={(event) => setDocumentForm({ ...documentForm, file: event.target.files?.[0] ?? null })} type="file" />
              </label>
              <textarea aria-label="Document notes" onChange={(event) => setDocumentForm({ ...documentForm, notes: event.target.value })} placeholder="Optional note for this file..." value={documentForm.notes} />
              <button disabled={busy || !documentForm.file} type="submit"><Upload size={16} /> {documentForm.documentType === "BILL_STATEMENT" ? "Read invoice and fill billing" : "Upload file"}</button>
            </form>
            </div>
            <div className="vendor-document-list" id="vendor-document-list">
              {vendor.documents.length ? (showDocuments ? vendor.documents : vendor.documents.slice(0, 3)).map((document) => (
                <article key={document.id}>
                  <FileText size={17} />
                  <span>
                    <strong>{document.title}</strong>
                    <small>{document.documentType.replaceAll("_", " ")} · {formatFileSize(document.fileSizeBytes)} · {formatDateTime(document.createdAt)}</small>
                    {(["application/pdf","image/jpeg","image/png"].includes(document.contentType)||/\.(pdf|png|jpe?g)$/i.test(document.fileName))&&(showDocuments || document.documentType === "BILL_STATEMENT")&&<button type="button" onClick={()=>invoiceIntake.current?.process({id:document.id,fileName:document.fileName})}>Process into batch</button>}
                  </span>
                  <span className="vendor-document-actions">
                    <a aria-label={`View ${document.title}`} href={document.viewHref} target="_blank" rel="noreferrer"><Eye size={16} /></a>
                    <a aria-label={`Download ${document.title}`} href={document.downloadHref}><Download size={16} /></a>
                  </span>
                </article>
              )) : <p>No vendor documents uploaded yet.</p>}
            </div>
            {vendor.documents.length > 0 && (
              <button className={layout.textAction} type="button" aria-controls="vendor-document-list" aria-expanded={showDocuments} onClick={() => setShowDocuments(!showDocuments)}>{showDocuments ? "Show document preview" : "View documents & actions"}</button>
            )}
          </section>
    </div>
  );
  const finance = (
    <div key="finance" className={layout.workspace}>
      <section className={layout.disclosure} aria-label="Vendor financial tools">
        <h2><button type="button" aria-expanded={billingOpen} aria-controls="vendor-billing-panel" onClick={() => setBillingOverride(!billingOpen)}>
          <Wallet size={18} />
          <span>Billing &amp; monthly agreements <small>Invoices, payments &amp; agreements</small></span>
          {!billingOpen && billingAttention && <span className={layout.attention}>{billingAttention === "unavailable" ? "Could not check billing" : "Needs attention"}</span>}
          <span className={layout.toggleLabel}>{billingOpen ? "Collapse billing" : "Expand billing"}</span>
          <ChevronDown size={18} />
        </button></h2>
        <div id="vendor-billing-panel" hidden={!billingOpen}>
          <VendorBilling purchaseIntent={invoiceIntakeRefresh ? undefined : purchaseIntent} fromPurchases={Boolean(purchaseIntent)} ref={billing} onAttentionChange={setBillingAttention} onFollowUp={openFollowUp} key={invoiceIntakeRefresh} initialPeriod={invoiceIntakeRefresh ? "ALL" : "THIS_MONTH"} vendorId={vendor.id} documents={vendor.documents} refreshKey={`${JSON.stringify(vendor.workJobs)}:${invoiceRefresh}`} onChanged={()=>{setInvoiceRefresh(current=>current+1);setNotice("Invoice changes saved. Batch invoice totals are refreshing; manually edited closing amounts are retained.");}} />
        </div>
      </section>
      <details className={layout.secondary} open={workExpanded} onToggle={event => {
        if (event.currentTarget.open !== workExpanded) setWorkOpen(event.currentTarget.open);
      }}>
        <summary>Jobs &amp; invoice batches</summary>
          <section className="vendor-profile-section vendor-work-batches">
            <header>
              <div>
                <strong>Jobs & Invoice Batches</strong>
                <span>{vendor.workJobs.length} job{vendor.workJobs.length === 1 ? "" : "s"} recorded</span>
              </div>
              <em>{openBatch ? `${openBatch.batchNumber} open` : "No open batch"}</em>
            </header>

            <label>Active work batch<select aria-label="Active vendor work batch" value={openBatch?.id || "__NONE__"} onChange={event => setSelectedBatchId(event.target.value)}><option value="__NONE__">Unbatched work</option>{openBatches.map(batch => <option key={batch.id} value={batch.id}>{batch.batchNumber} · {batch.title}</option>)}</select></label>
            <p>Several batches may be open. Closing a batch groups the work records; receive and approve its vendor bill in Billing separately.</p>
            {openBatch&&<VendorBatchInvoices key={`${openBatch.id}:${invoiceRefresh}`} vendorId={vendor.id} batchId={openBatch.id} revision={invoiceRefresh} expectedJobs={batchWorkIds} onSummary={totals=>setBatchReviewedTotals(current=>({...current,[openBatch.id]:{...totals,revision:invoiceRefresh,jobKey:[...batchWorkIds].sort().join(",")}}))} onEditInvoice={editBatchInvoice} onUse={fields=>{
              if((batchCloseDraft?.invoiceNumber!==undefined||batchCloseDraft?.totalAmount!==undefined||batchCloseDraft?.notes!==undefined||batchCloseDraft?.invoiceDate!==undefined)&&!window.confirm("Replace the current batch closing entries with the reviewed invoice summary?"))return;
              updateBatchCloseForm(fields,"REVIEWED_INVOICES");
              setNotice("Reviewed invoice information copied to the batch closing fields. Review before closing the batch.");
            }}/>}
            <div className="vendor-batch-control">
              <form onSubmit={openInvoiceBatch}>
                <strong>Begin a batch</strong>
                <input aria-label="Batch title" disabled={busy} onChange={(event) => setBatchForm({ ...batchForm, title: event.target.value })} placeholder={`${vendor.name} batch`} value={batchForm.title} />
                <textarea aria-label="Batch notes" disabled={busy} onChange={(event) => setBatchForm({ ...batchForm, notes: event.target.value })} placeholder="Optional batch notes..." value={batchForm.notes} />
                <button disabled={busy} type="submit"><PackageCheck size={16} /> Open batch</button>
              </form>

              <form onSubmit={closeInvoiceBatch}>
                <strong>Close current batch</strong>
                <div className="vendor-two-column">
                  <input aria-label="Invoice number" disabled={busy || !openBatch} onChange={(event) => updateBatchCloseForm({ invoiceNumber: event.target.value })} placeholder="Invoice #" value={batchCloseForm.invoiceNumber} />
                  <input aria-label="Invoice date" disabled={busy || !openBatch} onChange={(event) => updateBatchCloseForm({ invoiceDate: event.target.value })} type="date" value={batchCloseForm.invoiceDate} />
                </div>
                <label>Batch closing total<input aria-label="Batch closing total" disabled={busy || !openBatch} inputMode="decimal" onChange={(event) => updateBatchCloseForm({ totalAmount: event.target.value })} placeholder="Batch total" value={batchCloseForm.totalAmount} /></label>
                {openBatch&&<small>{batchCloseDraft?.totalSource==="REVIEWED_INVOICES"?"Filled from reviewed invoices, including separately stated tax.":batchCloseDraft?.totalSource==="MANUAL"?`Your edited total is retained. Calculated batch subtotal: ${formatMoney(reviewedTotal?.complete?reviewedTotal.subtotalCents/100:openBatch.jobTotal)}, before invoice tax.`:reviewedTotal?.complete?"Automatically filled from reviewed invoice subtotals, before tax. Invoice corrections update this amount until you edit it manually.":"Automatically filled from recorded batch work, before separately stated invoice tax."}</small>}
                <textarea aria-label="Batch close notes" disabled={busy || !openBatch} onChange={(event) => updateBatchCloseForm({ notes: event.target.value })} placeholder="Close notes or invoice summary..." value={batchCloseForm.notes} />
                <button disabled={busy || !openBatch} type="submit"><Save size={16} /> Close batch</button>
              </form>
            </div>

            <form className="vendor-work-job-form" onSubmit={recordWorkJob}>
              <header>
                <strong>Record job / install</strong>
                <span>{openBatch ? `Adds to ${openBatch.batchNumber}` : "Saved for next batch"}</span>
              </header>
              <div className="vendor-two-column">
                <input aria-label="Vehicle, stock, VIN, or RO" onChange={(event) => setWorkJobForm({ ...workJobForm, vehicleReference: event.target.value })} placeholder="Vehicle, stock #, VIN, or RO" value={workJobForm.vehicleReference} />
                <select aria-label="Work type" onChange={(event) => setWorkJobForm({ ...workJobForm, workType: event.target.value })} value={workJobForm.workType}>
                  <option>Collision / body repair</option>
                  <option>Tire service</option>
                  <option>Mechanical repair</option>
                  <option>Detail / reconditioning</option>
                  <option>Windshield replacement</option>
                  <option>Door glass replacement</option>
                  <option>Back glass replacement</option>
                  <option>Quarter glass replacement</option>
                  <option>Chip repair</option>
                  <option>Leak repair</option>
                  <option>Calibration</option>
                  <option>Other glass work</option>
                </select>
              </div>
              <div className="vendor-two-column">
                <input aria-label="Service date" onChange={(event) => setWorkJobForm({ ...workJobForm, serviceDate: event.target.value })} type="date" value={workJobForm.serviceDate} />
                <input aria-label="Job amount" inputMode="decimal" onChange={(event) => setWorkJobForm({ ...workJobForm, amount: event.target.value })} placeholder="Amount if known" value={workJobForm.amount} />
              </div>
              <textarea aria-label="Additional vehicles" onChange={(event) => setWorkJobForm({ ...workJobForm, additionalVehicleReferences: event.target.value })} placeholder="Additional vehicles, one per line. Each line becomes its own ticket..." value={workJobForm.additionalVehicleReferences} />
              <textarea aria-label="Work description" onChange={(event) => setWorkJobForm({ ...workJobForm, workDescription: event.target.value })} placeholder="What was replaced or repaired..." value={workJobForm.workDescription} />
              <textarea aria-label="Job notes" onChange={(event) => setWorkJobForm({ ...workJobForm, notes: event.target.value })} placeholder="Optional notes, location, promise, or photo reference..." value={workJobForm.notes} />
              <button disabled={busy} type="submit"><PackageCheck size={16} /> Record job</button>
            </form>

            <div className="vendor-batch-ledger">
              <section>
                <strong>Invoice batches</strong>
                {vendor.invoiceBatches.length ? vendor.invoiceBatches.map((batch) => (
                  <article key={batch.id}>
                    <span>
                      <b>{batch.batchNumber}</b>
                      <small>{batch.title}</small>
                    </span>
                    <em>{batch.status.replaceAll("_", " ")}</em>
                    <small>{batch.jobCount} job{batch.jobCount === 1 ? "" : "s"} · Recorded work: {formatMoney(batch.jobTotal)}</small>
                    {batch.invoiceNumber ? <small>Invoice {batch.invoiceNumber}{batch.invoiceDate ? ` · ${batch.invoiceDate}` : ""}</small> : null}
                    <button disabled={busy} onClick={() => openBatchTickets(batch.id)} type="button"><Eye size={15} /> View tickets</button>
                  </article>
                )) : <p>No batches opened yet.</p>}
              </section>

              <section>
                <strong>Latest jobs</strong>
                {vendor.workJobs.length ? vendor.workJobs.map((job) => (
                  <article key={job.id}>
                    <span>
                      <b>{job.vehicleReference}</b>
                      <small>{job.jobNumber} · {job.workType}</small>
                    </span>
                    <em>{job.status.replaceAll("_", " ")}</em>
                    <small>{job.serviceDate} · {formatMoney(job.amount)}{job.batchNumber ? ` · ${job.batchNumber}` : ""}</small>
                    {job.workDescription ? <small>{job.workDescription}</small> : null}
                  </article>
                )) : <p>No jobs recorded yet.</p>}
              </section>
            </div>
          </section>
      </details>
    </div>
  );

  return (
    <section className="vendor-registry-shell vendor-profile-shell" aria-label={`${vendor.name} vendor profile`}>
      <header className="vendor-registry-header">
        <div>
          <Link className="vendor-inline-back" href="/customers/vendors"><ArrowLeft size={16} /> Vendor Registry</Link>
          <span className="vendor-registry-kicker">{vendor.vendorNumber} · {vendor.categoryLabel}</span>
          <h1>{vendor.name}</h1>
          <p>{vendor.primaryContactName || vendor.primaryEmail || vendor.primaryPhone || "No primary contact saved yet."}</p>
        </div>
        <div className="vendor-profile-header-actions">
          <button aria-expanded={detailsOpen} aria-controls="vendor-details" onClick={() => setDetailsOpen(!detailsOpen)} type="button">Vendor details</button>
          <button aria-expanded={protectedDrawerOpen} aria-controls="vendor-protected-drawer" onClick={() => setProtectedDrawerOpen(true)} type="button">
            <LockKeyhole size={16} /> Protected notes <span>{vendor.protectedNoteCount}</span>
          </button>
          <span className="vendor-status-pill" data-status={vendor.status}>{vendor.statusLabel}</span>
        </div>
      </header>

      <div className="vendor-live-notice" aria-live="polite">{notice}</div>

      <div id="vendor-details" hidden={!detailsOpen}>
          <form className="vendor-profile-editor" onSubmit={saveVendor}>
            <header><strong>Vendor Details</strong><button disabled={busy || !initialReadModel.permissions.canUpdate} type="submit"><Save size={16} /> Save changes</button></header>
            <label>Default billing view
              <select aria-label="Default billing view" disabled={busy || !initialReadModel.permissions.canUpdate} value={form.billingExpandedByDefault == null ? "automatic" : String(form.billingExpandedByDefault)} onChange={event => setForm({ ...form, billingExpandedByDefault: event.target.value === "automatic" ? null : event.target.value === "true" })}>
                <option value="automatic">Automatic (expanded for repair and batch vendors)</option>
                <option value="true">Expanded on opening</option>
                <option value="false">Collapsed on opening</option>
              </select>
            </label>
            <input aria-label="Vendor name" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, name: event.target.value })} value={form.name} />
            <div className="vendor-two-column">
              <select aria-label="Vendor category" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, category: event.target.value })} value={form.category}>
                {initialReadModel.categoryOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <select aria-label="Vendor status" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, status: event.target.value })} value={form.status}>
                {initialReadModel.statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
            <div className="vendor-two-column">
              <input aria-label="Primary contact" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, primaryContactName: event.target.value })} placeholder="Primary contact" value={form.primaryContactName} />
              <input aria-label="Account reference" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, accountReference: event.target.value })} placeholder="Account reference" value={form.accountReference} />
            </div>
            <div className="vendor-two-column">
              <input aria-label="Primary phone" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, primaryPhone: event.target.value })} placeholder="Phone" value={form.primaryPhone} />
              <input aria-label="Primary email" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, primaryEmail: event.target.value })} placeholder="Email" value={form.primaryEmail} />
            </div>
            <select aria-label="Vendor owner" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, ownerUserId: event.target.value })} value={form.ownerUserId}>
              <option value="">No owner yet</option>
              {initialReadModel.assignableUsers.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
            <div className="vendor-website-field">
              <input aria-label="Website or portal URL" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, websiteOrPortalUrl: event.target.value })} placeholder="Website or portal URL" value={form.websiteOrPortalUrl} />
              {websiteHref ? (
                <a href={websiteHref} target="_blank" rel="noreferrer">
                  <ExternalLink size={16} /> Open website
                </a>
              ) : null}
            </div>
            <textarea aria-label="Vendor address" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, addressSummary: event.target.value })} placeholder="Vendor address / location notes" value={form.addressSummary} />
            <textarea aria-label="Vendor internal notes" disabled={!initialReadModel.permissions.canUpdate} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Internal notes, terms, warning, account rules..." value={form.notes} />
          </form>
      </div>
      <div className={layout.workspace}>
        {billingFirst ? [finance, relationshipCards] : [relationshipCards, finance]}
        <div className={layout.secondaryGrid}>
          <details className={layout.secondary} id="vendor-follow-up" ref={taskDisclosure}>
            <summary>Follow-up task</summary>
            <form className="vendor-task-card" onSubmit={createTask}>
            <header><ClipboardCheck size={18} /><strong>Create Follow-up Task</strong></header>
            <input aria-label="Task title" onChange={(event) => setTaskForm({ ...taskForm, title: event.target.value })} value={taskForm.title} />
            <div className="vendor-two-column">
              <input aria-label="Task date" onChange={(event) => setTaskForm({ ...taskForm, boardDate: event.target.value, dueAt: defaultDueAt(event.target.value) })} type="date" value={taskForm.boardDate} />
              <input aria-label="Task due time" onChange={(event) => setTaskForm({ ...taskForm, dueAt: new Date(`${taskForm.boardDate}T${event.target.value}`).toISOString() })} type="time" defaultValue="12:00" />
            </div>
            <textarea aria-label="Task details" onChange={(event) => setTaskForm({ ...taskForm, description: event.target.value })} value={taskForm.description} />
            <button disabled={busy} type="submit">Create task</button>
            </form>
          </details>

          <details className={layout.secondary}>
            <summary>Linked work ({vendor.linkedRecordCount})</summary>
            <div className="vendor-timeline">
              {vendor.recordLinks.length ? vendor.recordLinks.map((link) => {const display=vendorLinkedWorkLabel(link,vendor.invoiceBatches);return (
                <article key={link.id}>
                  <strong>{display.title}</strong>
                  <time>{formatDateTime(link.createdAt)}</time>
                  <p>{display.detail}</p>
                </article>
              );}) : <p>No linked work yet.</p>}
            </div>
          </details>
        </div>
      </div>

      {activityDrawerOpen ? (
        <div className="vendor-activity-drawer-backdrop" role="presentation" onClick={() => setActivityDrawerOpen(false)}>
          <aside
            aria-label="Vendor activity history"
            aria-modal="true"
            className="vendor-activity-drawer"
            id="vendor-activity-drawer"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <header>
              <div>
                <span className="vendor-registry-kicker">{vendor.name}</span>
                <h2>Activity</h2>
                <p>{vendor.activities.length} saved event{vendor.activities.length === 1 ? "" : "s"}</p>
              </div>
              <button aria-label="Close activity drawer" onClick={() => setActivityDrawerOpen(false)} type="button"><X size={18} /></button>
            </header>
            <div className="vendor-timeline vendor-activity-drawer-list">
              {vendor.activities.length ? vendor.activities.map((activity) => (
                <article key={activity.id}>
                  <strong>{activity.message}</strong>
                  <time>{formatDateTime(activity.createdAt)}</time>
                  <p>{activity.actorUser?.name ?? "System"} · {activity.type.replaceAll("_", " ")}</p>
                </article>
              )) : <p>No activity yet.</p>}
            </div>
          </aside>
        </div>
      ) : null}

      {batchTicketsDrawerOpen ? (
        <div className="vendor-activity-drawer-backdrop" role="presentation" onClick={closeBatchTicketsDrawer}>
          <aside
            aria-label="Vendor batch tickets"
            aria-modal="true"
            className="vendor-activity-drawer vendor-batch-ticket-drawer"
            id="vendor-batch-ticket-drawer"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <header>
              <div>
                <span className="vendor-registry-kicker">{vendor.name}</span>
                <h2>{batchTickets?.batch.batchNumber ?? "Batch tickets"}</h2>
                <p>{batchTickets ? `${batchTickets.jobs.length} ticket${batchTickets.jobs.length === 1 ? "" : "s"} in this batch` : "Loading batch tickets..."}</p>
              </div>
              <button aria-label="Close batch tickets drawer" onClick={closeBatchTicketsDrawer} type="button"><X size={18} /></button>
            </header>

            <div className="vendor-batch-ticket-body">
              {batchTickets ? (
                <>
                  <section className="vendor-batch-ticket-summary">
                    <div>
                      <span>Status</span>
                      <strong>{batchTickets.batch.status.replaceAll("_", " ")}</strong>
                    </div>
                    <div>
                      <span>Recorded total</span>
                      <strong>{formatMoney(batchTickets.batch.jobTotal)}</strong>
                    </div>
                    <div>
                      <span>Invoice</span>
                      <strong>{batchTickets.batch.invoiceNumber || "Not entered"}</strong>
                    </div>
                    <div>
                      <span>Recorded closing total</span>
                      <strong>{formatMoney(batchTickets.batch.totalAmount)}</strong>
                    </div>
                  </section>

                  <div className="vendor-batch-ticket-list">
                    <VendorBatchInvoices key={`${batchTickets.batch.id}:${invoiceRefresh}`} vendorId={vendor.id} batchId={batchTickets.batch.id} revision={invoiceRefresh} onEditInvoice={editBatchInvoice}/>
                    {batchTickets.jobs.length ? batchTickets.jobs.map((job) => (
                      <article key={job.id}>
                        {editingJobId === job.id && jobEditForm ? (
                          <form className="vendor-ticket-edit-form" onSubmit={saveEditedJob}>
                            <header>
                              <strong>Edit {job.jobNumber}</strong>
                              <button onClick={() => { setEditingJobId(null); setJobEditForm(null); }} type="button"><X size={15} /> Cancel</button>
                            </header>
                            <div className="vendor-two-column">
                              <input aria-label="Edit vehicle reference" onChange={(event) => setJobEditForm({ ...jobEditForm, vehicleReference: event.target.value })} value={jobEditForm.vehicleReference} />
                              <select aria-label="Edit work type" onChange={(event) => setJobEditForm({ ...jobEditForm, workType: event.target.value })} value={jobEditForm.workType}>
                                <option>Collision / body repair</option>
                                <option>Tire service</option>
                                <option>Mechanical repair</option>
                                <option>Detail / reconditioning</option>
                                <option>Windshield replacement</option>
                                <option>Door glass replacement</option>
                                <option>Back glass replacement</option>
                                <option>Quarter glass replacement</option>
                                <option>Chip repair</option>
                                <option>Leak repair</option>
                                <option>Calibration</option>
                                <option>Other glass work</option>
                              </select>
                            </div>
                            <div className="vendor-two-column">
                              <input aria-label="Edit service date" onChange={(event) => setJobEditForm({ ...jobEditForm, serviceDate: event.target.value })} type="date" value={jobEditForm.serviceDate} />
                              <input aria-label="Edit amount" inputMode="decimal" onChange={(event) => setJobEditForm({ ...jobEditForm, amount: event.target.value })} placeholder="Amount if known" value={jobEditForm.amount} />
                            </div>
                            <textarea aria-label="Edit work description" onChange={(event) => setJobEditForm({ ...jobEditForm, workDescription: event.target.value })} placeholder="What was replaced or repaired..." value={jobEditForm.workDescription} />
                            <textarea aria-label="Edit job notes" onChange={(event) => setJobEditForm({ ...jobEditForm, notes: event.target.value })} placeholder="Optional notes..." value={jobEditForm.notes} />
                            <button disabled={busy} type="submit"><Save size={15} /> Save ticket</button>
                          </form>
                        ) : (
                          <>
                            <header>
                              <span>
                                <strong>{job.vehicleReference}</strong>
                                <small>{job.jobNumber} · {job.serviceDate}</small>
                              </span>
                              <em>{formatMoney(job.amount)}</em>
                            </header>
                            <p>{job.workType}</p>
                            <small>{job.batchId === batchTickets.batch.id ? "Included in this batch" : "Open vendor ticket"}</small>
                            {job.workDescription ? <small>{job.workDescription}</small> : null}
                            {job.notes ? <small>{job.notes}</small> : null}
                            <button disabled={busy} onClick={() => startEditingJob(job)} type="button"><Save size={15} /> Edit ticket</button>
                          </>
                        )}
                      </article>
                    )) : <p>No tickets are tied to this batch yet.</p>}
                  </div>
                </>
              ) : (
                <div className="vendor-batch-ticket-empty">Loading tickets...</div>
              )}
            </div>
          </aside>
        </div>
      ) : null}

      {protectedDrawerOpen ? (
        <div className="vendor-activity-drawer-backdrop" role="presentation" onClick={closeProtectedDrawer}>
          <aside
            aria-label="Protected vendor notes"
            aria-modal="true"
            className="vendor-activity-drawer vendor-protected-drawer"
            id="vendor-protected-drawer"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <header>
              <div>
                <span className="vendor-registry-kicker">{vendor.name}</span>
                <h2>Protected</h2>
                <p>{protectedUnlocked ? `${protectedNotes.length} protected note${protectedNotes.length === 1 ? "" : "s"}` : "Enter your password/code to view protected notes"}</p>
              </div>
              <button aria-label="Close protected drawer" onClick={closeProtectedDrawer} type="button"><X size={18} /></button>
            </header>

            {!protectedUnlocked ? (
              <form className="vendor-protected-unlock" onSubmit={unlockProtectedNotes}>
                <ShieldCheck size={36} />
                <strong>Protected vendor information</strong>
                <p>Use your account password/code to open this drawer.</p>
                <input
                  aria-label="Protected access code"
                  autoFocus
                  onChange={(event) => setProtectedAccessCode(event.target.value)}
                  placeholder="Password / code / PIN"
                  type="password"
                  value={protectedAccessCode}
                />
                <button disabled={busy || !protectedAccessCode.trim()} type="submit">Unlock drawer</button>
              </form>
            ) : (
              <div className="vendor-protected-drawer-body">
                <form className="vendor-note-form" onSubmit={addProtectedNote}>
                  <textarea aria-label="Add protected vendor note" onChange={(event) => setProtectedNoteBody(event.target.value)} placeholder="Add protected note..." value={protectedNoteBody} />
                  <button disabled={busy || !protectedNoteBody.trim()} type="submit"><LockKeyhole size={16} /> Save protected note</button>
                </form>
                <div className="vendor-timeline vendor-activity-drawer-list">
                  {protectedNotes.length ? protectedNotes.map((note) => (
                    <article key={note.id}>
                      <strong>{note.authorUser?.name ?? "Protected update"}</strong>
                      <time>{formatDateTime(note.createdAt)}</time>
                      <p>{note.body}</p>
                    </article>
                  )) : <p>No protected notes saved yet.</p>}
                </div>
              </div>
            )}
          </aside>
        </div>
      ) : null}
    </section>
  );
}
