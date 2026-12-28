#!/usr/bin/env bash
# Run only inside the disposable, network-none Linux CI container.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $(uname -s) == Linux && -f /.dockerenv ]] || { echo 'Recon CI requires its disposable Linux container' >&2; exit 1; }
[[ $(ls -1 /sys/class/net) == lo ]] || { echo 'Recon CI requires a loopback-only network namespace' >&2; exit 1; }
suite=${1:-}
case "$suite" in
  domain) schema=dispatch_board_e2e_tms_recon_m3fresh ;;
  browser-interactions|browser-journeys|browser-analytics|browser-invoice) schema=dispatch_board_e2e_tms_recon_m2visual ;;
  browser-off) schema=dispatch_board_e2e_tms_recon_off ;;
  *) echo "Unknown Recon CI suite: $suite" >&2; exit 1 ;;
esac

if [[ ${2:-} == --isolated ]]; then
  [[ $(id -un) == recon-ci && $(id -u) != 0 ]] || { echo 'Missing non-root test process isolation' >&2; exit 1; }
  readonly DATABASE_URL="postgresql://recon_ci:recon_ci_fixture@127.0.0.1:55617/tms_recon_test?schema=$schema"
  export DATABASE_URL E2E_DATABASE_URL="$DATABASE_URL" RECON_CI_SUITE="$suite"
  export PLAYWRIGHT_BASE_URL=http://127.0.0.1:55619
  export TMS_RECON_BOARD=OFF TMS_RECON_TEST_MODE=OFF TMS_RECON_INTERNAL_ALERTS=OFF
  if [[ "$suite" == browser-* && "$suite" != browser-off ]]; then
    export TMS_RECON_BOARD=LIVE TMS_RECON_TEST_MODE=LIVE TMS_RECON_INTERNAL_ALERTS=LIVE
  fi
  export TMS_RECON_COMMUNICATIONS_ISOLATED_TEST=YES TMS_RECON_PROMISE_ISOLATED_TEST=YES
  export TMS_RECON_ALERTS_ISOLATED_TEST=YES TMS_RECON_EXCEPTION_ISOLATED_TEST=YES
  echo "Running $suite against disposable local schema $schema with no external access."
  npm run db:migrate:deploy
  npm run db:seed
  node scripts/recon-ci-fixtures.mjs
  case "$suite" in
    domain)
      node node_modules/vitest/vitest.mjs run src/tests/unit/tms-recon- src/tests/unit/customer-promise src/tests/unit/recon-board-preferences.test.ts --maxWorkers=1 ;;
    browser-interactions)
      npm run test:e2e -- src/tests/e2e/tms-recon-board.spec.ts src/tests/e2e/tms-recon-board-m2.spec.ts src/tests/e2e/tms-recon-board-m3.spec.ts src/tests/e2e/tms-recon-lot-detail.spec.ts src/tests/e2e/tms-recon-reopen.spec.ts src/tests/e2e/tms-recon-role-action-matrix.spec.ts src/tests/e2e/tms-recon-vin-tab.spec.ts --workers=1 --retries=0 --trace=retain-on-failure ;;
    browser-journeys)
      npm run test:e2e -- src/tests/e2e/tms-recon-complex-exception.spec.ts src/tests/e2e/tms-recon-integrated-lifecycle.spec.ts src/tests/e2e/tms-recon-inventory-lifecycle.spec.ts src/tests/e2e/tms-recon-older-parts.spec.ts src/tests/e2e/planned-outside-vendor.spec.ts src/tests/e2e/recon-focused-inventory-establishment.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-analytics)
      npm run test:e2e -- src/tests/e2e/tms-recon-alert-preferences.spec.ts src/tests/e2e/tms-recon-blocker-evidence.spec.ts src/tests/e2e/tms-recon-board-m4-m5.spec.ts src/tests/e2e/tms-recon-populated-performance.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-invoice)
      npm run test:e2e -- src/tests/e2e/recon-vendor-invoice-handoff.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-off)
      npm run test:e2e -- src/tests/e2e/tms-recon-board.spec.ts --grep 'OFF board and TV' --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
  esac
  exit
fi

# Docker owns network isolation. All database traffic stays on loopback, and no
# host port, Docker socket, or host filesystem is mounted into this container.
[[ $(id -u) == 0 ]] || { echo 'Container bootstrap requires its internal root user' >&2; exit 1; }
readonly pgdata=/tmp/recon-ci-postgres
install -d -m 700 -o postgres -g postgres "$pgdata"
pwfile=$(mktemp)
printf '%s\n' recon_ci_fixture > "$pwfile"
chmod 644 "$pwfile"
runuser -u postgres -- initdb -D "$pgdata" -U recon_ci --auth=scram-sha-256 --pwfile="$pwfile"
rm -f "$pwfile"
runuser -u postgres -- pg_ctl -D "$pgdata" -o '-h 127.0.0.1 -p 55617 -k /tmp' -w start
trap 'runuser -u postgres -- pg_ctl -D "$pgdata" -m fast -w stop' EXIT
PGPASSWORD=recon_ci_fixture createdb -h 127.0.0.1 -p 55617 -U recon_ci tms_recon_test

# No inherited credentials, proxies, provider endpoints or runtime tokens.
runuser -u recon-ci -- env -i \
  PATH="$PATH" HOME=/home/recon-ci CI=true GITHUB_ACTIONS=true TZ=America/Chicago \
  NODE_OPTIONS=--max-old-space-size=8192 NEXT_TELEMETRY_DISABLED=1 \
  AUTH_EMAIL_PROVIDER=console AUTH_PUBLIC_BASE_URL=http://127.0.0.1:55619 NEXT_PUBLIC_APP_URL=http://127.0.0.1:55619 \
  CRON_SECRET=synthetic-recon-ci-not-production \
  TMS_RECON_SMS_SENDING=OFF TMS_RECON_EMAIL_SENDING=OFF \
  TMS_RECON_SMS_CALLBACKS=OFF TMS_RECON_EMAIL_CALLBACKS=OFF \
  TMS_RECON_SMS_PUBLISH_MODE=OFF TMS_RECON_EMAIL_PUBLISH_MODE=OFF \
  TMS_RECON_SMS_LIVE_RELEASE_APPROVED=NO TMS_RECON_EMAIL_LIVE_RELEASE_APPROVED=NO \
  TMS_RECON_STAFF_SUMMARY_EMAIL_LIVE_RELEASE_APPROVED=NO \
  TMS_RECON_SMS_ROUTING_VERIFIED=NO TMS_RECON_EMAIL_ROUTING_VERIFIED=NO \
  TMS_RECON_STAFF_SUMMARY_EMAIL_MODE=OFF TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED=NO \
  COLLECTIONS_MODULE=OFF COLLECTIONS_SMS_SENDING=OFF COLLECTIONS_EMAIL_SENDING=OFF \
  NHTSA_PUBLIC_CATALOG_READ_ONLY=1 \
  PLAYWRIGHT_BROWSER_CHANNEL=bundled PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" \
  bash "$0" "$suite" --isolated
