"use strict";
// Only public, explicitly marked, version-matched assets. No runtime API caching.
const RELEASE="4.2.3";
const PREFIX="my-ai-public-shell-";
const CACHE=PREFIX+RELEASE;
const ASSETS=Object.freeze([
  ["/","text/html"],
  ["/vendor/markdown-it.js","javascript"],
  ["/vendor/coding-workspace.mjs","javascript"],
  ["/vendor/document-artifacts.mjs","javascript"],
  ["/vendor/pdf-font-data.mjs","javascript"],
  ["/vendor/request-policy.mjs","javascript"],
  ["/vendor/voice-session.mjs","javascript"]
]);
const paths=new Set(ASSETS.map(([path])=>path));

// Download only anonymous public resources. Refuse a Render interstitial,
// partial deployment, redirects or any asset without the exact release marker.
self.addEventListener("install",event=>{
  event.waitUntil((async()=>{
    try{
      const responses=await Promise.all(ASSETS.map(async([path,mime])=>{
        const url=new URL(path,self.location.origin);
        const response=await fetch(url,{credentials:"omit",cache:"no-store",redirect:"error"});
        if(!response.ok||response.redirected||response.headers.get("X-My-AI-Release")!==RELEASE||
            !response.headers.get("Content-Type")?.toLowerCase().includes(mime)){
          throw new Error("Public app shell isn't ready");
        }
        return [url.href,response];
      }));
      const cache=await caches.open(CACHE);
      await Promise.all(responses.map(([url,response])=>cache.put(url,response)));
    }catch(error){
      await caches.delete(CACHE);
      throw error;
    }
  })());
});

// Standard lifecycle: do NOT skip waiting. Keep the old public asset set
// coherent for existing clients until the new worker can safely activate.
self.addEventListener("activate",event=>{
  event.waitUntil((async()=>{
    const keys=await caches.keys();
    await Promise.all(keys.filter(key=>key.startsWith(PREFIX)&&key!==CACHE).map(key=>caches.delete(key)));
    await self.clients.claim();
  })());
});

function staticKey(request){
  const url=new URL(request.url);
  if(request.method!=="GET"||url.origin!==self.location.origin)return null;
  if(request.mode==="navigate")return ["/","/index.html"].includes(url.pathname)?"/":null;
  // A network-loaded newer shell must never receive incompatible old modules.
  if(url.searchParams.has("v")&&url.searchParams.get("v")!==RELEASE)return null;
  return url.pathname!=="/"&&paths.has(url.pathname)?url.pathname:null;
}
self.addEventListener("fetch",event=>{
  const key=staticKey(event.request);
  if(!key)return; // Credentials, chats, history, health, writes and uploads always go to the server.
  event.respondWith((async()=>{
    try{
      const cache=await caches.open(CACHE);
      const saved=await cache.match(new URL(key,self.location.origin).href);
      if(saved)return saved;
    }catch{/* Private browsing/storage failure must not make the app unusable. */}
    return fetch(event.request); // No caching of fallback/network responses.
  })());
});
