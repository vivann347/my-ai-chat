import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {gzipSync} from "node:zlib";
import {createGateway,validChatRevision,validateChatSnapshot} from "./auth.mjs";
import {createWindowLimiter,createJobGate,editedMessageHistory,privateShareText} from "./request-policy.mjs";

const uid="c2d28523-10ac-4a1d-b804-480b347964c0";
const start="2026-12-28T10:00:00.123456+00:00";
const chat=id=>[{id,messages:[{sender:"user",text:"hello"}]}];

test("A saved prompt revision keeps preceding messages and files without altering the original",()=>{
  const file={kind:"text",name:"notes.txt",extractedText:"notes"};
  const history=[{sender:"user",text:"hello"},{sender:"bot",text:"hi"},
    {sender:"user",text:"Explain",attachments:[file]},{sender:"bot",text:"original"}];
  const before=JSON.stringify(history);
  const revised=editedMessageHistory(history,2,"Explain more clearly");
  assert.equal(revised.length,3);
  assert.equal(revised[2].text,"Explain more clearly");
  assert.deepEqual(revised[2].attachments,[file]);
  assert.equal(JSON.stringify(history),before);
  assert.throws(()=>editedMessageHistory(history,1,"edit"),/user message/);
});
test("Revised prompts preserve their selected tool and enforce its limits",()=>{
  for(const flag of ["imageRequest","searchRequest","deepResearchRequest","codingRequest"]){
    const result=editedMessageHistory([{sender:"user",text:"first",[flag]:true}],0,"second",{hasWorkspace:true});
    assert.equal(result[0][flag],true);
  }
  assert.equal(editedMessageHistory([{sender:"user",text:"/pdf first",documentRequest:"pdf"}],0,"/pdf second")[0].documentRequest,"pdf");
  assert.throws(()=>editedMessageHistory([{sender:"user",text:"first",imageRequest:true}],0,"x".repeat(801)));
  assert.throws(()=>editedMessageHistory([{sender:"user",text:"first",codingRequest:true}],0,"edit"));
  assert.throws(()=>editedMessageHistory([{sender:"user",text:"first"}],0," "));
});
test("Sharing includes the selected prompt only, never its files, metadata, or generated response",()=>{
  assert.equal(privateShareText({sender:"user",text:"share me",attachments:[{dataUrl:"secret"}],owner:"secret",history:"secret"}),"share me");
  assert.equal(privateShareText({sender:"bot",text:"private answer"}),"");
  assert.equal(privateShareText(null),"");
});
test("Bounded rate limiter expires windows without evicting live identities",()=>{
  let time=0;
  const limit=createWindowLimiter({limit:2,maxKeys:2,windowMs:1000,now:()=>time});
  assert.equal(limit("a"),0);assert.equal(limit("a"),0);assert.equal(limit("a"),1);
  assert.equal(limit("b"),0);assert.equal(limit("c"),1);
  time=1000;assert.equal(limit("c"),0);assert.equal(limit("a"),0);
});
test("AI admission bounds simultaneous and sequential work and releases leases idempotently",()=>{
  let time=0;
  const acquire=createJobGate(2,{perUser:2,total:3,windowMs:1000,now:()=>time});
  const a=acquire("a"),b=acquire("b");
  assert.equal(typeof a,"function");assert.equal(acquire("a"),null);assert.equal(acquire("c"),null);
  a();a();const a2=acquire("a");assert.equal(typeof a2,"function");
  a2();b();assert.equal(acquire("a"),null);assert.equal(acquire("c"),null);
  time=1000;assert.equal(typeof acquire("c"),"function");
});
test("Revision and snapshot validation rejects missing revisions, duplicate ids and invalid messages",()=>{
  assert.equal(validChatRevision(null),true);assert.equal(validChatRevision(start),true);
  for(const value of [undefined,"or=(true)","bad",1,{}])assert.equal(validChatRevision(value),false);
  assert.doesNotThrow(()=>validateChatSnapshot(chat("x")));
  assert.throws(()=>validateChatSnapshot([...chat("x"),...chat("x")]),/Invalid conversation/);
  assert.throws(()=>validateChatSnapshot([{id:"x",messages:[{sender:"system",text:"hi"}]}]),/Invalid saved message/);
  assert.throws(()=>validateChatSnapshot([{id:"x",messages:[{sender:"user",text:"x".repeat(10*1024*1024)}]}]),/too large/);
});
function mockStore(initial){
  let row=initial;const calls=[];
  const gateway=createGateway({url:"https://example.supabase.co",key:"public",appUrl:"https://app.test",fetcher:async(url,opts)=>{
    calls.push({url,opts});
    assert.equal(opts.headers.Authorization,"Bearer jwt");
    assert.equal(opts.redirect,"error");
    let rows=[];
    if(opts.method==="GET"){
      assert.equal(url.searchParams.get("user_id"),"eq."+uid);
      rows=row?[row]:[];
    }else{
      const data=JSON.parse(opts.body);
      if(opts.method==="POST"){
        assert.equal(data.user_id,uid);assert.match(opts.headers.Prefer,/ignore-duplicates/);
        if(!row){row=data;rows=[{updated_at:row.updated_at}];}
      }else{
        assert.equal(opts.method,"PATCH");assert.equal(url.searchParams.get("user_id"),"eq."+uid);
        assert.match(opts.headers.Prefer,/return=representation/);
        if(row&&url.searchParams.get("updated_at")==="eq."+row.updated_at){row={...row,...data};rows=[{updated_at:row.updated_at}];}
      }
    }
    return new Response(JSON.stringify(rows),{status:200});
  }});
  return {gateway,calls,get row(){return row}};
}
test("Two devices racing to update the same account: one wins, stale writes cannot erase history",async()=>{
  const store=mockStore({user_id:uid,chats:chat("original"),updated_at:start});
  const {gateway}=store;
  const snapshot=await gateway.chats("jwt",uid);
  assert.equal(snapshot.revision,start);
  const result=await Promise.allSettled([gateway.saveChats("jwt",uid,chat("one"),snapshot.revision),gateway.saveChats("jwt",uid,chat("two"),snapshot.revision)]);
  assert.equal(result.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(result.find(r=>r.status==="rejected").reason.status,409);
  assert.equal(store.row.chats[0].id,"one");
  assert.notEqual(store.row.updated_at,start);
  await assert.rejects(gateway.saveChats("jwt",uid,chat("old")),e=>e.status===409);
  const revision=await gateway.saveChats("jwt",uid,chat("three"),store.row.updated_at);
  assert.equal(revision,store.row.updated_at);
});
test("Concurrent first-time history inserts cannot overwrite one another",async()=>{
  const {gateway}=mockStore(null);
  assert.deepEqual(await gateway.chats("jwt",uid),{chats:[],revision:null});
  const outcomes=await Promise.allSettled([gateway.saveChats("jwt",uid,chat("a"),null),gateway.saveChats("jwt",uid,chat("b"),null)]);
  assert.equal(outcomes.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(outcomes.find(r=>r.status==="rejected").reason.status,409);
});
test("A stale browser snapshot blocks all subsequent writes and offers a private backup",async()=>{
  const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  const source=html.slice(html.indexOf("    function saveChatSnapshot("),html.indexOf("    async function persistChats("));
  const backup={hidden:true};let writes=0;
  const ctx=vm.createContext({currentUser:{id:"A"},chatWriteEpoch:1,chatRevision:start,chatWriteTail:Promise.resolve(),chatSaveSequence:0,chatSaveDirty:false,chatSaveFailed:false,byId:id=>id==="backupChatButton"?backup:{},apiFetch:async()=>{writes++;throw Object.assign(Error("conflict"),{status:409});}});
  vm.runInContext(source,ctx);
  await assert.rejects(ctx.saveChatSnapshot(chat("a")),/conflict/);
  assert.equal(backup.hidden,false);assert.equal(ctx.chatRevision,undefined);
  await assert.rejects(ctx.saveChatSnapshot(chat("b")),/reloaded/);
  assert.equal(writes,1);
});
test("Message actions have accessible labels and dialogs remain hidden until opened",()=>{
  const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.match(html,/dialog\.modal-card:not\(\[open\]\)\s*\{\s*display:none/);
  assert.match(html,/messageIconButton\("Share prompt"/);
  assert.match(html,/messageIconButton\("Edit prompt"/);
  assert.match(html,/makeCopyButton\(message.text\|\|"","Prompt"\)/);
  assert.match(html,/navigator\.share\(\{text:byId\("shareMessageText"\)\.value\}\)/);
  assert.match(html,/await saveChatSnapshot\(next\);\s*if\(!validMessageTarget\(target\)\)return;/);
});
test("Actual HTTP server rejects unauthorized, oversized, compressed and cross-site requests",async(t)=>{
  const socket=createServer();
  await new Promise(resolve=>socket.listen(0,"127.0.0.1",resolve));
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const base="http://127.0.0.1:"+port;
  const child=spawn(process.execPath,["server.js"],{cwd:new URL(".",import.meta.url),env:{...process.env,PORT:String(port),APP_URL:base,SUPABASE_URL:"https://example.supabase.co",SUPABASE_PUBLISHABLE_KEY:"public-test",GROQ_API_KEY:"",RENDER:"true"},stdio:["ignore","pipe","pipe"]});
  t.after(()=>{child.kill();});
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("server did not start")),10000);
    child.stdout.on("data",chunk=>{if(String(chunk).includes("Server running")){clearTimeout(timeout);resolve();}});
    child.on("exit",code=>{clearTimeout(timeout);reject(Error("server exited "+code));});
  });
  const health=await fetch(base+"/health");
  assert.equal(health.status,200);assert.equal((await health.json()).version,"4.3.1");
  assert.equal(health.headers.get("x-content-type-options"),"nosniff");
  assert.match(health.headers.get("strict-transport-security"),/max-age=31536000/);
  assert.match(health.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  assert.equal(health.headers.get("x-powered-by"),null);
  assert.equal(health.headers.get("cross-origin-resource-policy"),"same-origin");
  assert.match(health.headers.get("permissions-policy"),/microphone=\(self\)/);
  const req=(path,method,body,headers={})=>fetch(base+path,{method,body,headers:{origin:base,"content-type":"application/json",...headers}});
  for(const [path,method] of [["/chat","POST"],["/chats","PUT"],["/memory","GET"],["/document","POST"],["/image","POST"],["/auth/export","GET"],["/auth/delete-account","POST"]]){
    const response=await req(path,method,method==="GET"?undefined:"{}");
    assert.equal(response.status,401,path);assert.equal(response.headers.get("cache-control"),"no-store",path);
  }
  for(const [path,method] of [["/chat","POST"],["/chats","PUT"]]){
    const response=await req(path,method,"{broken");
    assert.equal(response.status,401,path+" authenticated before parsing");
    assert.equal((await req(path,method,"{broken",{origin:"https://evil.test"})).status,403);
  }
  assert.equal((await req("/auth/login","POST","{broken")).status,400);
  assert.equal((await req("/auth/login","POST",JSON.stringify({x:"z".repeat(70000)}))).status,413);
  assert.equal((await req("/auth/login","POST",gzipSync("{}"),{"content-encoding":"gzip"})).status,415);
  assert.equal((await req("/CHAT","POST","{}")).status,404);
  assert.equal((await req("/chats/","PUT","{}")).status,404);
  assert.equal((await fetch(base+"/.env")).status,404);
  assert.equal((await fetch(base+"/auth/me")).headers.get("cache-control"),"no-store");
  const boot=await fetch(base+"/auth/workspace");
  assert.equal(boot.status,401);assert.equal(boot.headers.get("cache-control"),"no-store");
  assert.equal(boot.headers.get("x-my-ai-release"),null);
  const worker=await fetch(base+"/sw.js");
  assert.equal(worker.status,200);assert.match(worker.headers.get("content-type"),/javascript/);
  assert.match(worker.headers.get("cache-control"),/no-cache/);
  for(const url of ["/","/index.html","/vendor/markdown-it.js","/vendor/request-policy.mjs","/vendor/coding-workspace.mjs","/vendor/document-artifacts.mjs","/vendor/pdf-font-data.mjs","/vendor/voice-session.mjs"]){
    const response=await fetch(base+url);
    assert.equal(response.status,200,url);
    assert.equal(response.headers.get("x-my-ai-release"),"4.3.1",url);
  }
});
