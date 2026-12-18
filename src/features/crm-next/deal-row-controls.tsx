"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { dealOperationalStatus, type DealOperationalStatus } from "@/lib/deal-operational-status";
import { dealGroup } from "@/lib/deal-dashboard";
import { dealDocumentHref, soldDealPaperworkHref, type DealWorkIndicators } from "@/lib/deal-dashboard-enterprise";
import { SAVED_DEAL_STATUSES, type SavedDealStatus } from "@/lib/saved-deal-status";
import { rentalActionHref, rentalActionLabel, rentalDamageHref, rentalTime, type RentalWork } from "@/lib/rental-operations";
import { DealRowPopover } from "./deal-row-popover";
import { TestDriveHandoffConfirmation } from "./test-drive-handoff-confirmation";
import type { DealLifecycleAction } from "./deal-lifecycle-dialog";
import styles from "./deal-draft-workspace.module.css";

export type DealLibraryRow = { operationalStatus?: DealOperationalStatus; id: string; draftId?: string | null; draftRevision?: number | null; jacketId?: string | null; dealNumber?: string | null; packetState?: string | null; customerId?: string | null; customerName: string; vehicleReference: string; pathway: string; status: SavedDealStatus; updatedAt: string; ownerName?: string; nextAction?: string; dueAt?: string | null; taskHref?: string | null; dealStage?: string | null; stage?: string; soldDate?: string | null; outstandingItems?: string[]; documentsReady?: number; documentsTotal?: number; documentChecklist?: Array<{ id: string; label: string; phase: string; status: string }>; indicators?: DealWorkIndicators; rental?: RentalWork | null };
export function dealRowStatus(deal: DealLibraryRow) { return deal.rental?.status ?? (deal.stage === "Completed" && deal.status === "SOLD" ? "Sold · finalized" : deal.status === "SOLD" && !deal.stage ? "Sold · paperwork pending" : deal.stage || SAVED_DEAL_STATUSES[deal.status] || deal.status); }
export function DealOperationalBadge({ deal }: { deal: DealLibraryRow }) {
  const status = deal.operationalStatus ?? dealOperationalStatus(deal);
  return <span className={styles.operationalBadge} data-tone={status.tone}>{status.label}</span>;
}
export function DealRowStatus({ deal, onDetails }: { deal: DealLibraryRow; onDetails: () => void }) {
  const repair = deal.pathway === "repairs";
  const use = dealGroup(deal.pathway) === "USE" || Boolean(deal.rental);
  const soldDraft = deal.status === "SOLD" && ["SALES", "LEASING"].includes(dealGroup(deal.pathway)) ? deal.draftId : null;
  const paperworkHref = soldDraft ? soldDealPaperworkHref(soldDraft) : !repair && !use && deal.jacketId ? dealDocumentHref(deal.jacketId)
    : !repair && !use && deal.draftId && deal.indicators?.canEdit !== false && !["ARCHIVED", "CANCELLED", "LOST"].includes(deal.status)
      ? `/crm-next/deals/start?${new URLSearchParams({ draftId: deal.draftId, section: "documents" })}` : null;
  const nextDocument = deal.documentChecklist?.find(item => item.label === deal.nextAction);
  const status = dealRowStatus(deal);
  const pendingPaperwork = deal.status === "SOLD" && status === "Sold · paperwork pending";
  const nextHref = deal.rental ? null : deal.taskHref || (soldDraft && (nextDocument || !deal.jacketId || deal.nextAction === "Complete sold deal") ? soldDealPaperworkHref(soldDraft, nextDocument?.id) : deal.jacketId && nextDocument ? dealDocumentHref(deal.jacketId, nextDocument.id) : null);
  const alerts = deal.indicators?.alerts || [];
  const milestone = (value: DealWorkIndicators["funding"]) => value?.state === "VERIFIED" ? "Verified" : value?.state === "NOT_REQUIRED" ? "Not required · reason recorded" : "Pending / not verified";
  return <div className={styles.rowStatus}>
    {paperworkHref ? <Link href={paperworkHref} aria-label={`${pendingPaperwork ? "Pending Deal — " : ""}Open deal paperwork for ${deal.customerName}`} className={`${styles.badge} ${styles.rowStatusTrigger}`} data-status={deal.status} data-finalized={deal.status === "SOLD" && deal.stage === "Completed"}>{pendingPaperwork ? "Pending Deal" : status} <ArrowRight size={14} aria-hidden="true" /></Link> : <DealRowPopover label={`Status details for ${deal.customerName}`} trigger={status} triggerClassName={`${styles.badge} ${styles.rowStatusTrigger}`} status={deal.status} finalized={deal.status === "SOLD" && deal.stage === "Completed"}>
      <p><strong>{status}</strong></p>{!deal.rental && deal.dealStage && <p>Deal stage: {deal.dealStage}</p>}
      <small>Last saved: {new Date(deal.updatedAt).toLocaleString("en-US", { timeZone: "America/Chicago" })} Central</small>
      {deal.rental ? <dl className={styles.rowProgress}><dt>Vehicle custody</dt><dd>{deal.rental.occupancy}</dd><dt>Actual checkout</dt><dd>{rentalTime(deal.rental.checkedOutAt)}</dd><dt>Actual return</dt><dd>{rentalTime(deal.rental.returnedAt)}</dd><dt>Due back</dt><dd>{rentalTime(deal.rental.dueBack)}</dd></dl> : repair ? <p>Estimate, authorization and closeout are recorded on the repair order.</p> : <dl className={styles.rowProgress}><dt>Paperwork</dt><dd>{deal.packetState === "CLOSED" ? "Finalized" : deal.documentsTotal ? `${deal.documentsReady ?? 0}/${deal.documentsTotal} reviewed` : "Checklist not prepared"}</dd><dt>Funding</dt><dd>{milestone(deal.indicators?.funding || null)}</dd><dt>Delivery</dt><dd>{milestone(deal.indicators?.delivery || null)}</dd><dt>Title</dt><dd>{milestone(deal.indicators?.title || null)}</dd></dl>}
      {deal.documentChecklist?.length ? <><h3>Document steps</h3><ul className={styles.documentChecklist}>{deal.documentChecklist.map(item => <li key={`${item.phase}:${item.id}`}><strong>{item.phase === "RETURN" ? "Return" : item.phase === "CHECKOUT" ? "Checkout" : "Closing"} · {item.label}</strong><span>{item.status}</span>{deal.jacketId && <Link href={dealDocumentHref(deal.jacketId, item.id)}>Open this document step</Link>}</li>)}</ul></> : null}
      {alerts.length > 0 && <ul className={styles.dealFlags}>{alerts.map(alert => <li key={alert}>{alert}</li>)}</ul>}
      {Boolean(deal.outstandingItems?.length) && <p>Outstanding: {deal.outstandingItems?.join(" · ")}</p>}
      <button type="button" onClick={onDetails}>{deal.outstandingItems?.length ? repair ? "Review repair handoff" : "Review outstanding checks" : "View full deal details"}</button>
    </DealRowPopover>}
    {deal.rental ? <small>Actual checkout · {rentalTime(deal.rental.checkedOutAt)}</small> : deal.dealStage && <small>Deal stage: {deal.dealStage}</small>}{deal.nextAction && <small className={styles.rowNextAction}>{nextHref ? <Link href={nextHref}>{deal.nextAction}</Link> : deal.nextAction}</small>}
    {alerts.length > 0 && <small className={styles.dealAlert} title={alerts.join(" · ")}>{alerts[0]}{alerts.length > 1 ? ` · +${alerts.length - 1}` : ""}</small>}
  </div>;
}

export function DealRowActions({ deal, canManage, canChangeStatus = true, disabled, archiveBusy, onOpen, onDetails, onLifecycle, onArchive }: { deal: DealLibraryRow; canManage: boolean; canChangeStatus?: boolean; disabled: boolean; archiveBusy: boolean; onOpen: () => void; onDetails: (tab: string) => void; onLifecycle: (action: DealLifecycleAction) => void; onArchive: () => void }) {
  const repair = deal.pathway === "repairs";
  const inactive = ["ARCHIVED", "CANCELLED", "LOST"].includes(deal.status);
  const preserved = ["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(deal.packetState || "");
  const canContinue = !deal.rental && !inactive && !preserved && deal.status !== "COMPLETED" && deal.stage !== "Completed" && Boolean(deal.draftId || !deal.jacketId) && deal.indicators?.canEdit !== false;
  const canClose = !inactive && Boolean(deal.draftId) && (deal.indicators?.canEdit !== false || canManage) && ["SALES", "LEASING"].includes(dealGroup(deal.pathway)) && deal.packetState !== "UNWIND_PENDING";
  const paperwork = canClose && deal.status === "SOLD" && deal.stage !== "Completed";
  const primary = paperwork ? "paperwork" : canContinue && deal.stage !== "Completed" ? "continue" : deal.jacketId ? "packet" : "details";
  const canReopen = canChangeStatus && canManage && Boolean(deal.draftId && deal.jacketId) && ["SALES", "LEASING"].includes(dealGroup(deal.pathway)) && ["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(deal.packetState || "") && !inactive;
  const hasRentalHold = deal.rental && !["DRAFT", "COMPLETE", "CANCELLED"].includes(deal.rental.stage);
  const canArchive = canChangeStatus && !hasRentalHold && !preserved && Boolean(deal.draftId) && deal.indicators?.canEdit !== false && Number.isInteger(deal.draftRevision) && ["IN_PROGRESS", "PENDING"].includes(deal.status);
  const loanerHref = `/crm-next/deals/start?${new URLSearchParams({ new: "1", pathway: "vehicle-loaner", ...(deal.draftId ? { sourceDraftId: deal.draftId } : { sourceJacketId: deal.jacketId || deal.id }) })}`;
  const menuItem = { role: "menuitem", tabIndex: -1 } as const;
  const rental = deal.rental;
  const driveStatus = deal.operationalStatus?.label;
  const canReconcileDrive = deal.pathway === "test-drive" && canManage && canChangeStatus && !inactive && Boolean(deal.draftId && deal.jacketId) && ["Ready for checkout", "Handoff unconfirmed"].includes(driveStatus || "") && deal.packetState !== "CLOSED";
  const driveOut = deal.pathway === "test-drive" && ["Test drive out", "Test drive overdue"].includes(driveStatus || "");
  return <div className={styles.rowActionBar}>
    {canReconcileDrive && <TestDriveHandoffConfirmation draftId={deal.draftId!} jacketId={deal.jacketId!} customerName={deal.customerName} disabled={disabled} />}
    {rental ? <>{deal.draftId && !disabled && rental.actions.length ? rental.actions.map((action, index) => <Link key={action} className={index === 0 ? styles.rentalPrimaryAction : undefined} href={rentalActionHref(deal.draftId!, action)}>{rentalActionLabel(action, rental, deal.pathway)}</Link>) : <button type="button" onClick={() => onDetails("Rental")}>View {deal.pathway === "vehicle-loaner" ? "loaner" : "rental"}</button>}</> :
    primary === "paperwork" ? disabled ? <button type="button" data-completion="pending" disabled>Complete paperwork</button> : <Link data-completion="pending" href={soldDealPaperworkHref(deal.draftId!)}>Complete paperwork</Link> : primary === "continue" ? <button type="button" aria-label={`Open deal for ${deal.customerName}`} disabled={disabled} onClick={onOpen}>{repair ? "Continue repair" : driveOut ? "Record return" : "Continue"}</button> : primary === "packet" ? <Link aria-label={`Open packet for ${deal.customerName}`} href={deal.status === "SOLD" && canClose && deal.draftId ? soldDealPaperworkHref(deal.draftId) : dealDocumentHref(deal.jacketId!)}>Open packet</Link> : <button type="button" onClick={() => onDetails("Documents")}>View details</button>
    }
    {rental?.stage === "RETURNED_REVIEW" && rental.checkedOutAt && deal.draftId && <Link href={rentalDamageHref(deal.draftId)}>Damage / theft claim</Link>}
    <DealRowPopover label={`Actions for ${deal.customerName}`} trigger="Actions" menu width={248} triggerClassName={styles.rowActionsTrigger}>
      <div role="group" aria-label="Open and follow up">
        {rental && rental.stage !== "RETURNED_REVIEW" && rental.checkedOutAt && deal.draftId && <Link {...menuItem} href={rentalDamageHref(deal.draftId)}>Damage / theft claim</Link>}
        {primary !== "continue" && canContinue && <button {...menuItem} type="button" disabled={disabled} onClick={onOpen}>Continue deal</button>}
        {(primary !== "packet" || rental) && deal.jacketId && <Link {...menuItem} href={deal.status === "SOLD" && canClose && deal.draftId ? soldDealPaperworkHref(deal.draftId) : dealDocumentHref(deal.jacketId)}>Open packet</Link>}
        {!hasRentalHold && (!repair || !inactive) && Boolean(deal.draftId) && (deal.indicators?.canEdit !== false || canManage) && <button {...menuItem} type="button" disabled={disabled} onClick={() => onDetails("Pathway")}>Change revenue pathway</button>}
        <button {...menuItem} type="button" aria-label={`Deal details for ${deal.customerName}`} onClick={() => onDetails(rental ? "Rental" : "Documents")}>Details & actions</button>
        {!rental && <button {...menuItem} type="button" onClick={() => onDetails("Completion")}>{repair ? "Review repair handoff" : "Review completion checks"}</button>}
        {repair && <button {...menuItem} type="button" onClick={() => onDetails("Documents")}>Find repair documents</button>}
        {["bhph", "lease-to-own"].includes(deal.pathway) && <><button {...menuItem} type="button" onClick={() => onDetails("Money")}>Review account money</button><button {...menuItem} type="button" onClick={() => onDetails("Follow-ups")}>Account follow-up</button></>}
        {!inactive && <button {...menuItem} type="button" disabled={disabled} onClick={() => onDetails("Follow-ups")}>Set deal reminder</button>}
        {!inactive && !["vehicle-loaner", "daily-rental", "test-drive"].includes(deal.pathway) && <Link {...menuItem} href={loanerHref}>Issue loaner</Link>}
      </div>
      {canChangeStatus && canClose && !["SOLD", "COMPLETED"].includes(deal.status) && deal.stage !== "Completed" && <><div role="separator" /><button {...menuItem} type="button" disabled={disabled} onClick={() => onLifecycle("MARK_SOLD")}>Mark sold</button></>}
      {(canReopen || canArchive) && <><div role="separator" /><div role="group" aria-label="Manager and archive actions">
        {canReopen && <><button {...menuItem} type="button" disabled={disabled} onClick={() => onLifecycle("REOPEN")}>Reopen for corrections</button><button {...menuItem} type="button" disabled={disabled} className={styles.rowCautionAction} onClick={() => onLifecycle("REQUEST_UNWIND")}>Request unwind review</button></>}
        {canArchive && <button {...menuItem} type="button" disabled={disabled || archiveBusy} className={styles.rowCautionAction} onClick={onArchive}>Archive duplicate</button>}
      </div></>}
    </DealRowPopover>
  </div>;
}
