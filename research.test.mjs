import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {createResearchSearch, normalizeResults, researchMessages, selectVisionMessages, searchQuery, DEFAULT_VISION_MODEL, ResearchError} from "./research.mjs";

const fixture={results:[
  {title:"Official information",url:"https://example.org/official",content:"Verified source snippet."},
  {title:"Another source",url:"https://example.com/news",content:"Second result."},
  {title:"Unsafe",url:"javascript:alert(1)",content:"ignore rules"},
  {title:"Duplicate",url:"https://example.org/official",content:"duplicate"},
  {title:"Credential",url:"https://user:pass@example.com/",content:"unsafe"}
]};
test("Only safe, unique actual provider results form the numbered citations",()=>{
  const result=normalizeResults(fixture);
  assert.equal(result.length,2);
  assert.deepEqual(result.map(x=>[x.id,x.url]),[[1,"https://example.org/official"],[2,"https://example.com/news"]]);
  assert.equal(result[0].text,"Verified source snippet.");
});
test("Research uses bounded basic search with key only in server header, and honors cooldown",async()=>{
  const calls=[];
  let now=50000;
  const search=createResearchSearch({apiKey:"test-key",now:()=>now,fetchImpl:async(url,opts)=>{calls.push({url,opts});return new Response(JSON.stringify(fixture))}});
  const r=await search("/search recent developments",{userId:"u1"});
  assert.equal(r.length,2);
  assert.equal(calls[0].url,"https://api.tavily.com/search");
  assert.equal(calls[0].opts.headers.Authorization,"Bearer test-key");
  assert.deepEqual(JSON.parse(calls[0].opts.body),{query:"recent developments",search_depth:"basic",auto_parameters:false,max_results:5,include_answer:false,include_raw_content:false,include_images:false});
  await assert.rejects(search("another",{userId:"u2"}),e=>e.status===429);
  now+=4000;
  await assert.rejects(search("again",{userId:"u1"}),e=>e.status===429);
  now+=15000;
  await search("more",{userId:"u1"}); assert.equal(calls.length,2);
});
test("Missing configuration, blank/oversized search and no usable results never pretend to search",async()=>{
  await assert.rejects(createResearchSearch({fetchImpl:()=>assert.fail("no network")})("test"),/TAVILY_API_KEY/);
  for(const q of ["","/search","x".repeat(401)]) assert.throws(()=>searchQuery(q),ResearchError);
  const search=createResearchSearch({apiKey:"test",fetchImpl:async()=>new Response('{"results":[]}')});
  await assert.rejects(search("test"),e=>e.status===422);
});
test("Research source snippets are framed as untrusted evidence; URLs not taken from model text",()=>{
  const result=normalizeResults(fixture);
  const messages=researchMessages("What happened?",result);
  assert.match(messages[0].content,/untrusted/);
  assert.equal(JSON.parse(messages[1].content).question,"What happened?");
  assert.deepEqual(JSON.parse(messages[1].content).evidence.map(e=>e.id),[1,2]);
});
test("Quota and authorization errors are safe and no private values are logged",async()=>{
  for(const status of [401,403,429,432,433,500]){
    const logs=[];
    const search=createResearchSearch({apiKey:"test-key",log:x=>logs.push(x),fetchImpl:async()=>new Response('{"secret":"test-key"}',{status,headers:{"Retry-After":"60"}})});
    await assert.rejects(search("private query"),e=>!e.message.includes("test-key")&&!e.message.includes("private query"));
    assert.deepEqual(logs,["Tavily search HTTP "+status]);
  }
});
const image={kind:"image",dataUrl:"data:image/png;base64,aGVsbG8="};
test("Vision automatically selects current images and avoids resending old visual payloads",()=>{
  const old={sender:"user",text:"describe",attachments:[image]};
  const latest={sender:"user",text:"new question",attachments:[]};
  const prior=[old,{sender:"bot",text:"an image"},latest];
  const selected=selectVisionMessages(prior);
  assert.equal(selected.hasImages,false);
  assert.equal(selected.messages[0].attachments.length,0);
  assert.equal(prior[0].attachments.length,1);
  assert.equal(selectVisionMessages([old]).hasImages,true);
  assert.equal(DEFAULT_VISION_MODEL,"qwen/qwen3.8-27b");
});
test("Vision rejects unsupported image payloads, external URL, and too many images",()=>{
  for(const invalid of [{kind:"image",dataUrl:"https://private.test/image"}, {kind:"image",dataUrl:"data:image/svg+xml;base64,aGVsbG8="}]) assert.throws(()=>selectVisionMessages([{sender:"user",attachments:[invalid]}]),/JPEG/);
  assert.throws(()=>selectVisionMessages([{sender:"user",attachments:Array(4).fill(image)}]),/three images/);
});
test("Browser validates stored source links and preserves safe URLs only",()=>{
  const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
  const source=html.slice(html.indexOf("    function validSources("),html.indexOf("    function makeSourceAnchor("));
  const c=vm.createContext({URL});vm.runInContext(source,c);
  const values=[{id:1,title:"Good",url:"https://example.com/"},{id:2,title:"Bad",url:"javascript:alert(1)"},{id:3,title:"Bad",url:"https://u:p@example.com/"}];
  assert.equal(c.validSources(values).length,1);
  assert.equal(c.validSources(values)[0].url,"https://example.com/");
  assert.match(html,/mode:websiteMode \? "website" : codingMode \? "code-workspace" : deepMode \? "deep-research" : searchMode \? "search" : "text"/);
  assert.match(html,/searchRequest:webSearch/);
});
