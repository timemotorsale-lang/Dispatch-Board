import type { Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { canViewFullBoard } from "@/server/policies/access";
import { getRetailDmsAccess } from "./access";

const retailPurposes = ["APT-SALES-CONSULT", "APT-TEST-DRIVE", "APT-VEHICLE-DELIVERY"];
const followUpLimit = 10;

export function retailDispatchFollowUpQuery(scope: { organizationId: string; locationId: string; userId: string }) {
  return {
    where: {
      assignedUserId: scope.userId,
      status: { not: "COMPLETED" },
      templateSnapshot: { path: ["automationRuleCode"], equals: "APPOINTMENT_OUTCOME_FOLLOW_UP_TASK" },
      appointmentLinks: {
        some: {
          automationRuleCode: "APPOINTMENT_OUTCOME_FOLLOW_UP_TASK",
          linkType: "FOLLOW_UP",
          appointment: {
            organizationId: scope.organizationId,
            locationId: scope.locationId,
            bookingStatus: "COMPLETED",
            OR: retailPurposes.flatMap(code => [
              { purposeSnapshot: { path: ["purposeCode"], equals: code } },
              { purposeSnapshot: { path: ["code"], equals: code } }
            ])
          }
        }
      }
    },
    select: { id: true, title: true, status: true, dueAt: true },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: followUpLimit + 1
  } satisfies Prisma.TaskFindManyArgs;
}

export async function readRetailDispatchFollowUps(actor: AuthenticatedUser) {
  const scope = await getRetailDmsAccess(actor);
  if (!scope || !canViewFullBoard(actor)) return null;
  const tasks = await prisma.task.findMany(retailDispatchFollowUpQuery(scope));
  return { asOf: Date.now(), tasks: tasks.slice(0, followUpLimit), hasMore: tasks.length > followUpLimit };
}
