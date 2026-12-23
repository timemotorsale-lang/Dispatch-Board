import { describe, expect, it, vi } from "vitest";

import { decodeVinBatchWithNhtsa, decodeVinWithNhtsa } from "@/server/vehicle-identification/nhtsa";

const validVin = "1HGCM82633A004352";
const otherVin = "5XYRGDLC9MG022398";
const thirdVin = "3FA6P0HD2KR133347";
const response = (rows: Array<Record<string, unknown>>) => new Response(JSON.stringify({ Results: rows }), { status: 200 });
const row = (vin: string, fields: Record<string, unknown> = {}) => ({ VIN: vin, ErrorCode: "0", Make: "HONDA", Model: "Accord", ModelYear: "2003", ...fields });

describe("NHTSA vehicle decode", () => {
  it("normalizes manufacturer-submitted fields into the canonical decode contract", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(validVin, { Trim: "EX", BodyClass: "Sedan/Saloon", DriveType: "FWD/Front-Wheel Drive", EngineCylinders: "6", DisplacementL: "3", FuelTypePrimary: "Gasoline", TransmissionStyle: "Automatic", PlantCountry: "UNITED STATES (USA)" })]));
    const result = await decodeVinWithNhtsa(validVin, { fetcher, now: () => new Date("2026-07-31T12:00:00.000Z") });
    expect(result).toMatchObject({ provider: "NHTSA_VPIC", vin: validVin, retrievedAt: "2026-07-31T12:00:00.000Z", decoded: { make: "HONDA", model: "Accord", modelYear: 2003, trim: "EX", engineCylinders: "6" } });
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining(`/DecodeVinValues/${validVin}`), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("rejects a response that cannot establish year, make, and model", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ Results: [{ ErrorCode: "0", Make: "HONDA" }] }), { status: 200 }));
    await expect(decodeVinWithNhtsa(validVin, { fetcher })).rejects.toThrow("required year, make, and model");
  });
  it("maps extended powertrain and safety values with the model-year hint", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(validVin, { EngineHP: "240", ABS: "Standard", AirBagLocFront: "1st Row", TransmissionSpeeds: "5", Seats: "5", GVWR: "Class 1", BodyCabType: "Crew", AdaptiveCruiseControl: "Optional", BlindSpotMon: "", LaneKeepSystem: "Standard", BatteryType: "Lithium-Ion", BatteryV: "350", WheelBaseShort: "100", TrackWidth: "60", BrakeSystemType: "Hydraulic", TPMS: "Direct", RearCrossTrafficAlert: "Not Available" })]));
    const result = await decodeVinWithNhtsa(validVin, { fetcher, modelYear: 2003 });
    expect(result.decoded).toMatchObject({ horsepower: "240", abs: "Standard", airbagsFront: "1st Row", transmissionSpeeds: "5", seats: "5", trim: null });
    expect(result).toMatchObject({ mappingVersion: 3, decoded: { gvwr: "Class 1", cabType: "Crew", adaptiveCruiseControl: "Optional", blindSpotMonitoring: null, laneKeepSystem: "Standard", batteryType: "Lithium-Ion", batteryVoltage: "350", wheelBaseShortIN: "100", trackWidthIN: "60", brakeSystemType: "Hydraulic", tirePressureMonitoring: "Direct", rearCrossTrafficAlert: "Not Available", rearAutomaticEmergencyBraking: null } });
    expect(fetcher.mock.calls[0][0]).toContain("modelyear=2003");
  });
  it("retains provider warnings for an incomplete decode", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(validVin, { ErrorCode: "0, 14", ErrorText: "Incomplete" })]));
    expect((await decodeVinWithNhtsa(validVin, { fetcher })).warnings).toContain("Incomplete");
  });
  it("reports an upstream timeout with a manual-verification fallback", async () => {
    const fetcher = vi.fn().mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    await expect(decodeVinWithNhtsa(validVin, { fetcher })).rejects.toThrow("timed out");
  });
  it("rejects a missing or different echoed VIN rather than accepting another vehicle", async () => {
    for (const vin of [otherVin, ""]) {
      const fetcher = vi.fn().mockResolvedValue(response([row(vin)]));
      await expect(decodeVinWithNhtsa(validVin, { fetcher })).rejects.toThrow("did not confirm the requested VIN");
    }
  });
  it("rejects a model-year mismatch rather than silently reconciling identity", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(validVin)]));
    await expect(decodeVinWithNhtsa(validVin, { fetcher, modelYear: 2004 })).rejects.toThrow("different from the requested year");
  });
  it("uses a documented batch POST, deduplicates identical VIN requests and correlates by VIN", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(otherVin, { Make: "KIA", Model: "Sorento", ModelYear: "2021" }), row(validVin)]));
    const result = await decodeVinBatchWithNhtsa([{ vin: validVin, modelYear: 2003 }, { vin: otherVin }, { vin: validVin.toLowerCase(), modelYear: 2003 }], { fetcher });
    expect(result).toMatchObject([{ vin: validVin, status: "DECODED", result: { decoded: { make: "HONDA" } } }, { vin: otherVin, status: "DECODED", result: { decoded: { make: "KIA" } } }, { vin: validVin, status: "DECODED" }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVINValuesBatch/");
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "POST", body: new URLSearchParams({ format: "json", data: `${validVin},2003;${otherVin}` }) });
  });
  it("isolates invalid inputs, provider errors and missing matches", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(validVin), row(otherVin, { ErrorCode: "6", ErrorText: "Incomplete VIN" }), row("NOTREQUESTED") ]));
    const result = await decodeVinBatchWithNhtsa([{ vin: "BAD" }, { vin: validVin }, { vin: otherVin }, { vin: thirdVin }], { fetcher });
    expect(result).toMatchObject([{ status: "ERROR", vin: null }, { status: "DECODED", vin: validVin }, { status: "ERROR", vin: otherVin, error: "Incomplete VIN" }, { status: "ERROR", vin: thirdVin, error: "NHTSA did not return a matching record for this VIN." }]);
  });
  it("refuses conflicting hints and duplicate response records without choosing an arbitrary result", async () => {
    const fetcher = vi.fn().mockResolvedValue(response([row(otherVin), row(otherVin)]));
    const result = await decodeVinBatchWithNhtsa([{ vin: validVin, modelYear: 2003 }, { vin: validVin, modelYear: 2004 }, { vin: otherVin }], { fetcher });
    expect(result).toMatchObject([{ status: "ERROR", error: expect.stringContaining("Conflicting") }, { status: "ERROR", error: expect.stringContaining("Conflicting") }, { status: "ERROR", error: expect.stringContaining("multiple records") }]);
    expect(fetcher.mock.calls[0][1].body.get("data")).toBe(otherVin);
  });
  it("bounds batch requests and reports a blocked provider on every affected row", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    await expect(decodeVinBatchWithNhtsa(Array.from({ length: 51 }, () => ({ vin: validVin })), { fetcher })).rejects.toThrow("1 to 50 VINs");
    expect(fetcher).not.toHaveBeenCalled();
    expect(await decodeVinBatchWithNhtsa([{ vin: validVin }, { vin: otherVin }], { fetcher })).toMatchObject([{ status: "ERROR", error: "NHTSA returned HTTP 503." }, { status: "ERROR", error: "NHTSA returned HTTP 503." }]);
  });
});
