# TMS Recon verification report

**Status:** Documentation baseline, 2026-12-26. Application verification has not begun. No tests are claimed as passed.

## Evidence register

| Required check | Result | Evidence |
|---|---|---|
| Step 0 repository and architecture audit | Not run | Pending implementation instruction |
| Existing automated baseline | Not run | — |
| Unit / integration | Not run | — |
| Playwright A–F | Not run | — |
| Classic regression and interoperability | Not run | — |
| Lint / typecheck / build / dependency security | Not run | — |
| Isolated migration / recovery | Not run | — |
| Authenticated desktop and mobile visual review | Not run | — |
| Independent implementation review | Not run | — |
| 200+ synthetic order performance | Not run | — |
| Provider simulation and real integration readiness | Not run | — |
| Production deployment and health | Not run / not authorized | — |

## Per-check evidence template

Milestone; acceptance IDs; commit; environment (no secrets); fixture IDs/count; command; timestamp; pass/fail/not-run; actual exit/status; findings; review artifacts; limitation; remediation; retest evidence. For visual review also record route, role, viewport, actions and observed state. For performance record dataset, hardware, pagination, query count, run count and measured latency. Do not include private customer data.

## Release and rollback checklist (pending)

Verify clean approved revision and required CI; obtain merge/deploy authority; verify secure backup and migration recovery; preserve prior deployable image/configuration; confirm health and deployed revision; check Classic and TMS Recon authorized access; validate no unauthorized messages and existing Collections safeguards; activate all authorized staff only after approved operational release. Enable channel-specific external messaging only after separately verified integration and authorized activation. Roll back using verified runbook or disable the new workspace independently; do not erase audit history or assume reverting an image reverses a migration.

Final report must distinguish built, tested, verified, committed, pushed, merged, deployed and activated, and list remaining risks, decisions, limitations and review instructions.
