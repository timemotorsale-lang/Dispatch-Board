import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/deploy.yml", "utf8").split("  recon-integration:")[1];
const runner = readFileSync("scripts/run-tms-recon-ci.sh", "utf8");
const image = readFileSync("scripts/recon-ci.Dockerfile", "utf8");

describe("Recon native CI isolation", () => {
  it("runs all six suites without needing host elevation or host network access", () => {
    expect(workflow).toContain("suite: [domain, browser-interactions, browser-journeys, browser-analytics, browser-invoice, browser-off]");
    expect(workflow).toContain("git archive HEAD | docker build");
    expect(workflow).toContain("docker create --network none");
    expect(workflow).toContain(".HostConfig.NetworkMode");
    expect(workflow.replace(/^\s*#.*$/gm, "")).not.toMatch(/--privileged|--network host|--volume|\bsudo\b|secrets\./);
    expect(runner).toContain("$(ls -1 /sys/class/net) == lo");
    expect(runner).not.toMatch(/\bsudo\b|\bip6?tables\b/);
  });
  it("retains the isolated local database, real test commands, and disabled external channels", () => {
    expect(image).toContain("FROM postgres:17-bookworm");
    expect(image).toContain("FROM node:24-bookworm");
    expect(image).toContain("npm ci");
    expect(image).toContain("playwright install --with-deps chromium");
    expect(runner).toContain("runuser -u recon-ci -- env -i");
    expect(runner).toContain("127.0.0.1:55617/tms_recon_test");
    expect(runner).toContain("npm run db:migrate:deploy");
    expect(runner).toContain("npm run db:seed");
    expect(runner).toContain("node scripts/recon-ci-fixtures.mjs");
    expect(runner).toContain("vitest.mjs run src/tests/unit/tms-recon-");
    expect(runner.match(/npm run test:e2e --/g)).toHaveLength(5);
    expect(runner).toContain("browser-interactions|browser-journeys|browser-analytics|browser-invoice) schema=dispatch_board_e2e_tms_recon_m2visual");
    expect(runner).toMatch(/browser-invoice\)\s+npm run test:e2e -- src\/tests\/e2e\/recon-vendor-invoice-handoff\.spec\.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure/);
    for (const flag of ["TMS_RECON_SMS_SENDING", "TMS_RECON_EMAIL_SENDING", "TMS_RECON_SMS_CALLBACKS", "TMS_RECON_EMAIL_CALLBACKS", "COLLECTIONS_SMS_SENDING", "COLLECTIONS_EMAIL_SENDING"]) {
      expect(runner).toContain(flag + "=OFF");
    }
    expect(workflow).toContain(".State.ExitCode");
    expect(workflow).toContain('if [[ "$result" != 0 || "$code" != 0 ]]; then exit 1; fi');
  });
});
