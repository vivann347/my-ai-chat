import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {websiteBuildRequested,websiteMessages,websiteFilesFromBlocks,starterFiles,buildPreview,validateFiles,filesFromBlocks} from "./coding-workspace.mjs";
import {revisedUserMessage} from "./request-policy.mjs";

const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const section=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b));
const blocks=[
  {info:"html filename=index.html",language:"html",complete:true,content:'<!doctype html><html><head><link rel="stylesheet" href="site.css"></head><body><button id="go">Go</button><script src="app.js"></script></body></html>'},
  {info:"css filename=site.css",language:"css",complete:true,content:"body{color:teal}"},
  {info:"js filename=app.js",language:"js",complete:true,content:'document.querySelector("#go").onclick=()=>console.log("clicked")'}
];
test("Direct website builds route to workspace but questions and tutorials do not",()=>{
  for(const q of ["Create a premium, fully responsive expense tracker website with interactive charts, transaction management, dark and light modes, and an expense summary.","make a website","Create a premium responsive personal portfolio website","Can you build a responsive analytics dashboard?","Please develop a landing page"])assert.equal(websiteBuildRequested(q),true,q);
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
  assert.throws(()=>websiteFilesFromBlocks([{...blocks[0],content:"<html>"},...blocks.slice(1)]),/complete HTML entry/);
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
  const c=vm.createContext({temporaryChat:false,currentUser:{id:"u"},currentChatId:"c",allChats:[chat],codingCore:()=>({websiteFilesFromBlocks,starterFiles,validateFiles}),chatHistory:[],codingDraft:()=>draft,codeSections:()=>blocks,openCodingWorkspace:()=>opened++,codingStatus:x=>status=x,showComposerStatus:x=>status=x});
  vm.runInContext(section("    function promptForCodingReply(","    function openCodingWorkspaceFromMessage("),c);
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

test("Actual Markdown extraction and sidebar recovery use exactly current HTML/CSS/JS, not earlier starter files",async()=>{
  const {default:MarkdownIt}=await import("markdown-it");
  const reply={sender:"bot",text:[
    "### index.html","",'```html','<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Expense tracker</h1><script src="main.js"></script></body></html>','```',"","**style.css**","","```css",":root{--bg:#fff;--accent:#0066ff;}","body{background:var(--bg)}","```","","`main.js`","","```javascript","document.title='Current expense tracker';","```"
  ].join("\n")};
  const prior={sender:"bot",text:"Old unrelated reply"};
  const prompt={sender:"user",text:"Create a premium, fully responsive expense tracker website"};
  const draft={files:starterFiles(),proposal:null,tab:"editor",dirty:true};
  const chat={id:"current"};
  const nodes=new Map();
  let status="",opens=0;
  const core={websiteFilesFromBlocks,filesFromBlocks,starterFiles,validateFiles};
  const c=vm.createContext({temporaryChat:false,currentUser:{id:"u"},currentChatId:"current",allChats:[chat],chatHistory:[prior,prompt,reply],replyPending:false,workspaceSaving:false,codingCore:()=>core,codingDraft:()=>draft,markdownRenderer:MarkdownIt(),
    showComposerStatus:x=>status=x,codingStatus:x=>status=x,stopCodingPreview(){},shelfMode:"",shelfItem:null,
    byId:id=>{if(!nodes.has(id))nodes.set(id,{classList:{add(){}},focus(){}});return nodes.get(id);},
    setShelfOpen:()=>{opens++},renderCodingWorkspace(){}
  });
  vm.runInContext(section("    function codeSections(","    function codeFileName("),c);
  vm.runInContext(section("    function openCodingWorkspace(","    function selectCodingFile("),c);
  const extracted=c.codeSections(reply.text,true);
  assert.deepEqual(Array.from(extracted,b=>b.filenameHint),["index.html","style.css","main.js"]);
  c.openCodingWorkspace();
  assert.equal(opens,1);assert.deepEqual(Array.from(draft.files,f=>f.name),["index.html","style.css","main.js"]);
  assert.equal(draft.files[1].content,extracted[1].content);
  assert.doesNotMatch(draft.files[1].content,/18372c/);
  assert.equal(draft.tab,"preview");assert.match(status,/Loaded the current reply/);
  assert.match(buildPreview(draft.files,draft.entry,"token"),/Expense tracker/);
  assert.match(buildPreview(draft.files,draft.entry,"token"),/--accent:#0066ff/);
  assert.doesNotMatch(buildPreview(draft.files,draft.entry,"token"),/Hello, world/);
  // Never search back into an earlier message if the current reply is ordinary.
  draft.files=starterFiles();c.chatHistory.push({sender:"user",text:"hi"},{sender:"bot",text:"Hello"});
  c.openCodingWorkspace();assert.deepEqual(draft.files,starterFiles());
  // The exact current message action remains available after other messages.
  c.openCodingWorkspaceFromMessage(reply);assert.deepEqual(Array.from(draft.files,f=>f.name),["index.html","style.css","main.js"]);
  // Existing projects are protected, and full project replacement is explicit.
  const old=starterFiles().map(f=>({...f}));old[1].content="/* user edits */";draft.files=old;draft.proposal=null;chat.codeWorkspace={files:old};
  c.openCodingWorkspaceFromMessage(reply);assert.equal(draft.files,old);assert.equal(draft.proposalReplace,true);
  c.replaceWebsiteDraft(draft,draft.proposal);assert.deepEqual(Array.from(draft.files,f=>f.name),["index.html","style.css","main.js"]);
  // A partial AI edit to a saved project MUST merge rather than erase unrelated files.
  draft.files=old;draft.proposal=null;c.chatHistory=[{sender:"user",text:"edit my header",codingRequest:true},reply];
  c.openCodingWorkspaceFromMessage(reply);assert.equal(draft.proposalReplace,false);assert.equal(draft.files,old);
});
test("Filename headings take precedence over inferred references; explicit names remain authoritative",()=>{
  const htmlBlock={language:"html",filenameHint:"index.html",content:'<html><head><link rel="stylesheet" href="first.css"><link rel="stylesheet" href="second.css"></head><body></body></html>'};
  const files=websiteFilesFromBlocks([htmlBlock,{language:"css",filenameHint:"second.css",content:"body{color:blue}"},{language:"css",filenameHint:"first.css",content:"body{color:red}"}]);
  assert.deepEqual(files.map(f=>f.name),["index.html","second.css","first.css"]);
  assert.match(files[1].content,/blue/);assert.match(files[2].content,/red/);
  assert.equal(filesFromBlocks([{language:"css",info:"css filename=real.css",filenameHint:"wrong.css",content:"body{}"}])[0].name,"real.css");
});
