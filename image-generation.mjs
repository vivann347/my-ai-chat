import { randomInt } from "node:crypto";

const ENDPOINT = "https://image.pollinations.ai/prompt/";
export const IMAGE_COOLDOWN_MS = 45000;
export const CLOUDFLARE_COOLDOWN_MS = 10000;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 16384;
const CF_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export class ImageGenerationError extends Error {
  constructor(status, message, retryAfter = 0) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function validatePrompt(value) {
  if (typeof value !== "string" || !value.trim() || /^(?:\.|\.\.)$/.test(value.trim()) || value.trim().length > 800 || /[\u0000-\u001f\u007f]/.test(value.trim().replace(/\n|\r|\t/g, ""))) {
    throw new ImageGenerationError(400, "Enter an image description between 1 and 800 characters.");
  }
  // Keep user content inside a single URL path segment. Never accept a URL from the caller.
  return value.trim().replace(/\s+/g, " ");
}

function validImage(buffer, mime) {
  if (mime === "image/png") return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime === "image/jpeg") return buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  if (mime === "image/webp") return buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" && buffer.toString("ascii",8,12) === "WEBP";
  return false;
}

function attachmentFromImage(bytes, mime) {
  if (bytes.length > MAX_IMAGE_BYTES || !validImage(bytes,mime)) throw new ImageGenerationError(502, "The image service returned an invalid or oversized image.");
  const extension = mime === "image/jpeg" ? "jpg" : mime.split("/")[1];
  return {
    name: "generated-image." + extension, mimeType: mime, size: bytes.length,
    kind: "generated-image", dataUrl: "data:" + mime + ";base64," + bytes.toString("base64"), extractedText: ""
  };
}

async function readCloudflareImage(response) {
  const type = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (["image/jpeg", "image/png", "image/webp"].includes(type)) {
    return attachmentFromImage(Buffer.from(await response.arrayBuffer()), type);
  }
  if (type !== "application/json") throw new ImageGenerationError(502,"Cloudflare did not return an image.");
  if (Number(response.headers.get("content-length")) > MAX_JSON_BYTES) {
    response.body?.destroy?.();
    throw new ImageGenerationError(502,"The generated image is too large to save.");
  }
  const raw = await response.text();
  if (Buffer.byteLength(raw) > MAX_JSON_BYTES) throw new ImageGenerationError(502,"The generated image is too large to save.");
  const data = JSON.parse(raw);
  if (data.success === false) throw new ImageGenerationError(502,"Cloudflare could not generate an image.");
  const b64 = data.result?.image ?? data.image;
  if (typeof b64 !== "string" || !b64 || b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new ImageGenerationError(502,"Cloudflare returned an invalid or oversized image.");
  const bytes = Buffer.from(b64,"base64");
  const mime = ["image/jpeg","image/png","image/webp"].find(type => validImage(bytes,type));
  if (!mime) throw new ImageGenerationError(502,"Cloudflare returned an invalid image.");
  return attachmentFromImage(bytes,mime);
}

export function imageProviderName({accountId = "", apiToken = ""} = {}) {
  return accountId || apiToken ? "cloudflare" : "pollinations";
}

// Only numeric provider error codes are used for diagnostics, not response text.
async function providerErrorCode(response) {
  const type = String(response.headers.get("content-type") || "").toLowerCase();
  if (!type.includes("json") || Number(response.headers.get("content-length")) > 16384) {
    response.body?.destroy?.();
    return null;
  }
  try {
    const raw = await response.text();
    if (Buffer.byteLength(raw) > 16384) return null;
    const code = JSON.parse(raw)?.errors?.[0]?.code;
    return typeof code === "number" && Number.isSafeInteger(code) && code >= 0 && code <= 999999 ? code : null;
  } catch { return null; }
}

// One in-flight request per server instance. Cloudflare has a shorter local cooldown;
// provider quotas and Retry-After still apply. No paid fallback.
export function createImageGenerator({fetchImpl, now = Date.now, seed = () => randomInt(1, 2147483647), accountId = "", apiToken = "", log = () => {}} = {}) {
  const cloudflare = imageProviderName({accountId,apiToken}) === "cloudflare";
  const provider = cloudflare ? "Cloudflare Workers AI" : "Pollinations";
  let busy = false;
  let nextRequest = 0;
  return async function generateImage(promptValue, {signal} = {}) {
    const prompt = validatePrompt(promptValue);
    if (cloudflare && (!/^[a-f0-9]{32}$/i.test(accountId) || !apiToken.trim())) throw new ImageGenerationError(503,"Image generation setup is incomplete. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Render.");
    const availableIn = Math.max(0, Math.ceil((nextRequest - now()) / 1000));
    if (busy || availableIn) throw new ImageGenerationError(429, "The free image generator is busy. Please wait and try again.", Math.max(availableIn, 1));
    busy = true;
    nextRequest = now() + (cloudflare ? CLOUDFLARE_COOLDOWN_MS : IMAGE_COOLDOWN_MS);
    try {
      const url = cloudflare ? new URL("https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/run/" + CF_MODEL) : new URL(ENDPOINT + encodeURIComponent(prompt) + "?width=768&height=768&seed=" + seed());
      // Only the explicit image prompt and parameters are sent, and the scoped API token for authentication. Never send attachments, user IDs, history or other credentials.
      const response = await fetchImpl(url.toString(), {
        method: cloudflare ? "POST" : "GET",
        headers: cloudflare ? {Accept:"application/json", "Content-Type":"application/json", Authorization:"Bearer " + apiToken} : { Accept: "image/jpeg, image/png, image/webp" },
        ...(cloudflare ? {body:JSON.stringify({prompt,steps:4})} : {}),
        redirect: "error",
        size: cloudflare ? MAX_JSON_BYTES : MAX_IMAGE_BYTES,
        signal
      });
      if (!response.ok) {
        const errorCode = cloudflare ? await providerErrorCode(response) : null;
        if (!cloudflare) response.body?.destroy?.();
        const diagnostic = "HTTP " + response.status + (errorCode !== null ? ", code " + errorCode : "");
        log(provider + " " + diagnostic);
        if (cloudflare && errorCode === 3036) {
          const seconds = Math.max(1,Math.ceil((86400000 - (now() % 86400000))/1000));
          nextRequest = Math.max(nextRequest,now()+seconds*1000);
          throw new ImageGenerationError(429,"Cloudflare's free daily image allowance is exhausted. It resets at midnight UTC; no paid upgrade is needed.",seconds);
        }
        if (cloudflare && [401,403].includes(response.status)) throw new ImageGenerationError(503,"Cloudflare image access was denied. Check your Workers AI token, account ID and Free plan availability.");
        if ([402,429].includes(response.status)) {
          const requestedWait = Number(response.headers.get("retry-after"));
          const seconds = Number.isFinite(requestedWait) && requestedWait > 0 ? Math.min(3600, Math.ceil(requestedWait)) : 45;
          nextRequest = Math.max(nextRequest, now() + seconds * 1000);
          throw new ImageGenerationError(429, "The free image generation limit has been reached. Wait before trying again. No payment is required.", seconds);
        }
        if (cloudflare && [400,422].includes(response.status)) throw new ImageGenerationError(502,"Cloudflare rejected the image API request ("+diagnostic+"). Please report this code so the integration can be checked.");
        if (response.status === 400 || response.status === 403 || response.status === 422) throw new ImageGenerationError(400, "The free image service rejected this request. Try a different description.");
        throw new ImageGenerationError(502, "The free image service is temporarily unavailable. Try again later.");
      }
      if (cloudflare) return await readCloudflareImage(response);
      const mime = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) {
        response.body?.destroy?.();
        throw new ImageGenerationError(502, "The image service did not return an image.");
      }
      const length = Number(response.headers.get("content-length"));
      if (length > MAX_IMAGE_BYTES) {
        response.body?.destroy?.();
        throw new ImageGenerationError(502, "The generated image is too large to save. Try again.");
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      return attachmentFromImage(bytes,mime);
    } catch (error) {
      if (error instanceof ImageGenerationError) throw error;
      // Do not log request URLs, exception messages or tokens.
      log(provider + " request failed");
      throw new ImageGenerationError(502, "The free image service could not complete the request. Try again later.");
    } finally {
      busy = false;
    }
  };
}
