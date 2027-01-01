import test from "node:test";
import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {handleEdge} from "./edge-worker.mjs";

const ORIGIN="https://my-ai-workspace.example.workers.dev";
const BACKEND="https://my-ai-chat-v2-moun.onrender.com";
function req(path,method="GET",headers={},body) {
  return new Request(ORIGIN+path,{method,headers,...(body===undefined?{}:{body})});
}
function json(body={ok:true},status=200,headers={}) {
  return Response.json(body,{status,headers});
}
const same={"Origin":ORIGIN,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json"};

test("Edge frontend build contains only manifest assets; no private files or server code", async()=>{
  execFileSync(process.execPath,["edge-build.mjs"],{cwd:new URL(".",import.meta.url)});
  const files=(await readdir(new URL("./dist-edge/",import.meta.url),{recursive:true})).sort();
  assert.deepEqual(files,["_headers","index.html","licenses","licenses/markdown-it.txt","licenses/my-ai.txt","sw.js","vendor","vendor/coding-workspace.mjs","vendor/document-artifacts.mjs","vendor/markdown-it.js","vendor/pdf-font-data.mjs","vendor/request-policy.mjs","vendor/voice-session.mjs"]);
  const headers=await readFile(new URL("./dist-edge/_headers",import.meta.url),"utf8");
  const version=JSON.parse(await readFile(new URL("./package.json",import.meta.url),"utf8")).version;
  assert.ok(headers.includes("X-My-AI-Release: "+version));
  assert.match(headers,/connect-src 'self'/);
  assert.match(headers,/microphone=\(self\)/);
  assert.match(headers,/frame-ancestors 'none'/);
  const config=JSON.parse(await readFile(new URL("./wrangler.jsonc",import.meta.url),"utf8"));
  assert.equal(config.assets.directory,"./dist-edge");
  assert.equal(config.assets.not_found_handling,"none");
});

test("Every existing application API route has an exact fixed upstream",async()=>{
  const cases=[["/health","GET"],["/auth/me","GET"],["/auth/workspace","GET"],["/auth/export","GET"],["/auth/signup","POST"],["/auth/login","POST"],["/auth/logout","POST"],["/auth/reset-password","POST"],["/auth/complete-reset","POST"],["/auth/resend-verification","POST"],["/auth/change-password","POST"],["/auth/delete-account","POST"],["/chats","GET"],["/chats","PUT"],["/memory","GET"],["/memory","PUT"],["/chat","POST"],["/image","POST"],["/document","POST"]];
  for(const [route,method] of cases) {
    let count=0;
    const result=await handleEdge(req(route,method,same,method==="GET"?undefined:"{}"),async(url,options)=>{
      count++;assert.equal(url,BACKEND+route);assert.equal(options.method,method);
      assert.equal(options.redirect,"manual");assert.deepEqual(options.cf,{cacheEverything:false,cacheTtl:0});
      if(method!=="GET"){assert.equal(options.headers.get("Origin"),BACKEND);assert.equal(await new Response(options.body).text(),"{}");}
      return json();
    });
    assert.equal(result.status,200,route);assert.equal(count,1);assert.equal(result.headers.get("cache-control"),"private, no-store");
  }
});
test("Unknown, redirected, encoded, unfixed, query-bearing and wrong-method endpoints fail closed",async()=>{
  for(const [path,method,status] of [
    ["/.env","GET",404],["/server.js","GET",404],["/auth/unknown","GET",404],
    ["/auth/login/","POST",404],["/AUTH/login","POST",404],["/auth/login?url=https://evil.test","POST",404],
    ["/auth/%6cogin","POST",404],["/auth/login","GET",405],["/chat","OPTIONS",405],["/auth/export","POST",405]
  ]) {
    const result=await handleEdge(req(path,method,same),()=>assert.fail("must not contact upstream"));
    assert.equal(result.status,status,path);
  }
});
test("Same-origin write validation rejects missing, null and foreign origins before rewriting",async()=>{
  for(const headers of [{},{"Origin":"null"},{"Origin":"https://evil.test"},{"Origin":ORIGIN,"Sec-Fetch-Site":"cross-site"},{"Origin":ORIGIN,"Sec-Fetch-Site":"same-site"}]) {
    const result=await handleEdge(req("/auth/login","POST",{"Content-Type":"application/json",...headers},"{}"),()=>assert.fail("must not forward CSRF"));
    assert.equal(result.status,403);
  }
  const result=await handleEdge(req("/auth/export","GET",{"Sec-Fetch-Site":"cross-site"}),()=>assert.fail("must not forward cross-site read"));
  assert.equal(result.status,403);
});
test("Cookies, account binding and payload stream pass; untrusted auth, forwarding and origin overrides do not",async()=>{
  const request=req("/chat","POST",{...same,"Cookie":"myai_v2_access=one; myai_v2_refresh=two","X-Workspace-User":"dummy-user","Authorization":"Bearer foreign","X-Forwarded-For":"1.2.3.4","X-Forwarded-Host":"evil.test","X-Real-IP":"1.2.3.4","Referer":"https://evil.test/"},'{"messages":[]}');
  await handleEdge(request,async(url,options)=>{
    assert.equal(options.headers.get("Cookie"),"myai_v2_access=one; myai_v2_refresh=two");
    assert.equal(options.headers.get("X-Workspace-User"),"dummy-user");
    assert.equal(options.headers.get("Origin"),BACKEND);
    for(const header of ["Authorization","X-Forwarded-For","X-Forwarded-Host","X-Real-IP","Referer"]) assert.equal(options.headers.get(header),null);
    assert.equal(await new Response(options.body).text(),'{"messages":[]}');
    return json();
  });
});
test("Public health never transmits or sets cookies or private user headers",async()=>{
  const result=await handleEdge(req("/health","GET",{"Cookie":"myai_v2_access=one","X-Workspace-User":"dummy"}),async(_url,options)=>{
    assert.equal(options.headers.get("Cookie"),null);assert.equal(options.headers.get("X-Workspace-User"),null);
    return json({ok:true},200,{"Set-Cookie":"unused=1; Secure; HttpOnly"});
  });
  assert.equal(result.headers.get("Set-Cookie"),null);
});
test("Separate HttpOnly secure session cookies and status retain semantics; private content never cacheable",async()=>{
  const headers=new Headers({"Content-Type":"application/json","Cache-Control":"public,max-age=1000","Access-Control-Allow-Origin":"*","Location":"https://evil.test/","Retry-After":"30","ETag":"private"});
  headers.append("Set-Cookie","myai_v2_access=test; Path=/; HttpOnly; Secure; SameSite=Lax");
  headers.append("Set-Cookie","myai_v2_refresh=test2; Path=/; HttpOnly; Secure; SameSite=Lax");
  headers.append("Set-Cookie","myai_v2_remember=1; Path=/; HttpOnly; Secure; SameSite=Lax");
  const result=await handleEdge(req("/auth/login","POST",same,"{}"),async()=>new Response('{"user":{"id":"dummy"}}',{headers,status:200}));
  assert.equal(result.headers.getSetCookie().length,3);
  assert.deepEqual(result.headers.getSetCookie(),headers.getSetCookie());
  for(const header of ["Access-Control-Allow-Origin","Location","ETag"])assert.equal(result.headers.get(header),null);
  assert.equal(result.headers.get("Cache-Control"),"private, no-store");
  assert.deepEqual(await result.json(),{user:{id:"dummy"}});
  const limited=await handleEdge(req("/chat","POST",same,"{}"),async()=>json({error:"rate limit"},429,{"Retry-After":"30"}));
  assert.equal(limited.status,429);assert.equal(limited.headers.get("Retry-After"),"30");
});
test("Render splash, upstream redirect and network failures return sanitized retryable JSON; writes not retried",async()=>{
  for(const upstream of [
    ()=>new Response("<html>Render waking up</html>",{headers:{"Content-Type":"text/html"}}),
    ()=>Response.redirect("https://evil.test/",302),
    ()=>{throw Error("network")}
  ]) {
    let calls=0;
    const result=await handleEdge(req("/chat","POST",same,"{}"),async()=>{calls++;return upstream();});
    assert.equal(result.status,503);assert.equal(calls,1);assert.match((await result.json()).error,/waking up/);
    assert.equal(result.headers.get("Location"),null);
  }
});
test("Oversize, compressed and non-JSON writes are rejected before transmission",async()=>{
  for(const [headers,status] of [
    [{...same,"Content-Length":String(24*1024*1024)},413],
    [{...same,"Content-Length":"abc"},413],
    [{...same,"Content-Encoding":"gzip"},415],
    [{...same,"Content-Type":"text/plain"},415]
  ]) {
    const result=await handleEdge(req("/chat","POST",headers,"dummy"),()=>assert.fail("must reject"));
    assert.equal(result.status,status);
  }
});
test("NDJSON streams arrive incrementally with fallback hints; no buffering",async()=>{
  let controller;
  const stream=new ReadableStream({start(c){controller=c;c.enqueue(new TextEncoder().encode('{"delta":"hello"}\n'));}});
  const result=await handleEdge(req("/chat","POST",same,"{}"),async()=>new Response(stream,{headers:{"Content-Type":"application/x-ndjson","X-My-AI-Fallback":"true","X-My-AI-Memory":"unavailable"}}));
  assert.equal(result.headers.get("X-My-AI-Fallback"),"true");
  assert.equal(result.headers.get("X-My-AI-Memory"),"unavailable");
  const reader=result.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value),/hello/);
  controller.enqueue(new TextEncoder().encode('{"done":true}\n')); controller.close();
  assert.match(new TextDecoder().decode((await reader.read()).value),/done/);
  assert.equal((await reader.read()).done,true);
});
test("Cancel signal is propagated to the single upstream request",async()=>{
  const controller=new AbortController();
  const request=new Request(ORIGIN+"/chat",{method:"POST",headers:same,body:"{}",signal:controller.signal});
  const result=await handleEdge(request,async(_url,options)=>{
    controller.abort();
    assert.equal(options.signal.aborted,true);
    throw Error("aborted");
  });
  assert.equal(result.status,503);
});

test("Logout sends explicit JSON through the edge and forwards cookie-clearing response",async()=>{
  const vm=await import("node:vm");
  const html=await readFile(new URL("./index.html",import.meta.url),"utf8");
  const source=html.slice(html.indexOf("    async function logout()"),html.indexOf("    async function openWorkspace("));
  const headers=new Headers({"Content-Type":"application/json"});
  for(const name of ["access","refresh","remember"])headers.append("Set-Cookie",`myai_v2_${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  let attempts=0,loggedOut=0,status="";
  const context=vm.createContext({accountPrivacyBusy:false,workspaceSaving:false,replyPending:false,chatSaveDirty:false,chatRevision:null,
    closeVoiceConversation(){},stopDictation(){},showComposerStatus:m=>status=m,
    returnToLogin:(m,type)=>{assert.match(m,/Logged out/);assert.equal(type,"success");loggedOut++;},
    apiFetch:async(path,options)=>{
      attempts++;assert.equal(path,"/auth/logout");assert.equal(options.body,"{}");
      const response=await handleEdge(req(path,options.method,{...same,"X-Workspace-User":"dummy"},options.body),
        async(_url,opts)=>{assert.equal(opts.headers.get("content-type"),"application/json");assert.equal(await new Response(opts.body).text(),"{}");return new Response('{"success":true,"revoked":true}',{headers});});
      assert.equal(response.status,200);assert.equal(response.headers.getSetCookie().length,3);
      return response.json();
    }
  });
  vm.runInContext(source,context);
  await Promise.all([context.logout(),context.logout()]);
  assert.equal(attempts,1);assert.equal(loggedOut,1);assert.equal(context.accountPrivacyBusy,false);assert.match(status,/Signing out/);
});

test("Unconfirmed or rejected sign-out retains session UI; confirmed cleanup failure reloads",async()=>{
  const vm=await import("node:vm");
  const html=await readFile(new URL("./index.html",import.meta.url),"utf8");
  const source=html.slice(html.indexOf("    async function logout()"),html.indexOf("    async function openWorkspace("));
  const app={hidden:false};let report="",reloads=0,clears=0;
  const context=vm.createContext({accountPrivacyBusy:false,workspaceSaving:false,replyPending:false,chatSaveDirty:false,chatRevision:null,
    closeVoiceConversation(){},stopDictation(){},showComposerStatus:m=>report=m,
    returnToLogin:()=>{clears++;throw Error("browser cleanup failed");},
    byId:()=>app,location:{reload:()=>reloads++},apiFetch:async()=>({})
  });
  vm.runInContext(source,context);
  await context.logout();assert.match(report,/did not confirm/);assert.equal(clears,0);assert.equal(app.hidden,false);
  context.apiFetch=async()=>{throw Object.assign(Error("Rejected"),{status:409});};
  await context.logout();assert.match(report,/account changed/);assert.equal(clears,0);
  context.apiFetch=async()=>({success:true,revoked:true});
  await context.logout();assert.equal(clears,1);assert.equal(app.hidden,true);assert.equal(reloads,1);
});
