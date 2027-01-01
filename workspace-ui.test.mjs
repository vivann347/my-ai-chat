import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const start = html.indexOf("    const WELCOME_GREETINGS");
const end = html.indexOf("    function useWelcomeAction", start);
const source = html.slice(start, end);
function instance(storage = new Map()) {
  const context = vm.createContext({ localStorage: { getItem: key => storage.get(key), setItem: (k,v) => storage.set(k,v) } });
  vm.runInContext(source, context);
  return context;
}
test("Welcome greetings never repeat consecutively across different chats and page reloads", () => {
  const store = new Map();
  const first = instance(store);
  let previous = first.getWelcomeGreeting("chat0");
  assert.equal(first.getWelcomeGreeting("chat0"),previous);
  for (let i=1;i<=100;i++) {
    const next=first.getWelcomeGreeting("chat"+i);
    assert.notEqual(next,previous);
    previous=next;
  }
  const reloaded=instance(store);
  assert.notEqual(reloaded.getWelcomeGreeting("chat100"),previous);
});
test("Greeting selection skips previous index at both random boundaries", () => {
  const c=instance();
  for(let previous=0; previous<16; previous++) {
    for(const random of [()=>0,()=>0.9999]) {
      const next=c.nextGreeting(previous,random);
      assert.ok(next>=0 && next<16);
      assert.notEqual(next,previous);
    }
  }
});
test("Appearance switch offers both color schemes, persists locally and labels the action",()=>{
  assert.match(html, /:root\[data-theme="light"\]/);
  assert.ok(html.includes('localStorage.setItem("my_ai_appearance", resolved)'));
  assert.ok(html.includes('button.setAttribute("aria-label", "Switch to "'));
});
test("Welcome actions do not submit messages, preserve draft and open the attachment picker",()=>{
  const action=html.slice(html.indexOf("    function useWelcomeAction"),html.indexOf("    function renderWelcome"));
  assert.match(action,/if \(!input\.value\.trim\(\)\)/);
  assert.match(action,/triggerFilePicker\(\)/);
  assert.doesNotMatch(action,/\bsend\(/);
});

test("Empty conversations show the centered composer and shortcuts; starting a message restores transcript layout", () => {
  const state = new Set();
  const main = {classList:{toggle:(name, force)=>force ? state.add(name) : state.delete(name)}};
  const actions = {hidden:true};
  const context = vm.createContext({document:{getElementById:id=>({main,welcomeActions:actions})[id]}});
  vm.runInContext(html.slice(html.indexOf("    function setEmptyWorkspace("),html.indexOf("    function renderMessages(")),context);
  context.setEmptyWorkspace(true);
  assert.ok(state.has("is-empty"));
  assert.equal(actions.hidden,false);
  context.setEmptyWorkspace(false);
  assert.ok(!state.has("is-empty"));
  assert.equal(actions.hidden,true);
  assert.match(html,/function renderMessages\([^)]*\) \{\s*setEmptyWorkspace\(chatHistory\.length === 0\)/);
  assert.match(html,/if \(document\.getElementById\("welcomeScreen"\)\) \{\s*setEmptyWorkspace\(false\)/);
});

test("Sidebar toggle collapses desktop history, persists locally, and uses a separate mobile drawer", () => {
  const flags = new Set(), saved = new Map();
  const classes = {
    contains:k=>flags.has(k),
    toggle:(k,force)=>{const on=force===undefined?!flags.has(k):force; if(on)flags.add(k);else flags.delete(k);return on;}
  };
  const profileMenu={open:true};
  let expanded;
  const mobile={matches:false};
  const app={classList:classes};
  const sidebarToggle={setAttribute:(key,value)=>{assert.equal(key,"aria-expanded");expanded=value;}};
  const context=vm.createContext({
    document:{getElementById:id=>({app,sidebarToggle,profileMenu})[id]},
    window:{matchMedia:query=>{assert.equal(query,"(max-width: 900px)");return mobile;}},
    localStorage:{setItem:(k,v)=>saved.set(k,v)}
  });
  vm.runInContext(html.slice(html.indexOf("    function setSidebarOpen("),html.indexOf("    function updateSendButtonState(")),context);
  context.toggleSidebar();
  assert.ok(flags.has("sidebar-collapsed")); assert.equal(expanded,"false"); assert.equal(saved.get("my_ai_sidebar_collapsed"),"true"); assert.equal(profileMenu.open,false);
  context.setSidebarOpen(false);
  assert.ok(flags.has("sidebar-collapsed"));
  context.toggleSidebar();
  assert.ok(!flags.has("sidebar-collapsed")); assert.equal(expanded,"true");
  mobile.matches=true;
  context.toggleSidebar();
  assert.ok(flags.has("sidebar-open")); assert.equal(expanded,"true");
  context.setSidebarOpen(false);
  assert.ok(!flags.has("sidebar-open")); assert.equal(expanded,"false"); assert.equal(saved.get("my_ai_sidebar_collapsed"),"false");
});

test("Compact controls retain keyboard-accessible names and their original actions", () => {
  for(const id of ["sidebarToggle","topNewChat","profileMenu","searchModeButton","imageModeButton","fileInput","sendButton","welcomeActions"]){
    assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  }
  assert.match(html,/<details id="profileMenu"><summary class="sidebar-user" aria-label="Account menu">/);
  assert.match(html,/onclick="closeProfileMenu\(\); openSettings\(\)"/);
  assert.match(html,/data-action="rename" aria-label="Rename conversation"/);
  assert.match(html,/data-action="delete" aria-label="Delete conversation"/);
  assert.match(html,/event\.target\.closest\("button\[data-action\]"\)/);
  assert.match(html,/onclick="triggerFilePicker\(\)"/);
  assert.match(html,/onclick="startVoice\(\)"/);
});

test("Composer tool disclosure toggles reliably and restores keyboard focus when dismissed", () => {
  const menu={hidden:true}; let expanded,focus=0;
  const toggle={setAttribute:(key,value)=>{assert.equal(key,"aria-expanded");expanded=value;},focus:()=>focus++};
  const context=vm.createContext({document:{getElementById:id=>({toolMenu:menu,toolToggle:toggle})[id]},replyPending:false});
  vm.runInContext(html.slice(html.indexOf("    function setToolMenuOpen("),html.indexOf("    function resetComposerMode(")),context);
  context.toggleToolMenu();
  assert.equal(menu.hidden,false);assert.equal(expanded,"true");
  context.setToolMenuOpen(false,true);
  assert.equal(menu.hidden,true);assert.equal(expanded,"false");assert.equal(focus,1);
  context.replyPending=true;context.toggleToolMenu();assert.equal(menu.hidden,true);
  assert.match(html,/aria-controls="toolMenu" onclick="toggleToolMenu\(\)"/);
  assert.match(html,/id="toolMenu" hidden/);
});

test("Returning from web search and image mode preserves the draft without sending it", () => {
  const input={value:"/search latest AI updates",focus(){}};
  let resize=0;
  const context=vm.createContext({document:{getElementById:()=>input},replyPending:false,composerMode:"search",autoResizeInput:()=>resize++});
  vm.runInContext(html.slice(html.indexOf("    function resetComposerMode("),html.indexOf("    function updateSendButtonState(")),context);
  context.resetComposerMode();
  assert.equal(input.value,"latest AI updates");assert.equal(context.composerMode,"text");assert.equal(resize,1);
  input.value="Describe a forest";context.composerMode="image";context.resetComposerMode();
  assert.equal(input.value,"Describe a forest");assert.equal(context.composerMode,"text");
  context.replyPending=true;context.composerMode="search";context.resetComposerMode();
  assert.equal(context.composerMode,"search");
});

test("Minimal workspace uses one stylesheet, single-row composer, and dark-first theme",()=>{
  assert.equal((html.match(/<style>/g)||[]).length,1);
  assert.match(html,/grid-template-columns:38px minmax\(0,1fr\) auto/);
  assert.match(html,/localStorage\.getItem\("my_ai_workspace_appearance_v242"\) === "light" \? "light" : "dark"/);
  assert.match(html,/localStorage\.setItem\("my_ai_workspace_appearance_v242", resolved\)/);
  assert.match(html,/event\.ctrlKey \|\| event\.metaKey/);
});
