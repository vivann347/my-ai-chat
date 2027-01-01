import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const ids = ["authPassword", "currentPassword", "newPassword", "resetNewPassword", "deleteAccountPassword"];
const section = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
function setup() {
  const nodes = new Map();
  for (const id of ids) {
    const attrs = {"aria-pressed":"false", "aria-label":"Show password"};
    nodes.set(id, {type:"password", value:"  Dummy-password!  "});
    nodes.set(id+"Toggle", {title:"Show password", setAttribute:(k,v)=>attrs[k]=v, getAttribute:k=>attrs[k]});
  }
  const ctx = vm.createContext({document:{getElementById:id=>nodes.get(id)}});
  vm.runInContext(section("    function setPasswordVisibility(", "    function switchAuthMode("), ctx);
  return {ctx,nodes};
}
test("Every password input has a masked default and an associated, accessible non-submit eye button", () => {
  for (const id of ids) {
    const markup = html.match(new RegExp('<div class="password-field"><input id="'+id+'"[^>]*>[\\s\\S]*?</div>'))?.[0];
    assert.ok(markup,id);
    assert.match(markup,/type="password"/);
    assert.match(markup,new RegExp('<button type="button" id="'+id+'Toggle"'));
    assert.match(markup,new RegExp('aria-controls="'+id+'"'));
    assert.match(markup,/aria-pressed="false"/);
    assert.match(markup,/aria-label="Show (?:current |new )?password"/);
    assert.match(markup,/class="ui-icon i-eye" aria-hidden="true"/);
  }
  assert.match(html,/\.password-toggle:focus-visible/);
  assert.match(html,/\.password-toggle\[aria-pressed="true"\] \.i-eye/);
});
test("Visibility toggles independently without changing password contents or other fields", () => {
  const {ctx,nodes} = setup();
  for (const id of ids) {
    const field=nodes.get(id),button=nodes.get(id+"Toggle"),password=field.value;
    ctx.togglePasswordVisibility(id);
    assert.equal(field.type,"text");
    assert.equal(button.getAttribute("aria-pressed"),"true");
    assert.equal(button.title,"Hide password");
    assert.equal(field.value,password);
    for (const other of ids.filter(x=>x!==id)) assert.equal(nodes.get(other).type,"password");
    ctx.togglePasswordVisibility(id);
    assert.equal(field.type,"password");
    assert.equal(button.getAttribute("aria-pressed"),"false");
    assert.equal(button.title,"Show password");
    assert.equal(field.value,password);
  }
});
test("Reset hides revealed password fields and updates accessible state", () => {
  const {ctx,nodes}=setup();
  ids.forEach(id=>ctx.togglePasswordVisibility(id));
  ctx.hidePasswords(...ids);
  for (const id of ids) {
    assert.equal(nodes.get(id).type,"password");
    assert.equal(nodes.get(id+"Toggle").getAttribute("aria-pressed"),"false");
    assert.equal(nodes.get(id).value,"  Dummy-password!  ");
  }
});
test("Auth flow re-masks passwords at mode switches, submission, logout and modal lifecycle", () => {
  for (const name of ["switchAuthMode","handleAuthSubmit","returnToLogin","openWorkspace","openSettings","closeSettings","openResetModal","closeResetModal","resetPassword","changePassword","openDeleteAccount","deleteMyAccount","closeReleaseDialogs"]) {
    const start=html.indexOf("function "+name+"(");
    const body=html.slice(start,html.indexOf("\n    }",start));
    assert.match(body,/hidePasswords\(/,name);
  }
  assert.match(html,/deleteAccountDialog"\)\.addEventListener\("close",\(\)=>\{hidePasswords\("deleteAccountPassword"\)/);
});
