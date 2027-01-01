import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const read=name=>readFileSync(new URL(name,import.meta.url),"utf8");
const html=read("index.html");
test("Only the legacy GitHub Pages hostname redirects to public My AI; backend recovery URLs are unaffected",()=>{
  const firstScript=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const hostname of ["vivann347.github.io","my-ai-workspace.vivan-sce22.workers.dev","my-ai-chat-v2-moun.onrender.com","localhost"]){
    const redirects=[],cleared=[];
    vm.runInNewContext(firstScript,{
      document:{documentElement:{dataset:{}}},
      localStorage:{getItem:()=>null,removeItem:n=>cleared.push(n)},
      location:{hostname,replace:url=>redirects.push(url)}
    });
    if(hostname==="vivann347.github.io"){
      assert.deepEqual(redirects,["https://my-ai-workspace.vivan-sce22.workers.dev/"]);
      assert.deepEqual(cleared,["my_ai_token"]);
    }else{
      assert.deepEqual(redirects,[]);assert.deepEqual(cleared,[]);
    }
  }
});
test("Public product name and package license are consistent",()=>{
  assert.match(html,/<title>My AI<\/title>/);
  const manifest=JSON.parse(read("package.json")),lock=JSON.parse(read("package-lock.json"));
  assert.match(read("LICENSE"),/^MIT License/);
  assert.equal(manifest.license,"MIT");assert.equal(lock.packages[""].license,"MIT");
  assert.equal(manifest.version,lock.packages[""].version);
});
test("Provider privacy copy is explicit and speaking practice has a distinct accessible group",()=>{
  const privacy=html.match(/<dialog id="privacyDialog"[\s\S]*?<\/dialog>/)[0];
  for(const provider of ["Groq","Tavily","Cloudflare Workers AI","Render","Supabase"])assert.ok(privacy.includes(provider),provider);
  assert.doesNotMatch(privacy,/configured image provider|where enabled/i);
  assert.match(privacy,/If deletion is unavailable, contact the app owner/);
  assert.match(html,/<section class="voice-practice" aria-labelledby="voicePracticeTitle">[\s\S]*?<h3 id="voicePracticeTitle">Speaking practice<\/h3>[\s\S]*?<button id="voiceIelts"[^>]+onclick="startIELTSVoice\(\)">Start IELTS practice<\/button><\/section>/);
});
