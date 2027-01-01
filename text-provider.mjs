// A single bounded fallback on transient server or unavailable-model errors.
// The same Groq account and endpoint are used; quota/permission errors are never retried.
export const DEFAULT_TEXT_MODEL = "openai/gpt-oss-120b";
export const BACKUP_TEXT_MODEL = "openai/gpt-oss-20b";
const RETRIABLE = new Set([404, 408, 498, 500, 502, 503, 504]);
const MODEL_ERRORS = new Set(["model_decommissioned", "model_not_found", "model_not_available"]);

export function retryDelay(value, now = Date.now()) {
  if (!value) return 0;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim())
    ? Number(value) : (Date.parse(value) - now) / 1000;
  return Number.isFinite(seconds) ? Math.min(86400, Math.max(0, Math.ceil(seconds))) : 0;
}

async function readError(response) {
  // Read only a small error frame, never log or forward provider content.
  let buffer = "";
  let total = 0;
  const decoder = new TextDecoder();
  try {
    if (response.body) {
      for await (const bytes of response.body) {
        total += bytes.byteLength;
        if (total > 32_768) break;
        buffer += decoder.decode(bytes, {stream:true});
      }
      buffer += decoder.decode();
    }
    const code = JSON.parse(buffer)?.error?.code;
    return MODEL_ERRORS.has(code) ? code : "";
  } catch { return ""; }
  finally {
    response.body?.destroy?.();
    if (!response.body?.locked) await response.body?.cancel?.().catch(()=>{});
  }
}
export async function requestTextCompletion({
  fetchImpl, apiKey, model = DEFAULT_TEXT_MODEL, messages, stream, signal,
  vision = false, allowFallback = true, reasoningEffort, log = () => {}
}) {
  const primary = model || DEFAULT_TEXT_MODEL;
  const backup = primary === BACKUP_TEXT_MODEL ? DEFAULT_TEXT_MODEL : BACKUP_TEXT_MODEL;
  const models = vision || !allowFallback ? [primary] : [primary, backup];

  for (let i = 0; i < models.length; i++) {
    signal?.throwIfAborted();
    const selectedModel = models[i];
    // Send the documented reasoning option only to supported GPT-OSS text models.
    const effort = !vision && ["openai/gpt-oss-20b","openai/gpt-oss-120b"].includes(selectedModel) && ["low","medium","high"].includes(reasoningEffort) ? {reasoning_effort:reasoningEffort} : {};
    const response = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
      method:"POST", headers:{"Content-Type":"application/json", Authorization:`Bearer ${apiKey}`},
      signal,
      size:2*1024*1024,
      body: JSON.stringify({model:selectedModel,messages,temperature:0.4,stream,...effort})
    });
    if (response.ok) return {response, model:selectedModel, fallback:i>0};
    const status = response.status;
    const retryAfter = retryDelay(response.headers.get("retry-after"));
    const code = await readError(response);
    log(`Groq HTTP ERROR: ${status}${code ? ", code "+code : ""}`);
    const unavailable = RETRIABLE.has(status) || (status === 400 && MODEL_ERRORS.has(code));
    // Respect a provider-supplied Retry-After instead of immediately issuing a second request.
    if (!unavailable || retryAfter > 0 || i === models.length-1) return {status, code, retryAfter};
    log("Groq: attempting one text-model fallback");
  }
}
