async function run() {
  const endpoint = new URL(process.env.DATABASE_URL);
  if (endpoint.hostname !== "127.0.0.1" || endpoint.port !== process.env.RETAIL_DMS_PREVIEW_DATABASE_PORT || endpoint.pathname !== "/dispatch_retail_browser") {
    throw new Error("Unexpected fixture database");
  }
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  try {
    const org = "org-time-motor-sales";
    const manager = await db.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
    const coordinator = await db.user.findUniqueOrThrow({ where: { email: "avery.ops@local.test" } });
    const customer = await db.customer.upsert({ where: { id: "retail-dms-preview-buyer" },
      create: { id: "retail-dms-preview-buyer", organizationId: org, customerNumber: "RETAIL-SYN-01", displayName: "Synthetic Retail Preview Buyer", ownerUserId: coordinator.id },
      update: {} });
    const vehicle = await db.vehicle.upsert({ where: { id: "retail-dms-preview-vehicle" },
      create: { id: "retail-dms-preview-vehicle", organizationId: org, vehicleNumber: "RETAIL-SYN-01", stockNumber: "RETAIL-SYN-01", year: 2003, make: "Honda", model: "Accord" },
      update: {} });
    await db.taskTemplate.upsert({
      where: { id: "retail-preview-after-sale-follow-up" },
      create: {
        id: "retail-preview-after-sale-follow-up", title: "Post-delivery customer check-in",
        description: "Confirm the customer received everything promised at delivery.",
        workflowArea: "SALES", defaultDueTime: "17:00", isActive: true,
        checklistItems: [{ key: "confirm_outcome", label: "Confirm the customer’s delivery concern", required: true }],
        requiredUpdateFields: [], completionCriteria: { mode: "checklist", requiredChecklistKeys: ["confirm_outcome"], requiredFieldKeys: [] },
        defaultStatusRules: {}, approvalRules: { mode: "none" }, intelligenceSignalType: "CUSTOMER_ISSUE", taskCardDisplayHints: {}
      },
      update: {}
    });
    const now = new Date();
    const unit = await db.inventoryUnit.create({ data: {
      id: "retail-dms-preview-unit", organizationId: org, locationId: process.env.RETAIL_DMS_LOCATION_ID,
      inventoryNumber: vehicle.stockNumber, vehicleId: vehicle.id, ownerUserId: manager.id,
      lifecycleStage: "FRONTLINE_READY", financialAcquiredAt: new Date(now.getTime() - 16 * 86400000),
      stageStartedAt: now, targetAt: now, nextAction: "Review the synthetic cash sale"
    } });
    const draft = await db.dealDeskDraft.upsert({ where: { id: "retail-dms-preview-cash" }, create: {
      id: "retail-dms-preview-cash", organizationId: org, ownerUserId: manager.id, customerId: customer.id, customerName: customer.displayName,
      pathway: "retail-sale", vehicleReference: vehicle.stockNumber, snapshot: {
        "retail:previewFixture": process.env.RETAIL_DMS_PREVIEW_FIXTURE_ID,
        "desk:workflowId": "retail-sale", "desk:selectedPresetId": "retail-cash-one-pay",
        "desk:identity": { customerId: customer.id, vehicleId: vehicle.id, inventoryUnitId: unit.id },
        "desk:form": { customerId: customer.id, vehicle: vehicle.stockNumber, amount: "5000" }
      }
    }, update: {} });
    const context = await db.dealWorkflowContext.create({ data: {
      id: "retail-dms-preview-context", draftId: draft.id, organizationId: org,
      vehicleId: vehicle.id, inventoryUnitId: unit.id, customerId: customer.id, createdByUserId: manager.id
    }, include: { draft: true, inventoryUnit: true } });
    if (context.draft.organizationId !== context.organizationId || context.inventoryUnit.locationId !== process.env.RETAIL_DMS_LOCATION_ID) {
      throw new Error("Synthetic transaction references did not persist in the selected store");
    }
    // A scheduled delivery is a calendar appointment, not a custody release.
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(now);
    const start = new Date(day + "T19:30:00Z");
    await db.appointment.create({ data: {
      id: "retail-dms-preview-delivery", appointmentNumber: "APT-RETAIL-PREVIEW-01",
      organizationId: org, locationId: process.env.RETAIL_DMS_LOCATION_ID,
      ownerUserId: manager.id, createdByUserId: manager.id, title: "Synthetic delivery appointment",
      sourceType: "MANUAL", schedulingTimezone: "America/Chicago", bookingStatus: "SCHEDULED",
      startsAt: start, endsAt: new Date(start.getTime() + 1_800_000),
      purposeSnapshot: { purposeCode: "APT-VEHICLE-DELIVERY" },
      customerSnapshot: { displayName: customer.displayName },
    } });
    if (process.env.DISPATCH_REPORTING_PREVIEW === "true") {
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(now);
      for (const offset of [2, 3, 0]) {
      const date = new Date(today + "T00:00:00Z");
      date.setUTCDate(date.getUTCDate() - offset);
      const day = date.toISOString().slice(0, 10);
      const end = new Date(date.getTime() + 86400000).toISOString().slice(0, 10);
      await db.reportingExpectation.create({ data: {
        organizationId: org, subjectUserId: coordinator.id, reviewerUserId: manager.id, cadence: "DAILY",
        periodStart: day, periodEnd: end, dueAt: new Date(day + "T23:00:00Z"), reviewBy: new Date(end + "T18:00:00Z"),
        calendarVersion: "report-calendar/v1-draft", disposition: "REQUIRED"
      } });
      if (offset) process.stdout.write("Synthetic prior report date: " + day + "\n");
      }
    }
    process.stdout.write("Synthetic cash draft: retail-dms-preview-cash\n");
  } finally { await db.$disconnect(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
