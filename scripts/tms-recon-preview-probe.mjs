/* Read-only probes for the synthetic review; no customer or inventory identifiers. */
const vehicle = "make=HONDA&model=ACCORD&modelYear=2003";
const probes = [
  { source: "VIN specifications", url: "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/1HGCM82633A004352?format=json", summarize(payload) {
    const result = payload.Results?.[0];
    if (!result?.Make || !result?.Model || !result?.ModelYear) throw new Error("Incomplete sample vehicle details");
    return { year: result.ModelYear, make: result.Make, model: result.Model };
  } },
  ...[["Recall campaigns", "recalls/recallsByVehicle"], ["Consumer complaints", "complaints/complaintsByVehicle"]].map(([source, path]) => ({
    source, url: `https://api.nhtsa.gov/${path}?${vehicle}`, summarize(payload) {
      const rows = payload.results ?? payload.Results;
      if (!Array.isArray(rows)) throw new Error("Unexpected NHTSA safety response");
      return { records: rows.length };
    },
  })),
];
const results = await Promise.all(probes.map(async ({ source, url, summarize }) => {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const summary = summarize(await response.json());
    const elapsedMs = Math.round(performance.now() - started);
    return { source, status: "PASS", http: response.status, elapsedMs, withinAppTimeout: elapsedMs < 7000, ...summary };
  } catch (error) {
    return { source, status: "UNVERIFIED", elapsedMs: Math.round(performance.now() - started), error: error.name, code: error.cause?.code ?? null, message: error.message };
  }
}));
for (const result of results) console.log(JSON.stringify(result));
if (results.some(result => result.status !== "PASS")) process.exitCode = 1;
