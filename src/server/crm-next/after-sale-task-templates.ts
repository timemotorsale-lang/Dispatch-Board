import type { Prisma, PrismaClient } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { canManageAssignments } from "@/server/policies/access";

const select = {
  id: true, title: true, description: true, updatedAt: true, priority: true,
  requiresManagerApproval: true, approvalRules: true, checklistItems: true,
  requiredUpdateFields: true, completionCriteria: true, defaultStatusRules: true,
  intelligenceSignalType: true, taskCardDisplayHints: true, workflowArea: true
} satisfies Prisma.TaskTemplateSelect;

function eligible(actor: AuthenticatedUser): Prisma.TaskTemplateWhereInput {
  return {
    isActive: true,
    workflowArea: "SALES",
    // Role and duty bindings schedule recurring work. They do not restrict manual reuse.
    ...(!canManageAssignments(actor) ? {
      requiresManagerApproval: false,
      NOT: { approvalRules: { path: ["mode"], equals: "manager_review" } }
    } : {})
  };
}

export async function listAfterSaleTaskTemplates(actor: AuthenticatedUser) {
  const templates = await prisma.taskTemplate.findMany({
    where: eligible(actor), select: { id: true, title: true, updatedAt: true },
    orderBy: [{ title: "asc" }, { id: "asc" }]
  });
  return templates.map(({ updatedAt, ...template }) => ({ ...template, version: updatedAt.toISOString() }));
}

export function readAfterSaleTaskTemplate(
  database: Pick<PrismaClient, "taskTemplate">,
  actor: AuthenticatedUser,
  reference: { id: string; version: string }
) {
  return database.taskTemplate.findFirst({
    where: { ...eligible(actor), id: reference.id, updatedAt: new Date(reference.version) }, select
  });
}
