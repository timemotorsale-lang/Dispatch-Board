# TMS inventory acquisition entry

Approved scope for review: Retail DMS and inventory worklist provide a dedicated Add inventory vehicle action. Use the existing transactional compact intake service, not a separate vehicle registry or repair workflow.

Benchmark: public Frazer General Vehicle Information guide (https://www.frazerhelp.com/help-manual/vehicleinformation.htm) documents VIN decoding, unique stock, source, acquisition date and cost; DealerCenter support (https://support.dealercenter.net/hc/en-us/articles/360035880012-Mobile-App-Inventory) documents inventory search and VIN scanner. These are published behaviors, not verified authenticated transaction flows. TMS uses its own compact intake layout and governed inventory number, explicit acquisition authority, pending cost and receiving condition.

Acceptance: authorized store staff can enter or decode VIN, confirm identity and acquisition authority, record acquisition and receiving, then save one canonical inventory cycle atomically. Existing open inventory goes to its record instead of duplicating it. Previously registered vehicles without open cycles use canonical identity. Unavailable or unpermitted locations cannot launch the form; the existing service remains authoritative at save. No repair order, publication or retail release occurs. Unchanged retries reuse the existing receipt; a concurrent new cycle is blocked by the existing transaction/version rules. Existing advisor and recon entry points retain their original behavior.

Owner review: add a synthetic unit, verify saved worklist record and no repair order, then explicitly approve committing. No production change or migration is required.

## Intake facts refinement

Exterior color is canonical vehicle data; known colors are preserved. Key count (including zero) is recorded in intake; blank means unknown. The selling price is an optional starting asking price in the intake revision, available to authorized pricing staff and carried into the pricing workspace; it is not a published price or release approval.

## Compact VIN and recall research
Public Frazer inventory documentation confirms automatic VIN identity and vehicle feature decoding. TMS uses its existing NHTSA vPIC source, exposes returned specifications in a collapsed panel, and saves a matching server-fetched decode for new inventory vehicles. Interior color is a staff observation in canonical specifications; VIN does not determine observed paint/interior color. Unknowns remain blank. NHTSA's documented public recall API is model-level; no evidence of a documented public VIN-open API was established. The recall panel automatically searches potential campaigns, provides the official VIN lookup, and shows dated recorded VIN outcomes when authorized. Saved vehicle safety records remain the authority for review; no automatic clearance or release. Source failures never block acquisition. Existing inventory remains protected from duplicate writes.
