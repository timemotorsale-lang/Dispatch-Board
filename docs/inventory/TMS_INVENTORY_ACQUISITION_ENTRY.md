# TMS inventory acquisition entry

Approved scope for review: Retail DMS and inventory worklist provide a dedicated Add inventory vehicle action. Use the existing transactional compact intake service, not a separate vehicle registry or repair workflow.

Benchmark: public Frazer General Vehicle Information guide (https://www.frazerhelp.com/help-manual/vehicleinformation.htm) documents VIN decoding, unique stock, source, acquisition date and cost; DealerCenter support (https://support.dealercenter.net/hc/en-us/articles/360035880012-Mobile-App-Inventory) documents inventory search and VIN scanner. These are published behaviors, not verified authenticated transaction flows. TMS uses its own compact intake layout and governed inventory number, explicit acquisition authority, pending cost and receiving condition.

Acceptance: authorized store staff can enter or decode VIN, confirm identity and acquisition authority, record acquisition and receiving, then save one canonical inventory cycle atomically. Existing open inventory goes to its record instead of duplicating it. Previously registered vehicles without open cycles use canonical identity. Unavailable or unpermitted locations cannot launch the form; the existing service remains authoritative at save. No repair order, publication or retail release occurs. Unchanged retries reuse the existing receipt; a concurrent new cycle is blocked by the existing transaction/version rules. Existing advisor and recon entry points retain their original behavior.

Owner review: add a synthetic unit, verify saved worklist record and no repair order, then explicitly approve committing. No production change or migration is required.
