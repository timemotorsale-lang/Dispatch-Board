import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { RetailDispatchFollowUps } from "@/features/retail-dms/retail-dispatch-follow-ups";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";
import { createPrismaAuthStore, type AuthenticatedUser } from "@/server/auth/store";
import { readRetailDispatchFollowUps, retailDispatchFollowUpQuery } from "@/server/retail-dms/dispatch-follow-ups";
import { submitAndExecuteAppointmentCommand } from "@/server/services/appointment-command-execution-service";
import { updateTaskAssignment } from "@/server/services/task-assignment-service";
import { updateTaskStatus } from "@/server/services/task-status-service";

async function verify() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/dispatch_retail_e7_synthetic");
  assert.equal(process.env.RETAIL_DMS_PILOT, "on");
  const organizationId = process.env.RETAIL_DMS_ORGANIZATION_ID!;
  const locationId = process.env.RETAIL_DMS_LOCATION_ID!;
  const runId = randomUUID();
  const auth = createPrismaAuthStore(prisma);
  const manager = await auth.findUserByEmail("morgan.manager@local.test");
  const coordinator = await auth.findUserByEmail("avery.ops@local.test");
  assert.ok(manager && coordinator, "Seed the synthetic pilot accounts first.");
  const appointment = await prisma.appointment.create({ data: {
    organizationId, locationId, appointmentNumber: "E7-" + runId, sourceType: "MANUAL",
    title: "Synthetic retail test drive", ownerUserId: manager.id, schedulingTimezone: "America/Chicago",
    startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(), startedAt: new Date(Date.now() - 3_600_000), finishedAt: new Date(),
    bookingStatus: "SCHEDULED", executionStatus: "FINISHED", purposeSnapshot: { purposeCode: "APT-TEST-DRIVE" }
  } });
  const command = {
    commandType: "COMPLETE", appointmentId: appointment.id, expectedAppointmentVersion: appointment.version,
    idempotencyKey: runId, payload: { reasonCode: "OUTCOME_RECORDED", reasonNotes: "Synthetic test drive",
      outcomeCode: "TEST_DRIVE_COMPLETED_FOLLOW_UP_REQUIRED", followUpDispositionCode: "CALLBACK_REQUIRED" }
  };
  const first = await submitAndExecuteAppointmentCommand(manager, command);
  assert.equal(first.command.status, "SUCCEEDED");
  assert.equal((await submitAndExecuteAppointmentCommand(manager, command)).duplicate, true);
  const links = await prisma.appointmentTaskLink.findMany({ where: {
    appointmentId: appointment.id, automationRuleCode: "APPOINTMENT_OUTCOME_FOLLOW_UP_TASK"
  }, include: { task: true } });
  assert.equal(links.length, 1);
  const task = links[0].task;
  const contains = async (actor: AuthenticatedUser) => (await readRetailDispatchFollowUps(actor))?.tasks.some(row => row.id === task.id);
  assert.equal(await contains(manager), true);
  const markup = renderToStaticMarkup(await RetailDispatchFollowUps({ actor: manager }));
  assert.ok(markup.includes(`href="/tasks/${task.id}"`));
  assert.equal(await contains(coordinator), false);
  const otherStore = await prisma.task.findMany(retailDispatchFollowUpQuery({ userId: manager.id, organizationId, locationId: "another-store" }));
  assert.equal(otherStore.length, 0);

  const nonPilot = await auth.findUserByEmail("jordan.sales@local.test");
  assert.ok(nonPilot);
  assert.equal(await readRetailDispatchFollowUps(nonPilot), null);
  const manual = await prisma.task.create({ data: {
    title: "Synthetic unrelated staff task", assignedUserId: manager.id, createdByUserId: manager.id,
    boardDayId: task.boardDayId, dueAt: task.dueAt, sourceType: "MANAGER", workflowArea: "SALES"
  } });
  assert.equal((await readRetailDispatchFollowUps(manager))?.tasks.some(row => row.id === manual.id), false);
  await updateTaskAssignment(manager, task.id, { assignedUserId: coordinator.id, reason: "Synthetic owner handoff" });
  assert.equal(await contains(manager), false);
  assert.equal(await contains(coordinator), true);

  await updateTaskStatus(coordinator, task.id, { status: "IN_PROGRESS" });
  await updateTaskStatus(coordinator, task.id, { status: "COMPLETED" });
  assert.equal(await contains(coordinator), false);
  const transfer = await prisma.activityEvent.findFirstOrThrow({ where: {
    taskId: task.id, actorUserId: manager.id, eventType: "task.reassigned"
  } });
  assert.ok(transfer.metadata);
  const stored = await prisma.task.findUniqueOrThrow({ where: { id: manual.id } });
  assert.equal(stored.status, manual.status);
  assert.equal(stored.updatedAt.toISOString(), manual.updatedAt.toISOString());
  console.log("Passed persisted appointment completion, command replay, retail assignment, store isolation, reassignment, resolution and manual-task preservation.");
}

verify().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
