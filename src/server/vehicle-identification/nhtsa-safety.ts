import { createNhtsaSourceCache, type NhtsaSourceState } from "./nhtsa-source-cache";
import { getNhtsaPublicCatalog } from "./nhtsa-public-catalog";

export type SafetyRelevance = "CONCERN_MATCH" | "SAFETY_REVIEW" | "BACKGROUND";

export type NhtsaRecallAdvisory = {
  campaignNumber: string;
  component: string;
  consequence: string | null;
  manufacturer: string | null;
  parkIt: boolean;
  parkOutside: boolean;
  remedy: string | null;
  relevance: SafetyRelevance;
  relevanceReasons: string[];
  reportReceivedDate: string | null;
  summary: string;
  verificationLabel: "Potentially applicable—verify by VIN";
};

export type NhtsaComplaintPattern = {
  component: string;
  count: number;
  relevance: SafetyRelevance;
  relevanceReasons: string[];
  sampleSummaries: string[];
};

export type NhtsaSafetyIntelligence = {
  complaints: NhtsaComplaintPattern[];
  concernEvaluated: string;
  manufacturerCommunications: {
    label: "Diagnostic guidance—not a recall";
    message: string;
    sourceUrl: string;
    status: "OFFICIAL_DATASET_SEARCH";
  };
  catalog: Awaited<ReturnType<typeof getNhtsaPublicCatalog>>;
  sources: { recalls: NhtsaSourceState; complaints: NhtsaSourceState };
  coverage: { recallCampaigns: number | null; complaintReports: number | null; complaintReportsGrouped: number; complaintGroups: number; omittedComplaintReports: number; omittedRecallRows: number };
  model: { make: string; model: string; year: number };
  recalls: NhtsaRecallAdvisory[];
  retrievedAt: string;
  sourcePolicy: {
    complaints: string;
    recalls: string;
    vinVerificationUrl: string;
  };
  warnings: string[];
};

type Fetcher = typeof fetch;
type Row = Record<string, unknown>;
const sharedCache = createNhtsaSourceCache<Row>();

const SAFETY_CATEGORIES = [
  { label: "Air bags / restraints", terms: ["airbag", "air bag", "srs", "restraint", "seat belt"] },
  { label: "Brakes", terms: ["brake", "braking", "abs", "hydraulic"] },
  { label: "Steering", terms: ["steer", "steering"] },
  { label: "Engine / power loss", terms: ["engine", "stall", "stalls", "power loss", "acceleration", "propulsion"] },
  { label: "Transmission / drivetrain", terms: ["transmission", "drivetrain", "power train", "powertrain", "gearbox", "shift", "clutch"] },
  { label: "Fuel", terms: ["fuel", "gasoline", "diesel", "pump", "leak"] },
  { label: "Electrical / fire", terms: ["electrical", "battery", "fire", "smoke", "burning", "short circuit"] },
  { label: "Visibility", terms: ["windshield", "wiper", "visibility", "camera", "lighting", "headlight"] },
  { label: "Tires / wheels", terms: ["tire", "wheel"] },
  { label: "Structure / latches", terms: ["door", "latch", "hood", "structure"] },
] as const;

function text(row: Row, ...keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return null;
}

function bool(row: Row, ...keys: string[]) {
  for (const key of keys) if (typeof row[key] === "boolean") return row[key] as boolean;
  return false;
}

function categories(value: string) {
  const normalized = value.toLocaleLowerCase();
  return SAFETY_CATEGORIES.filter((category) => category.terms.some((term) => normalized.includes(term))).map((category) => category.label);
}

function relevance(concern: string, evidence: string, fallback: SafetyRelevance) {
  const concernCategories = categories(concern);
  const evidenceCategories = categories(evidence);
  const matches = concernCategories.filter((category) => evidenceCategories.includes(category));
  return { relevance: matches.length ? "CONCERN_MATCH" as const : fallback, relevanceReasons: matches };
}

async function request(endpoint: string, fetcher: Fetcher) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7_000);
  try {
    const response = await fetcher(endpoint, { headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new Error(`NHTSA returned HTTP ${response.status}.`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("NHTSA response has no body.");
    const decoder = new TextDecoder();
    let body = "", bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 20 * 1024 * 1024) { await reader.cancel(); throw new Error("NHTSA response exceeds safe size."); }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    const payload = JSON.parse(body) as { results?: Row[]; Results?: Row[] };
    const rows = payload.results ?? payload.Results;
    if (!Array.isArray(rows) || rows.length > 20000 || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("Invalid NHTSA result format.");
    // Keep only public fields needed for this view, never returned complaint VINs.
    const keys = endpoint.includes("recallsByVehicle") ? ["NHTSACampaignNumber", "nhtsaCampaignNumber", "Component", "component", "Consequence", "consequence", "Manufacturer", "manufacturer", "parkIt", "parkOutSide", "parkOutside", "Remedy", "remedy", "Summary", "summary", "ReportReceivedDate", "reportReceivedDate"] : ["odiNumber", "ODINumber", "components", "Components", "summary", "Summary"];
    return rows.map(row => Object.fromEntries(keys.filter(key => key in row).map(key => [key, row[key]])));
  } finally {
    clearTimeout(timeout);
  }
}

export async function getNhtsaSafetyIntelligence(input: { concern?: string; fetcher?: Fetcher; make: string; model: string; now?: () => Date; year: number; refresh?: boolean; search?: string; catalogVariant?: string; verifiedConfiguration?: string | null; cache?: ReturnType<typeof createNhtsaSourceCache<Row>>; catalog?: typeof getNhtsaPublicCatalog }): Promise<NhtsaSafetyIntelligence> {
  const year = Number(input.year);
  const make = input.make.trim();
  const model = input.model.trim();
  const concern = input.concern?.trim().slice(0, 2_000) ?? "";
  if (!Number.isInteger(year) || year < 1886 || year > new Date().getFullYear() + 2 || !make || !model || make.length > 100 || model.length > 120) throw new Error("Year, make, and model are required for NHTSA safety intelligence.");

  const query = `make=${encodeURIComponent(make.toUpperCase())}&model=${encodeURIComponent(model.toUpperCase())}&modelYear=${year}`;
  const fetcher = input.fetcher ?? fetch;
  const now = input.now ?? (() => new Date());
  const cache = input.cache ?? (input.fetcher ? createNhtsaSourceCache<Row>() : sharedCache);
  const recallUrl = `https://api.nhtsa.gov/recalls/recallsByVehicle?${query}`;
  const complaintUrl = `https://api.nhtsa.gov/complaints/complaintsByVehicle?${query}`;
  const [recallResult, complaintResult, catalog] = await Promise.all([
    cache(recallUrl, () => request(recallUrl, fetcher), now, input.refresh),
    cache(complaintUrl, () => request(complaintUrl, fetcher), now, input.refresh),
    (input.catalog ?? getNhtsaPublicCatalog)({ make, model, year, search: input.search?.trim().slice(0, 200), catalogVariant: input.catalogVariant, verifiedConfiguration: input.verifiedConfiguration, now }),
  ]);
  const warnings: string[] = [];
  const recallRows = recallResult.rows;
  const complaintRows = complaintResult.rows;
  if (recallResult.state.status === "UNAVAILABLE") warnings.push("Model-level recall campaigns are temporarily unavailable from NHTSA.");
  if (complaintResult.state.status === "UNAVAILABLE") warnings.push("NHTSA complaint reports are temporarily unavailable.");
  if (recallResult.state.status === "STALE") warnings.push("Recall results are from the last successful lookup; the source refresh failed.");
  if (complaintResult.state.status === "STALE") warnings.push("Complaint results are from the last successful lookup; the source refresh failed.");

  const recallMatches = recallRows.map((row): NhtsaRecallAdvisory | null => {
    const campaignNumber = text(row, "NHTSACampaignNumber", "nhtsaCampaignNumber");
    const summary = text(row, "Summary", "summary");
    if (!campaignNumber || !summary) return null;
    const component = text(row, "Component", "component") ?? "Component not reported";
    const match = relevance(concern, `${component} ${summary} ${text(row, "Consequence", "consequence") ?? ""}`, "SAFETY_REVIEW");
    return {
      campaignNumber, component, consequence: text(row, "Consequence", "consequence"), manufacturer: text(row, "Manufacturer", "manufacturer"),
      parkIt: bool(row, "parkIt"), parkOutside: bool(row, "parkOutSide", "parkOutside"), remedy: text(row, "Remedy", "remedy"),
      ...match, reportReceivedDate: text(row, "ReportReceivedDate", "reportReceivedDate"), summary,
      verificationLabel: "Potentially applicable—verify by VIN",
    };
  }).filter((item): item is NhtsaRecallAdvisory => Boolean(item)).sort((a, b) => Number(b.parkIt || b.parkOutside) - Number(a.parkIt || a.parkOutside) || Number(b.relevance === "CONCERN_MATCH") - Number(a.relevance === "CONCERN_MATCH"));
  const uniqueRecalls = new Map<string, NhtsaRecallAdvisory>();
  for (const item of recallMatches) {
    const previous = uniqueRecalls.get(item.campaignNumber);
    if (!previous) uniqueRecalls.set(item.campaignNumber, item);
    else uniqueRecalls.set(item.campaignNumber, { ...previous, parkIt: previous.parkIt || item.parkIt, parkOutside: previous.parkOutside || item.parkOutside, relevance: previous.relevance === "CONCERN_MATCH" || item.relevance === "CONCERN_MATCH" ? "CONCERN_MATCH" : previous.relevance, relevanceReasons: [...new Set([...previous.relevanceReasons, ...item.relevanceReasons])] });
  }
  const recalls = [...uniqueRecalls.values()];

  const complaintGroups = new Map<string, { count: number; samples: string[] }>();
  const seenComplaintIds = new Set<string>();
  let complaintReportsGrouped = 0;
  for (const row of complaintRows) {
    const id = text(row, "odiNumber", "ODINumber");
    if (id && seenComplaintIds.has(id)) continue;
    if (id) seenComplaintIds.add(id);
    complaintReportsGrouped++;
    const component = text(row, "components", "Components") ?? "Component not reported";
    const summary = text(row, "summary", "Summary");
    const group = complaintGroups.get(component) ?? { count: 0, samples: [] };
    group.count += 1;
    if (summary && group.samples.length < 2) group.samples.push(summary.slice(0, 500));
    complaintGroups.set(component, group);
  }
  const allComplaints = [...complaintGroups.entries()].map(([component, group]): NhtsaComplaintPattern => ({
    component, count: group.count, sampleSummaries: group.samples,
    ...relevance(concern, `${component} ${group.samples.join(" ")}`, "BACKGROUND"),
  })).sort((a, b) => Number(b.relevance === "CONCERN_MATCH") - Number(a.relevance === "CONCERN_MATCH") || b.count - a.count);
  const complaints = allComplaints.slice(0, 12);
  const omittedRecallRows = recallRows.length - recallMatches.length;
  if (omittedRecallRows) warnings.push(`${omittedRecallRows} recall source rows could not be interpreted. Verify with the official lookup.`);

  return {
    complaints, concernEvaluated: concern, catalog,
    sources: { recalls: recallResult.state, complaints: complaintResult.state },
    coverage: { recallCampaigns: recallResult.state.status === "UNAVAILABLE" || omittedRecallRows > 0 ? null : recalls.length, complaintReports: complaintResult.state.status === "UNAVAILABLE" ? null : complaintReportsGrouped, complaintReportsGrouped, complaintGroups: allComplaints.length, omittedComplaintReports: complaintReportsGrouped - complaints.reduce((count, item) => count + item.count, 0), omittedRecallRows },
    manufacturerCommunications: {
      label: "Diagnostic guidance—not a recall",
      message: "Review official manufacturer communications and service bulletins as diagnostic guidance. Applicability and repair procedures must be confirmed for this vehicle before use.",
      sourceUrl: "https://www.nhtsa.gov/nhtsa-datasets-and-apis",
      status: "OFFICIAL_DATASET_SEARCH",
    },
    model: { make, model, year }, recalls, retrievedAt: now().toISOString(),
    sourcePolicy: {
      complaints: "Background reports only—not a diagnosis or repair instruction.",
      recalls: "Model-level campaigns only. Never treated as an open VIN-specific recall.",
      vinVerificationUrl: "https://www.nhtsa.gov/recalls",
    }, warnings,
  };
}
