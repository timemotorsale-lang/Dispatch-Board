import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { isValidVin } from "@/lib/vin";

test.skip(process.env.PLAYWRIGHT_INVENTORY_IMPORT_ISOLATED !== "1", "Requires a dedicated local inventory import database.");

test("a wide workbook loads, previews and safely imports a new vehicle", async ({ request, baseURL }) => {
  test.setTimeout(120_000);
  const dbUrl = new URL(process.env.DATABASE_URL!);
  if (baseURL !== "http://127.0.0.1:3249" || dbUrl.hostname !== "127.0.0.1" ||
      dbUrl.port !== "55447" || dbUrl.pathname !== "/vendor_profile_review") {
    throw new Error("Dedicated test database and preview required.");
  }
  const db = new PrismaClient();
  const organizationId = "org-time-motor-sales";
  const stock = "IMPT-" + randomUUID().slice(0, 12);
  const serial = String(parseInt(randomUUID().slice(0, 7), 16) % 1_000_000).padStart(6, "0");
  const vin = [..."0123456789X"].map(digit => "1HGCM826" + digit + "3A" + serial).find(isValidVin);
  if (!vin) throw new Error("Could not generate a valid test VIN.");
  try {
    const location = await db.location.findFirstOrThrow({ where: { organizationId } });
    for (const code of ["VEHICLE_OPERATIONS_MASTER", "VEHICLE_REGISTRY"]) {
      const current = await db.vehicleOperationsFeatureFlag.findFirst({ where: { organizationId, locationId: null, code } });
      if (current) await db.vehicleOperationsFeatureFlag.update({ where: { id: current.id }, data: { mode: "GENERAL", rolloutPercent: 100 } });
      else await db.vehicleOperationsFeatureFlag.create({ data: { organizationId, locationId: null, code, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
    }
    const endpoint = "/api/vehicles/transfers";
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Instructions").addRow(["Instructions", "Choose inventory"]);
    const sheet = book.addWorksheet("Inventory");
    sheet.addRow(["Vehicle VIN", "Stock #", "Vehicle make", "Price", ...Array.from({ length: 76 }, (_, i) => "Unused " + i)]);
    sheet.addRow([vin, stock, "Honda", "99999", ...Array(76).fill("ignored")]);
    sheet.addRow(["bad-vin", "bad-" + stock, "Honda", "123", ...Array(76).fill("ignored")]);
    const workbook = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
    const source = { action: "read-workbook", locationId: location.id, workbook };
    const denied = await request.post(endpoint, { data: source });
    expect(denied.status()).toBe(401);

    const login = await request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } });
    expect(login.ok()).toBe(true);
    const page = await request.get("/vehicles/import-export?mode=import");
    expect(page.ok()).toBe(true);
    expect(await page.text()).toContain("Choose spreadsheet");
    const workbookList = await request.post(endpoint, { data: source });
    expect(workbookList.status(), await workbookList.text()).toBe(200);
    expect(await workbookList.json()).toMatchObject({ sheets: [{ name: "Instructions" }, { name: "Inventory" }] });
    const selected = await request.post(endpoint, { data: { ...source, sheetId: sheet.id } });
    expect(selected.status(), await selected.text()).toBe(200);
    const { csv } = await selected.json();
    const spreadsheet = Buffer.from(csv + "\n\nshort-row,broken", "utf8").toString("base64");
    const preview = await request.post(endpoint, { data: {
      action: "preview-import", locationId: location.id, spreadsheet, delimiter: ",",
      mapping: { vin: "Vehicle VIN", stockNumber: "Stock #", make: "Vehicle make", price: "Price" }
    } });
    expect(preview.status(), await preview.text()).toBe(200);
    const batch = await preview.json();
    expect(batch.rows.map((row: { status: string }) => row.status), JSON.stringify(batch.rows)).toEqual(["READY", "INVALID", "INVALID"]);
    expect(batch.rows[2]).toMatchObject({ row: 5, message: expect.stringContaining("fewer columns") });
    expect(batch.rows[0].values).not.toHaveProperty("price");
    expect(await db.vehicle.count({ where: { organizationId, vin } })).toBe(0);

    const master = await db.vehicleOperationsFeatureFlag.findFirstOrThrow({ where: { organizationId, locationId: null, code: "VEHICLE_OPERATIONS_MASTER" } });
    await db.vehicleOperationsFeatureFlag.update({ where: { id: master.id }, data: { mode: "OFF" } });
    try {
      const readOnly = await request.post(endpoint, { data: {
        action: "preview-import", locationId: location.id, spreadsheet, delimiter: ",",
        mapping: { vin: "Vehicle VIN", stockNumber: "Stock #", make: "Vehicle make" },
      } });
      expect(readOnly.status(), await readOnly.text()).toBe(200);
      expect(await readOnly.json()).toMatchObject({ batchId: null, pausedReason: "MASTER_DISABLED" });
      const blocked = await request.post(endpoint, { data: { action: "apply-import", batchId: batch.batchId } });
      expect(blocked.status()).toBe(400);
      expect(await blocked.text()).toContain("MASTER_DISABLED");
      expect(await db.vehicle.count({ where: { organizationId, vin } })).toBe(0);
      const settings = "/api/settings/vehicle-operations";
      const saved = await request.patch(settings, { data: {
        code: master.code, expectedVersion: master.version, locationId: null, mode: "GENERAL",
        rolloutPercent: 100, reason: "Enable inventory import review fixture",
      } });
      expect(saved.status(), await saved.text()).toBe(200);
      const reloaded = await request.get(settings);
      expect((await reloaded.json()).flags).toContainEqual(expect.objectContaining({ id: master.id, mode: "GENERAL", version: master.version + 1 }));
      const fresh = await request.post(endpoint, { data: {
        action: "preview-import", locationId: location.id, spreadsheet, delimiter: ",",
        mapping: { vin: "Vehicle VIN", stockNumber: "Stock #", make: "Vehicle make" },
      } });
      expect(await fresh.json()).toMatchObject({ batchId: expect.any(String), rows: [{ status: "READY" }, { status: "INVALID" }, { status: "INVALID" }] });
    } finally {
      await db.vehicleOperationsFeatureFlag.update({ where: { id: master.id }, data: { mode: "GENERAL" } });
    }

    const apply = async () => {
      const result = await request.post(endpoint, { data: { action: "apply-import", batchId: batch.batchId } });
      expect(result.status(), await result.text()).toBe(200);
      return result.json();
    };
    expect((await apply()).rows[0]).toMatchObject({ status: "CREATED" });
    expect((await apply()).rows[0]).toMatchObject({ status: "CREATED", message: "Previously imported by this batch." });
    const saved = await db.vehicle.findMany({ where: { organizationId, vin } });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ vin, stockNumber: stock, make: "Honda" });

    const duplicate = await request.post(endpoint, { data: {
      action: "preview-import", locationId: location.id, csv, mapping: { vin: "Vehicle VIN", stockNumber: "Stock #" }
    } });
    const duplicateBatch = await duplicate.json();
    expect(duplicateBatch.rows[0]).toMatchObject({ status: "DUPLICATE" });
    const duplicateApply = await request.post(endpoint, { data: { action: "apply-import", batchId: duplicateBatch.batchId } });
    expect(duplicateApply.ok(), await duplicateApply.text()).toBe(true);

    const batchPath = "/vehicles/import-export?mode=import&batch=" + duplicateBatch.batchId;
    const savedView = await request.get(batchPath);
    expect(savedView.ok()).toBe(true);
    expect(await savedView.text()).toContain("Matched to an existing record by VIN.");
    const history = await request.get("/vehicles/import-export?mode=import&history=1");
    expect(await history.text()).toContain(duplicateBatch.batchId);
    expect(await db.inventoryUnit.count({ where: { organizationId, vehicleId: saved[0].id } })).toBe(0);

    const retailFlag = await db.vehicleOperationsFeatureFlag.findFirst({ where: { organizationId, locationId: null, code: "RETAIL_INVENTORY" } });
    if (retailFlag) await db.vehicleOperationsFeatureFlag.update({ where: { id: retailFlag.id }, data: { mode: "OFF" } });
    const activation = { action: "activate-imported-inventory", batchId: duplicateBatch.batchId, confirmed: true,
      rows: [{ row: 2, financialAcquiredAt: new Date(Date.now() - 86400000).toISOString() }] };
    try {
      const paused = await request.post(endpoint, { data: activation });
      expect(paused.status(), await paused.text()).toBe(400);
      expect(await db.inventoryUnit.count({ where: { organizationId, vehicleId: saved[0].id } })).toBe(0);
      const enabled = await request.patch("/api/settings/vehicle-operations", { data: {
        code: "RETAIL_INVENTORY", expectedVersion: retailFlag?.version ?? 0, locationId: null, mode: "GENERAL",
        rolloutPercent: 100, reason: "Verify isolated import batch inventory activation",
      } });
      expect(enabled.ok(), await enabled.text()).toBe(true);

      const unconfirmed = await request.post(endpoint, { data: { ...activation, confirmed: false } });
      expect(unconfirmed.status()).toBe(400);
      const forged = await request.post(endpoint, { data: { ...activation, rows: [...activation.rows, { ...activation.rows[0], row: 999 }] } });
      expect(forged.status()).toBe(400);
      expect(await db.inventoryUnit.count({ where: { organizationId, vehicleId: saved[0].id } })).toBe(0);

      const activate = () => request.post(endpoint, { data: activation });
      const activated = await activate();
      expect(activated.ok(), await activated.text()).toBe(true);
      expect((await activated.json()).results).toEqual([expect.objectContaining({ row: 2, added: true })]);
      expect((await (await activate()).json()).results).toEqual([expect.objectContaining({ row: 2, added: false })]);
      const units = await db.inventoryUnit.findMany({ where: { organizationId, vehicleId: saved[0].id }, include: { costEntries: true } });
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ locationId: location.id, operatingState: "ACTIVE", lifecycleStage: "PURCHASED_OR_TRADE_IN", costEntries: [] });
      expect(units[0].financialAcquiredAt.toISOString()).toBe(activation.rows[0].financialAcquiredAt);
      const reopened = await request.get(batchPath);
      expect(await reopened.text()).toContain("Already in inventory. No changes needed.");
      const listed = await request.get("/api/inventory-units", { params: { query: vin } });
      expect((await listed.json()).items).toContainEqual(expect.objectContaining({ id: units[0].id }));
    } finally {
      const current = await db.vehicleOperationsFeatureFlag.findFirst({ where: { organizationId, code: "RETAIL_INVENTORY", locationId: null } });
      if (current) await db.vehicleOperationsFeatureFlag.update({ where: { id: current.id }, data: { mode: retailFlag?.mode ?? "OFF", rolloutPercent: retailFlag?.rolloutPercent ?? 0 } });
    }
  } finally {
    // The database is a dedicated, disposable test fixture. Preserve the evidence for inspection.
    await db.$disconnect();
  }
});
