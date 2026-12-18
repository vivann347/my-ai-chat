// Translate only visible answer text from the provider's SSE stream.
// Internal reasoning and provider error payloads are never forwarded.
export async function* groqEvents(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventData = [];
  let completed = false;
  let finishReason = "";
  let hasText = false;

  function parseLine(line) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.startsWith("data:")) {
      eventData.push(line.slice(5).replace(/^ /, ""));
      return null;
    }
    if (line !== "" || !eventData.length) return null;
    const payload = eventData.join("\n");
    eventData = [];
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
      return { type: "delta", text };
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
    }
    if (buffer.length > 1_000_000) throw new Error("Provider stream frame exceeded limit");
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

export function providerError(status) {
  if (status === 400) return "AI request was rejected. Check the model, attachments, or conversation length.";
  if (status === 401 || status === 403) return "AI provider access failed. Check the server's API key and model permissions.";
  if (status === 404) return "AI model unavailable. Check GROQ_MODEL in the server settings.";
  if (status === 429) return "AI usage limit reached. Wait and try again; your chat has been retained.";
  return "AI provider is temporarily unavailable. Please try again.";
}
