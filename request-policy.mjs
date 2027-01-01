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

// Basic format verification before parsing or sending an attachment to providers.
// A recognized header is not proof that the complete file is valid or safe.
export function validateBinarySignatures(messages) {
  for(const message of messages)for(const attachment of message.attachments||[]){
    if(attachment.kind==="text")continue;
    const comma=attachment.dataUrl.indexOf(",");
    const mime=attachment.dataUrl.slice(0,comma);
    const bytes=Buffer.from(attachment.dataUrl.slice(comma+1,comma+1+1368),"base64");
    const valid=mime==="data:application/pdf;base64"?bytes.subarray(0,1024).includes(Buffer.from("%PDF-")):
      mime==="data:image/png;base64"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
      mime==="data:image/jpeg;base64"?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:
      mime==="data:image/webp;base64"?bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP":false;
    if(!valid)throw Error("A file does not match its declared format. Reattach a valid PDF, JPEG, PNG or WebP.");
  }
}

// Bound the number of keys and sweep at most once per window. Never evict
// an active window to let a new identity bypass its limit.
export function createWindowLimiter({limit=20,windowMs=60000,maxKeys=10000,now=Date.now}={}) {
  const buckets=new Map();let sweepAt=0;
  return key=>{
    const at=now();
    if(at>=sweepAt){for(const [k,v] of buckets)if(v.until<=at)buckets.delete(k);sweepAt=at+windowMs;}
    let bucket=buckets.get(key);
    if(!bucket||bucket.until<=at){
      if(!bucket&&buckets.size>=maxKeys)return Math.ceil(windowMs/1000);
      bucket={count:0,until:at+windowMs};buckets.set(key,bucket);
    }
    if(bucket.count>=limit)return Math.max(1,Math.ceil((bucket.until-at)/1000));
    bucket.count++;return 0;
  };
}

// Leases remain held until work settles. The bounded start-rate budget limits
// repeated sequential requests, not just concurrent jobs.
export function createJobGate(maxConcurrent=3,{perUser=20,total=60,windowMs=60000,now=Date.now}={}) {
  const active = new Set();
  const userBudget=createWindowLimiter({limit:perUser,windowMs,now});
  const globalBudget=createWindowLimiter({limit:total,windowMs,now,maxKeys:1});
  return function acquire(userId) {
    if (typeof userId !== "string" || !userId || active.has(userId) || active.size >= maxConcurrent) return null;
    if(userBudget(userId)||globalBudget("all"))return null;
    active.add(userId);
    let released=false;
    return () => {if (!released) {released=true;active.delete(userId);}};
  };
}

// Edits retain the original tool mode and attachments; they never silently
// switch to a different provider or expose an entire conversation.
export function revisedUserMessage(original,value,{hasWorkspace=false}={}) {
  if(!original||original.sender!=="user"||typeof value!=="string")throw Error("Select a user message to edit.");
  const text=value.trim(),attachments=original.attachments||[];
  if(!text&&!attachments.length)throw Error("Enter a message or retain an attachment.");
  if(text.length>MAX_CONTEXT_CHARS)throw Error("Please keep your message under 64,000 characters.");
  const flags={};
  if(original.documentRequest){
    const prompt=text.replace(/^\/(?:pdf|docx|xlsx|pptx)(?:\s+|$)/i,"").trim();
    if(!["pdf","docx","xlsx","pptx"].includes(original.documentRequest)||!prompt||prompt.length>8000||attachments.length)throw Error("Enter a document request up to 8,000 characters without attachments.");
    flags.documentRequest=original.documentRequest;
  }else if(original.websiteRequest){
    if(!text||text.length>12000||attachments.length)throw Error("Enter a website request up to 12,000 characters without attachments.");
    flags.websiteRequest=true;
  }else if(original.codingRequest){
    if(!hasWorkspace||!text||text.length>12000||attachments.length)throw Error("Save workspace files and enter an edit request up to 12,000 characters without attachments.");
    flags.codingRequest=true;
  }else if(original.imageRequest){
    const prompt=text.replace(/^\/image(?:\s+|$)/i,"").trim();
    if(!prompt||prompt.length>800||attachments.length)throw Error("Enter an image description up to 800 characters without attachments.");
    flags.imageRequest=true;
  }else if(original.searchRequest||original.deepResearchRequest){
    const query=text.replace(/^\/(?:search|research)(?:\s+|$)/i,"").trim();
    if(!query||query.length>400||attachments.length)throw Error("Enter a search question up to 400 characters without attachments.");
    flags[original.deepResearchRequest?"deepResearchRequest":"searchRequest"]=true;
  }
  validateContextAttachments([{attachments}]);
  return {sender:"user",text,status:false,attachments,...flags};
}
export function editedMessageHistory(history,index,value,options){
  if(!Number.isInteger(index)||index<0||index>=history.length)throw Error("The original message is no longer available.");
  return [...history.slice(0,index),revisedUserMessage(history[index],value,options)];
}
export function privateShareText(message){
  return message?.sender==="user"&&typeof message.text==="string"?message.text:"";
}

if (typeof window !== "undefined") window.MyAIRequestPolicy = {validateContextAttachments,selectChatContext,MAX_FILES_PER_TURN,MAX_CONTEXT_CHARS,editedMessageHistory,privateShareText};
