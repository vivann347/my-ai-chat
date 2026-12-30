// Translate only visible answer text from the provider's SSE stream.
// Internal reasoning and provider error payloads are never forwarded.
export async function* groqEvents(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventData = [];
  let completed = false;
  let finishReason = "";
  let hasText = false;
  let eventChars=0,visibleChars=0;
  const MAX_VISIBLE=256_000,MAX_FRAME=1_000_000;

  function parseLine(line) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.startsWith("data:")) {
      const text=line.slice(5).replace(/^ /,"");eventChars+=text.length+1;
      if(eventChars>MAX_FRAME)throw Error("Provider stream frame exceeded limit");
      eventData.push(text);
      return null;
    }
    if (line !== "" || !eventData.length) return null;
    const payload = eventData.join("\n");
    eventData = [];eventChars=0;
    if (payload === "[DONE]") {
      completed = true;
      return { type: "done", reason: finishReason };
    }
    const packet = JSON.parse(payload);
    if (packet.error) throw new Error("Provider interrupted the response");
    const choice = packet.choices?.[0];
    if (typeof choice?.finish_reason === "string") finishReason = choice.finish_reason;
    const text = choice?.delta?.content;
    if (typeof text === "string" && text.length) {
      hasText = true;
      const visible=text.slice(0,Math.max(0,MAX_VISIBLE-visibleChars));visibleChars+=visible.length;
      return { type: "delta", text:visible };
    }
    return null;
  }

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const event = parseLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (event?.type === "done") {
        if (!hasText) throw new Error("Provider returned no visible answer");
        yield event;
        return;
      }
      if (event) yield event;
      if(visibleChars>=MAX_VISIBLE){yield {type:"done",reason:"length"};return;}
    }
    if (buffer.length > MAX_FRAME) throw new Error("Provider stream frame exceeded limit");
  }
  buffer += decoder.decode();
  if (!completed) {
    // Tolerate a final data line without a terminating blank line.
    if (buffer) {
      const event = parseLine(buffer);
      if (event?.type === "delta") yield event;
      if (event?.type === "done") {
        if (!hasText) throw new Error("Provider returned no visible answer");
        yield event;
        return;
      }
    }
    const event = parseLine("");
    if (event?.type === "done") {
      if (!hasText) throw new Error("Provider returned no visible answer");
      yield event;
      return;
    }
    if (event) yield event;
    throw new Error("Provider stream ended without completion");
  }
}

export function providerError(status, code = "", retryAfter = 0) {
  const wait = retryAfter ? ` Try again in about ${retryAfter} seconds.` : "";
  const diagnostic = ` (Groq HTTP ${status}).`;
  if (status === 400 && ["model_decommissioned","model_not_found","model_not_available"].includes(code)) return "AI model unavailable. Check GROQ_MODEL in the server settings" + diagnostic;
  if (status === 400) return "AI request was rejected. Check the model, attachments, or conversation length" + diagnostic;
  if (status === 401 || status === 403) return "AI provider access failed. Check the server's API key and model permissions" + diagnostic;
  if (status === 404) return "AI model unavailable. Check GROQ_MODEL in the server settings" + diagnostic;
  if (status === 413) return "The conversation or attachments are too large for the AI model. Try a shorter conversation or smaller file" + diagnostic;
  if (status === 422) return "The AI model could not process this request. Try rephrasing it" + diagnostic;
  if (status === 429) return "AI usage limit reached. Your chat has been retained" + diagnostic + (wait || " Wait and try again.");
  return "AI provider is temporarily unavailable" + diagnostic + (wait || " Please try again.");
}
