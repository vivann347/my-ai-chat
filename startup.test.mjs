import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {registerAuth,SESSION_DAYS,ApiError} from "./auth.mjs";
const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
const worker=readFileSync(new URL("./sw.js",import.meta.url),"utf8");
const packageVersion=JSON.parse(readFileSync(new URL("./package.json",import.meta.url),"utf8")).version;
const origin="https://app.test", user={id:"verified-id",email:"owner@example.test"};
const revision="2026-12-29T12:00:00Z";
const snapshot={user,chats:[{id:"one",messages:[]}],revision};

function authHarness(overrides={}){
  const routes=new Map(), middleware=[];
  const app={use(fn){middleware.push(fn)},get(path,...handlers){routes.set("GET "+path,handlers)},post(path,...handlers){routes.set("POST "+path,handlers)},put(path,...handlers){routes.set("PUT "+path,handlers)}};
  const calls=[];
  const gateway={user:async token=>{calls.push(["user",token]);return user},chats:async(token,id)=>{calls.push(["chats",token,id]);return {chats:snapshot.chats,revision}},...overrides};
  registerAuth(app,gateway,{secure:true,origin});
  const response={body:null,cookies:[],headers:{},clears:[],cookie(k,v,o){this.cookies.push({k,v,o});return this},clearCookie(k){this.clears.push(k)},json(body){this.body=body;return this},set(k,v){this.headers[k]=v;return this}};
  const req={path:"/auth/workspace",method:"GET",headers:{cookie:"myai_v2_access=valid; myai_v2_refresh=refresh; myai_v2_remember=1"},ip:"127.0.0.1",get(k){return k==="x-workspace-user"?"wrong-account":origin}};
  const handlers=routes.get("GET /auth/workspace");
  return {calls,response,req,handlers,middleware};
}

test("Remembered sessions use 400 rolling days and retain secure HttpOnly cookies",async()=>{
  assert.equal(SESSION_DAYS,400);
  const h=authHarness({user:async()=>{throw new ApiError(401,"expired")},refresh:async()=>({access_token:"next",refresh_token:"next-refresh",user})});
  await h.handlers[0](h.req,h.response,error=>assert.ifError(error));
  assert.equal(h.response.cookies.length,3);
  for(const cookie of h.response.cookies){
    assert.equal(cookie.o.maxAge,400*86400000);assert.equal(cookie.o.httpOnly,true);assert.equal(cookie.o.secure,true);assert.equal(cookie.o.sameSite,"lax");
  }
  assert.match(html,/Keep me signed in on this device/);
  assert.doesNotMatch(html,/Remember me for up to 30 days/);
});

test("Workspace boot verifies identity once and reads only that user's history; no token in JSON",async()=>{
  const h=authHarness();
  h.middleware[0](h.req,h.response,()=>{});
  assert.equal(h.response.headers["Cache-Control"],"no-store");
  await h.handlers[0](h.req,h.response,error=>assert.ifError(error));
  await h.handlers[1](h.req,h.response);
  assert.deepEqual(h.calls,[["user","valid"],["chats","valid",user.id]]);
  assert.equal(h.response.body.user.id,user.id);
  assert.deepEqual(h.response.body.chats,snapshot.chats);
  assert.equal(h.response.body.revision,revision);
  assert.equal(h.response.body.token,undefined);
  assert.ok(!JSON.stringify(h.response.body).includes("next-refresh"));
});

test("Missing session cannot reach database at startup",async()=>{
  const h=authHarness();h.req.headers.cookie="";
  await h.handlers[0](h.req,h.response,error=>assert.equal(error.status,401));
  assert.deepEqual(h.calls,[]);
});

function bootFunction(){
  const context=vm.createContext({AbortSignal,Date,Promise,Error,Object,Array,Math});
  vm.runInContext(html.slice(html.indexOf("    async function connectWorkspace("),html.indexOf("    function startupStatus(")),context);
  return context.connectWorkspace;
}
test("Cold-start network and gateway errors retry a read and recover",async()=>{
  const boot=bootFunction();let clock=0,calls=0,waits=[];
  const result=await boot({now:()=>clock,wait:async ms=>{waits.push(ms);clock+=ms;},fetchWorkspace:async()=>{
    calls++;if(calls===1)throw new Error("network");if(calls===2)throw Object.assign(new Error("waking"),{status:503});return snapshot;
  }});
  assert.equal(result.user.id,user.id);assert.equal(calls,3);assert.deepEqual(waits,[1000,2000]);
});
test("Invalid, revoked, rate-limited or outdated sessions are never retried",async()=>{
  for(const status of [401,403,409,429]){
    let calls=0;const boot=bootFunction();
    await assert.rejects(boot({fetchWorkspace:async()=>{calls++;throw Object.assign(new Error("denied"),{status});},wait:async()=>assert.fail("must not retry")}),e=>e.status===status);
    assert.equal(calls,1);
  }
});
test("Retry budget ends even when Render is continuously unavailable",async()=>{
  let clock=0,calls=0;const boot=bootFunction();
  await assert.rejects(boot({now:()=>clock,wait:async ms=>{clock+=ms;},fetchWorkspace:async()=>{calls++;throw Object.assign(new Error("waking"),{status:503});}}),/waking|longer/);
  assert.ok(clock<100000&&calls<=17);
});
test("Malformed workspace responses never open private UI",async()=>{
  const boot=bootFunction();
  await assert.rejects(boot({fetchWorkspace:async()=>({user,chats:[]}),wait:async()=>assert.fail("must not retry malformed data")}),e=>e.status===409);
  assert.match(html,/const chatsResponse = preloaded \|\| await apiFetch\("\/chats"\)/);
  assert.match(html,/await openWorkspace\(workspace.user,workspace\)/);
  assert.match(html,/navigator.serviceWorker.register\("\/sw.js"/);
});

function workerHarness({badAsset="",cacheFails=false,networkRelease=packageVersion,navFails=false}={}){
  const handlers={},store=new Map(),data=new Map(),deleted=[],network=[];
  let claim=0;
  const key=path=>new URL(path,origin).href;
  const cache={
    async put(url,response){data.set(url,response.clone());},
    async match(url){if(cacheFails)throw Error("storage denied");return data.get(url)?.clone();}
  };
  const caches={async open(name){store.set(name,cache);return cache},async keys(){return [...store.keys()]},async delete(name){deleted.push(name);store.delete(name);return true}};
  const fetch=async(input,options)=>{
    const url=typeof input==="object"&&input.url?new URL(input.url):new URL(input);
    network.push({url:url.href,options});
    if(navFails&&url.search)throw Error("offline");
    if(url.pathname===badAsset)return new Response("<html>Render loading</html>",{headers:{"Content-Type":"text/html"}});
    return new Response("public:"+url.pathname,{headers:{"Content-Type":url.pathname==="/"?"text/html; charset=utf-8":"application/javascript","X-My-AI-Release":url.search?networkRelease:packageVersion}});
  };
  const self={location:{origin},clients:{async claim(){claim++;}},addEventListener(kind,handler){handlers[kind]=handler;}};
  vm.runInContext(worker,vm.createContext({URL,Set,Map,Object,Promise,Error,self,caches,fetch,AbortSignal}));
  function dispatch(type,params={}){
    let promise;handlers[type]({...params,waitUntil(p){promise=p},respondWith(p){promise=p}});return promise;
  }
  return {dispatch,store,data,network,deleted,key,get claim(){return claim}};
}
test("Service worker precaches only explicit anonymous public release assets",async()=>{
  const h=workerHarness();await h.dispatch("install");
  assert.equal(h.network.length,7);assert.equal(h.data.size,7);
  assert.ok(h.network.every(n=>n.options.credentials==="omit"&&n.options.redirect==="error"));
  const nav={url:origin+"/?utm=test",method:"GET",mode:"navigate"};
  const result=await h.dispatch("fetch",{request:nav});
  assert.equal(await result.text(),"public:/");
  assert.equal(h.network.length,8,"navigation checks the latest public shell");
  assert.equal(await (await h.dispatch("fetch",{request:{url:origin+"/vendor/markdown-it.js?v="+packageVersion,method:"GET",mode:"cors"}})).text(),"public:/vendor/markdown-it.js");
});
test("Worker never intercepts private API, foreign origin, writes, recovery routes or future version assets",async()=>{
  const h=workerHarness();
  for(const [path,method,mode] of [
    ["/auth/workspace","GET","cors"],["/auth/export","GET","cors"],["/auth/delete-account","POST","cors"],["/chats","GET","cors"],["/chat","POST","cors"],["/memory","GET","cors"],["/document","POST","cors"],["/image","POST","cors"],["/health","GET","cors"],["/","POST","navigate"],["/vendor/markdown-it.js?v=9.9.9","GET","cors"],["/auth/workspace","GET","navigate"],
    ["https://foreign.test/vendor/markdown-it.js","GET","cors"]
  ]){
    assert.equal(h.dispatch("fetch",{request:{url:new URL(path,origin).href,method,mode}}),undefined,path);
  }
  assert.equal(h.network.length,0);assert.equal(h.data.size,0);
});
test("Worker rejects incomplete install instead of caching a Render interstitial",async()=>{
  const h=workerHarness({badAsset:"/vendor/markdown-it.js"});await assert.rejects(h.dispatch("install"),/shell isn't ready/);
  assert.equal(h.data.size,0);
  assert.ok(h.deleted.includes("my-ai-public-shell-"+packageVersion));
});
test("Worker avoids old release collisions and recovers from disabled cache storage",async()=>{
  const h=workerHarness({cacheFails:true});await h.dispatch("install");
  h.store.set("my-ai-public-shell-old",{});h.store.set("unrelated-app",{});await h.dispatch("activate");
  assert.deepEqual(h.deleted,["my-ai-public-shell-old"]);assert.equal(h.claim,1);
  assert.equal(await (await h.dispatch("fetch",{request:{url:origin+"/",method:"GET",mode:"navigate"}})).text(),"public:/");
  assert.equal(h.network.length,8);
  assert.doesNotMatch(worker,/self\.skipWaiting\(/);
});

test("Online navigation serves a newer deployment without forcing an active tab to reload",async()=>{
  const h=workerHarness({networkRelease:"4.4.0"});await h.dispatch("install");
  const nav={url:origin+"/?refresh=1",method:"GET",mode:"navigate"};
  const response=await h.dispatch("fetch",{request:nav});
  assert.equal(response.headers.get("x-my-ai-release"),"4.4.0");
  assert.equal(h.network.at(-1).options.credentials,"omit");
  assert.equal(h.dispatch("fetch",{request:{url:origin+"/vendor/coding-workspace.mjs?v=4.4.0",method:"GET",mode:"cors"}}),undefined);
});
test("Offline navigation falls back to the validated release-cached shell",async()=>{
  const h=workerHarness({navFails:true});await h.dispatch("install");
  const response=await h.dispatch("fetch",{request:{url:origin+"/?offline=1",method:"GET",mode:"navigate"}});
  assert.equal(response.headers.get("x-my-ai-release"),packageVersion);
  assert.equal(await response.text(),"public:/");
});
