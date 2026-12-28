/* Local synthetic preview only: never load this in a production deployment. */
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const safetyPaths = new Set(["/recalls/recallsByVehicle", "/complaints/complaintsByVehicle"]);

function isApprovedNhtsaRead(url, method) {
  if (url.protocol !== "https:" || url.port || url.username || url.password || method !== "GET") return false;
  if (url.hostname === "vpic.nhtsa.dot.gov") {
    return /^\/api\/vehicles\/DecodeVinValues\/[A-HJ-NPR-Z0-9]{17}$/i.test(url.pathname)
      && [...url.searchParams.keys()].every((key) => ["format", "modelyear"].includes(key));
  }
  return url.hostname === "api.nhtsa.gov" && safetyPaths.has(url.pathname)
    && [...url.searchParams.keys()].every((key) => ["make", "model", "modelYear"].includes(key));
}

function createReviewFetch(originalFetch, { allowNhtsa = true } = {}) {
  return function reviewFetch(input, init) {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const local = ["http:", "https:"].includes(url.protocol) && loopbackHosts.has(url.hostname);
    if (local) return originalFetch.call(this, input, { ...init, redirect: "error" });
    if (isApprovedNhtsaRead(url, method)) {
      if (!allowNhtsa) return Promise.reject(new Error("Live NHTSA is disabled in this offline local review"));
      // No credentials or arbitrary headers are carried to the public data endpoint.
      return originalFetch.call(this, url, { method: "GET", headers: { Accept: "application/json" }, signal: init?.signal ?? (typeof input === "object" && "signal" in input ? input.signal : undefined), redirect: "error", credentials: "omit" });
    }
    return Promise.reject(new Error("External network unavailable in isolated local review (only approved NHTSA reads are permitted)"));
  };
}

module.exports = { createReviewFetch, isApprovedNhtsaRead };
if (process.env.DISPATCH_TMS_RECON_PREVIEW_NETWORK === "1" && globalThis.fetch) {
  globalThis.fetch = createReviewFetch(globalThis.fetch, { allowNhtsa: process.env.DISPATCH_TMS_RECON_PREVIEW_NHTSA_OFFLINE !== "1" });
}
