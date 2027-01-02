# TMS inventory bill of sale - baseline review

Review revision 0.1. Acquisition for resale only. This is a design baseline, not an activated or legally approved transaction template. The sample uses synthetic transaction data and must not be signed or entered in inventory. The fillable version has 37 interactive fields and separate handwritten signature/date spaces.

## Scope and safeguards

- Preserve the existing Forms & Documents catalog layout and all previously installed dealership forms and legal workflows.
- Do not expose review PDFs through the public application, mark the catalog entry ready, or use the draft in a real acquisition.
- Before activation, confirm the dealership's legal name, license number, and location configuration, review the template with qualified counsel, and map each field to authorized inventory facts or clearly entered transaction values.
- Do not default unknown mileage, lien, title, price, or payment facts to zero or clear/paid. Store the exact output, template revision, and source record context once issued. Keep the official title, odometer disclosure, applicable dealer purchase receipt, and other required documentation distinct.
- For additional sellers or terms, use a reviewed signed addendum containing the additional sellers' names, addresses, and signatures as appropriate.

## Baseline and verification

One US Letter page per PDF. Both visually inspected at 130 DPI. Fillable PDF checked for 37 canonical fields and nonempty widget appearances; five representative synthetic values were filled, saved, and reopened. Independent reviewer verified the acquisition-specific fields and layout for owner review. Final application mapping and runtime printing are not implemented or verified, and legal approval is pending.

## References

- Minnesota Rule 7400.5100: https://www.revisor.mn.gov/rules/7400.5100/
- Minnesota Statutes 168A.11: https://www.revisor.mn.gov/statutes/cite/168A.11
- FTC official Buyers Guide: https://www.ftc.gov/business-guidance/resources/buyers-guide-fillable-form
- Minnesota DVS PS2000A: https://assets.dps.mn.gov/files/dvs/dvs-ps2000a-application-to-title-register-a-vehicle.pdf?v=1797625412

Use official government PDFs in their applicable versions rather than redesigning them. Original TMS templates, official government forms, licensed forms, and existing workflow-owned documents remain distinct source types. Only the baseline review documents are included in this commit.
