import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const prismaClientDir = path.join(root, "node_modules", ".prisma", "client");
const prismaEngineName = "query_engine-windows.dll.node";
const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      env: { ...process.env, CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1", POWERSHELL_TELEMETRY_OPTOUT: "1" }
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const text = String(chunk);
      stdout += text;
      process.stdout.write(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      process.stderr.write(text);
    });
    child.on("exit", (code, signal) => resolve({ code: code ?? 1, signal, stdout, stderr }));
    child.on("error", (error) => resolve({ code: 1, signal: null, stdout, stderr: `${stderr}\n${String(error)}` }));
  });
}

function isWindowsPrismaRenameLock(output) {
  return process.platform === "win32"
    && output.includes("EPERM: operation not permitted, rename")
    && output.includes(prismaEngineName);
}

async function removeStaleEngineTemps() {
  try {
    const entries = await fs.readdir(prismaClientDir);
    await Promise.all(
      entries
        .filter((entry) => entry.startsWith(`${prismaEngineName}.tmp`))
        .map((entry) => fs.rm(path.join(prismaClientDir, entry), { force: true }))
    );
  } catch {
    // Best-effort cleanup only. A cleanup miss must not hide the original Prisma result.
  }
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const validation = await run(process.execPath, [prismaCli, "validate"]);
if (validation.code !== 0) {
  process.exit(validation.code);
}

const attempts = 2;
for (let attempt = 1; attempt <= attempts; attempt += 1) {
  const result = await run(process.execPath, [prismaCli, "generate"]);
  if (result.code === 0) {
    process.exit(0);
  }

  const combinedOutput = `${result.stdout}\n${result.stderr}`;
  if (!isWindowsPrismaRenameLock(combinedOutput)) {
    process.exit(result.code);
  }

  await removeStaleEngineTemps();
  if (attempt < attempts) {
    console.warn(`Prisma engine file was locked. Retrying generate (${attempt + 1}/${attempts})...`);
    await wait(750);
    continue;
  }

  // Generation can partially overwrite the existing output before failing.
  // File presence (or even a matching schema) cannot prove a complete client.
  console.error("Prisma generation did not complete. Stop local dev servers holding the engine, then rerun the build or typecheck. This check cannot certify the existing client.");
  process.exit(result.code);
}
