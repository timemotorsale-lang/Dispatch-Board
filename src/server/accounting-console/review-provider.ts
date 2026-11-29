import type { ReviewCandidate, ReviewMode, ReviewTask } from "@/lib/accounting-console/review-assistant";

type Fetcher = typeof fetch;
let active = 0;
let minute = 0;
let requests = 0;
export async function rankReviewCandidates(task: ReviewTask, candidates: ReviewCandidate[], env = process.env, request: Fetcher = fetch):
  Promise<{ candidates: ReviewCandidate[]; mode: ReviewMode; model?: string }> {
  if (env.ACCOUNTING_AI_ENABLED !== "true" || candidates.length < 2) return { candidates, mode: "rules" };
  const token = env.ACCOUNTING_AI_API_KEY?.trim(), model = env.ACCOUNTING_AI_MODEL?.trim();
  if (!token || !model) return { candidates, mode: "fallback" };
  const window = Math.floor(Date.now() / 60000);
  if (window !== minute) { minute = window; requests = 0; }
  if (active >= 3 || requests >= 24) return { candidates, mode: "fallback" };
  active++; requests++;
  try {
    const indexes = candidates.map((_, index) => index);
    const response = await request("https://api.openai.com/v1/responses", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, store: false, max_output_tokens: 250, tools: [],
        instructions: "Rank candidate indices for a human accounting review using only numeric signals. Prefer explicit approved rules, then strong matching evidence. Do not omit any index, make factual claims, or determine approval.",
        input: JSON.stringify({ task, options: candidates.map((item, index) => ({ i: index,
          overlap: item.signals.overlap, days: item.signals.days, frequency: item.signals.frequency,
          explicitRule: item.signals.explicitRule, processorRows: item.signals.processorRows })) }),
        text: { format: { type: "json_schema", name: "review_order", strict: true, schema: {
          type: "object", properties: { order: { type: "array", items: { type: "integer", enum: indexes } } },
          required: ["order"], additionalProperties: false,
        } } },
      }),
    });
    if (!response.ok) return { candidates, mode: "fallback" };
    const data = await response.json() as { status?: string; output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }> };
    const output = data.output?.filter(item => item.type === "message").flatMap(item => item.content ?? []).filter(item => item.type === "output_text");
    if (data.status !== "completed" || output?.length !== 1 || typeof output[0].text !== "string") return { candidates, mode: "fallback" };
    const { order } = JSON.parse(output[0].text) as { order?: number[] };
    if (!Array.isArray(order) || order.length !== indexes.length || new Set(order).size !== indexes.length || !order.every(i => indexes.includes(i))) {
      return { candidates, mode: "fallback" };
    }
    return { candidates: order.map(i => candidates[i]), mode: "ai", model };
  } catch {
    return { candidates, mode: "fallback" };
  } finally { active--; }
}
