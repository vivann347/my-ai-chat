import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import MarkdownIt from "markdown-it";
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
const code=html.slice(html.indexOf("    // Project grouping"),html.indexOf("    function createEmptyChat()"));
const plain=value=>JSON.parse(JSON.stringify(value));
function instance(chats=[], reject=false) {
  const elements=new Map();
  const ids=id=>{if(!elements.has(id))elements.set(id,{hidden:true,value:"",textContent:"",close(){this.closed=true;}});return elements.get(id);};
  const writes=[];
  const c=vm.createContext({document:{getElementById:ids},window:{matchMedia:()=>({matches:false})},markdownRenderer:new MarkdownIt(),currentUser:{id:"owner"},allChats:chats,currentChatId:"c1",temporaryChat:false,replyPending:false,createEmptyChat:()=>({id:"new",messages:[],title:"New chat"}),updateSendButtonState(){},saveChatSnapshot:async next=>{writes.push(plain(next));if(reject)throw new Error("Offline");},loadChat:id=>{c.currentChatId=id;},renderChatList(){},setChatTitle(){},autoResizeInput(){}});
  vm.runInContext(code,c);
  return {c,ids,writes,run:script=>vm.runInContext(script,c)};
}
test("Project names are bounded, unique case-insensitively, and filter conversations correctly",()=>{
  const {c}=instance();
  assert.equal(c.normalizeProjectName("  Work   portfolio "),"Work portfolio");
  assert.equal(c.normalizeProjectName("bad\nname"),"");
  assert.equal(c.normalizeProjectName("x".repeat(120)).length,60);
  assert.deepEqual(plain(c.projectNames([{project:"Research"},{project:"research"},{project:"Work"},{project:null}])),["Research","Work"]);
  assert.equal(c.projectMatches({project:"RESEARCH"},"research"),true);
  assert.equal(c.projectMatches({project:"Work"},"research"),false);
  assert.equal(c.projectMatches({project:"Work"},""),true);
});
test("Create a project persists first, then opens its first conversation without modifying old chats",async()=>{
  const {c,ids,writes,run}=instance([{id:"c1",title:"Existing",messages:[{text:"private"}]}]);
  ids("projectName").value="  Portfolio ";
  await run("commitProjectChange()");
  assert.equal(writes.length,1);
  assert.equal(writes[0][0].project,"Portfolio");
  assert.equal(writes[0][1].messages[0].text,"private");
  assert.equal(c.currentChatId,"new");
  assert.equal(run("selectedProject"),"Portfolio");
  assert.equal(ids("projectDialog").closed,true);
});
test("Project save failure leaves existing conversations unchanged and reports failure",async()=>{
  const chats=[{id:"c1",messages:[{text:"keep"}]}];
  const {c,ids,run}=instance(chats,true);
  ids("projectName").value="Research";
  await run("commitProjectChange()");
  assert.deepEqual(plain(c.allChats),chats);
  assert.equal(ids("projectStatus").textContent,"Offline");
  assert.equal(ids("projectDialog").closed,undefined);
  assert.equal(run("workspaceSaving"),false);
});
test("Move, rename and ungroup preserve message content and persist project assignments",async()=>{
  const {c,ids,run,writes}=instance([{id:"c1",messages:[{text:"keep"}]},{id:"c2",project:"Research",messages:[]}]);
  run('projectDialogMode="move"');ids("projectSelect").value="Research";
  await run("commitProjectChange()");
  assert.equal(c.allChats[0].project,"Research");
  run('projectDialogMode="rename"');ids("projectName").value="Thesis";
  await run("commitProjectChange()");
  assert.ok(c.allChats.every(chat=>chat.project==="Thesis"));
  await run("commitProjectChange(true)");
  assert.ok(c.allChats.every(chat=>chat.project===""));
  assert.equal(c.allChats[0].messages[0].text,"keep");
  assert.equal(writes.length,3);
});
test("Library indexes completed replies and original attachments, excluding failed and pending answers",()=>{
  const {c}=instance();
  const image={kind:"generated-image",name:"render.jpg",dataUrl:"data:image/jpeg;base64,YWJj"};
  const chats=[{id:"c1",title:"Portfolio",messages:[
    {sender:"user",attachments:[{name:"syllabus.pdf",kind:"pdf"}]},
    {sender:"bot",text:"## Outline",attachments:[]},
    {sender:"bot",text:"failed",failed:true},
    {sender:"bot",text:"pending",status:true},
    {sender:"bot",text:"Image generated",attachments:[image]}
  ]}];
  const items=c.libraryItems(chats);
  assert.deepEqual(plain(items.map(i=>i.name)),["syllabus.pdf","Outline","render.jpg"]);
  assert.equal(items[2].attachment,image);
  assert.equal(c.filterLibrary(items,"portfolio","image").length,1);
  assert.equal(c.filterLibrary(items,"syllabus","answer").length,0);
  assert.equal(c.libraryItems([]).length,0);
});
test("Safe attachment downloads reject remote URLs, SVG, HTML, mixed types and oversized payloads",()=>{
  const {c}=instance();
  assert.equal(c.safeFileData({kind:"pdf",dataUrl:"data:application/pdf;base64,YWJj"}),"data:application/pdf;base64,YWJj");
  assert.equal(c.safeFileData({kind:"image",dataUrl:"data:image/png;base64,YQ=="}),"data:image/png;base64,YQ==");
  for(const url of ["https://example.com/image.png","javascript:alert(1)","data:image/svg+xml;base64,YQ==","data:text/html;base64,YQ==","data:application/pdf;base64,YQ==","data:image/png;base64,!!!","data:image/png;base64,"+"A".repeat(9*1024*1024)]) assert.equal(c.safeFileData({kind:"image",dataUrl:url}),"");
  assert.equal(c.safeFileName("../../test.png"),"-..-test.png");
});
test("Markdown fenced code is extracted as literal text, with allowlisted file extensions",()=>{
  const {c}=instance();
  const sample="Example\n\n~~~python\nprint('<html>')\n~~~\n\n    literal code";
  const blocks=c.codeSections(sample);
  assert.equal(blocks.length,2);
  assert.equal(blocks[0].language,"python");
  assert.equal(blocks[0].content,"print('<html>')\n");
  assert.equal(c.codeFileName("python",0),"code-1.py");
  assert.equal(c.codeFileName("__proto__",1),"code-2.txt");
  assert.equal(c.codeFileName("../../html",1),"code-2.txt");
});
test("Workspace exposes real controls and uses print-only output without account content",()=>{
  for(const id of ["projectList","projectDialog","shelfToggle","workShelf","shelfFilters","shelfContent","shelfActions"]) assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  assert.match(html,/onclick="openProjectDialog\('create'\)"/);
  assert.match(html,/projectButton\("Print \/ PDF",\(\)=>window\.print\(\)\)/);
  assert.match(html,/@media print/);
  assert.match(html,/#app\.shelf-open #main,#app\.shelf-open #sidebar/);
  assert.match(html,/function returnToLogin[^]*?closeShelf\(\)/);
  assert.match(html,/byId\("main"\)\.inert=modal/);
});
test("Queued snapshots are serialized and account-scoped",async()=>{
  const source=html.slice(html.indexOf("    function saveChatSnapshot("),html.indexOf("    async function persistChats("));
  const writes=[];let finish;
  const ctx=vm.createContext({currentUser:{id:"A"},chatWriteEpoch:1,chatRevision:null,chatWriteTail:Promise.resolve(),chatSaveSequence:0,chatSaveDirty:false,chatSaveFailed:false,byId:()=>({}),apiFetch:(_path,options)=>{writes.push(JSON.parse(options.body));return writes.length===1?new Promise(resolve=>finish=resolve):Promise.resolve();}});
  vm.runInContext(source,ctx);
  const first=ctx.saveChatSnapshot([{id:"one"}]);
  const second=ctx.saveChatSnapshot([{id:"two"}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,1);
  ctx.currentUser={id:"B"};finish({revision:"2026-12-28T12:00:00Z"});
  await first;
  await assert.rejects(second,/Account changed/);
  assert.equal(writes.length,1);
});
