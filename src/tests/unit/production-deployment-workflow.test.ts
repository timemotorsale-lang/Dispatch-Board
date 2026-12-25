import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/deploy-production.yml", "utf8");
describe("general production deployment safeguards", () => {
  it("requires explicit manual approval on main and successful exact-revision main CI", () => {
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("confirm_deployment:");
    expect(workflow).toContain("default: false");
    expect(workflow).toContain("github.ref == 'refs/heads/main' && inputs.confirm_deployment");
    expect(workflow).toContain("environment: production");
    expect(workflow).toContain("Require successful CI for this revision");
    expect(workflow).toContain('.head_sha == env.RELEASE_SHA and .head_branch == "main" and .event == "push" and .name == "CI" and .conclusion == "success"');
  });
  it("retains production preflight, rollback image, verified backup and revision health checks", () => {
    for (const check of ["Validate deployment secrets", "fail_preflight", "Retained rollback image", "verify-postgres-restore.sh", "compose run --rm -T migrate", "verify-tailscale-serve.sh", '.status == "ok" and .revision == $revision']) expect(workflow).toContain(check);
    expect(workflow).toContain("check:purchase-import-release");
  });
  it("uses the CI-proven build heap and checks host memory before building or migrating", () => {
    const dockerfile = readFileSync("deploy/docker/Dockerfile", "utf8");
    expect(dockerfile).toContain("ENV NODE_OPTIONS=--max-old-space-size=8192");
    expect(dockerfile).toContain("RUN npm run build && rm -rf .next/cache");
    expect(workflow).toContain("MemAvailable:");
    expect(workflow).toContain('"$available_kib" -ge 10485760');
    expect(workflow.indexOf("insufficient available host RAM")).toBeLessThan(workflow.indexOf("compose build app"));
    expect(workflow.indexOf("compose build app")).toBeLessThan(workflow.indexOf("compose run --rm -T migrate"));
  });
  it("requires explicit Collections activation and preserves verified modes on later deployments", () => {
    expect(workflow).toContain("collections_mode:");
    expect(workflow).toContain('default: "PRESERVE"');
    for (const mode of ["LIVE", "REVIEW", "PILOT", "OFF"]) expect(workflow).toContain(`- "${mode}"`);
    expect(workflow).toContain('collections_env_args=(--env-file "$collections_config")');
    expect(workflow).toContain('e.COLLECTIONS_SMS_SENDING!=="OFF" || e.COLLECTIONS_EMAIL_SENDING!=="OFF"');
    expect(workflow).toContain("trap rollback_collections EXIT");
    expect(workflow).toContain('collections_env_args=("${previous_collections_env_args[@]}")');
    expect(workflow.indexOf("compose run --rm -T migrate")).toBeLessThan(workflow.indexOf('collections_env_args=(--env-file "$collections_candidate")'));
    expect(workflow.indexOf('if verify_collections "$COLLECTIONS_ACTIVATION_MODE"')).toBeLessThan(workflow.indexOf('write "$collections_config" "$COLLECTIONS_ACTIVATION_MODE"'));
    expect(workflow).toContain("Collections host defaults preserved.");
    expect(workflow).toContain("BEGIN READ ONLY;");
    expect(workflow.indexOf("pendingImportAutomation")).toBeLessThan(workflow.indexOf('collections_env_args=(--env-file "$collections_candidate")'));
  });
  it("does not require the removed Labor Pilot manifest, reviewer or twelve-gate checker", () => {
    for (const removed of ["labor_evidence_run_id", "LABOR_EVIDENCE_RUN_ID", "labor-release-evidence", "check:labor-pilot-release", "verify-labor-evidence-run"]) expect(workflow).not.toContain(removed);
    expect(JSON.parse(readFileSync("package.json", "utf8")).scripts).not.toHaveProperty("check:labor-pilot-release");
    for (const removed of [".github/workflows/labor-release-evidence.yml", "src/lib/labor-pilot-release.ts", "scripts/check-labor-pilot-release.ts"]) expect(existsSync(removed)).toBe(false);
    expect(existsSync(".github/workflows/labor-catalog-staging.yml")).toBe(true);
  });
  it("passes explicit production Retail DMS configuration to the app without replacing host defaults when unset", () => {
    expect(workflow).toContain("secrets.RETAIL_DMS_PILOT_CONFIG");
    expect(workflow).not.toContain("vars.RETAIL_DMS_PILOT_CONFIG");
    const mask = workflow.indexOf("::add-mask::");
    expect(mask).toBeGreaterThan(-1);
    expect(mask).toBeLessThan(workflow.indexOf("ssh -i"));
    expect(workflow).toContain('if [ -n "$RETAIL_PILOT_CONFIG_B64" ]; then');
    expect(workflow.indexOf("RETAIL_DMS_PILOT_CONFIG is invalid")).toBeLessThan(workflow.indexOf("git checkout --detach"));
    expect(workflow).toContain("Retail DMS pilot settings verified in production app container.");
    expect(workflow).not.toContain("RETAIL_DMS_PILOT_CONFIG }}'");
  });
});
