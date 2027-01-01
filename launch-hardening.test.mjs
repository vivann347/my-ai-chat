import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {EventEmitter} from "node:events";
import {createCapacityGate,createApiAdmission,validateApiTransport} from "./launch-hardening.mjs";
import {createGateway} from "./auth.mjs";
import {groqEvents} from "./chat-stream.mjs";

test("Admission refuses overload, separates chat from account work and releases on finish or disconnect",()=>{
  const admit=createApiAdmission({chat:2,history:1,tools:1,account:1});
  function open(path,method){
    const res=new EventEmitter();const state={admitted:false,status:0,headers:{}};
    res.set=(k,v)=>{state.headers[k]=v;return res};
    res.status=n=>{state.status=n;return res};res.json=x=>{state.body=x;return res};
    admit({path,method},res,()=>state.admitted=true);return {res,state};
  }
  const a=open("/chat","POST"),b=open("/chat","POST"),c=open("/chat","POST");
  assert.ok(a.state.admitted&&b.state.admitted);
  assert.equal(c.state.status,503);assert.equal(c.state.headers["Retry-After"],"3");
  assert.ok(open("/auth/login","POST").state.admitted);
  assert.ok(open("/chats","GET").state.admitted);
  assert.ok(open("/health","GET").state.admitted);
  a.res.emit("finish");a.res.emit("close");assert.ok(open("/chat","POST").state.admitted);
  assert.equal(open("/chat","POST").state.status,503);
  b.res.emit("close");assert.ok(open("/chat","POST").state.admitted);
});
test("A thousand concurrent synthetic account requests never exceed the gateway budget",async()=>{
  let active=0,peak=0,release;
  const pending=new Promise(resolve=>release=resolve);
  const gateway=createGateway({url:"https://test.supabase.co",key:"dummy",appUrl:"https://app.test",maxConcurrent:24,maxDataConcurrent:3,fetcher:async()=>{
    active++;peak=Math.max(peak,active);await pending;active--;
    return new Response(JSON.stringify({id:"mock"}));
  }});
  const jobs=Array.from({length:1000},(_,i)=>gateway.user("mock-"+i).then(()=>200,e=>e.status));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(peak,24);release();
  const results=await Promise.all(jobs);
  assert.equal(results.filter(x=>x===200).length,24);
  assert.equal(results.filter(x=>x===503).length,976);
  assert.equal((await gateway.user("next")).id,"mock");
});
test("Capacity releases even when an upstream request fails",async()=>{
  let calls=0;
  const gateway=createGateway({url:"https://test.supabase.co",key:"dummy",appUrl:"https://app.test",maxConcurrent:1,fetcher:async()=>{
    if(++calls===1)throw Error("offline");return new Response(JSON.stringify({id:"user"}));
  }});
  await assert.rejects(gateway.user("fake"),e=>e.status===503);
  assert.equal((await gateway.user("fake")).id,"user");
});
test("Request transport rejects oversized, compressed, foreign-format or GET bodies before parsers",()=>{
  const check=(method,path,headers)=>{
    let status=0,next=false;
    const res={status(n){status=n;return this},json(){return this}};
    validateApiTransport({method,path,get:k=>headers[k]},res,()=>next=true);
    return {status,next};
  };
  assert.equal(check("POST","/chat",{"content-length":String(23*1024*1024+1)}).status,413);
  assert.equal(check("POST","/auth/login",{"content-length":"10","content-type":"text/plain"}).status,415);
  assert.equal(check("POST","/auth/login",{"content-encoding":"gzip"}).status,415);
  assert.equal(check("GET","/chats",{"transfer-encoding":"chunked"}).status,400);
  assert.equal(check("POST","/chat",{"content-type":"application/json","transfer-encoding":"chunked"}).next,true);
  assert.equal(check("GET","/health",{}).next,true);
});
test("SSE processing bounds multiline frames and total visible text",async()=>{
  async function* stream(lines){for(const line of lines)yield Buffer.from(line);}
  await assert.rejects(async()=>{for await(const _ of groqEvents(stream(["data: "+"a".repeat(600000)+"\n","data: "+"b".repeat(600000)+"\n"]))){}},/frame exceeded/);
  const text="x".repeat(100000);
  const packet="data: "+JSON.stringify({choices:[{delta:{content:text}}]})+"\n\n";
  const out=[];for await(const e of groqEvents(stream([packet,packet,packet,packet])))out.push(e);
  assert.equal(out.filter(e=>e.type==="delta").reduce((n,e)=>n+e.text.length,0),256000);
  assert.deepEqual(out.at(-1),{type:"done",reason:"length"});
});
test("A failed history save remains visibly unsaved and retry success clears it",async()=>{
  const h=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  const source=h.slice(h.indexOf("    function saveChatSnapshot("),h.indexOf("    async function persistChats("));
  const nodes=new Map();let calls=0;
  const ctx=vm.createContext({currentUser:{id:"test"},chatWriteEpoch:1,chatRevision:null,chatWriteTail:Promise.resolve(),chatSaveSequence:0,chatSaveDirty:false,chatSaveFailed:false,allChats:[{id:"a"}],replyPending:false,workspaceSaving:false,accountPrivacyBusy:false,byId:id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);},apiFetch:async()=>{if(++calls===1)throw Object.assign(Error("network"),{status:503});return {revision:"2026-12-31T00:00:00Z"}},showComposerStatus(){}});
  vm.runInContext(source,ctx);
  await assert.rejects(ctx.saveChatSnapshot(ctx.allChats),/network/);
  assert.equal(ctx.chatSaveDirty,true);assert.equal(ctx.chatSaveFailed,true);
  assert.equal(nodes.get("backupChatButton").hidden,false);assert.equal(nodes.get("retryChatSave").hidden,false);
  await ctx.retryUnsavedChats();
  assert.equal(ctx.chatSaveDirty,false);assert.equal(ctx.chatSaveFailed,false);
  assert.equal(nodes.get("chatSaveBanner").hidden,true);
  assert.equal(calls,2);
});
