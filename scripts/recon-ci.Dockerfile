# Disposable Linux CI only; production is built by the existing deployment workflow.
FROM node:24-bookworm AS node-runtime
FROM postgres:17-bookworm

COPY --from=node-runtime /usr/local/ /usr/local/
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/recon-chromium
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /work
COPY . .
RUN npm ci
RUN DATABASE_URL=postgresql://recon_ci:recon_ci_fixture@127.0.0.1:55617/tms_recon_test?schema=dispatch_board_e2e_tms_recon_m3fresh npm run db:generate
ARG RECON_BROWSER=1
RUN if [ "$RECON_BROWSER" = 1 ]; then npx playwright install --with-deps chromium; fi
RUN useradd --create-home --uid 10001 --shell /bin/bash recon-ci \
    && chown -R recon-ci:recon-ci /work \
    && mkdir -p /opt/recon-chromium \
    && chmod -R a+rX /opt/recon-chromium
