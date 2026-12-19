import { randomInt } from "node:crypto";

const ENDPOINT = "https://image.pollinations.ai/prompt/";
export const IMAGE_COOLDOWN_MS = 45000;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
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

// One in-flight request and one start every 45 seconds per server instance.
// The free provider separately enforces its own shared IP limit. No paid fallback.
export function createImageGenerator({fetchImpl, now = Date.now, seed = () => randomInt(1, 2147483647)} = {}) {
  let busy = false;
  let nextRequest = 0;
  return async function generateImage(promptValue, {signal} = {}) {
    const prompt = validatePrompt(promptValue);
    const availableIn = Math.max(0, Math.ceil((nextRequest - now()) / 1000));
    if (busy || availableIn) throw new ImageGenerationError(429, "The free image generator is busy. Please wait and try again.", Math.max(availableIn, 1));
    busy = true;
    nextRequest = now() + IMAGE_COOLDOWN_MS;
    try {
      const url = new URL(ENDPOINT + encodeURIComponent(prompt) + "?width=768&height=768&seed=" + seed());
      // Only public prompt text is sent to the provider, never attachments, credentials, user IDs or history.
      const response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "image/jpeg, image/png, image/webp" },
        redirect: "error",
        size: MAX_IMAGE_BYTES,
        signal
      });
      if (!response.ok) {
        response.body?.destroy?.();
        if ([402,429].includes(response.status)) {
          const requestedWait = Number(response.headers.get("retry-after"));
          const seconds = Number.isFinite(requestedWait) && requestedWait > 0 ? Math.min(3600, Math.ceil(requestedWait)) : 45;
          nextRequest = Math.max(nextRequest, now() + seconds * 1000);
          throw new ImageGenerationError(429, "The free image generation limit has been reached. Wait before trying again. No payment is required.", seconds);
        }
        if (response.status === 400 || response.status === 403 || response.status === 422) throw new ImageGenerationError(400, "The free image service rejected this request. Try a different description.");
        throw new ImageGenerationError(502, "The free image service is temporarily unavailable. Try again later.");
      }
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
      if (bytes.length > MAX_IMAGE_BYTES || !validImage(bytes,mime)) throw new ImageGenerationError(502, "The image service returned an invalid or oversized image.");
      const extension = mime === "image/jpeg" ? "jpg" : mime.split("/")[1];
      return {
        name: "generated-image." + extension,
        mimeType: mime,
        size: bytes.length,
        kind: "generated-image",
        dataUrl: "data:" + mime + ";base64," + bytes.toString("base64"),
        extractedText: ""
      };
    } catch (error) {
      if (error instanceof ImageGenerationError) throw error;
      // Do not log the request URL: it includes the private prompt.
      throw new ImageGenerationError(502, "The free image service could not complete the request. Try again later.");
    } finally {
      busy = false;
    }
  };
}
