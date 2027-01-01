// Fixed-destination same-origin API bridge. Public assets are served by
// Cloudflare's static asset binding before this worker is invoked.
const BACKEND = "https://my-ai-chat-v2-moun.onrender.com";
const ROUTES = new Map([
  ["/health",["GET"]],
  ["/auth/me",["GET"]], ["/auth/workspace",["GET"]], ["/auth/export",["GET"]],
  ["/auth/signup",["POST"]], ["/auth/login",["POST"]], ["/auth/logout",["POST"]],
  ["/auth/reset-password",["POST"]], ["/auth/complete-reset",["POST"]],
  ["/auth/resend-verification",["POST"]], ["/auth/change-password",["POST"]],
  ["/auth/delete-account",["POST"]], ["/chats",["GET","PUT"]],
  ["/memory",["GET","PUT"]], ["/chat",["POST"]], ["/image",["POST"]],
  ["/document",["POST"]]
]);
const PRIVATE_SECURITY = {
  "cache-control":"private, no-store",
  "x-content-type-options":"nosniff",
  "referrer-policy":"no-referrer",
  "x-frame-options":"DENY",
  "cross-origin-resource-policy":"same-origin",
  "cross-origin-opener-policy":"same-origin",
  "content-security-policy":"default-src 'none'; frame-ancestors 'none'",
  "permissions-policy":"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "strict-transport-security":"max-age=31536000"
};
const jsonError = (status,error,extra={}) => Response.json({error},{status,headers:{...PRIVATE_SECURITY,...extra}});
const waking = () => jsonError(503,"Connecting to My AI. The free backend may be waking up. Please try again shortly.",{"retry-after":"5"});
const isJSON = value => /^application\/json(?:\s*;|$)/i.test(value || "");
const isStream = value => /^application\/x-ndjson(?:\s*;|$)/i.test(value || "");
const isMutation = method => method !== "GET";
const bodyLimit = path => path === "/chat" ? 23*1024*1024 : path === "/chats" ? 11*1024*1024 : 64*1024;

// The browser must pass the edge's own CSRF check before the Origin is
// translated into the Render origin already trusted by the existing server.
// Identity is still verified by Supabase using the original host-only cookies.
export async function handleEdge(request, fetchUpstream=globalThis.fetch) {
  const url = new URL(request.url);
  const methods = ROUTES.get(url.pathname);
  if (!methods || url.search) return jsonError(404,"Not found.");
  if (!methods.includes(request.method)) return jsonError(405,"Method not allowed.",{allow:methods.join(", ")});
  const origin=request.headers.get("Origin");
  const site=request.headers.get("Sec-Fetch-Site");
  if ((origin && origin !== url.origin) || (site && !["same-origin","none"].includes(site)) ||
      (isMutation(request.method) && origin !== url.origin))
    return jsonError(403,"Requests must originate from this app.");
  if (request.headers.get("Content-Encoding") && request.headers.get("Content-Encoding").toLowerCase()!=="identity")
    return jsonError(415,"Compressed request bodies are not accepted.");
  if (isMutation(request.method)) {
    const length=request.headers.get("Content-Length");
    if(length!==null && (!/^\d+$/.test(length)||Number(length)>bodyLimit(url.pathname)))
      return jsonError(413,"Request is too large.");
    if(request.body && !isJSON(request.headers.get("Content-Type")))
      return jsonError(415,"JSON request required.");
  }

  // Allowlist headers; do not forward client authorization, host, proxy/IP
  // overrides, referer, arbitrary credentials or unrestricted destinations.
  const headers=new Headers({
    "Accept":url.pathname==="/chat"?"application/x-ndjson, application/json":"application/json",
    "Cache-Control":"no-store, no-cache",
    "Accept-Encoding":"identity"
  });
  if (url.pathname !== "/health") {
    for(const name of ["Cookie","X-Workspace-User","Content-Type"]) {
      const value=request.headers.get(name); if(value!==null)headers.set(name,value);
    }
  }
  if (isMutation(request.method)) {
    headers.set("Origin",BACKEND);
    headers.set("Sec-Fetch-Site","same-origin");
  }

  let upstream;
  try {
    upstream=await fetchUpstream(BACKEND+url.pathname,{
      method:request.method,headers,redirect:"manual",
      ...(request.body?{body:request.body,duplex:"half"}:{}),
      signal:request.signal,cf:{cacheEverything:false,cacheTtl:0}
    });
  } catch { return waking(); }

  // Render's cold-start splash is HTML. Never send it to the browser as
  // successful JSON, relay a redirect, or retry a state-changing operation.
  const type=upstream.headers.get("Content-Type");
  if ((upstream.status>=300&&upstream.status<400) ||
      !(isJSON(type)||(url.pathname==="/chat"&&isStream(type)))) {
    upstream.body?.cancel().catch(()=>{});
    return waking();
  }

  // Keep the upstream stream and individual Set-Cookie headers intact.
  // No response body buffering (especially for NDJSON). Do not allow CORS,
  // redirects, caching, or unrelated upstream security/state headers.
  const result=new Response(upstream.body,upstream);
  const allowed=new Set(["content-type","content-encoding","set-cookie","retry-after",
    "x-my-ai-context-trimmed","x-my-ai-memory","x-my-ai-fallback"]);
  for(const name of [...result.headers.keys()])if(!allowed.has(name))result.headers.delete(name);
  if(url.pathname==="/health")result.headers.delete("set-cookie");
  for(const [name,value] of Object.entries(PRIVATE_SECURITY))result.headers.set(name,value);
  return result;
}

export default {fetch:request=>handleEdge(request)};
