import {validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,createJobGate} from "./request-policy.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {createResearchSearch,focusedQueries,mergeResearchResults,normalizeResults,deepResearchMessages} from "./research.mjs";
const result=(i,url="https://example.org/page"+i)=>({title:"Source "+i,url,content:"Snippet "+i});
const reply=results=>new Response(JSON.stringify({results}));
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const extract=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
test("Focused plan has at most three distinct topic-derived queries, all within the existing 400-character limit",()=>{
  for(const question of ["compare solar systems","x".repeat(400),("a topic ").repeat(49)]){
    const p=focusedQueries("/research "+question);
    assert.equal(p.length,3);assert.equal(p[0],question.trim());
    assert.equal(new Set(p).size,3);
    assert.ok(p.every(q=>q.length<=400));
    assert.match(p[1],/primary sources/);assert.match(p[2],/limitations/);
  }
});
test("Deep research uses three basic searches, real progress, no chat history and bounded deduplicated source IDs",async()=>{
  const calls=[],progress=[];
  const search=createResearchSearch({apiKey:"key",now:()=>10000,fetchImpl:async(url,options)=>{
    assert.equal(url,"https://api.tavily.com/search");
    const body=JSON.parse(options.body);
    assert.equal(body.search_depth,"basic");
    assert.equal(body.auto_parameters,false);
    assert.equal(body.include_raw_content,false);
    assert.equal(body.max_results,5);
    calls.push(body.query);
    return reply([result(0,"https://example.org/shared?utm_source="+calls.length+"#heading"),...Array.from({length:4},(_,i)=>result(calls.length*10+i))]);
  }});
  const {results,research}=await search.deep("/research solar energy",{userId:"u",onProgress:p=>progress.push(p),history:"do not send"});
  assert.equal(calls.length,3);assert.ok(calls.every(q=>q.includes("solar energy")&&!q.includes("do not send")));
  assert.deepEqual(results.map(r=>r.id),Array.from({length:10},(_,i)=>i+1));
  assert.equal(results.filter(r=>r.url.includes("shared")).length,1);
  assert.equal(research.completed,3);assert.equal(research.partial,false);assert.equal(research.sourceCount,10);assert.equal(research.hostCount,1);
  assert.deepEqual(progress.map(p=>p.stage),["planning","searching","searching","searching","synthesizing"]);
  assert.deepEqual(progress.map(p=>p.completed),[0,0,1,2,3]);
  const messages=deepResearchMessages("solar energy",results,research);
  assert.match(messages[0].content,/untrusted/);assert.match(messages[0].content,/not full pages/);
  assert.equal(JSON.parse(messages[1].content).evidence.length,10);
  await assert.rejects(search("other",{userId:"other"}),e=>e.status===429);
});
test("Quota after first success stops further calls and yields explicit partial coverage",async()=>{
  let count=0;
  const search=createResearchSearch({apiKey:"key",fetchImpl:async()=>++count===1?reply([result(1)]):new Response("quota",{status:429,headers:{"Retry-After":"80"}})});
  const {results,research}=await search.deep("question",{userId:"u"});
  assert.equal(count,2);assert.equal(results.length,1);assert.equal(research.partial,true);
  assert.equal(research.completed,1);assert.deepEqual(research.queries.map(q=>q.status),["complete","error","skipped"]);
  assert.match(research.issue,/quota/);
  await assert.rejects(search("other",{userId:"v"}),e=>e.status===429&&e.retryAfter>0);
});
test("Missing results continue but all-empty searches fail instead of inventing sources",async()=>{
  let count=0;
  const search=createResearchSearch({apiKey:"key",fetchImpl:async()=>reply(++count===2?[result(2)]:[])});
  const {research}=await search.deep("topic",{userId:"u"});
  assert.equal(count,3);assert.equal(research.completed,3);assert.equal(research.partial,true);
  assert.deepEqual(research.queries.map(q=>q.status),["empty","complete","empty"]);
  const empty=createResearchSearch({apiKey:"key",fetchImpl:async()=>reply([])});
  await assert.rejects(empty.deep("topic"),e=>e.status===422);
});
test("Cancellation stops before remaining searches, including pre-aborted requests",async()=>{
  const controller=new AbortController();
  let calls=0;
  const search=createResearchSearch({apiKey:"key",fetchImpl:async()=>{calls++;return reply([result(1)]);}});
  await assert.rejects(search.deep("question",{signal:controller.signal,onProgress:p=>{if(p.completed===1)controller.abort();}}),e=>e.name==="AbortError");
  assert.equal(calls,1);
  await assert.rejects(search.deep("question",{signal:controller.signal}),e=>e.name==="AbortError");
  assert.equal(calls,1);
});
test("Concurrent deep and ordinary search share a lock and longer deep cooldown",async()=>{
  let resolve,time=100;
  const search=createResearchSearch({apiKey:"key",now:()=>time,fetchImpl:async()=>{if(!resolve)await new Promise(r=>resolve=r);return reply([result(1)]);}});
  const pending=search.deep("topic",{userId:"u"});
  await assert.rejects(search("other",{userId:"v"}),e=>e.status===429);
  resolve();await pending;
  time+=20000;
  await assert.rejects(search("topic",{userId:"u"}),e=>e.status===429);
  await search("other",{userId:"v"});
});
test("Source merger ignores tracking variants but retains distinct paths and query parameters",()=>{
  const make=items=>normalizeResults({results:items});
  const out=mergeResearchResults([make([result(1,"https://example.org/a?id=1&utm_medium=x")]),make([result(2,"https://example.org/a?utm_medium=y&id=1#section"),result(3,"https://example.org/a?id=2")])]);
  assert.equal(out.length,2);assert.deepEqual(out.map(x=>x.id),[1,2]);
});
test("Browser validates up to ten links and genuine research metadata from stored history",()=>{
  const c=vm.createContext({URL});
  vm.runInContext(extract("    function validSources(","    function makeSourceAnchor("),c);
  assert.equal(c.validSources(Array.from({length:11},(_,i)=>({id:i+1,title:"x",url:"https://example.org/"+i}))).length,10);
  const data={planned:3,completed:2,sourceCount:1,hostCount:1,queries:[
    {query:"a",status:"complete",count:1},{query:"b",status:"empty",count:0},{query:"c",status:"error",count:0}]};
  assert.equal(c.validResearchMeta(data).partial,true);
  assert.equal(c.validResearchMeta({...data,completed:3}),null);
  assert.match(c.researchCoverageText(data),/not full-page review/);
  assert.match(html,/id="deepResearchModeButton"/);
  assert.match(html,/mode:websiteMode \? "website" : codingMode \? "code-workspace" : deepMode \? "deep-research"/);
  assert.match(html,/deepResearchRequest:deepResearch/);
  assert.match(html,/let apiMessages = researchMode \|\| codingMode \|\| websiteMode\s*\? \[\{sender:"user", text:latestUser.text\}\]/);
});
test("Browser handles deep research events, sources, fallback and synthesis in order",async()=>{
  const recorded=[];
  const events=[{type:"research-progress",stage:"searching",completed:0,total:3},{type:"sources",sources:[{id:1}]},{type:"research",research:{planned:3}},{type:"fallback"},{type:"delta",text:"Report [1]"},{type:"done",reason:"stop"}];
  const c=vm.createContext({fetch:async(_url,opts)=>{assert.equal(JSON.parse(opts.body).mode,"deep-research");return new Response(events.map(e=>JSON.stringify(e)).join("\n")+"\n",{headers:{"Content-Type":"application/x-ndjson"}});},currentUser:{id:"u"},AbortSignal,TextDecoder,JSON});
  vm.runInContext(extract("    async function streamAssistant(","    async function requestAssistantReply("),c);
  const reason=await c.streamAssistant([],x=>recorded.push(x),()=>recorded.push("fallback"),{mode:"deep-research",onProgress:e=>recorded.push(e.stage),onSources:s=>recorded.push(s[0].id),onResearch:r=>recorded.push(r.planned)});
  assert.deepEqual(recorded,["searching",1,3,"fallback","Report [1]"]);assert.equal(reason,"stop");
});

test("Actual chat route streams progress before synthesis, sends only latest question and handles provider rejection after headers",async()=>{
  const source=fs.readFileSync(new URL("./server.js",import.meta.url),"utf8");
  const route=source.slice(source.indexOf('app.post("/chat"'),source.indexOf('app.post("/image"'));
  const {ResearchError,latestUserMessage,searchQuery}=await import("./research.mjs");
  const events=[];
  let handler,syntheses=0;
  const c=vm.createContext({
    app:{post:(_path,_auth,_parser,fn)=>handler=fn},authMiddleware:()=>{},parseLarge:()=>{},validateChatMessages,selectChatContext,validateContextAttachments,validateBinarySignatures,acquireJob:createJobGate(),API_KEY:"test",TEXT_MODEL:"model",AbortController,AbortSignal,
    latestUserMessage,ResearchError,searchQuery,deepResearchMessages,
    searchWeb:{deep:async(query,opts)=>{
      assert.equal(query,"new topic");
      opts.onProgress({stage:"searching",completed:0,total:3});
      const results=normalizeResults({results:[result(1)]});
      return {results,research:{planned:3,completed:1,partial:true}};
    }},
    fetch:()=>assert.fail("unexpected fetch"),console,
    requestTextCompletion:async({messages})=>{
      syntheses++;
      assert.equal(JSON.parse(messages[1].content).question,"new topic");
      assert.doesNotMatch(JSON.stringify(messages),/private old history/);
      assert.deepEqual(events.map(e=>e.type),["research-progress","sources","research"]);
      return {status:429,retryAfter:10};
    },providerError:()=> "Quota reached."
  });
  vm.runInContext(route,c);
  const res={headersSent:false,destroyed:false,once(){},set(){assert.equal(this.headersSent,false);},flushHeaders(){this.headersSent=true;},write(line){events.push(JSON.parse(line));return true;},end(line){if(line)events.push(JSON.parse(line));},status(code){assert.equal(this.headersSent,false);this.code=code;return this;},json(data){this.data=data;}};
  await handler({user:{id:"u"},body:{mode:"deep-research",stream:true,messages:[{sender:"user",text:"private old history"},{sender:"user",text:"/research new topic"}]}},res);
  assert.equal(syntheses,1);assert.equal(events.at(-1).type,"error");assert.equal(events.at(-1).message,"Quota reached.");
  const reject={...res,headersSent:false};
  await handler({user:{id:"u"},body:{mode:"deep-research",stream:true,messages:[{sender:"user",text:"topic",attachments:[{}]}]}},reject);
  assert.equal(reject.code,400);assert.equal(syntheses,1);
});
