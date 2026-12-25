
## Needed parts and photo-assisted identification (Dec 2026)

Parts Operations separates Needed parts, Buy & receive, Use & return, and Parts Search Workbook. The Needed parts list uses canonical repair-part demands, not a second list or estimate. Inline supplier quotes retain the specific demand ID and use normal purchase approval, receipt and retry controls; quotes do not create or order parts.

Enterprise reference patterns: CCC ONE public vehicle-damage/photo preliminary estimating job aid and Mitchell public intelligent-estimating descriptions (photo-assisted preliminary estimates, reviewed by an estimator). We adopted the workflow pattern, not their UI, proprietary catalog or model. Photo recommendations are limited to visible components and require staff confirmation; no diagnostic, fitment, pricing or purchasing claims. Original evidence can be retained through the existing repair attachment tool.

Vision is off by default. Configure an approved vision-capable OpenAI model and permitted data processing with REPAIR_PARTS_PHOTO_AI_ENABLED, REPAIR_PARTS_PHOTO_AI_API_KEY, and REPAIR_PARTS_PHOTO_AI_MODEL in server-only environment settings. Do not enable without management approval; never upload identifying/customer documents or people. Without configuration, inspected parts can still be entered manually.
