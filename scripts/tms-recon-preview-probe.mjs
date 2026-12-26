/* Read-only probe for the synthetic local review; uses a standard public sample VIN. */
const started = performance.now();
const endpoint = "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/1HGCM82633A004352?format=json";
try {
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(15000), redirect: "error" });
  const payload = await response.json();
  const result = payload.Results?.[0];
  const elapsedMs = Math.round(performance.now() - started);
  if (!response.ok || !result?.Make || !result?.Model || !result?.ModelYear) throw new Error("NHTSA did not return complete sample vehicle details (HTTP " + response.status + ")");
  console.log(JSON.stringify({ status: "PASS", http: response.status, elapsedMs, withinAppTimeout: elapsedMs < 7000, year: result.ModelYear, make: result.Make, model: result.Model }));
} catch (error) {
  console.log(JSON.stringify({ status: "UNVERIFIED", elapsedMs: Math.round(performance.now() - started), error: error.name, code: error.cause?.code ?? null, message: error.message }));
  process.exitCode = 1;
}
