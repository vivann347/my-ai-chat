import express from "express";
import fetch from "node-fetch";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFParse } from "pdf-parse";
import { createGateway, registerAuth, ApiError } from "./auth.mjs";

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable("x-powered-by");
if (process.env.RENDER) app.set("trust proxy", 1);
app.use(express.json({ limit: "25mb" }));
app.use((req,res,next)=>{
  res.set("X-Content-Type-Options","nosniff");
  res.set("Referrer-Policy","no-referrer");
  res.set("X-Frame-Options","DENY");
  res.set("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  next();
});
const appUrl = new URL(process.env.APP_URL || "http://localhost:3000/");
const gateway = createGateway({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_PUBLISHABLE_KEY,appUrl:appUrl.href});
const authMiddleware = registerAuth(app,gateway,{secure:appUrl.protocol==="https:",origin:appUrl.origin});
const API_KEY = process.env.GROQ_API_KEY;
const TEXT_MODEL = process.env.GROQ_MODEL || "llama-3.1-8b-instant";
const VISION_MODEL = process.env.GROQ_VISION_MODEL || "";

app.get("/", (_req,res)=>res.sendFile(path.join(__dirname,"index.html")));
app.get("/index.html", (_req,res)=>res.sendFile(path.join(__dirname,"index.html")));
app.get("/health", (_req,res)=>res.json({ok:true,version:"2.0-auth"}));

async function extractPdfTextFromDataUrl(dataUrl = "") {
  const match = dataUrl.match(/^data:application\/pdf;base64,(.+)$/);
  if (!match) return "";

  try {
    const buffer = Buffer.from(match[1], "base64");
    const parser = new PDFParse({ data: buffer });
    const parsed = await parser.getText();
    await parser.destroy();
    return String(parsed.text || "").trim();
  } catch (error) {
    console.error("PDF PARSE ERROR:", error);
    return "";
  }
}

async function buildAttachmentText(attachments = []) {
  const blocks = [];

  for (const attachment of attachments) {
    if (attachment.kind === "text" && attachment.extractedText) {
      blocks.push(
        `Attached file: ${attachment.name}\nType: ${attachment.mimeType || "unknown"}\nContent:\n${attachment.extractedText.slice(0, 12000)}`
      );
    }

    if (attachment.kind === "pdf" && attachment.dataUrl) {
      const extractedText = await extractPdfTextFromDataUrl(attachment.dataUrl);
      blocks.push(
        `Attached PDF: ${attachment.name}\nType: ${attachment.mimeType || "application/pdf"}\nContent:\n${(extractedText || "No readable text found in the PDF.").slice(0, 12000)}`
      );
    }
  }

  return blocks.join("\n\n");
}

async function buildChatMessages(messages = []) {
  return Promise.all(messages.map(async (message) => {
    const role = message.sender === "user" ? "user" : "assistant";
    const attachments = message.attachments || [];

    if (role === "assistant") {
      return {
        role,
        content: message.text || ""
      };
    }

    const imageAttachments = attachments.filter((attachment) => attachment.kind === "image" && attachment.dataUrl);
    const textAttachmentBlock = await buildAttachmentText(attachments);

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
  }));
}

app.post("/chat", authMiddleware, async (req, res) => {
  const messages = req.body?.messages;

  if (!API_KEY) {
    return res.status(500).json({ reply: "Missing GROQ_API_KEY on the server." });
  }

  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 200 || messages.some(m => !m || typeof m.text !== "string" || (m.attachments !== undefined && !Array.isArray(m.attachments)))) {
    return res.status(400).json({ reply: "No messages received." });
  }

  const hasImages = messages.some((message) =>
    (message.attachments || []).some((attachment) => attachment.kind === "image" && attachment.dataUrl)
  );

  if (hasImages && !VISION_MODEL) {
    return res.status(400).json({
      reply: "Image analysis is not enabled yet. Add GROQ_VISION_MODEL in your server environment to turn on image understanding."
    });
  }

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`
      },
      signal: AbortSignal.timeout(80000),
      body: JSON.stringify({
        model: hasImages ? VISION_MODEL : TEXT_MODEL,
        messages: await buildChatMessages(messages),
        temperature: 0.4
      })
    });

    if (!response.ok) {
      console.error("Groq HTTP ERROR:", response.status);
      return res.status(502).json({ reply: "AI request failed. Please check your model settings and try again." });
    }

    const data = await response.json();

    if (!data.choices?.[0]?.message?.content) {
      console.error("Groq API returned no response text.");
      return res.status(502).json({ reply: "AI response was empty." });
    }

    res.json({ reply: data.choices[0].message.content });
  } catch (error) {
    console.error("AI request failed:", error.name);
    res.status(500).json({ reply: "Server error. Please try again." });
  }
});


app.use((error,_req,res,_next)=>{
  const status = error instanceof ApiError ? error.status : error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  if(status>=500) console.error("Request failed:",error.name);
  res.status(status).json({error:error instanceof ApiError?error.message:status===413?"Payload too large.":status===400?"Invalid request.":"Server temporarily unavailable."});
});
const PORT=Number(process.env.PORT||3000);
app.listen(PORT,()=>console.log(`Server running on port ${PORT}`));
