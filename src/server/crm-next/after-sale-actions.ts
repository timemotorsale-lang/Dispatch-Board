import type { AfterSaleAction } from "@/features/crm-next/customer-work-categories";
import type { AuthenticatedUser } from "@/server/auth/store";
import { canManageAssignments } from "@/server/policies/access";
import { assertCrmFeatureEnabled } from "@/server/services/crm-rollout-service";
import { canCreateUnifiedCrmCustomerNote } from "@/server/unified-crm/customer-note-access";
import { canCreateUnifiedCrmCustomerTaskBridge } from "@/server/unified-crm/customer-task-bridge-access";

export async function canUseAfterSaleAction(user: AuthenticatedUser, action: AfterSaleAction) {
  if (action === "add-note") return canCreateUnifiedCrmCustomerNote(user, { readMode: "REVIEW", shellMode: "REVIEW", commandMode: "REVIEW" });
  if (action === "new-task") return canCreateUnifiedCrmCustomerTaskBridge(user, { readMode: "REVIEW", shellMode: "REVIEW", bridgeMode: "REVIEW" });
  return canManageAssignments(user) && await assertCrmFeatureEnabled(user, "CRM_CASES").then(() => true, () => false);
}
