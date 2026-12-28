// Repeatable, bounded, authenticated, read-only Recon request soak on the LOCAL synthetic fixture only.
// Example (PowerShell): set DATABASE_URL to the exact isolated fixture and run
// node scripts/recon-review-sustained-load.mjs; defaults 12 sessions for 180 seconds.
// Optional local production-mode preview: RECON_REVIEW_BASE_URL=http://127.0.0.1:3011
// and RECON_PRODUCTION_MODE=YES, only after verifying the isolated instance.
// Full response body timing (not browser paint/interaction); login creates local test sessions only.
import { PrismaClient } from "@prisma/client";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL(process.env.RECON_REVIEW_BASE_URL || "http://127.0.0.1:3000");
const database = new URL(process.env.DATABASE_URL || "invalid:");
const schema = "dispatch_board_e2e_tms_recon_refinement";
const productionPreview=base.origin==="http://127.0.0.1:3011"&&process.env.RECON_PRODUCTION_MODE==="YES";
if ((!productionPreview&&base.origin!=="http://127.0.0.1:3000") || base.pathname !== "/" || base.username || base.password || base.search || base.hash) throw Error("Use the verified loopback Recon review server only.");
if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || database.port !== "55627" || database.pathname !== "/recon_refinement_test" || database.searchParams.get("schema") !== schema) throw Error("Use only the verified isolated Recon fixture database.");
const bounded = (name, fallback, min, max) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw Error(`${name} must be ${min}–${max}.`);
  return value;
};
const clients = bounded("RECON_LOAD_CLIENTS", 12, 1, 24);
const duration = bounded("RECON_LOAD_SECONDS", 180, 10, 600);
const thinkMs = bounded("RECON_LOAD_THINK_MS", 1500, 500, 5000);
const email = process.env.RECON_REVIEW_EMAIL || "morgan.manager@local.test";
if (!email.endsWith("@local.test")) throw Error("Use synthetic review staff only.");
const password = process.env.RECON_REVIEW_PASSWORD || "dispatch123!";
const routes = [
  { path: "/recon-board?view=list", marker: "TMS Shop &amp; Recon" },
  { path: "/recon-board?view=list&page=2", marker: "TMS Shop &amp; Recon" },
  { path: "/recon-board/customer-shop", marker: "Customer Shop" },
  { path: "/recon-board/authorizations", marker: "Authorizations" },
  { path: "/recon-board/vendors", marker: "Outside Vendors" },
  { path: "/recon-board/dispatch", marker: "Shop Dispatch" },
  { path: "/recon-board/performance?days=90&vehicleType=CUSTOMER_REPAIR", marker: "Recon performance" }
];
const output = (value) => console.log(JSON.stringify(value));
const db = new PrismaClient();
let fixture;
try {
  // Verify the database, schema, synthetic actor and counts without changing rows.
  fixture = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [address] = await tx.$queryRaw`SELECT current_database() AS database, current_schema() AS schema, inet_server_addr()::text AS address, inet_server_port() AS port`;
    if (address.database !== "recon_refinement_test" || address.schema !== schema || !["127.0.0.1/32", "127.0.0.1"].includes(address.address) || address.port !== 55627) throw Error("Unexpected database identity.");
    if (!await tx.user.count({ where: { email, isActive: true } })) throw Error("Synthetic review actor not present in this fixture.");
    return { ...address, repairOrders: await tx.repairOrder.count(), vehicles: await tx.vehicle.count(), serviceVisits: await tx.serviceVisit.count(), outsideVendorWork: await tx.repairVendorWork.count(), purchaseOrders: await tx.partPurchaseOrder.count() };
  });
} finally { await db.$disconnect(); }
output({ fixture, clients, durationSeconds: duration, thinkMs, mode: `${productionPreview?"production-mode preview":"development preview"}; local synthetic authenticated SSR document requests, closed loop; timing includes complete HTTP body` });
async function request(path, options = {}) {
  // Prevent requests leaving the verified local origin and do not follow redirects.
  if (!path.startsWith("/") || path.startsWith("//")) throw Error("Unexpected path.");
  return fetch(new URL(path, base), { ...options, redirect: "manual", signal: AbortSignal.timeout(30000) });
}
const health = await request("/api/health");
if (!health.ok || (await health.json()).status !== "ok") throw Error("Local preview is not healthy.");
async function login() {
  const response = await request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!response.ok) throw Error(`Synthetic login failed (HTTP ${response.status}).`);
  const body = await response.json();
  if (body.user?.email !== email || body.requiresPasswordChange) throw Error("Unexpected test actor or password-change route.");
  const cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw Error("Local session cookie was not returned.");
  const verify = await request("/api/auth/me", { headers: { cookie } });
  if (!verify.ok || (await verify.json()).user?.email !== email) throw Error("Authenticated test session verification failed.");
  return cookie;
}
async function visit(cookie, route) {
  const start = performance.now();
  let status = 0, bytes = 0, error = null;
  try {
    const response = await request(route.path, { headers: { cookie, accept: "text/html" } });
    status = response.status;
    const body = await response.text();
    bytes = Buffer.byteLength(body);
    // A 200 login shell, preparation screen or missing destination is not success.
    const h1 = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => m[1].replace(/<[^>]*>/g, "").trim());
    if (status !== 200) error = `HTTP ${status}`;
    else if (!h1.some((heading) => heading.includes(route.marker))) error = "Expected destination heading missing";
  } catch (e) { error = e?.name === "TimeoutError" || e?.name === "AbortError" ? "Request timed out" : "Request failed"; }
  return { route: route.path, ms: Math.round(performance.now() - start), status, bytes, error };
}
const cookies = [];
for (let i = 0; i < clients; i++) cookies.push(await login());
const warm = [];
for (const route of routes) warm.push(await visit(cookies[0], route));
output({ warm });
if (warm.some((result) => result.error)) throw Error("Warmup destination verification failed; no load started.");
const results = [];
const started = performance.now();
const deadline = started + duration * 1000;
const timer = setInterval(() => output({ elapsedSeconds: Math.round((performance.now() - started) / 1000), requests: results.length, errors: results.filter((r) => r.error).length }), 30000);
try {
  await Promise.all(cookies.map(async (cookie, worker) => {
    await sleep(worker * 40);
    let round = worker;
    while (performance.now() < deadline) {
      results.push(await visit(cookie, routes[round++ % routes.length]));
      // Bounded check interval and fixed stagger to model staff, not denial-of-service.
      await sleep(Math.min(thinkMs + (worker % 4) * 150, Math.max(0, deadline - performance.now())));
    }
  }));
} finally { clearInterval(timer); }
const percentile = (numbers, p) => numbers[Math.max(0, Math.ceil(numbers.length * p) - 1)] ?? null;
function summarize(rows) {
  const times = rows.filter((r) => !r.error).map((r) => r.ms).sort((a, b) => a - b);
  const errors = rows.filter((r) => r.error);
  const reasons = Object.fromEntries([...new Set(errors.map((r) => r.error))].map((error) => [error, errors.filter((r) => r.error === error).length]));
  return { requests: rows.length, successes: times.length, errors: errors.length, errorRate: rows.length ? Number((100 * errors.length / rows.length).toFixed(2)) : null, errorReasons: reasons, minMs: times[0] ?? null, p50Ms: percentile(times, .5), p95Ms: percentile(times, .95), p99Ms: percentile(times, .99), maxMs: times.at(-1) ?? null, bytes: rows.reduce((total, r) => total + r.bytes, 0) };
}
const elapsedSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
const overall = summarize(results);
const summary = { elapsedSeconds, requestsPerSecond: Number((results.length / elapsedSeconds).toFixed(2)), overall, byRoute: routes.map((route) => ({ route: route.path, ...summarize(results.filter((r) => r.route === route.path)) })), acceptance: { noFailedRequests: overall.errors === 0, p95Under5Seconds: overall.p95Ms !== null && overall.p95Ms < 5000, note: "Local engineering target, not production SLA; no actual live data, browser rendering, mutation or long-running capacity certification." } };
output({ summary });
if (!overall.requests || !summary.acceptance.noFailedRequests || !summary.acceptance.p95Under5Seconds) process.exitCode = 1;
