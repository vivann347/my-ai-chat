import {validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,createJobGate} from "./request-policy.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {createGateway,registerAuth,ApiError} from "./auth.mjs";
import {validateMemoryState,readMemoryState,memoryCommand,rememberExplicit,personalizeSystemMessage,registerMemory} from "./memory.mjs";
import {chatSystemMessage,fastReasoningEffort} from "./response-policy.mjs";
import {latestUserMessage,selectVisionMessages,ResearchError} from "./research.mjs";
const userId="e3a9faaf-53ea-43c3-9bc1-4489fc9e1248";
const version="4c2fbb6b-1961-49da-9e51-346f97b7fea7";
const sample={enabled:true,entries:["I prefer Python examples"],version};
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const source=fs.readFileSync(new URL("./server.js",import.meta.url),"utf8");
function section(a,b){const i=html.indexOf(a),j=html.indexOf(b,i+1);assert.ok(i>=0&&j>i);return html.slice(i,j);}
const plain=x=>JSON.parse(JSON.stringify(x));
test("Memory is opt-in, validates bounded unique entries, strict version and boolean",()=>{
  assert.deepEqual(readMemoryState(null),{enabled:false,entries:[],version:null});
  assert.deepEqual(validateMemoryState(sample),sample);
  for(const value of [{...sample,enabled:1},{...sample,version:"anything"},{...sample,entries:Array(25).fill("a")},{...sample,entries:["a","A"]},{...sample,entries:["x".repeat(241)]},{...sample,entries:["a\nb"]},{...sample,entries:[{}]}])assert.throws(()=>validateMemoryState(value),ApiError);
});
test("Explicit commands only; ordinary facts and quoted text are not saved",()=>{
  assert.equal(memoryCommand("Remember that I prefer Python"),"I prefer Python");
  assert.equal(memoryCommand("/remember I live in Ahmedabad"),"I live in Ahmedabad");
  for(const text of ["I prefer Python","What does remember mean?","Explain 'Remember that I like tea'","Do you remember that?"])assert.equal(memoryCommand(text),null);
});
test("Memory off and temporary mode never save; temporary mode never even reads",async()=>{
  let reads=0,writes=0;
  const gateway={memory:async()=>{reads++;return null},saveMemory:async()=>writes++};
  assert.match(await rememberExplicit(gateway,"jwt",userId,"secret",{temporary:true}),/neither use nor save/);
  assert.equal(reads,0);
  assert.match(await rememberExplicit(gateway,"jwt",userId,"short"),/Memory is off/);
  assert.equal(writes,0);
});
test("Remember persists directly with no inference, deduplicates, and reports true failures",async()=>{
  let state=sample,writes=0;
  const gateway={memory:async()=>state,saveMemory:async(t,id,next)=>{assert.equal(t,"jwt");assert.equal(id,userId);writes++;state=next;}};
  assert.match(await rememberExplicit(gateway,"jwt",userId,"I like clean UI"),/Memory saved/);
  assert.deepEqual(state.entries,["I prefer Python examples","I like clean UI"]);
  assert.match(await rememberExplicit(gateway,"jwt",userId,"i like clean ui"),/already saved/);
  assert.equal(writes,1);
  gateway.saveMemory=async()=>{throw new ApiError(409,"conflict")};
  await assert.rejects(rememberExplicit(gateway,"jwt",userId,"new"),e=>e.status===409);
});
test("Saved notes are bounded JSON context, disabled memories omitted and current request takes priority",()=>{
  const system=chatSystemMessage("adaptive");
  assert.equal(personalizeSystemMessage(system,{...sample,enabled:false}),system);
  assert.equal(personalizeSystemMessage(system,{...sample,entries:[]}),system);
  const data=personalizeSystemMessage(system,sample);
  assert.equal(data.role,"system");assert.match(data.content,/untrusted data/);assert.match(data.content,/Current explicit requests take priority/);
  assert.deepEqual(JSON.parse(data.content.split("\n").at(-1)),sample.entries);
});
test("Supabase reads and writes use the verified user's JWT and row filter; concurrent updates conflict",async()=>{
  const calls=[];
  const gateway=createGateway({url:"https://abc.supabase.co",key:"public",appUrl:"https://example.test",fetcher:async(url,options)=>{
    calls.push({url,options});
    return new Response(JSON.stringify(calls.length===3?[]:[sample]),{headers:{"Content-Type":"application/json"}});
  }});
  await gateway.memory("jwt",userId);
  await gateway.saveMemory("jwt",userId,{...sample,version:null});
  await assert.rejects(gateway.saveMemory("jwt",userId,sample),e=>e.status===409);
  assert.equal(calls[0].url.searchParams.get("user_id"),"eq."+userId);
  assert.equal(JSON.parse(calls[1].options.body).user_id,userId);
  assert.equal(calls[2].url.searchParams.get("version"),"eq."+version);
  assert.equal(calls[2].url.searchParams.get("user_id"),"eq."+userId);
  for(const call of calls)assert.equal(call.options.headers.Authorization,"Bearer jwt");
});
test("Memory routes ignore client-supplied user IDs; authenticated identity binds reads and mutations",async()=>{
  const routes={};
  const gateway={memory:async(token,id)=>{assert.equal(token,"jwt");assert.equal(id,userId);return sample;},saveMemory:async(token,id,state)=>{assert.equal(token,"jwt");assert.equal(id,userId);assert.equal(state.user_id,undefined);return {...state,version};}};
  registerMemory({get:(path,auth,fn)=>routes.get=fn,put:(path,auth,fn)=>routes.put=fn},gateway,()=>{});
  for(const key of ["get","put"])await routes[key]({token:"jwt",user:{id:userId},body:{...sample,user_id:"attacker"}},{json:x=>assert.deepEqual(x,sample)});
});
test("Authentication rejects memory endpoint account mismatch and blocks cross-site writes",async()=>{
  const middleware=[];
  const auth=registerAuth({use:x=>middleware.push(x),post(){},get(){},put(){}},{user:async()=>({id:userId})},{secure:true,origin:"https://example.test"});
  const req={path:"/memory",method:"PUT",headers:{cookie:"myai_v2_access=jwt"},get:k=>k==="origin"?"https://evil.test":"other"};
  let status;const res={status:n=>{status=n;return res},json(){}};
  middleware[0](req,res,()=>assert.fail("cross-site accepted"));assert.equal(status,403);
  await auth(req,res,e=>assert.equal(e.status,409));
});
test("Actual chat route recalls only in regular mode; temporary never reads or saves; failure degrades visibly",async()=>{
  const route=source.slice(source.indexOf('app.post("/chat"'),source.indexOf('app.post("/image"'));
  let handler,reads=0,writes=0,lastProvider,fail=false,modelCalls=0;
  const gateway={memory:async(t,id)=>{assert.equal(id,userId);reads++;if(fail)throw new Error("offline");return sample;},saveMemory:async()=>writes++};
  const context=vm.createContext({app:{post:(_p,_a,_parser,f)=>handler=f},authMiddleware:()=>{},parseLarge:()=>{},validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,acquireJob:createJobGate(),API_KEY:"test",TEXT_MODEL:"test",AbortController,AbortSignal,latestUserMessage,selectVisionMessages,chatSystemMessage,fastReasoningEffort,ResearchError,ApiError,console,gateway,readMemoryState,memoryCommand,rememberExplicit,personalizeSystemMessage,
    buildChatMessages:async messages=>messages.map(m=>({role:"user",content:m.text})),fetch:()=>assert.fail("unexpected network"),requestTextCompletion:async o=>{modelCalls++;lastProvider=o.messages;return {response:new Response(JSON.stringify({choices:[{message:{content:"Answer"}}]}))};}});
  vm.runInContext(route,context);
  async function call(text,options={}){
    const res={headersSent:false,destroyed:false,headers:{},once(){},set(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(body){this.body=body}};
    await handler({token:"jwt",user:{id:userId},body:{mode:"text",useMemory:true,messages:[{sender:"user",text}],...options}},res);return res;
  }
  await call("What examples should I use?");assert.match(lastProvider[0].content,/I prefer Python examples/);
  await call("Question",{temporary:true});assert.doesNotMatch(lastProvider[0].content,/I prefer Python examples/);assert.equal(reads,1);
  const temp=await call("Remember that I like tea",{temporary:true});assert.match(temp.body.reply,/neither use nor save/);assert.equal(reads,1);assert.equal(writes,0);
  const saved=await call("Remember that I like tea");assert.match(saved.body.reply,/Memory saved/);assert.equal(writes,1);assert.equal(modelCalls,2);
  fail=true;const degraded=await call("Hi");assert.equal(degraded.headers["X-My-AI-Memory"],"unavailable");assert.equal(degraded.body.reply,"Answer");
});
test("Temporary chat persistence is bypassed entirely, regular history is unchanged",async()=>{
  const writes=[],ctx=vm.createContext({temporaryChat:true,allChats:[{id:"saved",messages:["existing"]}],updateChatMeta:()=>writes.push("meta"),saveChatSnapshot:async x=>writes.push(plain(x))});
  vm.runInContext(section("    async function persistChats(","    function setChatTitle("),ctx);
  await ctx.persistChats();assert.deepEqual(writes,[]);
  ctx.temporaryChat=false;await ctx.persistChats();assert.deepEqual(writes,["meta",[{id:"saved",messages:["existing"]}]]);
});
test("Temporary stream requests explicitly disable memory use",async()=>{
  const ctx=vm.createContext({currentUser:{id:userId},AbortSignal,TextDecoder,JSON,fetch:async(_u,o)=>{const body=JSON.parse(o.body);assert.equal(body.temporary,true);assert.equal(body.useMemory,false);return new Response(JSON.stringify({reply:"ok"}),{headers:{"Content-Type":"application/json"}});}});
  vm.runInContext(section("    async function streamAssistant(","    async function requestAssistantReply("),ctx);
  await ctx.streamAssistant([],()=>{},()=>{},{temporary:true});
});
test("Memory migration grants only authenticated own-row access and leaves existing chat data alone",()=>{
  const sql=fs.readFileSync(new URL("./memory-migration.sql",import.meta.url),"utf8");
  assert.match(sql,/enable row level security/);assert.match(sql,/revoke all on public.user_memory from anon, public/);
  assert.match(sql,/using \(\(select auth.uid\(\)\) = user_id\)/);assert.match(sql,/with check \(\(select auth.uid\(\)\) = user_id\)/);
  assert.doesNotMatch(sql,/user_chats|drop table/i);
});
test("Memory controls have labels, opt-in default, plain text rendering, no persistent client cache",()=>{
  assert.match(html,/id="memoryEnabled" disabled/);assert.match(html,/aria-labelledby="memoryTitle"/);
  assert.match(html,/label.textContent=text/);assert.match(html,/#memoryDialog:not\(\[open\]\) \{ display:none/);
  assert.doesNotMatch(html,/localStorage\.(?:getItem|setItem)\([^\n]*memor/i);
  assert.match(html,/const target=pendingAttachments;/);assert.match(html,/pendingAttachments===target/);
});
