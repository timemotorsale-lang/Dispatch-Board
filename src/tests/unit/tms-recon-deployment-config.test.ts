import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const defaults = {
  TMS_RECON_BOARD: "OFF",
  TMS_RECON_INTERNAL_ALERTS: "OFF",
  TMS_RECON_SMS_SENDING: "OFF",
  TMS_RECON_EMAIL_SENDING: "OFF",
  TMS_RECON_CONTACT_HASH_KEY: "",
  TMS_RECON_SMS_CALLBACKS: "OFF",
  TMS_RECON_SMS_ROUTING_VERIFIED: "NO",
  TMS_RECON_SMS_ORGANIZATION_ID: "",
  TMS_RECON_SMS_LOCATION_ID: "",
  TMS_RECON_SMS_FROM: "",
  TMS_RECON_SMS_ACCOUNT_SID: "",
  TMS_RECON_SMS_AUTH_TOKEN: "",
  TMS_RECON_EMAIL_CALLBACKS: "OFF",
  TMS_RECON_EMAIL_ROUTING_VERIFIED: "NO",
  TMS_RECON_EMAIL_ORGANIZATION_ID: "",
  TMS_RECON_EMAIL_LOCATION_ID: "",
  TMS_RECON_EMAIL_FROM: "",
  TMS_RECON_EMAIL_WEBHOOK_SECRET: "",
  TMS_RECON_STAFF_SUMMARY_EMAIL_MODE: "OFF",
  TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED: "NO",
  TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID: "",
  TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID: "",
  TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID: "",
  TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT: "",
  TMS_RECON_PUBLIC_WEBHOOK_BASE_URL: "",
};

describe("Recon deployment boundary", () => {
  it.each(["deploy/docker/compose.yaml", "deploy/docker/portainer-stack.tailscale.yaml"])("passes independent settings to the app only: %s", path => {
    const source = readFileSync(path, "utf8").replace(/\r/g, "");
    const app = source.match(/^  app:\n[\s\S]*?(?=^  [\w-]+:|(?![\s\S]))/m)?.[0];
    expect(app).toBeDefined();
    for (const [key, value] of Object.entries(defaults)) {
      const mapping = `      ${key}: \${${key}:-${value}}`;
      expect(app).toContain(mapping);
      expect(source.split(mapping)).toHaveLength(2);
    }
    expect(app).toContain("COLLECTIONS_MODULE: ${COLLECTIONS_MODULE:-OFF}");
  });
  it("makes approved production deploys LIVE by default without changing local or delivery configuration", () => {
    const workflow = readFileSync(".github/workflows/deploy-production.yml", "utf8").replace(/\r/g, "");
    expect(workflow).toMatch(/recon_mode:\n[^\n]*\n[^\n]*\n        default: "LIVE"/);
    expect(workflow).toContain('LIVE) recon_config=deploy/docker/recon-release-live.env');
    expect(workflow).toContain('OFF) recon_config=deploy/docker/recon-release-off.env');
    expect(workflow).toContain("unset TMS_RECON_BOARD");
    expect(workflow.split('"${recon_env_args[@]}" -f')).toHaveLength(3);
    expect(workflow).toContain('recon_env_args=(--env-file "$recon_config")');
    expect(workflow).toContain('Recon initial activation requires external sending, publishing and callbacks OFF.');
    expect(workflow).toContain('e.TMS_RECON_BOARD!==process.argv[1]');
    expect(workflow.lastIndexOf('TMS Recon mode $RECON_RELEASE_MODE verified')).toBeGreaterThan(workflow.lastIndexOf('Collections host defaults preserved.'));
    for (const mode of ["LIVE", "OFF"]) {
      expect(readFileSync(`deploy/docker/recon-release-${mode.toLowerCase()}.env`, "utf8").replace(/\r/g, "")).toBe(`TMS_RECON_BOARD=${mode}\n`);
    }
  });
  it("ships disabled channels and blank credentials, with the existing internal scheduler route", () => {
    const env = readFileSync("deploy/docker/.env.example", "utf8").split(/\r?\n/);
    for (const [key, value] of Object.entries(defaults)) expect(env).toContain(`${key}=${value}`);
    expect(readFileSync("deploy/docker/scripts/run-production-scheduler.mjs", "utf8")).toContain('"/api/cron/tms-recon"');
  });
});
