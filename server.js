import express from "express";
import fetch from "node-fetch";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import {API_ROUTES,createApiAdmission,validateApiTransport} from "./launch-hardening.mjs";
import {validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,createJobGate} from "./request-policy.mjs";
import { groqEvents, providerError } from "./chat-stream.mjs";
import { requestTextCompletion, DEFAULT_TEXT_MODEL } from "./text-provider.mjs";
import {createResearchSearch, createResearchPlanner, ResearchError, researchMessages, deepResearchMessages, latestUserMessage, selectVisionMessages, searchQuery, DEFAULT_VISION_MODEL} from "./research.mjs";
import {codingMessages,websiteMessages,validateFiles} from "./coding-workspace.mjs";
import {documentMessages,parseDocument,generateDocument} from "./document-artifacts.mjs";
import {chatSystemMessage,fastReasoningEffort} from "./response-policy.mjs";
import { createGateway, registerAuth, ApiError } from "./auth.mjs";
import {registerMemory, readMemoryState, memoryCommand, rememberExplicit, personalizeSystemMessage} from "./memory.mjs";
import { createImageGenerator, ImageGenerationError, imageProviderName } from "./image-generation.mjs";

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELEASE="4.3.1";
const app = express();
app.disable("x-powered-by");
app.set("case sensitive routing",true);
app.set("strict routing",true);
if (process.env.RENDER) app.set("trust proxy", 1);
app.use((req,res,next)=>{
  res.set("X-Content-Type-Options","nosniff");
  if(process.env.RENDER||req.secure)res.set("Strict-Transport-Security","max-age=31536000");
  if(req.path.startsWith("/auth")||req.path.startsWith("/chat")||["/image","/document","/memory"].includes(req.path))res.set("Cache-Control","no-store");
  res.set("Referrer-Policy","no-referrer");
  res.set("Cross-Origin-Opener-Policy","same-origin");
  res.set("Cross-Origin-Resource-Policy","same-origin");
  res.set("Permissions-Policy","camera=(), microphone=(self), geolocation=(), payment=(), usb=()");
  res.set("X-Frame-Options","DENY");
  res.set("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; frame-src 'self'");
  next();
});
const appUrl = new URL(process.env.APP_URL || "http://localhost:3000/");
// Reject foreign-origin mutations before allocating a JSON body.
app.use((req,res,next)=>{
  if (["POST","PUT","PATCH","DELETE"].includes(req.method) &&
      (req.get("origin")!==appUrl.origin || req.get("sec-fetch-site")==="cross-site"))
    return res.status(403).json({error:"Requests must originate from this app."});
  next();
});
// Bound concurrent API requests before parsing; protect chat/history separately from account access.
app.use(validateApiTransport);
app.use(createApiAdmission());
// Large request bodies are authenticated and account-matched before parsing.
const parseLarge=express.json({limit:"23mb",inflate:false});
const parseChatHistory=express.json({limit:"11mb",inflate:false});
const parseSmall=express.json({limit:"64kb",inflate:false});
app.use((req,res,next)=>["/chat","/chats"].includes(req.path)||!API_ROUTES.get(req.path)?.includes(req.method)||req.method==="GET"?next():parseSmall(req,res,next));
app.use((req,res,next)=>{
  if(req.path==="/"||req.path==="/index.html"||req.path.startsWith("/vendor/")||req.path==="/health"||req.path==="/sw.js")
    res.set("Cache-Control","no-cache, must-revalidate");
  next();
});
const acquireJob=createJobGate(3);
const gateway = createGateway({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_PUBLISHABLE_KEY,appUrl:appUrl.href});
const authMiddleware = registerAuth(app,gateway,{secure:appUrl.protocol==="https:",origin:appUrl.origin,parseChatHistory});
registerMemory(app,gateway,authMiddleware);
const API_KEY = process.env.GROQ_API_KEY;
const TEXT_MODEL = process.env.GROQ_MODEL || DEFAULT_TEXT_MODEL;
const VISION_MODEL = process.env.GROQ_VISION_MODEL || DEFAULT_VISION_MODEL;
const searchWeb = createResearchSearch({apiKey:process.env.TAVILY_API_KEY || "",fetchImpl:fetch,log:message=>console.warn(message),plan:createResearchPlanner({apiKey:API_KEY,model:TEXT_MODEL,fetchImpl:fetch,log:message=>console.warn(message)})});
const imageConfig = {accountId:process.env.CLOUDFLARE_ACCOUNT_ID || "", apiToken:process.env.CLOUDFLARE_API_TOKEN || ""};
const activeImageProvider = imageProviderName(imageConfig);
const generateImage = createImageGenerator({fetchImpl:fetch,...imageConfig,log:message=>console.warn("Image generation:",message)});

// The service worker accepts only explicitly marked public release assets.
function releaseAsset(res){res.set("X-My-AI-Release",RELEASE);return res;}
app.get("/sw.js", (_req,res)=>res.type("application/javascript").sendFile(path.join(__dirname,"sw.js")));
app.get("/", (_req,res)=>releaseAsset(res).sendFile(path.join(__dirname,"index.html")));
app.get("/index.html", (_req,res)=>releaseAsset(res).sendFile(path.join(__dirname,"index.html")));
// Serve only the pinned Markdown bundle, not the rest of node_modules.
app.get("/vendor/markdown-it.js", (_req,res)=>releaseAsset(res).sendFile(path.join(__dirname,"node_modules/markdown-it/dist/browser/markdown-it.umd.min.js")));
app.get("/vendor/coding-workspace.mjs", (_req,res)=>releaseAsset(res).type("application/javascript").sendFile(path.join(__dirname,"coding-workspace.mjs")));
app.get("/vendor/document-artifacts.mjs", (_req,res)=>releaseAsset(res).type("application/javascript").sendFile(path.join(__dirname,"document-artifacts.mjs")));
app.get("/vendor/pdf-font-data.mjs", (_req,res)=>releaseAsset(res).type("application/javascript").sendFile(path.join(__dirname,"pdf-font-data.mjs")));
app.get("/vendor/request-policy.mjs", (_req,res)=>releaseAsset(res).type("application/javascript").sendFile(path.join(__dirname,"request-policy.mjs")));
app.get("/vendor/voice-session.mjs", (_req,res)=>releaseAsset(res).type("application/javascript").sendFile(path.join(__dirname,"voice-session.mjs")));
app.get("/health", (_req,res)=>res.json({ok:true,version:RELEASE,imageProvider:activeImageProvider,searchConfigured:!!process.env.TAVILY_API_KEY,textConfigured:!!API_KEY,visionConfigured:!!(API_KEY&&VISION_MODEL)}));

async function extractPdfTextFromDataUrl(dataUrl = "") {
  const match = dataUrl.match(/^data:application\/pdf;base64,(.+)$/);
  if (!match) return "";

  let parser;
  try {
    // PDF parsing is only needed for uploaded PDFs. Keep normal-chat and
    // sign-in cold starts independent of the heavy parser initialization.
    const {PDFParse}=await import("pdf-parse");
    parser = new PDFParse({ data: Buffer.from(match[1], "base64") });
    const parsed = await parser.getText({first:40});
    const text=String(parsed.text || "").trim();
    return text.slice(0,12000)+(parsed.total>40 || text.length>12000 ? "\n[PDF excerpt: only the first 40 pages / 12,000 characters are available.]" : "");
  } catch (error) {
    console.warn("PDF extraction failed:",error.name);
    return "";
  } finally {
    if(parser) await parser.destroy().catch(()=>{});
  }
}

async function buildAttachmentText(attachments = [], signal) {
  const blocks = [];

  for (const attachment of attachments) {
    signal?.throwIfAborted();
    if (attachment.kind === "text" && attachment.extractedText) {
      blocks.push(
        `Attached file: ${attachment.name}\nType: ${attachment.mimeType || "unknown"}\nContent:\n${attachment.extractedText.slice(0, 12000)}`
      );
    }

    if (attachment.kind === "pdf" && attachment.dataUrl) {
      const extractedText = await extractPdfTextFromDataUrl(attachment.dataUrl);
      blocks.push(
        `Attached PDF: ${attachment.name}\nType: ${attachment.mimeType || "application/pdf"}\nContent:\n${(extractedText || "No readable text found in the PDF.")}`
      );
    }
  }

  return blocks.join("\n\n");
}

async function buildChatMessages(messages = [], signal) {
  const result=[];
  for (const message of messages) {
    signal?.throwIfAborted();
    result.push(await buildChatMessage(message,signal));
  }
  return result;
}

async function buildChatMessage(message,signal) {
    const role = message.sender === "user" ? "user" : "assistant";
    const attachments = message.attachments || [];

    if (role === "assistant") {
      return {
        role,
        content: message.text || ""
      };
    }

    const imageAttachments = attachments.filter((attachment) => attachment.kind === "image" && attachment.dataUrl);
    const textAttachmentBlock = await buildAttachmentText(attachments,signal);

    let combinedText = (message.text || "").trim();
    if (textAttachmentBlock) {
      combinedText = combinedText
        ? `${combinedText}\n\n${textAttachmentBlock}`
        : `Please analyze the attached content.\n\n${textAttachmentBlock}`;
    }

    if (imageAttachments.length === 0) {
      return {
        role,
        content: combinedText || "Please analyze the uploaded content."
      };
    }

    const contentParts = [
      {
        type: "text",
        text: combinedText || "Please analyze the uploaded image and answer the user's request."
      }
    ];

    imageAttachments.forEach((attachment) => {
      contentParts.push({
        type: "image_url",
        image_url: {
          url: attachment.dataUrl
        }
      });
    });

    return {
      role,
      content: contentParts
    };
}

// Private, bounded document drafting; the browser creates the final binary locally.
const documentJobs=new Set();
app.post("/document", authMiddleware, async (req,res)=>{
  res.set("Cache-Control","no-store");
  const {format,prompt}=req.body || {};
  let messages;
  try {messages=documentMessages(format,prompt);} catch {
    return res.status(400).json({error:"Choose PDF, Word, Excel or PowerPoint and enter a request of up to 8,000 characters."});
  }
  if(!API_KEY)return res.status(503).json({error:"The AI provider is not configured."});
  if(documentJobs.has(req.user.id))return res.status(429).json({error:"A document is already being generated. Wait for it to finish."});
  const release=acquireJob(req.user.id);
  if(!release){res.set("Retry-After","5");return res.status(429).json({error:"AI is busy or rate limited. Please wait and retry."});}
  documentJobs.add(req.user.id);
  const disconnected=new AbortController();
  res.once("close",()=>{if(!res.writableEnded)disconnected.abort();});
  const signal=AbortSignal.any([disconnected.signal,AbortSignal.timeout(115000)]);
  try {
    let selectedModel=TEXT_MODEL,fallback=false;
    for(let attempt=0;attempt<(format==="xlsx"?2:1);attempt++){
      const draftMessages=attempt?[
        ...messages,
        {role:"user",content:"Your previous workbook draft did not pass validation. Produce the requested workbook again as valid JSON, with all required rows and sheets. Use only the documented formula objects, in-bounds references and supported arithmetic or aggregate functions, and no circular references. Do not omit requested data."}
      ]:messages;
      const result=await requestTextCompletion({fetchImpl:fetch,apiKey:API_KEY,model:selectedModel,messages:draftMessages,stream:false,allowFallback:attempt===0,reasoningEffort:"low",signal,log:message=>console.warn(message)});
      if(!result.response){
        if(result.retryAfter)res.set("Retry-After",String(result.retryAfter));
        return res.status(result.status===429?429:502).json({error:providerError(result.status,result.code,result.retryAfter),retryAfter:result.retryAfter});
      }
      selectedModel=result.model||selectedModel;fallback||=!!result.fallback;
      const data=await result.response.json(),choice=data.choices?.[0];
      signal.throwIfAborted();
      if(choice?.finish_reason==="length")return res.status(502).json({error:"The document was too long. Request fewer pages, rows or slides."});
      let document;
      try{document=parseDocument(choice?.message?.content,format);}catch{
        if(format==="xlsx"&&attempt===0){console.warn("Workbook draft validation failed; retrying once.");continue;}
        return res.status(502).json({error:format==="xlsx"?"The AI returned an invalid workbook draft after retrying. Please regenerate the workbook.":"The AI returned an invalid document draft. Please regenerate the document."});
      }
      // Validate the actual export as well as its draft before publishing success.
      generateDocument(document);
      return res.json({document,fallback});
    }
  }catch(error){
    if(disconnected.signal.aborted||res.destroyed)return;
    const safe="The document could not be completed. Try a smaller, more specific request.";
    return res.status(502).json({error:safe});
  }finally{documentJobs.delete(req.user.id);release();}
});

app.post("/chat", authMiddleware, parseLarge, async (req, res) => {
  const messages = req.body?.messages;
  try{validateChatMessages(messages);}catch(error){return res.status(400).json({reply:error.message});}

  const searchMode = req.body?.mode === "search";
  const deepMode = req.body?.mode === "deep-research";
  const researchMode = searchMode || deepMode;
  const codingMode=req.body?.mode==="code-workspace";
  const websiteMode=req.body?.mode==="website";
  const latest = latestUserMessage(messages);
  if (!latest) return res.status(400).json({reply:"Send a message first."});
  if (researchMode && (latest.attachments || []).length) return res.status(400).json({reply:"Remove attachments before web search. Search sends only your current query to Tavily."});

  const voiceMode=req.body?.voice===true;
  if(voiceMode&&(researchMode||codingMode||websiteMode||req.body?.temporary!==true||messages.some(m=>m.attachments?.length)||latest.text.length>6000))
    return res.status(400).json({reply:"Voice is a temporary text-only conversation. Use ordinary chat for files and other tools."});
  const temporary=req.body?.temporary===true;
  const memoryRequested=req.body?.useMemory===true && !temporary;
  if(!researchMode&&!codingMode&&!websiteMode&&(memoryRequested||temporary)&&!(latest.attachments||[]).length){
    const command=memoryCommand(latest.text);
    if(command!==null){
      try {return res.json({reply:await rememberExplicit(gateway,req.token,req.user.id,command,{temporary})});}
      catch(error){return res.status(error instanceof ApiError?error.status:503).json({reply:error instanceof ApiError?error.message:"Could not save memory. Try again."});}
    }
  }
  if (!API_KEY) return res.status(500).json({reply:"Missing GROQ_API_KEY on the server."});

  if(websiteMode&&(temporary||messages.length!==1||(latest.attachments||[]).length||!latest.text.trim()||latest.text.length>12000))
    return res.status(400).json({reply:"Use a regular conversation and send one website request up to 12,000 characters without attachments."});
  let workspaceFiles;
  if(codingMode){
    if((latest.attachments||[]).length||!latest.text.trim()||latest.text.length>12000)return res.status(400).json({reply:"Enter an edit request up to 12,000 characters without attachments."});
    try {workspaceFiles=validateFiles(req.body.workspaceFiles,{allowEmpty:false});}
    catch(error){return res.status(400).json({reply:error.message});}
  }
  const release=acquireJob(req.user.id);
  if(!release){res.set("Retry-After","5");return res.status(429).json({reply:"AI is busy or rate limited. Please wait and retry."});}
  const streaming = req.body?.stream === true;
  const disconnected = new AbortController();
  res.once("close", () => disconnected.abort());
  const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(180000)]);
  try {
    let sources = [];
    let research;
    const startStream = () => {
      if (res.headersSent) return;
      res.set({"Content-Type":"application/x-ndjson; charset=utf-8","Cache-Control":"no-store, no-transform","X-Accel-Buffering":"no"});
      res.flushHeaders();
    };
    const emit = event => {
      signal.throwIfAborted();
      if(!res.destroyed)res.write(JSON.stringify(event)+"\n");
    };
    let providerMessages;
    let hasImages = false;
    let reasoningEffort;
    const started=Date.now();
    let firstVisible=0;
    if (researchMode) {
      const query = searchQuery(latest.text);
      let results;
      if(deepMode) {
        if(streaming)startStream();
        const report=await searchWeb.deep(query,{userId:req.user.id,signal,onProgress:progress=>{if(streaming)emit({type:"research-progress",...progress});}});
        ({results,research}=report);
      } else results=await searchWeb(query,{userId:req.user.id,signal});
      sources = results.map(({id,title,url})=>({id,title,url}));
      providerMessages = deepMode ? deepResearchMessages(query,results,research) : researchMessages(query,results);
      if(deepMode && streaming){emit({type:"sources",sources});emit({type:"research",research});}
    } else if(websiteMode) {
      providerMessages=websiteMessages(latest.text);
    } else if(codingMode) {
      providerMessages=codingMessages(latest.text,workspaceFiles);
    } else {
      const bounded=selectChatContext(messages);
      try{validateContextAttachments(bounded.messages);validateBinarySignatures(bounded.messages);}catch(error){return res.status(400).json({reply:error.message});}
      if(bounded.trimmed||req.body?.contextTrimmed===true)res.set("X-My-AI-Context-Trimmed","true");
      const selected = selectVisionMessages(bounded.messages);
      hasImages = selected.hasImages;
      let system=chatSystemMessage(voiceMode?"concise":temporary?"adaptive":req.body?.responseLength);
      if(voiceMode)system.content+=" Speak naturally in short conversational sentences, as if listening and talking. Avoid Markdown and tables. Ask one follow-up question at a time when practicing interviews or IELTS. Do not claim to hear pronunciation, accent, pauses or intonation: you receive a speech transcript only. For a practice exam, use an informal estimate based on transcript and say real IELTS assessment requires human evaluation of all speaking criteria.";
      if(memoryRequested){
        try {system=personalizeSystemMessage(system,readMemoryState(await gateway.memory(req.token,req.user.id)));}
        catch {res.set("X-My-AI-Memory","unavailable");}
      }
      if(bounded.trimmed||req.body?.contextTrimmed===true)system.content+=" Earlier messages or files may be omitted from this request. Do not pretend to have their contents; ask the user to resend them if needed.";
      providerMessages = [system,...await buildChatMessages(selected.messages,signal)];
      reasoningEffort=hasImages?undefined:fastReasoningEffort(selected.messages,temporary?"adaptive":req.body?.responseLength);
    }
    signal.throwIfAborted();
    const result = await requestTextCompletion({
      fetchImpl:fetch, apiKey:API_KEY, model:hasImages ? VISION_MODEL : TEXT_MODEL,
      vision:hasImages, signal, stream:streaming, reasoningEffort,
      messages:providerMessages,
      log:message=>console.warn(message)
    });
    if (!result.response) {
      if(res.headersSent)return res.end(JSON.stringify({type:"error",message:providerError(result.status,result.code,result.retryAfter)})+"\n");
      if (result.retryAfter) res.set("Retry-After",String(result.retryAfter));
      const status = result.status === 429 ? 429 : 502;
      return res.status(status).json({reply:providerError(result.status,result.code,result.retryAfter)});
    }
    const {response} = result;
    if (result.fallback) {if(res.headersSent)emit({type:"fallback"});else res.set("X-My-AI-Fallback", "true");}

    if (!streaming) {
      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content;
      if (typeof reply !== "string" || !reply.trim()) {
        return res.status(502).json({ reply: "AI response was empty." });
      }
      return res.json({ reply, ...(sources.length ? {sources} : {}), ...(research ? {research} : {}) });
    }

    startStream();
    if (sources.length && !deepMode) emit({type:"sources",sources});
    for await (const event of groqEvents(response.body)) {
      signal.throwIfAborted();
      if (res.destroyed) break;
      if(event.type==="delta"&&!firstVisible)firstVisible=Date.now()-started+1;
      if (!res.write(JSON.stringify(event) + "\n")) await once(res, "drain", { signal });
    }
    if (!res.destroyed) {res.end(); console.info("AI timing:",deepMode?"deep-research":searchMode?"search":websiteMode?"website":codingMode?"code-workspace":hasImages?"vision":"text","first-visible-ms="+(firstVisible?firstVisible-1:"n/a"),"total-ms="+(Date.now()-started));}
  } catch (error) {
    if (disconnected.signal.aborted || res.destroyed) return;
    if (error instanceof ResearchError) {
      const message=error.message+(error.retryAfter ? " Try again in about "+error.retryAfter+" seconds." : "");
      if(res.headersSent)return res.end(JSON.stringify({type:"error",message})+"\n");
      if (error.retryAfter) res.set("Retry-After",String(error.retryAfter));
      return res.status(error.status).json({reply:message});
    }
    console.error("AI request failed:", error.name);
    if (res.headersSent) {
      res.end(JSON.stringify({type:"error", message:"AI response interrupted. Please try again."}) + "\n");
    } else {
      res.status(502).json({ reply: "AI request interrupted. Please try again." });
    }
  }finally{release();}
});


app.post("/image", authMiddleware, async (req,res) => {
  const release=acquireJob(req.user.id);
  if(!release){res.set("Retry-After","5");return res.status(429).json({error:"AI is busy or rate limited. Please wait and retry."});}
  const disconnected = new AbortController();
  res.once("close", () => disconnected.abort());
  try {
    const attachment = await generateImage(req.body?.prompt, {
      signal: AbortSignal.any([disconnected.signal, AbortSignal.timeout(110000)])
    });
    if (!res.destroyed) res.json({ attachment, provider:activeImageProvider });
  } catch(error) {
    if (res.destroyed || disconnected.signal.aborted) return;
    if (error instanceof ImageGenerationError) {
      if (error.retryAfter) res.set("Retry-After", String(error.retryAfter));
      return res.status(error.status).json({error: error.message, retryAfter: error.retryAfter});
    }
    res.status(502).json({error:"Image generation temporarily unavailable."});
  }finally{release();}
});


app.use((_req,res)=>res.status(404).json({error:"Not found."}));
app.use((error,_req,res,next)=>{
  if(res.headersSent)return next(error);
  const status = error instanceof ApiError ? error.status : [400,413,415].includes(error.status) ? error.status : 500;
  if(status>=500) console.error("Request failed:",error.name);
  if(error.retryAfter)res.set("Retry-After",String(error.retryAfter));
  res.status(status).json({error:error instanceof ApiError?error.message:status===413?"Payload too large.":status===400?"Invalid request.":status===415?"Unsupported request encoding or type.":"Server temporarily unavailable.",...(error.retryAfter?{retryAfter:error.retryAfter}:{})});
});
const PORT=Number(process.env.PORT||3000);
const listener=app.listen(PORT,()=>console.log(`Server running on port ${PORT}`));
listener.headersTimeout=15000;listener.requestTimeout=45000;listener.keepAliveTimeout=5000;
listener.maxHeadersCount=80;
