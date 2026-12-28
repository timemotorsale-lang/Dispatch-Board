import { test } from "node:test";
import assert from "node:assert/strict";
import previewNetwork from "./tms-recon-preview-network.cjs";
const { createReviewFetch } = previewNetwork;

test("preview permits only read-only NHTSA lookups and confines redirects", async () => {
  const calls = [];
  const fetch = createReviewFetch(async (...args) => { calls.push(args); return { ok: true }; });
  const vin = "1HGCM82633A004352";
  const vpic = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/" + vin + "?format=json";
  await fetch(vpic, { headers: { Authorization: "not forwarded" } });
  await fetch("https://api.nhtsa.gov/recalls/recallsByVehicle?make=HONDA&model=ACCORD&modelYear=2003");
  await fetch("https://api.nhtsa.gov/complaints/complaintsByVehicle?make=HONDA&model=ACCORD&modelYear=2003");
  await fetch("http://127.0.0.1:55619/api/health");
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0][1].headers, { Accept: "application/json" });
  assert.equal(calls[0][1].credentials, "omit");
  assert.ok(calls.every(([, options]) => options.redirect === "error"));
  for (const [url, init] of [
    [vpic, { method: "POST" }],
    [vpic.replace("https:", "http:")],
    [vpic.replace("vpic.nhtsa.dot.gov", "vpic.nhtsa.dot.gov.example.test")],
    [vpic.replace("vpic.nhtsa.dot.gov", "vpic.nhtsa.dot.gov:8443")],
    [vpic + "&customer=secret"],
    ["https://api.nhtsa.gov/other"],
    ["https://www.nhtsa.gov/nhtsa-datasets-and-apis"],
    ["https://static.nhtsa.gov/odi/ffdd/inv/FLAT_INV.zip"],
    ["https://api.nhtsa.gov/recalls/recallsByVehicle?make=HONDA&model=ACCORD&modelYear=2003&customer=secret"],
    ["https://api.openai.com/v1/responses", { method: "POST" }],
    ["https://api.twilio.com/2010-04-01/Accounts/test/Messages.json", { method: "POST" }],
    ["https://api.resend.com/emails", { method: "POST" }],
    ["https://dispatch-board.example.test/api/health"],
  ]) await assert.rejects(fetch(url, init), /External network unavailable/);
  assert.equal(calls.length, 4);
});

test("offline preview rejects NHTSA before the transport is called but retains loopback", async () => {
  const calls = [];
  const fetch = createReviewFetch(async (...args) => { calls.push(args); return { ok: true }; }, { allowNhtsa: false });
  await assert.rejects(fetch("https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/1HGCM82633A004352?format=json"), /Live NHTSA is disabled/);
  await assert.rejects(fetch("https://api.nhtsa.gov/recalls/recallsByVehicle?make=HONDA&model=ACCORD&modelYear=2003"), /Live NHTSA is disabled/);
  await fetch("http://localhost:3000/api/health");
  assert.equal(calls.length, 1);
});
