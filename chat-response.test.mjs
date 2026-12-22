import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { groqEvents, providerError } from "./chat-stream.mjs";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const bundle = fs.readFileSync(new URL("./node_modules/markdown-it/dist/browser/markdown-it.umd.min.js", import.meta.url), "utf8");
const context = vm.createContext({});
context.window = context;
vm.runInContext(bundle, context);
function extract(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return html.slice(a, b);
}
vm.runInContext(extract("    function escapeHtml(", "    function formatFileSize("), context);
vm.runInContext(extract("    function createMarkdownRenderer(", "    function renderWelcome("), context);
const render = (text) => context.renderMarkdown(text);
const encoder = new TextEncoder();
const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({choices:[{delta,finish_reason}]})}\r\n\r\n`;
async function* splitBytes(text, n = 9) {
  const bytes = encoder.encode(text);
  for (let i = 0; i < bytes.length; i += n) yield bytes.slice(i, i+n);
}
const collect = async (source) => {
  const events = [];
  for await (const event of groqEvents(source)) events.push(event);
  return events;
};

test("Markdown renders headings, tables, lists, emphasis and safe line breaks", () => {
  const out = render("# Overview\n\n| Item | Details |\n| --- | --- |\n| **Marks** | 50%<br>100 points |\n\n1. First\n2. Second\n\n> Note\n\n```js\nconsole.log(42);\n```");
  for (const part of ["<h1>Overview</h1>", '<div class="markdown-table"><table>', "<strong>Marks</strong>", "50%<br>", "<ol>", "<li>First</li>", "<blockquote>", '<code class="language-js">']) assert.ok(out.includes(part), part);
});
test("Markdown renders code literally and does not execute raw HTML or unsafe links", () => {
  const out = render('<img src=x onerror="alert(1)">\n\n<script>alert(2)</script>\n\n[bad](javascript:alert(1))\n\n![remote](https://example.com/image.png)\n\n`<br>`\n\n[Good](https://example.com)');
  assert.doesNotMatch(out, /<script|<img|href="javascript:/i);
  assert.match(out, /&lt;script&gt;/);
  assert.match(out, /<code>&lt;br&gt;<\/code>/);
  assert.match(out, /href="https:\/\/example.com"[^>]+rel="noopener noreferrer"/);
});
test("Groq fragmented UTF-8 chunks forward answer text only, with a completion signal", async () => {
  const result = await collect(splitBytes(frame({reasoning:"do not expose"}) + frame({content:"Hello "}) + frame({content:"विवान 👋"}) + frame({}, "stop") + "data: [DONE]\r\n\r\n", 3));
  assert.deepEqual(result, [{type:"delta",text:"Hello "},{type:"delta",text:"विवान 👋"},{type:"done",reason:"stop"}]);
});
test("Streaming detects an interrupted or empty provider response", async () => {
  await assert.rejects(collect(splitBytes(frame({content:"partial"}))), /ended without completion/);
  await assert.rejects(collect(splitBytes(frame({reasoning:"hidden"})+"data: [DONE]\n\n")), /no visible answer/);
});
test("Streaming preserves a length-limit finish reason and tolerates a final line without newline", async () => {
  const result = await collect(splitBytes(frame({content:"Partial answer"})+frame({}, "length")+"data: [DONE]"));
  assert.deepEqual(result.at(-1), {type:"done",reason:"length"});
});
test("Provider errors give actionable messages without exposing credentials", () => {
  assert.match(providerError(404), /GROQ_MODEL/);
  assert.match(providerError(429), /usage limit/);
  assert.match(providerError(401), /API key/);
});
function browserStream(response) {
  const c = vm.createContext({fetch:async()=>response, currentUser:{id:"test-user"}, AbortSignal, TextDecoder, JSON});
  vm.runInContext(extract("    async function streamAssistant(", "    async function requestAssistantReply("), c);
  return c.streamAssistant;
}
function ndjsonResponse(text) {
  const bytes = encoder.encode(text);
  let index = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if(index >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(index,index+5));
      index+=5;
    }
  }), {headers:{"Content-Type":"application/x-ndjson"}});
}
test("Browser consumes streamed Unicode deltas and completion, not a typewriter timer", async () => {
  const response = ndjsonResponse('{"type":"delta","text":"Hello "}\n{"type":"delta","text":"👋"}\n{"type":"done","reason":"stop"}\n');
  const received=[];
  const reason=await browserStream(response)([],part=>received.push(part));
  assert.deepEqual(received, ["Hello ","👋"]);
  assert.equal(reason,"stop");
});
test("Browser rejects interrupted streams and preserves earlier received deltas", async () => {
  const received=[];
  await assert.rejects(browserStream(ndjsonResponse('{"type":"delta","text":"partial"}\n'))([],part=>received.push(part)), /interrupted/);
  assert.deepEqual(received, ["partial"]);
});
test("Browser accepts previous JSON server response during deployment", async () => {
  const received=[];
  await browserStream(new Response(JSON.stringify({reply:"Existing backend"}),{headers:{"content-type":"application/json"}}))([],part=>received.push(part));
  assert.deepEqual(received, ["Existing backend"]);
});

test("Search streaming receives the server's source event separately from answer text", async()=>{
  const response = ndjsonResponse('{"type":"sources","sources":[{"id":1,"title":"Official","url":"https://example.com/"}]}\n{"type":"delta","text":"Result [1]"}\n{"type":"done","reason":"stop"}\n');
  const received=[], sources=[];
  await browserStream(response)([],part=>received.push(part),()=>{}, {mode:"search",onSources:s=>sources.push(...s)});
  assert.deepEqual(received,["Result [1]"]);
  assert.equal(sources[0].url,"https://example.com/");
});
