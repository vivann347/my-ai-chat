// Request limits protect the free-tier server without modifying stored history.
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_TURN = 3;
export const MAX_CONTEXT_MESSAGES = 32;
export const MAX_CONTEXT_CHARS = 64000;
const MAX_DATA_URL = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64;

export function validateChatMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 200)
    throw new Error("Send between 1 and 200 messages.");
  for (const m of messages) {
    if (!m || !["user","bot"].includes(m.sender) || typeof m.text !== "string" ||
        (m.attachments !== undefined && !Array.isArray(m.attachments)))
      throw new Error("Invalid conversation message.");
  }
  if (messages.at(-1).sender !== "user") throw new Error("Send a user message first.");
  if (messages.at(-1).text.length > MAX_CONTEXT_CHARS)
    throw new Error("Please keep your message under 64,000 characters.");
}

// Keep recent messages and the latest relevant attachment turn; discard no saved data.
// Never pass older image bytes to the model. Older file turns remain readable in history.
export function selectChatContext(messages) {
  const latest = messages.at(-1);
  let chars = 0;
  let attachmentTurn = false;
  let trimmed = false;
  const selected = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (selected.length >= MAX_CONTEXT_MESSAGES || chars + m.text.length > MAX_CONTEXT_CHARS) {
      trimmed = true;
      break;
    }
    chars += m.text.length;
    const candidates = m.sender === "user" ? (m.attachments || []) : [];
    const usable = m === latest ? candidates : candidates.filter(a => a?.kind !== "image");
    let attachments = [];
    if (usable.length && !attachmentTurn) {
      attachmentTurn = true;
      attachments = usable;
    } else if (usable.length) trimmed = true;
    selected.unshift({sender:m.sender,text:m.text,...(attachments.length ? {attachments} : {})});
  }
  // Avoid starting with an orphaned assistant answer after trimming.
  while (selected[0]?.sender === "bot") {selected.shift(); trimmed=true;}
  return {messages:selected,trimmed};
}

export function validateContextAttachments(messages) {
  for (const m of messages) {
    const attachments = m.attachments || [];
    if (attachments.length > MAX_FILES_PER_TURN) throw new Error("Attach up to three files per message.");
    for (const a of attachments) {
      if (!a || typeof a.name !== "string" || a.name.length > 255 || !["text","pdf","image"].includes(a.kind))
        throw new Error("Unsupported attachment.");
      if (a.kind === "text") {
        if (typeof a.extractedText !== "string" || a.extractedText.length > 20000)
          throw new Error("Text attachments must contain at most 20,000 characters.");
      } else {
        const mime = a.kind === "pdf" ? /^data:application\/pdf;base64,/ : /^data:image\/(?:jpeg|png|webp);base64,/;
        if (typeof a.dataUrl !== "string" || a.dataUrl.length > MAX_DATA_URL || !mime.test(a.dataUrl))
          throw new Error("Upload a supported PDF, JPEG, PNG or WebP file no larger than 5 MB.");
        const data = a.dataUrl.slice(a.dataUrl.indexOf(",")+1);
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0 ||
            data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) > MAX_FILE_BYTES)
          throw new Error("Invalid or oversized attachment.");
      }
    }
  }
}

// A lease remains held until route work actually settles, even if the client disconnects.
export function createJobGate(maxConcurrent=3) {
  const active = new Set();
  return function acquire(userId) {
    if (typeof userId !== "string" || !userId || active.has(userId) || active.size >= maxConcurrent) return null;
    active.add(userId);
    let released=false;
    return () => {if (!released) {released=true;active.delete(userId);}};
  };
}

if (typeof window !== "undefined") window.MyAIRequestPolicy = {selectChatContext,MAX_FILES_PER_TURN,MAX_CONTEXT_CHARS};
