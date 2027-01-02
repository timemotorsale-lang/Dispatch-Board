import { approvedVideoScript } from "@/lib/sales-video-assistant";
type Env = Record<string, string | undefined>;
let active = 0, minute = 0, requests = 0;
export const voices = ["alloy", "nova", "onyx"] as const;
export function videoAiEnabled(env: Env = process.env) {
  return env.TMS_MEDIA_AI_ENABLED === "true" && Boolean(env.TMS_MEDIA_AI_API_KEY?.trim() && env.TMS_MEDIA_AI_MODEL?.trim() && env.TMS_MEDIA_AI_TTS_MODEL?.trim());
}
export class VideoAiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
async function call(path: string, body: object, env: Env, request: typeof fetch) {
  if (!videoAiEnabled(env)) throw new VideoAiError("AI is not configured. Use local draft or upload narration.", 503);
  const now = Math.floor(Date.now() / 60000);
  if (minute !== now) { minute = now; requests = 0; }
  if (active >= 2 || requests >= 12) throw new VideoAiError("AI is busy. Try again shortly.", 429);
  active++; requests++;
  try {
    const response = await request("https://api.openai.com/v1/" + path, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25000),
      headers: { Authorization: "Bearer " + env.TMS_MEDIA_AI_API_KEY!.trim(), "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error("Provider unavailable");
    // Bound both the response size and the entire request lifetime.
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing provider output");
    const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error("Output too large"); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, bytes);
  } catch { throw new VideoAiError("AI could not complete the request. Try again or use local tools.", 502); }
  finally { active--; }
}
export async function chooseVideoDraft(drafts: string[], env: Env = process.env, request: typeof fetch = fetch) {
  const result = await call("responses", {
    model: env.TMS_MEDIA_AI_MODEL, store: false, tools: [], max_output_tokens: 128,
    instructions: "Choose the most natural short voiceover among these provided factual options. Return only the zero-based index. Do not write any new claims.",
    input: JSON.stringify(drafts), text: { format: { type: "json_schema", name: "draft_choice", strict: true, schema: { type: "object", properties: { index: { type: "integer", enum: [0, 1, 2] } }, required: ["index"], additionalProperties: false } } }
  }, env, request);
  try {
    const data = JSON.parse(result.toString("utf8")) as {status?: string; output?: {type: string; content?: {type: string; text?: string}[]}[]};
    const outputs = data.output?.filter(x => x.type === "message").flatMap(x => x.content ?? []).filter(x => x.type === "output_text");
    if (data.status !== "completed" || outputs?.length !== 1) throw new Error();
    const index = JSON.parse(outputs[0].text ?? "").index;
    if (!Number.isInteger(index) || !drafts[index]) throw new Error();
    return drafts[index];
  } catch { throw new VideoAiError("AI draft was not valid. Use the local draft.", 502); }
}
export async function narrateVideo(drafts: string[], script: unknown, voice: unknown, env: Env = process.env, request: typeof fetch = fetch) {
  if (!approvedVideoScript(drafts, script)) throw new VideoAiError("Use an approved vehicle-fact draft before generating AI narration.", 400);
  if (!voices.some(v => v === voice)) throw new VideoAiError("Choose a supported voice.", 400);
  const result = await call("audio/speech", { model: env.TMS_MEDIA_AI_TTS_MODEL, input: script, voice, response_format: "mp3" }, env, request);
  if (!(result.length > 3 && (result.subarray(0, 3).toString() === "ID3" || (result[0] === 255 && (result[1] & 224) === 224)))) throw new VideoAiError("AI narration did not return audio.", 502);
  return result;
}
