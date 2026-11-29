import type { AuthenticatedUser } from "@/server/auth/store";
import { isGeneralManager } from "@/server/policies/access";

export const ACCOUNTING_BOOKKEEPING = "Accounting bookkeeping";
export const ACCOUNTING_REVIEW = "Accounting review";
export function accountingPermissions(user: AuthenticatedUser | null) {
  const active = Boolean(user?.isActive);
  const canManage = active && isGeneralManager(user);
  const canReview = canManage || (active && Boolean(user?.duties.all.includes(ACCOUNTING_REVIEW)));
  const canWork = canReview || (active && Boolean(user?.duties.all.includes(ACCOUNTING_BOOKKEEPING)));
  return { canWork, canManage, canReview };
}
export const canOpenAccountingConsole = (user: AuthenticatedUser) => accountingPermissions(user).canWork;
