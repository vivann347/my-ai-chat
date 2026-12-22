import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
function section(a,b) {
  const start=html.indexOf(a), end=html.indexOf(b,start);
  assert.ok(start>=0 && end>start);
  return html.slice(start,end);
}
const plain=x=>JSON.parse(JSON.stringify(x));
const titleSource=section("    function genericChatTitle(","    function updateChatMeta(");
const context=vm.createContext({});
vm.runInContext(titleSource,context);
const user=(text,attachments=[])=>({sender:"user",text,attachments});
test("Conversation titles skip greetings, use substantive prompts and attachment names, respect custom rename",()=>{
  assert.equal(context.deriveChatTitle([user("hey"),user("What is information retrieval?")]),"What is information retrieval?");
  assert.equal(context.deriveChatTitle([user("hi"),user("explain this",[{name:"IR_syllabus.pdf"}])]),"Analyze IR_syllabus.pdf");
  assert.equal(context.deriveChatTitle([user("hey")]),"Introductory chat");
  assert.equal(context.deriveChatTitle([]),"New chat");
  assert.equal(context.effectiveChatTitle({title:"hey",messages:[user("hey"),user("Design a portfolio website")]}),"Design a portfolio website");
  assert.equal(context.effectiveChatTitle({title:"hey",customTitle:"My own title",messages:[user("new topic")]}),"My own title");
  assert.equal(context.effectiveChatTitle({title:"Research named by user",messages:[user("hey")]}),"Research named by user");
  assert.ok(Array.from(context.cleanChatTitle("Please "+"very long text ".repeat(12))).length<=56);
});
function palette(theme) {
  const source=theme==="dark"?section(':root,:root[data-theme="dark"] {',':root[data-theme="light"] {'):section(':root[data-theme="light"] {','    *,*::before');
  const pairs=Object.fromEntries([...source.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([,key,val])=>[key,val.trim()]));
  function color(key) {const v=pairs[key];return v.startsWith("var(")?color(v.slice(6,-1)):v;}
  return color;
}
function luminance(hex) {
  const h=hex.slice(1);const rgb=[0,2,4].map(n=>parseInt(h.slice(n,n+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
}
function ratio(a,b) {let x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
for(const theme of ["dark","light"]) {
  test(theme+" palette meets 4.5:1 for primary, secondary, subtle and actionable text on tested surfaces",()=>{
    const get=palette(theme);
    for(const color of ["text","muted","subtle","accent","link","danger"]) for(const surface of ["main-bg","sidebar-bg","surface","surface-2","surface-3","sidebar-active","user-bubble","code-bg"]) {
      assert.ok(ratio(get(color),get(surface))>=4.5,theme+" "+color+" on "+surface+" : "+ratio(get(color),get(surface)));
    }
    assert.ok(ratio(get("send-text"),get("send-bg"))>=4.5);
    assert.ok(ratio(get("focus-ring"),get("main-bg"))>=3);
    assert.ok(ratio(get("control-border"),get("surface"))>=3);
  });
}
test("Stop aborts the actual controller, remains disabled after abort, and clears generation state on finish",()=>{
  const input={focus(){this.focused=true;}},stop={};
  let updates=0,status;
  const c=vm.createContext({AbortController,generationController:null,updateSendButtonState(){updates++},showComposerStatus:x=>status=x,document:{activeElement:stop,getElementById:id=>id==="input"?input:stop}});
  vm.runInContext(section("    function beginGeneration()","    function updateSendButtonState()"),c);
  const controller=c.beginGeneration();
  assert.equal(controller.signal.aborted,false);
  c.stopGeneration();
  assert.equal(controller.signal.aborted,true);
  assert.match(status,/Stopping/);
  c.stopGeneration();
  c.finishGeneration(controller);
  assert.equal(c.generationController,null);
  assert.equal(input.focused,true);
  assert.equal(updates,3);
});
test("Stream cancellation reaches the unchanged /chat fetch and does not treat abort as successful output",async()=>{
  const c=vm.createContext({currentUser:{id:"owner"},AbortSignal,TextDecoder,JSON,fetch:async(url,options)=>{
    assert.equal(url,"/chat");
    assert.equal(options.headers["X-Workspace-User"],"owner");
    assert.equal(JSON.parse(options.body).stream,true);
    return await new Promise((resolve,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason),{once:true}));
  }});
  vm.runInContext(section("    async function streamAssistant(","    async function requestAssistantReply("),c);
  const controller=new AbortController();
  const request=c.streamAssistant([user("test")],()=>assert.fail("unexpected delta"),()=>{},{signal:controller.signal});
  controller.abort();
  await assert.rejects(request,e=>e.name==="AbortError");
});
test("Stopped text is stored with failed marker to exclude it from later model context",()=>{
  const c=vm.createContext({chatHistory:[user("question")],updateChatMeta(){},renderChatList(){},document:{getElementById:()=>({value:""})}});
  vm.runInContext(section("    function replaceLastBotPlaceholder(","    async function streamAssistant("),c);
  c.replaceLastBotPlaceholder("Partial reply",true,[],true);
  assert.deepEqual(plain(c.chatHistory[1]),{text:"Partial reply",sender:"bot",status:false,attachments:[],failed:true,sources:[],stopped:true});
  assert.match(html,/message\.status \|\| message\.failed/);
});
test("All interactive controls have unique IDs and mobile drawer keeps the main workspace inactive",()=>{
  for(const id of ["sendButton","stopButton","sidebarToggle","appearanceButton","authAppearanceButton","input","chat","shelfToggle","projectDialog"]) assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  assert.match(html,/grid-template-rows:var\(--header-height\) minmax\(0,1fr\) auto/);
  assert.match(html,/sidebar\.inert=!!overlay \|\| \(sidebarMobile\.matches && !drawer\)/);
  assert.match(html,/main\.inert=!!\(drawer \|\| overlay\)/);
  assert.match(html,/window\.visualViewport\?\.addEventListener\("resize"/);
  assert.match(html,/prefers-reduced-motion:reduce/);
  assert.match(html,/decorateRenderedMessage\(content\)/);
  assert.match(html,/makeCopyButton\(code\?\.textContent/);
});
