# Vehicle intelligence — repeat repairs and verified repair knowledge

## Operator workflow
Open a diagnostic case and select **Repair knowledge**, or select **Repeat repairs & verified knowledge** from the technician console's Vehicle Intelligence Check. The page lists prior closed repair orders for the same verified vehicle and exact latest recorded concern, and a separate library of qualifying outcomes for other vehicles with the same current registry year/make/model and exact concern. Expand a row to read the recorded cause, actual correction and verification; open the source diagnostic case for evidence.

## Guardrails
- Read-only: no diagnosis, approval, parts purchase, warranty determination, comeback assignment or QC decision is written.
- Only existing records are used. The generic concern key is not a matching category; the initial fingerprint is not used after concern revision.
- Current vehicle identity must have a valid VIN, no duplicate marker and no merge target. Similarity is not verified configuration or fitment.
- Candidate ROs must have closed before current RO intake, in the same organization; every source is checked against existing diagnostic case, evidence, reasoning and RO location permissions.
- Verified label requires a currently closed diagnostic case, latest confirmed conclusion, matching latest published diagnosis handoff and current passed verification checksums, current RO diagnosis, completed associated jobs and latest passing QC including necessary peer and road-test results. R3 independent reviewer is required; R4 is excluded.
- A repeated concern is not an established comeback or causal attribution. No rates are calculated from this limited sample.
- At most 30 recent candidate cases per group are evaluated, before access filtering. Search coverage is deliberately bounded; zero means no authorized qualifying result in the reviewed sample, not no repair in the portfolio. Exact-text matching trades coverage for reliability.

## Next increment
Add governed symptom/DTC categories, explicit comeback linkage, history coverage and read-only fleet analytics with an eligible completed-repair denominator; validate the positive path with synthetic end-to-end repair and QC records. Do not infer effectiveness or staff performance from missing historical data.
