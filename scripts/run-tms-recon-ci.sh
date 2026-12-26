#!/usr/bin/env bash
# Run only on an ephemeral GitHub-hosted Linux worker, never on a workstation.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $(uname -s) == Linux ]] || { echo 'Recon CI requires Linux GitHub Actions' >&2; exit 1; }
suite=${1:-}
case "$suite" in
  domain) schema=dispatch_board_e2e_tms_recon_m3fresh ;;
  browser-interactions|browser-journeys|browser-analytics) schema=dispatch_board_e2e_tms_recon_m2visual ;;
  browser-off) schema=dispatch_board_e2e_tms_recon_off ;;
  *) echo "Unknown Recon CI suite: $suite" >&2; exit 1 ;;
esac

if [[ ${2:-} == --isolated ]]; then
  [[ $(id -g) == "$3" && $(id -gn) == tms-recon-ci ]] || { echo 'Missing test process isolation' >&2; exit 1; }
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
      npm run test:e2e -- src/tests/e2e/tms-recon-board.spec.ts src/tests/e2e/tms-recon-board-m2.spec.ts src/tests/e2e/tms-recon-board-m3.spec.ts src/tests/e2e/tms-recon-lot-detail.spec.ts src/tests/e2e/tms-recon-reopen.spec.ts src/tests/e2e/tms-recon-role-action-matrix.spec.ts src/tests/e2e/tms-recon-vin-tab.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-journeys)
      npm run test:e2e -- src/tests/e2e/tms-recon-complex-exception.spec.ts src/tests/e2e/tms-recon-integrated-lifecycle.spec.ts src/tests/e2e/tms-recon-inventory-lifecycle.spec.ts src/tests/e2e/tms-recon-older-parts.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-analytics)
      npm run test:e2e -- src/tests/e2e/tms-recon-alert-preferences.spec.ts src/tests/e2e/tms-recon-blocker-evidence.spec.ts src/tests/e2e/tms-recon-board-m4-m5.spec.ts src/tests/e2e/tms-recon-populated-performance.spec.ts --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
    browser-off)
      npm run test:e2e -- src/tests/e2e/tms-recon-board.spec.ts --grep 'OFF board and TV' --workers=1 --retries=0 --max-failures=1 --trace=retain-on-failure ;;
  esac
  exit
fi

# Use dedicated primary group and an OUTPUT allowlist, so network isolation applies
# to the test runner, its dev server, and the browser without blocking the GitHub
# runner's own job/artifact reporting. Refuse to run if isolation cannot be installed.
container=${RECON_CI_POSTGRES_CONTAINER:-}
[[ "$container" =~ ^[0-9a-f]{12,64}$ ]] || { echo 'Missing disposable PostgreSQL container ID' >&2; exit 1; }
db_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$container")
[[ "$db_ip" =~ ^(10\.[0-9]+\.[0-9]+\.[0-9]+|192\.168\.[0-9]+\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+)$ ]] || { echo 'Unexpected private PostgreSQL network' >&2; exit 1; }
readonly group=tms-recon-ci chain=TMS_RECON_CI
sudo groupadd --system "$group"
gid=$(getent group "$group" | cut -d: -f3)
[[ "$gid" =~ ^[0-9]+$ ]] || exit 1
# Keep these rules for the disposable hosted VM lifetime, also confining any orphaned test child.
sudo iptables -w -N "$chain"
sudo iptables -w -A "$chain" -d 127.0.0.0/8 -j RETURN
# Docker may translate the published loopback DB address before OUTPUT filtering.
sudo iptables -w -A "$chain" -d "$db_ip" -p tcp --dport 5432 -j RETURN
sudo iptables -w -A "$chain" -j REJECT
sudo iptables -w -I OUTPUT 1 -m owner --gid-owner "$gid" -j "$chain"
sudo ip6tables -w -N "$chain"
sudo ip6tables -w -A "$chain" -d ::1/128 -j RETURN
sudo ip6tables -w -A "$chain" -j REJECT
sudo ip6tables -w -I OUTPUT 1 -m owner --gid-owner "$gid" -j "$chain"
sudo iptables -w -C OUTPUT -m owner --gid-owner "$gid" -j "$chain"
sudo ip6tables -w -C OUTPUT -m owner --gid-owner "$gid" -j "$chain"

# No inherited credentials, proxies, provider endpoints or runtime tokens. Only
# synthetic allowlisted inputs are passed into the network-restricted processes.
sudo -u "$(id -un)" -g "$group" env -i \
  PATH="$PATH" HOME="$HOME" CI=true GITHUB_ACTIONS=true TZ=America/Chicago \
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
  bash "$0" "$suite" --isolated "$gid"
