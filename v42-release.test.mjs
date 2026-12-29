import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {websiteBuildRequested,websiteMessages,websiteFilesFromBlocks,starterFiles,buildPreview} from "./coding-workspace.mjs";
import {revisedUserMessage} from "./request-policy.mjs";

const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const section=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b));
const blocks=[
  {info:"html filename=index.html",language:"html",complete:true,content:'<!doctype html><html><head><link rel="stylesheet" href="site.css"></head><body><button id="go">Go</button><script src="app.js"></script></body></html>'},
  {info:"css filename=site.css",language:"css",complete:true,content:"body{color:teal}"},
  {info:"js filename=app.js",language:"js",complete:true,content:'document.querySelector("#go").onclick=()=>console.log("clicked")'}
];
test("Direct website builds route to workspace but questions and tutorials do not",()=>{
  for(const q of ["make a website","Create a premium responsive personal portfolio website","Can you build a responsive analytics dashboard?","Please develop a landing page"])assert.equal(websiteBuildRequested(q),true,q);
  for(const q of ["How do I build a website?","Explain website design","Write a website tutorial","Build a website tutorial","What is a dashboard?","Create website copy"])assert.equal(websiteBuildRequested(q),false,q);
  assert.match(websiteMessages("Build a site")[0].content,/index\.html/);
  assert.match(websiteMessages("Build a site")[0].content,/No remote dependencies/);
  assert.deepEqual(websiteMessages("Build a site")[1],{role:"user",content:"Build a site"});
});
test("Website import validates complete named files and preview references",()=>{
  const files=websiteFilesFromBlocks(blocks);
  assert.deepEqual(files.map(f=>f.name),["index.html","site.css","app.js"]);
  assert.match(buildPreview(files,"index.html","test"),/body\{color:teal\}/);
  assert.throws(()=>websiteFilesFromBlocks(blocks.slice(0,2)),/Missing website file: app.js/);
  assert.throws(()=>websiteFilesFromBlocks([{...blocks[0],complete:false},...blocks.slice(1)]),/unfinished/);
  assert.throws(()=>websiteFilesFromBlocks([{...blocks[0],content:"<html>"},...blocks.slice(1)]),/complete index.html/);
  assert.throws(()=>websiteFilesFromBlocks([...blocks,blocks[1]]),/duplicate/);
});
test("Send starts one cancellable request before a pending storage write resolves",async()=>{
  const input={value:"make a website"},events=[],pending=new Promise(()=>{});
  const c=vm.createContext({AbortController,generationController:null,replyPending:false,workspaceSaving:false,accountPrivacyBusy:false,dictation:null,temporaryChat:false,chatRevision:"r1",composerMode:"auto",pendingAttachments:[],
    document:{getElementById:()=>input,activeElement:null}, updateSendButtonState(){},showComposerStatus(){},normalizeAttachments:a=>a,requestedDocument:()=>"",imageRequested:()=>false,searchRequested:()=>false,deepResearchRequested:()=>false,websiteRequested:websiteBuildRequested,imagePrompt:x=>x,addMessage(t,s,o){events.push(o.websiteRequest?"website":"text")},renderPendingUploads(){},autoResizeInput(){},persistChats(){events.push("save");return pending},
    requestAssistantReply:async()=>{events.push("request");const ctrl=c.beginGeneration();assert.equal(ctrl,c.generationController);await new Promise(resolve=>ctrl.signal.addEventListener("abort",resolve,{once:true}));}
  });
  vm.runInContext(section("    function beginGeneration()","    function updateSendButtonState()"),c);
  vm.runInContext(section("    async function send()","    async function regenerateLastReply()"),c);
  const sent=c.send();
  assert.deepEqual(events,["website","save","request"]);
  assert.equal(c.generationController.signal.aborted,false);
  c.stopGeneration();await sent;
  assert.equal(c.generationController,null);assert.equal(c.replyPending,false);
});
test("Auto import replaces only untouched starter; saved/modified files require review; no execution",()=>{
  const draft={files:starterFiles(),proposal:null,tab:"editor"};
  const chat={id:"c"};
  let opened=0,status="";
  const c=vm.createContext({temporaryChat:false,currentUser:{id:"u"},currentChatId:"c",allChats:[chat],codingCore:()=>({websiteFilesFromBlocks,starterFiles}),codingDraft:()=>draft,codeSections:()=>blocks,openCodingWorkspace:()=>opened++,codingStatus:x=>status=x,showComposerStatus:x=>status=x});
  vm.runInContext(section("    function openGeneratedWebsite(","    function openCodingWorkspaceFromMessage("),c);
  c.openGeneratedWebsite({text:"response",failed:true});assert.equal(opened,0);
  c.openGeneratedWebsite({text:"response",incomplete:true});assert.equal(opened,0);
  c.openGeneratedWebsite({text:"response"});assert.equal(opened,1);assert.equal(draft.tab,"preview");assert.equal(draft.dirty,true);assert.equal(draft.entry,"index.html");assert.match(status,/Run preview/);
  const existing=[{name:"index.html",content:"My existing project"}];
  draft.files=existing;chat.codeWorkspace={files:existing};
  c.openGeneratedWebsite({text:"another website"});assert.equal(opened,2);assert.equal(draft.files,existing);assert.equal(draft.proposal.length,3);assert.equal(draft.tab,"editor");
  c.openGeneratedWebsite({text:"another website"});assert.equal(opened,2);assert.match(status,/already pending/);
});
test("Edited website requests preserve tool mode and reject inappropriate input",()=>{
  const user={sender:"user",text:"Build a website",websiteRequest:true};
  assert.equal(revisedUserMessage(user,"Build another website").websiteRequest,true);
  assert.throws(()=>revisedUserMessage(user,"x".repeat(12001)),/12,000/);
});
