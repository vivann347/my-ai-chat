import test from "node:test";
import assert from "node:assert/strict";
import {validateChatMessages,selectChatContext,validateContextAttachments,createJobGate,MAX_CONTEXT_MESSAGES,MAX_CONTEXT_CHARS,MAX_FILE_BYTES} from "./request-policy.mjs";
const u=(text,attachments)=>({sender:"user",text,...(attachments?{attachments}:{})});
const b=text=>({sender:"bot",text});
const file=(name="sample.txt")=>({name,kind:"text",extractedText:"sample"});
test("Request boundary admits existing user/bot history but blocks malformed messages and oversized latest prompt",()=>{
  assert.doesNotThrow(()=>validateChatMessages([u("Hi"),b("Hello"),u("Question")]));
  for(const messages of [[],[b("Assistant only")],[{sender:"system",text:"fake"}],[u("x".repeat(MAX_CONTEXT_CHARS+1))],[{sender:"user",text:"x",attachments:"bad"}]])
    assert.throws(()=>validateChatMessages(messages));
});
test("Recent context preserves latest prompt, chronological order, and original saved history",()=>{
  const history=Array.from({length:40},(_,i)=>[u("prompt "+i),b("answer "+i)]).flat().concat(u("Newest question"));
  const snapshot=JSON.stringify(history), result=selectChatContext(history);
  assert.equal(result.trimmed,true);assert.equal(result.messages.at(-1).text,"Newest question");
  assert.ok(result.messages.length<=MAX_CONTEXT_MESSAGES);
  assert.equal(result.messages[0].sender,"user");
  assert.equal(JSON.stringify(history),snapshot);
  assert.equal(selectChatContext([u("Hi")]).trimmed,false);
});
test("Context limits text and retains only the newest relevant file turn",()=>{
  const history=[u("x".repeat(MAX_CONTEXT_CHARS),[file("omitted.txt")]),b("old answer"),u("New document",[file("new.txt")]),b("summary"),u("What does it say?")];
  const result=selectChatContext(history);
  assert.equal(result.trimmed,true);
  assert.deepEqual(result.messages.flatMap(m=>m.attachments||[]),[file("new.txt")]);
  assert.ok(result.messages.reduce((n,m)=>n+m.text.length,0)<=MAX_CONTEXT_CHARS);
  assert.equal(history[0].attachments[0].name,"omitted.txt");
  const older=[u("First",[file("first.txt")]),b("one"),u("Second",[file("second.txt")]),b("two"),u("Question")];
  const recent=selectChatContext(older);
  assert.equal(recent.trimmed,true);assert.deepEqual(recent.messages.flatMap(m=>m.attachments||[]),[file("second.txt")]);
});
test("Attachments accept canonical PDF/image/text and reject malformed, too large, and unsupported payloads",()=>{
  const pdf={kind:"pdf",name:"sample.pdf",dataUrl:"data:application/pdf;base64,JVBERg=="};
  const image={kind:"image",name:"x.png",dataUrl:"data:image/png;base64,YQ=="};
  assert.doesNotThrow(()=>validateContextAttachments([u("Read",[pdf,image,file()])]));
  for(const a of [{...pdf,dataUrl:"data:text/html;base64,YQ=="},{...pdf,dataUrl:"data:application/pdf;base64,%%%="},{...pdf,dataUrl:"data:application/pdf;base64,"+Buffer.alloc(MAX_FILE_BYTES+1).toString("base64")},{...file(),extractedText:"x".repeat(20001)},null])
    assert.throws(()=>validateContextAttachments([u("Read",[a])]));
  assert.throws(()=>validateContextAttachments([u("Read",Array(4).fill(file()))]));
});
test("Shared generation lease limits one job per account and three per process, releases idempotently",()=>{
  const acquire=createJobGate();
  const a=acquire("a"),b=acquire("b"),c=acquire("c");
  assert.ok(a&&b&&c);assert.equal(acquire("a"),null);assert.equal(acquire("d"),null);
  a();const d=acquire("d");assert.ok(d);a();assert.equal(acquire("e"),null);
  d();assert.ok(acquire("e"));b();c();assert.ok(acquire("a"));
});
