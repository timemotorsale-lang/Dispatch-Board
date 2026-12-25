import { ExternalLink, Package, Wrench } from "lucide-react";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import { RepairResearchPanel } from "@/features/inventory/repair-research-panel";
import styles from "./repair-order-tool-links.module.css";

/** Open operational tools without unloading or publishing the estimate in progress. */
export function RepairOrderToolLinks({ repairOrderId }: { repairOrderId?: string | null }) {
  if (!repairOrderId) return null;
  return <><nav className={styles.tools} aria-label="Repair order tools">
    <a href={repairReviewHref(repairOrderId, undefined, { workflow: "shop" })} target="_blank" rel="noopener noreferrer" aria-label="RO summary workbench (opens in a new tab)">
      <Wrench size={16} aria-hidden="true" /> RO summary workbench <ExternalLink size={13} aria-hidden="true" />
    </a>
    <a href={repairReviewHref(repairOrderId, undefined, { workflow: "shop", tool: "partsOperations" })} target="_blank" rel="noopener noreferrer" aria-label="Parts Operations (opens in a new tab)">
      <Package size={16} aria-hidden="true" /> Parts Operations <ExternalLink size={13} aria-hidden="true" />
    </a>
    <small>Opens in a new tab; keep this estimate open.</small>
  </nav><RepairResearchPanel repairOrderId={repairOrderId} /></>;
}
