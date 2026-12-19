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
