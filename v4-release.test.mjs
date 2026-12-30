import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {createVoiceSession,spokenText,voiceLanguage} from "./voice-session.mjs";
import {createGateway,registerAuth,ApiError,parseCookies,freshEmailRecovery} from "./auth.mjs";
import {validateBinarySignatures,validateContextAttachments,validateChatMessages,selectChatContext,createJobGate} from "./request-policy.mjs";
import {chatSystemMessage,fastReasoningEffort} from "./response-policy.mjs";
import {latestUserMessage,selectVisionMessages,ResearchError} from "./research.mjs";
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const server=fs.readFileSync(new URL("./server.js",import.meta.url),"utf8");
const sql=fs.readFileSync(new URL("./account-privacy.sql",import.meta.url),"utf8");
const id="5d402031-b4c5-48c2-ae6a-6d3ed0ec28dd", user={id,email:"account@example.test"};
const origin="https://my-ai.test";
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function voiceHarness(overrides={}){
  const recognitions=[],utterances=[],states=[],transcripts=[],requests=[],timers=new Map();let cancelled=0,current=true,timerId=0;
  class Recognition{constructor(){recognitions.push(this)}start(){this.started=true}abort(){this.aborted=true}}
  class Utterance{constructor(text){this.text=text}}
  const synth={getVoices:()=>[{lang:"en-GB",localService:true}],speak:u=>utterances.push(u),cancel(){cancelled++;}};
  const config={Recognition,synth,Utterance,onState:s=>states.push(s),onTranscript:t=>transcripts.push(t),isCurrent:()=>current,
    request:async(messages,delta,signal)=>{requests.push({messages,signal});delta("First spoken answer.");},
    setTimer:callback=>{const id=++timerId;timers.set(id,callback);return id;},clearTimer:id=>timers.delete(id),...overrides};
  const voice=createVoiceSession(config);
  function say(text,recognition=recognitions.at(-1)){
    const result=[{transcript:text}];result.isFinal=true;recognition.onresult?.({results:[result]});
  }
  return {voice,recognitions,utterances,states,transcripts,requests,timers,say,invalidate:()=>current=false,get cancelled(){return cancelled;}};
}
test("Voice listens only after an explicit action and automatically reopens mic after speech, never while speaking",async()=>{
  const h=voiceHarness();h.voice.start({lang:"en-GB",handsFree:true});assert.equal(h.recognitions.length,0);
  h.voice.listen();assert.equal(h.voice.phase,"listening");h.say("Question one");await flush();
  assert.equal(h.recognitions[0].aborted,true);assert.equal(h.requests.length,1);assert.equal(h.voice.phase,"speaking");assert.equal(h.recognitions.length,1);
  assert.equal(h.utterances[0].lang,"en-GB");assert.equal(h.utterances[0].voice.lang,"en-GB");
  h.utterances[0].onend();assert.equal(h.voice.phase,"listening");assert.equal(h.recognitions.length,2);
  h.voice.end();assert.equal(h.voice.active,false);assert.equal(h.recognitions[1].aborted,true);assert.deepEqual(h.voice.transcript,[]);
});
test("Second voice turn includes prior conversation, muted mode never restarts mic",async()=>{
  const h=voiceHarness();h.voice.start({handsFree:false});h.voice.listen();h.say("First question");await flush();h.utterances[0].onend();
  assert.equal(h.voice.phase,"paused");assert.equal(h.recognitions.length,1);
  h.voice.listen();h.say("Second question");await flush();
  assert.equal(h.requests[1].messages.length,3);assert.deepEqual(h.requests[1].messages.map(x=>x.sender),["user","bot","user"]);
  h.voice.end();
});
test("Late recognition events cannot send another turn after pause/close",async()=>{
  const h=voiceHarness();h.voice.start();h.voice.listen();const stale=h.recognitions[0].onresult;h.voice.pause();
  const result=[{transcript:"private"}];result.isFinal=true;stale({results:[result]});await flush();assert.equal(h.requests.length,0);
  h.voice.end();assert.equal(h.recognitions[0].aborted,true);
});
test("Interrupt aborts in-flight inference and prevents late deltas or playback",async()=>{
  let release,passedSignal;
  const h=voiceHarness({request:async(_m,delta,signal)=>{passedSignal=signal;await new Promise(r=>release=r);delta("late");}});
  h.voice.start();h.voice.listen();h.say("Question");await flush();assert.equal(h.voice.phase,"thinking");
  h.voice.pause();assert.equal(passedSignal.aborted,true);release();await flush();assert.equal(h.utterances.length,0);
  assert.equal(h.voice.phase,"paused");h.voice.end();
});
test("Microphone denial, unsupported browsers, and timeouts fail safely without sending",()=>{
  const denied=voiceHarness();denied.voice.start();denied.voice.listen();denied.recognitions[0].onerror({error:"not-allowed"});assert.equal(denied.voice.phase,"error");assert.equal(denied.requests.length,0);
  const unsupported=voiceHarness({Recognition:undefined});unsupported.voice.start();unsupported.voice.listen();assert.equal(unsupported.voice.phase,"error");
  const timed=voiceHarness();timed.voice.start();timed.voice.listen();[...timed.timers.values()][0]();assert.equal(timed.voice.phase,"paused");assert.equal(timed.recognitions[0].aborted,true);
});
test("Account change blocks stale audio and no automatic listening occurs on stale speech callback",async()=>{
  const h=voiceHarness();h.voice.start();h.voice.listen();h.say("hello");await flush();h.invalidate();h.utterances[0].onend();assert.equal(h.recognitions.length,1);h.voice.end();
});
test("Voice converts Markdown and URLs to readable speech and bounds text limits",()=>{
  assert.equal(voiceLanguage("anything"),"en-US");assert.equal(voiceLanguage("en-IN"),"en-IN");
  assert.equal(spokenText("**Hello** [source](https://example.com)"),"Hello source");
  assert.equal(spokenText("x".repeat(10000)).length,4000);
  assert.doesNotMatch(spokenText("Example\n```js\nalert(1)\n```"),/alert/);
});
function authHarness(overrides={}){
  const routes=new Map(),middlewares=[],calls=[];
  const session={user,access_token:"new-access",refresh_token:"new-refresh"};
  const app={use:fn=>middlewares.push(fn),get:(p,...fn)=>routes.set("GET "+p,fn),post:(p,...fn)=>routes.set("POST "+p,fn),put:(p,...fn)=>routes.set("PUT "+p,fn)};
  const gateway={
    user:async t=>{calls.push(["user",t]);return user;},
    chats:async(t,i)=>{calls.push(["chats",t,i]);return {chats:[{id:"a",messages:[]}],revision:null};},
    memory:async(t,i)=>{calls.push(["memory",t,i]);return {enabled:true,entries:["hello"],version:"v"};},
    login:async data=>{calls.push(["login",data.email]);return session;},
    deleteOwnAccount:async t=>{calls.push(["delete",t]);return true;},
    logout:async(t,scope)=>calls.push(["logout",t,scope]),resend:async email=>calls.push(["resend",email]),
    ...overrides
  };
  const auth=registerAuth(app,gateway,{secure:true,origin});
  function req(path,body={},account=id,cookie="myai_v2_access=old-access"){
    return {path,body,headers:{cookie},method:path.includes("export")?"GET":"POST",ip:"ip",get:k=>({origin,"x-workspace-user":account}[k])};
  }
  function res(){return {statusCode:200,body:null,headers:{},clears:[],set(k,v){this.headers[k]=v;return this},status(n){this.statusCode=n;return this},json(x){this.body=x;return this},clearCookie(k){this.clears.push(k)}}}
  async function run(method,path,request,response){
    const handlers=routes.get(method+" "+path);
    for(const handler of handlers.slice(0,-1)){let called=false,error;
      await handler(request,response,e=>{called=true;error=e});if(error)throw error;if(!called)return;
    }
    await handlers.at(-1)(request,response);
  }
  return {calls,req,res,run,auth,gateway,middlewares};
}
test("Account export derives identity from the verified JWT, never client body or cookies",async()=>{
  const h=authHarness(),r=h.res(),q=h.req("/auth/export",{user_id:"victim"});
  h.middlewares[0](q,r,()=>{});await h.run("GET","/auth/export",q,r);
  assert.equal(r.body.profile.id,id);assert.deepEqual(r.body.memory,{available:true,enabled:true,entries:["hello"]});
  assert.ok(!JSON.stringify(r.body).includes("old-access"));assert.equal(r.headers["Cache-Control"],"no-store");
  assert.deepEqual(h.calls,[["user","old-access"],["chats","old-access",id],["memory","old-access",id]]);
});
test("Account export still includes chats if memory storage is unavailable",async()=>{
  const h=authHarness({memory:async()=>{throw new ApiError(503,"unavailable")}}),r=h.res();
  await h.run("GET","/auth/export",h.req("/auth/export"),r);
  assert.equal(r.body.profile.id,id);assert.equal(r.body.chats.length,1);
  assert.deepEqual(r.body.memory,{available:false,enabled:false,entries:[]});
});
test("Account privacy endpoints deny no-session and cross-account access",async()=>{
  for(const [method,path] of [["GET","/auth/export"],["POST","/auth/delete-account"]]){
    const h=authHarness();await assert.rejects(h.run(method,path,h.req(path,{},"different"),h.res()),e=>e.status===409);
    await assert.rejects(h.run(method,path,h.req(path,{},id,""),h.res()),e=>e.status===401);
    assert.ok(!h.calls.some(c=>c[0]==="delete"||c[0]==="chats"));
  }
});
test("Deletion requires exact confirmation, current password and a newly verified identity",async()=>{
  const h=authHarness();
  await assert.rejects(h.run("POST","/auth/delete-account",h.req("/auth/delete-account",{confirmation:"delete",currentPassword:"password"}),h.res()),e=>e.status===400);
  const no=authHarness({login:async()=>{throw new ApiError(401,"wrong password")}});await assert.rejects(no.run("POST","/auth/delete-account",no.req("/auth/delete-account",{confirmation:"DELETE",currentPassword:"wrong"}),no.res()),e=>e.status===401);
  const wrong=authHarness({login:async()=>({user:{id:"different"},access_token:"wrong"})});await assert.rejects(wrong.run("POST","/auth/delete-account",wrong.req("/auth/delete-account",{confirmation:"DELETE",currentPassword:"password"}),wrong.res()),e=>e.status===401);
  assert.equal(no.calls.some(c=>c[0]==="delete"),false);assert.equal(wrong.calls.some(c=>c[0]==="delete"),false);
});
test("Successful self-deletion uses fresh password session only; client cannot choose target",async()=>{
  const h=authHarness(),r=h.res();await h.run("POST","/auth/delete-account",h.req("/auth/delete-account",{confirmation:"DELETE",currentPassword:"valid-password",user_id:"victim"}),r);
  assert.deepEqual(h.calls,[["user","old-access"],["login",user.email],["delete","new-access"]]);
  assert.equal(r.body.success,true);assert.equal(r.clears.length,3);
});
test("Uninstalled or failed deletion cannot report success, and fresh temporary session is revoked",async()=>{
  const h=authHarness({deleteOwnAccount:async()=>{throw new ApiError(503,"not enabled");}}),r=h.res();
  await assert.rejects(h.run("POST","/auth/delete-account",h.req("/auth/delete-account",{confirmation:"DELETE",currentPassword:"valid"}),r),e=>e.status===503);
  assert.equal(r.body,null);assert.equal(r.clears.length,0);assert.ok(h.calls.some(c=>c[0]==="logout"&&c[1]==="new-access"));
});
test("Self-delete RPC has no target argument or admin key; grants only authenticated role and fresh password proof",async()=>{
  assert.match(sql,/function public\.delete_my_ai_account\(\)/i);assert.match(sql,/security definer\s+set search_path = ''/i);assert.match(sql,/caller uuid := auth.uid\(\)/i);
  assert.match(sql,/claims->>'role' is distinct from 'authenticated'/);assert.match(sql,/method' = 'password'/);assert.match(sql,/between cutoff - 180 and cutoff \+ 5/);
  assert.match(sql,/delete from auth.users where id = caller/i);assert.match(sql,/revoke all on function public\.delete_my_ai_account\(\) from public, anon, authenticated/i);
  const calls=[];const g=createGateway({url:"https://project.supabase.co",key:"publishable",appUrl:origin,fetcher:async(url,opts)=>{calls.push({url,opts});return new Response("true");}});
  assert.equal(await g.deleteOwnAccount("verified"),true);assert.equal(calls[0].opts.headers.Authorization,"Bearer verified");assert.equal(calls[0].opts.body,"{}");
});
test("Email recovery rejects password-only, old, malformed and unverified tokens before changing account",()=>{
  const t=Date.now(),make=(method,timestamp)=>"a."+Buffer.from(JSON.stringify({role:"authenticated",amr:[{method,timestamp}]})).toString("base64url")+".c";
  assert.equal(freshEmailRecovery(make("recovery",t/1000),t),true);assert.equal(freshEmailRecovery(make("password",t/1000),t),false);
  assert.equal(freshEmailRecovery(make("recovery",t/1000-901),t),false);assert.equal(freshEmailRecovery("bad",t),false);
  assert.match(fs.readFileSync(new URL("./auth.mjs",import.meta.url),"utf8"),/await gateway.user\(token\);[^]*?if\(!freshEmailRecovery\(token\)\)/);
});
test("Resend verification uses email only and provider response, never creates an account",async()=>{
  const h=authHarness(),r=h.res();
  await h.run("POST","/auth/resend-verification",h.req("/auth/resend-verification",{email:" Account@Example.Test "}),r);
  assert.deepEqual(h.calls,[["resend","account@example.test"]]);assert.match(r.body.message,/confirmation/);
});
test("Duplicate session cookies fail closed and prototype cookie keys cannot change parser object",()=>{
  const c=parseCookies("myai_v2_access=one; myai_v2_access=two; __proto__=bad; safe=x");assert.equal(c.myai_v2_access,undefined);assert.equal(c.safe,"x");assert.equal(Object.getPrototypeOf(c),null);
});
test("Uploaded binary header validation rejects mislabeled files even when Base64 and MIME syntax are valid",()=>{
  function a(kind,mime,bytes){return {name:"sample",kind,dataUrl:"data:"+mime+";base64,"+Buffer.from(bytes).toString("base64")};}
  const valid=[a("pdf","application/pdf","%PDF-1.7"),a("image","image/png",[137,80,78,71,13,10,26,10]),a("image","image/jpeg",[255,216,255,224]),a("image","image/webp","RIFF0000WEBP")];
  for(const f of valid){assert.doesNotThrow(()=>validateContextAttachments([{attachments:[f]}]));assert.doesNotThrow(()=>validateBinarySignatures([{attachments:[f]}]));}
  for(const mime of ["image/png","image/jpeg","image/webp","application/pdf"]){const f=a(mime.startsWith("image")?"image":"pdf",mime,"<html>fake</html>");assert.doesNotThrow(()=>validateContextAttachments([{attachments:[f]}]));assert.throws(()=>validateBinarySignatures([{attachments:[f]}]),/declared format/);}
});
test("Voice server route is temporary, no memory read, no attachments, transcript-only speaking policy",async()=>{
  let handler,calls=0;
  const ctx=vm.createContext({app:{post:(_p,_a,_parser,fn)=>handler=fn},authMiddleware(){},parseLarge(){},validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,acquireJob:createJobGate(),API_KEY:"test",TEXT_MODEL:"model",AbortController,AbortSignal,latestUserMessage,selectVisionMessages,chatSystemMessage,fastReasoningEffort,ResearchError,console,
    gateway:{memory:()=>assert.fail("Private memory must not be used for voice")},memoryCommand:()=>null,buildChatMessages:async m=>m.map(v=>({role:"user",content:v.text})),fetch:()=>assert.fail("Unexpected fetch"),
    requestTextCompletion:async o=>{calls++;assert.match(o.messages[0].content,/speech transcript only/);return {response:new Response(JSON.stringify({choices:[{message:{content:"Hello, let's practice."}}]}))};}});
  vm.runInContext(server.slice(server.indexOf('app.post("/chat"'),server.indexOf('app.post("/image"')),ctx);
  async function call(extra){const res={headersSent:false,destroyed:false,once(){},set(){},status(n){this.code=n;return this},json(data){this.data=data}};await handler({user:{id},body:{mode:"text",voice:true,temporary:true,messages:[{sender:"user",text:"IELTS practice"}],...extra}},res);return res;}
  assert.match((await call({})).data.reply,/practice/);assert.equal(calls,1);
  for(const extra of [{temporary:false},{mode:"search"},{messages:[{sender:"user",text:"read",attachments:[{kind:"image"}]}]},{messages:[{sender:"user",text:"x".repeat(6001)}]}])assert.equal((await call(extra)).code,400);
  assert.equal(calls,1);
});
test("New voice, sketch, file and studio tools, consent disclosure and account privacy UI have accessible labels",()=>{
  for(const str of ["Start voice conversation","IELTS practice","Interrupt / mute","Attach from library","Attach sketch","Prompt templates","Notes and pages","Download account data","Permanently delete account","Privacy and data use"]) assert.ok(html.includes(str),str);
  assert.match(html,/No audio or transcript is saved/);assert.match(html,/voiceDialog.*cancel/s);assert.match(html,/visibilitychange.*voiceSession\?\.pause/s);
  assert.match(html,/function attachExisting[^]*?validateContextAttachments/);
  assert.match(html,/studioStorageKey=\(kind,owner\)=>"my_ai_v4_"\+kind\+"_"\+owner/);
  assert.match(html,/data\?\.profile\?\.id!==owner/);
});
