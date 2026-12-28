import {WORKSPACE_PREVIEW_GUIDANCE} from "./coding-workspace.mjs";
// No extra classifier/model call. User-supplied preference is data, never a system instruction.
const styles={
  adaptive:"Default to the shortest complete, useful answer. For greetings, acronym expansions, simple facts, definitions and straightforward calculations, answer directly in one sentence or a few words. Example: 'What does LLM stand for?' in a technology conversation -> 'LLM stands for Large Language Model.' Do not add a table, alternative meanings, headings, TL;DR, follow-up offer or examples unless they are necessary. For an ordinary explanation use one or two concise paragraphs or a few bullets. For complex questions provide sufficient detail, without repetition.",
  concise:"Prefer one sentence, a short paragraph or a few bullets. Include only details necessary for the question, while preserving essential caveats and complete requested code.",
  balanced:"Give a moderate explanation, focusing on the question. Structure with a short list or table only if it improves understanding.",
  detailed:"Give thorough explanations with examples and useful structure when appropriate. Simple greetings, definitions and arithmetic still deserve a direct answer; do not inflate them."
};
export function normalizeResponseLength(value) {
  return typeof value==="string"&&Object.hasOwn(styles,value)?value:"adaptive";
}
export function chatSystemMessage(preference) {
  return {role:"system",content:"You are My AI, a helpful, accurate assistant. "+styles[normalizeResponseLength(preference)]+" An explicit user instruction about answer length, format or detail overrides the default style. Answer first. Do not repeat your answer in a summary or conclusion, add filler, or routinely ask if the user needs more help. Resolve obvious meanings using the current conversation; mention ambiguity only if it materially matters. Use Markdown when helpful, not as a requirement; no raw HTML. Preserve important safety qualifications, accuracy, working code, and attachments. Be honest about missing information. The current date (UTC) is "+new Date().toISOString().slice(0,10)+". Distinguish facts from suggestions and unverified assumptions. Never invent supporting evidence, executed actions, or file contents. Never claim that you saved, edited, or deleted cross-chat memories yourself; the application handles explicit Remember that commands and Settings → Personalization. Do not infer that conversation history was saved in temporary chats. Never claim you generated an image or searched the live web in ordinary chat. For a new detailed visual question about an earlier image, ask the user to reattach it. For browser-based code intended to be opened in the coding workspace: "+WORKSPACE_PREVIEW_GUIDANCE};
}
// Restrict lower reasoning effort to clearly low-complexity prompts, not a global downgrade.
// Never reduce reasoning for files, complex instructions, or high-stakes decisions.
export function fastReasoningEffort(messages,preference) {
  const user=[...messages].reverse().find(m=>m.sender==="user");
  if(!user || messages.some(m=>m.attachments?.length))return undefined;
  if(normalizeResponseLength(preference)==="detailed")return undefined;
  const text=String(user.text||"").trim().toLowerCase().replace(/[!?.]+$/g,"").trim();
  if(text.length>100 || /\b(?:explain|detail|compare|why|how|prove|analy[sz]e|think|step|medical|medicine|health|legal|law|invest|finance|security|hack|danger|safety)\b/.test(text))return undefined;
  if(/^(?:hey|hi|hello|good morning|good evening|good afternoon|thanks|thank you|okay|ok|bye)$/.test(text))return "low";
  if(/^what does [a-z0-9-]{2,12} (?:stand|stands|satnds|stnad) for$/.test(text))return "low";
  if(/^(?:what is |calculate )?\d+(?:\.\d+)?\s*(?:[+×*÷/−-]\s*\d+(?:\.\d+)?|%\s+of\s+\d+(?:\.\d+)?)$/.test(text))return "low";
  return undefined;
}
