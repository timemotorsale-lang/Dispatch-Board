import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const org = "org-time-motor-sales";
const store = "loc-time-motor-sales-minneapolis";
const managerEmail = "morgan.manager@local.test";
const coordinatorEmail = "avery.ops@local.test";
const previewPassword = "dispatch123!";
const database = "dispatch_retail_browser";
const distribution = ".next-e2e-retail-build";

function isolatedEnvironment() {
  const allowed = /^(systemroot|windir|comspec|path|pathext|programfiles(?:\(x86\))?|programdata|processor_architecture|number_of_processors|username|userdomain|userprofile|homedrive|homepath|temp|tmp|localappdata|appdata)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)));
}

async function freePort(preferred = 0, allowFallback = true) {
  try {
    return await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(preferred, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(error => error ? reject(error) : resolve(port));
      });
    });
  } catch (error) {
    if (allowFallback && preferred && error.code === "EADDRINUSE") return freePort();
    throw error;
  }
}

function runProgram(cwd, env, program, args, stdin) {
  const result = spawnSync(program, args, { cwd, env, windowsHide: true, encoding: "utf8",
    input: stdin, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    let message = (result.stderr || result.stdout || "").trim().split(/\r?\n/).slice(-12).join("\n");
    for (const key of ["PGPASSWORD","DATABASE_URL"]) if (env[key]) message = message.replaceAll(env[key],"[redacted]");
    throw new Error(path.basename(program) + " failed. " + message);
  }
  return result.stdout.trim();
}

function controlDatabase(cwd, env, program, args, temp) {
  // A Windows postmaster can retain inherited pipe handles after pg_ctl exits.
  const log = path.join(temp,"pg-control.log");
  const fd = openSync(log,"a");
  try {
    const result = spawnSync(program,args,{cwd,env,windowsHide:true,stdio:["ignore",fd,fd]});
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("PostgreSQL control failed. See "+log);
  } finally { closeSync(fd); }
}

async function verifyReady(base, server, verifySharedEdit, fixtureId, development = false) {
  const sessions = new Map();
  let answered = false, lastProbe = "not started";
  for (let i = 0; i < (development ? 30 : 50); i++) {
    if (server.exitCode !== null || server.signalCode) throw new Error("The local Next server exited during startup.");
    try {
      const response = await fetch(base+"/login", { signal: AbortSignal.timeout(development ? 30000 : 2000) });
      answered = response.status === 200;
      lastProbe = "HTTP " + response.status;
    } catch (error) { lastProbe = error.cause?.code ?? error.name; }
    if (answered) break;
    await delay(500);
  }
  assert.ok(answered, "Local Next server did not answer at "+base+" ("+lastProbe+").");
  for (const email of [managerEmail, coordinatorEmail]) {
    const signIn = await fetch(base+"/api/auth/login", { method: "POST", headers: {"content-type":"application/json"},
      body: JSON.stringify({email, password: previewPassword}) });
    assert.equal(signIn.status,200,"Synthetic account sign-in failed.");
    const cookie = signIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    if (email === managerEmail) {
      const response = await fetch(base + "/api/crm/v1/deal-drafts?id=retail-dms-preview-cash", { headers: { cookie }, redirect: "manual" });
      assert.equal(response.status, 200);
      const draft = await response.json();
      assert.equal(draft.snapshot["retail:previewFixture"], fixtureId, "The responding server belongs to a different preview.");
    }
    sessions.set(email, cookie);
    const read = route => fetch(base+route, {headers:{cookie}, redirect:"manual"});
    const home = await read(email === managerEmail ? "/retail" : "/retail?view=store");
    const html = await home.text();
    assert.equal(home.status,200);
    assert.ok(html.includes('aria-label="Retail DMS tools"'), "Missing Retail workspace.");
    {
      const route = "/retail/deals/retail-dms-preview-cash";
      assert.ok(html.includes('href="'+route+'"'), "The seeded draft is missing from Retail Today. Rebuild with --build.");
      const workbench = await read(route);
      assert.equal(workbench.status,200);
      assert.ok((await workbench.text()).includes("<h1>Synthetic Retail Preview Buyer</h1>"), "The cash workbench did not open.");
    }
  }
  const reportedRoutes = [
    ["/crm-next/ownership-support", "Everything important, without turning Customer 360 into a maze"],
    ["/crm-next/timeline", "Customer activity timeline"],
    ["/crm-next/forms-library", "<h1>Forms Library</h1>"],
    ["/crm-next/needs-attention", "Prioritized customers that need action"],
    ["/crm-next/search", "Find the customer, then take the next safe action"]
  ];
  async function checkRoute([route, marker]) {
    const response = await fetch(base + route, {
      headers: { cookie: sessions.get(managerEmail) }, redirect: "manual", signal: AbortSignal.timeout(60000)
    });
    assert.equal(response.status, 200, "Could not open " + route);
    const html = await response.text();
    // A streamed Next response can carry a render error even with HTTP 200.
    assert.ok(!/data-dgst=|Console temporarily unavailable/i.test(html), "Page render failed on " + route);
    if (marker) assert.ok(html.includes(marker), "Expected page content missing on " + route);
    return html;
  }
  if (verifySharedEdit) {
    const routes = [
      ...reportedRoutes,
      ["/retail", "My work"],
      ["/retail/deals/retail-dms-preview-cash", "Synthetic Retail Preview Buyer"],
      ["/crm-next/customers", null],
      ["/crm-next/customers/retail-dms-preview-buyer", "Synthetic Retail Preview Buyer"],
      ["/crm-next/deals", null],
      ["/crm-next/appointments", null],
      ["/crm-next/pipeline", null],
      ["/vehicles/inventory/units", null],
      ["/sales-documents", "Sales Documents"],
      ["/command-center/retail", "Retail performance"]
    ];
    // Several open tabs can fetch the same destinations at once.
    const concurrentReads = [...routes, ...routes, ...routes];
    for (let batch = 0; batch < 2; batch++) {
      await Promise.all(concurrentReads.map(checkRoute));
    }
    console.log("Passed two concurrent sweeps of " + routes.length + " signed-in preview routes (" + concurrentReads.length + " requests per sweep).");
    const bookmark = await fetch(base + "/crm-next/work/attn-michael-overdue-follow-up", {
      headers: { cookie: sessions.get(managerEmail) }, redirect: "manual"
    });
    const location = bookmark.headers.get("location");
    const returnedToQueue = location
      ? new URL(location, base).pathname === "/crm-next/needs-attention"
      : /NEXT_REDIRECT;[^;]+;\/crm-next\/needs-attention;|<meta[^>]+content="[^"]*url=\/crm-next\/needs-attention"/i.test(await bookmark.text());
    assert.ok(returnedToQueue, "The old customer work bookmark must return to the queue.");
    if (location) await bookmark.body?.cancel();
    const work = "/crm-next/work/customer-read-retail-dms-preview-buyer";
    const customer = await checkRoute(["/crm-next/customers/retail-dms-preview-buyer", "Synthetic Retail Preview Buyer"]);
    assert.ok(customer.includes('href="' + work + '"'), "Customer 360 must link to its workbench.");
    await checkRoute([work, "Synthetic Retail Preview Buyer"]);
    for (const route of ["/crm-next/needs-attention", "/crm-next/search", work, "/crm-next/deals"]) {
      const navigation = await fetch(base + route, {
        headers: { cookie: sessions.get(managerEmail), RSC: "1" },
        redirect: "follow", signal: AbortSignal.timeout(60000)
      });
      assert.equal(navigation.status, 200, "Client navigation failed on " + route);
      assert.match(navigation.headers.get("content-type") ?? "", /text\/x-component/, route);
      assert.ok(!/^\w+:E\{/m.test(await navigation.text()), "Client navigation render failed on " + route);
    }
    const endpoint = base + "/api/retail/cash-terms/retail-dms-preview-cash";
    const readTerms = async email => {
      const response = await fetch(endpoint, { headers: { cookie: sessions.get(email) } });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.ok(server.exitCode === null && !server.signalCode, "The preview server stopped.");
    const before = await readTerms(managerEmail);
    const nextPrice = (Number(before.fields.sellingPrice) + 1).toFixed(2);
    const patch = () => fetch(endpoint, {
      method: "PATCH",
      headers: { cookie: sessions.get(coordinatorEmail), origin: base, "content-type": "application/json" },
      body: JSON.stringify({ revision: before.revision, fields: { sellingPrice: nextPrice } })
    });
    assert.equal((await patch()).status, 200, "Coordinator could not save shared terms.");
    const refreshed = await readTerms(managerEmail);
    assert.equal(refreshed.fields.sellingPrice, nextPrice);
    assert.equal(refreshed.revision, before.revision + 1);
    assert.equal((await patch()).status, 409, "The superseded revision was accepted.");
    console.log("Two-account save, reload and stale-revision checks passed on the disposable fixture.");
  } else {
    await Promise.all(reportedRoutes.map(checkRoute));
  }
}

export async function runPreview(checkout, args) {
  const portOptions = args.filter(arg => arg.startsWith("--port="));
  if (args.some(arg => !["--build","--dev","--verify-only","--open","--reporting-review"].includes(arg) && !arg.startsWith("--port="))) throw new Error("Supported options: --build, --dev, --verify-only, --open, --reporting-review and --port=<number>.");
  const requestedPort = portOptions.length ? Number(portOptions[0].slice("--port=".length)) : undefined;
  if (portOptions.length > 1 || (requestedPort !== undefined && (!/^--port=\d+$/.test(portOptions[0]) || !Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535))) {
    throw new Error("Specify a single preview port between 1 and 65535.");
  }
  if (readdirSync(checkout).some(name => name.startsWith(".env") && name !== ".env.example")) {
    throw new Error("Choose the isolated checkout without local dotenv files.");
  }
  const next = path.join(checkout,"node_modules/next/dist/bin/next");
  const pgDir = path.join(process.env.ProgramFiles || "C:/Program Files","PostgreSQL/18/bin");
  const pg = name => path.join(pgDir,name+".exe");
  if (!existsSync(next) || !existsSync(pg("initdb"))) throw new Error("The preview requires this checkout's Node dependencies and PostgreSQL 18.");
  if (!args.includes("--dev") && !args.includes("--build") && !existsSync(path.join(checkout,distribution,"BUILD_ID"))) throw new Error("Run the same command with --build to compile the local checkout.");
  const reportingReview = args.includes("--reporting-review");
  if (reportingReview && !args.includes("--dev")) throw new Error("Use --dev with --reporting-review.");
  const temp = mkdtempSync(path.join(tmpdir(),"dispatch-retail-preview-"));
  const cluster = path.join(temp,"postgres");
  const passwordFile = path.join(temp,"init-password");
  const dbPassword = randomUUID();
  const env = {...isolatedEnvironment(), RETAIL_DMS_PREVIEW_FIXTURE_ID:randomUUID(), NEXT_TELEMETRY_DISABLED:"1", NEXT_DIST_DIR:reportingReview ? ".next-local-review-reporting-" + (requestedPort ?? "auto") : args.includes("--dev") ? ".next-retail-home-preview" : distribution, CRM_NEXT:"REVIEW",
    AUTH_EMAIL_PROVIDER:"console", COLLECTIONS_SMS_SENDING:"OFF", COLLECTIONS_EMAIL_SENDING:"OFF",
    COLLECTIONS_INTEGRATION_PAYMENTS:"OFF", COLLECTIONS_INTEGRATION_MAIL:"OFF", RETAIL_DMS_PILOT:"on", RETAIL_DMS_SHARED_CASH_TERMS:"on",
    RETAIL_DMS_ORGANIZATION_ID:org, RETAIL_DMS_LOCATION_ID:store, DOCUMENT_LIBRARY_ORGANIZATION_ID:org,
    DOCUMENT_LIBRARY_LOCAL_STORAGE_ROOT:path.join(temp,"documents")};
  if (reportingReview) {
    Object.assign(env, { DISPATCH_REPORTING_PREVIEW: "true", REPORTING_WRITES_ENABLED: "true",
      STAFF_EXECUTION_ENABLED: "true", STAFF_EXECUTION_END_OF_DAY_ENABLED: "true" });
  }
  let dbStarted = false, server, webLog;
  try {
    console.log("Preparing fresh synthetic data. Logs in "+temp);
    writeFileSync(passwordFile,dbPassword,{mode:0o600});
    try {
      runProgram(checkout,env,pg("initdb"),["-D",cluster,"-U","retail_preview","-A","scram-sha-256","--pwfile="+passwordFile,"--no-locale","-E","UTF8","-c","max_connections=20","-c","shared_buffers=16MB"]);
    } finally { unlinkSync(passwordFile); }
    const port = await freePort();
    const pgLog = path.join(temp,"postgres.log");
    controlDatabase(checkout,env,pg("pg_ctl"),["-D",cluster,"-l",pgLog,"-o","-p "+port+" -h 127.0.0.1","-w","start"],temp);
    dbStarted = true;
    const accessArgs = ["-h","127.0.0.1","-p",String(port),"-U","retail_preview"];
    console.log("Applying schema and seeding the local database.");
    const pgEnv = {...env,PGPASSWORD:dbPassword};
    runProgram(checkout,pgEnv,pg("createdb"),[...accessArgs,database]);
    const sql = query => runProgram(checkout,pgEnv,pg("psql"),["-XAt","-v","ON_ERROR_STOP=1",...accessArgs,"-d",database,"-f","-"],query);
    assert.equal(sql("select current_database() || '|' || host(inet_server_addr()) || '|' || inet_server_port();"),database+"|127.0.0.1|"+port);
    // Reserve headroom in the 20-connection cluster for startup and maintenance.
    // Prisma otherwise sizes its pool by CPU count, independently of this cluster's cap.
    env.DATABASE_URL = "postgresql://retail_preview:"+dbPassword+"@127.0.0.1:"+port+"/"+database+"?schema=public&connection_limit=6&pool_timeout=30";
    env.RETAIL_DMS_PREVIEW_DATABASE_PORT=String(port);
    runProgram(checkout,env,process.execPath,["node_modules/prisma/build/index.js","migrate","deploy"]);
    runProgram(checkout,env,process.execPath,["node_modules/tsx/dist/cli.mjs","prisma/seed.ts"]);
    const ids = sql("select id from \"User\" where email in ('morgan.manager@local.test','avery.ops@local.test') order by id;").split(/\r?\n/);
    assert.equal(ids.length,2,"Expected exactly two synthetic pilot IDs.");
    env.RETAIL_DMS_USER_IDS=ids.join(",");
    runProgram(checkout,env,process.execPath,["-"],seedScript);
    if (args.includes("--build")) {
      console.log("Compiling this checkout for the isolated preview.");
      runProgram(checkout,env,process.execPath,["--max-old-space-size=8192",next,"build","--webpack"]);
    }
    const webPort = await freePort(requestedPort ?? 3334, requestedPort === undefined);
    const base = "http://127.0.0.1:"+webPort;
    env.AUTH_PUBLIC_BASE_URL=base;
    webLog=openSync(path.join(temp,"web.log"),"a");
    server=spawn(process.execPath,[next,args.includes("--dev") ? "dev" : "start",...(args.includes("--dev") ? ["--webpack"] : []),"--hostname","127.0.0.1","--port",String(webPort)],{
      cwd:checkout,env,windowsHide:true,stdio:["ignore",webLog,webLog]});
    await verifyReady(base,server,args.includes("--verify-only"),env.RETAIL_DMS_PREVIEW_FIXTURE_ID,args.includes("--dev"));
    console.log("Retail DMS is ready at "+base+"/retail");
    if (reportingReview) console.log("Reporting catch-up: "+base+"/reports?tab=My+Reports");
    console.log("Forms Library: "+base+"/crm-next/forms-library");
    console.log("Synthetic cash workbench: "+base+"/retail/deals/retail-dms-preview-cash");
    console.log("Manager: "+managerEmail+" | Coordinator: "+coordinatorEmail+" | Synthetic password: "+previewPassword);
    if (!args.includes("--verify-only")) {
      if (args.includes("--open")) {
        const desktop = spawn("explorer.exe", [base + "/crm-next/needs-attention"], { stdio: "ignore", detached: true });
        desktop.on("error", () => console.log("Open the printed preview address in Edge."));
        desktop.unref();
      }
      console.log("Keep this window open while reviewing. Press Ctrl+C to stop.");
      await new Promise(resolve => {
        function stop() {
          process.off("SIGINT", stop);
          process.off("SIGTERM", stop);
          server.off("exit", stop);
          resolve();
        }
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        server.once("exit", stop);
      });
    }
  } finally {
    if (server && server.exitCode === null && !server.signalCode) server.kill();
    if (webLog !== undefined) closeSync(webLog);
    if (dbStarted) controlDatabase(checkout,env,pg("pg_ctl"),["-D",cluster,"-m","fast","-w","stop"],temp);
  }
}

const seedScript = readFileSync(new URL("./seed-retail-dms-preview.cjs",import.meta.url),"utf8");

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runPreview(path.dirname(path.dirname(fileURLToPath(import.meta.url))),process.argv.slice(2))
    .catch(error => { console.error(error.message); process.exitCode=1; });
}
