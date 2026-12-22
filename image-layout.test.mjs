import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createImageGenerator, MAX_IMAGE_BYTES } from "./image-generation.mjs";
import { registerAuth } from "./auth.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8N0AAAAASUVORK5CYII=","base64");
const imageResponse = () => new Response(png,{headers:{"content-type":"image/png"}});
test("Image generator only sends the explicit description to the fixed free endpoint", async () => {
  const calls=[];
  const create = createImageGenerator({fetchImpl:async(url,opts)=>{calls.push({url,opts});return imageResponse()},now:()=>1000,seed:()=>42});
  const image=await create("a cat & a moon? #stars");
  assert.equal(image.kind,"generated-image");
  assert.equal(image.dataUrl,"data:image/png;base64,"+png.toString("base64"));
  const target=new URL(calls[0].url);
  assert.equal(target.origin,"https://image.pollinations.ai");
  assert.equal(decodeURIComponent(target.pathname),"/prompt/a cat & a moon? #stars");
  assert.equal(target.searchParams.get("width"),"768");
  assert.equal(target.searchParams.get("height"),"768");
  assert.equal(target.searchParams.get("seed"),"42");
  assert.equal(calls[0].opts.redirect,"error");
  assert.equal(calls[0].opts.size,MAX_IMAGE_BYTES);
  assert.equal(calls[0].opts.headers.Authorization,undefined);
});
test("Image prompt validation rejects empty, oversized and path-only prompts before sending",async()=>{
  let calls=0;
  const create=createImageGenerator({fetchImpl:async()=>{calls++;return imageResponse()}});
  for(const value of [""," ",null,{}, "a".repeat(801),".",".."]) await assert.rejects(create(value),error=>error.status===400);
  assert.equal(calls,0);
});
test("Free image generator enforces shared cooldown and allows a later request",async()=>{
  let now=1000,calls=0;
  const create=createImageGenerator({fetchImpl:async()=>{calls++;return imageResponse()},now:()=>now});
  await create("first");
  await assert.rejects(create("second"),e=>e.status===429 && e.retryAfter===45);
  now+=45000;
  await create("second");
  assert.equal(calls,2);
});
test("Provider's 402 free-limit response is a cooldown, never a paid fallback",async()=>{
  let now=1000,calls=0;
  const create=createImageGenerator({fetchImpl:async()=>{calls++;return new Response('{"code":"FREE_LIMIT"}',{status:402,headers:{"retry-after":"90"}})},now:()=>now});
  await assert.rejects(create("one"),e=>e.status===429 && e.retryAfter===90);
  now+=45000;
  await assert.rejects(create("two"),e=>e.status===429 && e.retryAfter===45);
  assert.equal(calls,1);
});
test("Image generation rejects non-images, forged MIME, oversized content and network errors",async()=>{
  for(const response of [
    new Response("oops",{headers:{"content-type":"text/html"}}),
    new Response("<html>oops</html>",{headers:{"content-type":"image/png"}}),
    new Response(png,{headers:{"content-type":"image/png","content-length":String(MAX_IMAGE_BYTES+1)}}),
    new Response(Buffer.alloc(MAX_IMAGE_BYTES+1),{headers:{"content-type":"image/png"}}),
  ]) {
    const create=createImageGenerator({fetchImpl:async()=>response});
    await assert.rejects(create("cat"),e=>e.status===502);
  }
  const create=createImageGenerator({fetchImpl:async()=>{throw new Error("private prompt should never be logged")}});
  await assert.rejects(create("cat"),e=>e.status===502 && !e.message.includes("private prompt"));
});
test("Image endpoint auth prevents cross-account and cross-origin requests",async()=>{
  const middleware=[];
  const app={use(fn){middleware.push(fn)},post(){},get(){},put(){}};
  const auth=registerAuth(app,{user:async()=>({id:"owner"})},{secure:true,origin:"https://app.test"});
  const res={set(){},status(status){this.statusCode=status;return this},json(){},clearCookie(){}};
  const req={path:"/image",method:"POST",headers:{cookie:"myai_v2_access=access"},get(n){return {"origin":"https://app.test","x-workspace-user":"other"}[n]}};
  let error;
  await auth(req,res,e=>{error=e});
  assert.equal(error.status,409);
  middleware[0]({...req,get(n){return n==="origin"?"https://evil.test":undefined}},res,()=>assert.fail("cross-origin request passed"));
  assert.equal(res.statusCode,403);
});
const html=fs.readFileSync(new URL("./index.html",import.meta.url),"utf8");
function extract(a,b){const start=html.indexOf(a);const end=html.indexOf(b,start);assert.ok(start>=0&&end>start);return html.slice(start,end)}
test("Image mode recognizes clear requests without sending questions about images",()=>{
  const c=vm.createContext({});
  vm.runInContext('let composerMode="auto";'+extract("    function isImageCommand(","    function toggleImageMode("),c);
  for(const x of ["/image a moon","Generate an image of a cat","Please create an illustration of a city","Design a poster about learning"]) assert.equal(c.imageRequested(x),true,x);
  for(const x of ["How do I generate an image?","Explain how image generation works","What is an image?"]) assert.equal(c.imageRequested(x),false,x);
  assert.equal(c.imagePrompt("/image  a cat"),"a cat");
});
test("Pending attachment removal uses the shared close icon and accessible label",()=>{
  assert.ok(html.includes('remove.innerHTML = ' + "'<span class=\"ui-icon i-close\""));
  assert.ok(html.includes('remove.setAttribute("aria-label", "Remove " + attachment.name)'));
  assert.ok(!html.includes('remove.innerText = "�"'));
});
test("Desktop transcript and sidebar history have independent overflow and fixed viewport",()=>{
  assert.match(html,/#app\s*\{ height: 100vh; height:var\(--workspace-height,100dvh\); min-height:0; overflow:hidden/);
  assert.match(html,/#chat\s*\{ flex: 1 1 0; min-height: 0; overflow-y: auto/);
  assert.match(html,/#chatList\s*\{ flex: 1 1 auto; min-height: 0; overflow-y: auto/);
});

const cf = {accountId:"0123456789abcdef0123456789abcdef",apiToken:"test-token"};
const cfJson = result => new Response(JSON.stringify({success:true,result}),{headers:{"content-type":"application/json"}});
test("Cloudflare image generator uses only the configured account, bounded image params and server-side token",async()=>{
  const calls=[];
  const create=createImageGenerator({...cf,seed:()=>42,fetchImpl:async(url,opts)=>{calls.push({url,opts});return cfJson({image:png.toString("base64")})}});
  const result=await create("a new city");
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,"https://api.cloudflare.com/client/v4/accounts/"+cf.accountId+"/ai/run/@cf/black-forest-labs/flux-1-schnell");
  assert.equal(calls[0].opts.method,"POST");
  assert.equal(calls[0].opts.headers.Authorization,"Bearer "+cf.apiToken);
  assert.equal(calls[0].opts.redirect,"error");
  assert.deepEqual(JSON.parse(calls[0].opts.body),{prompt:"a new city",steps:4});
  assert.equal(calls[0].opts.headers.Accept,"application/json");
  assert.equal(result.dataUrl,"data:image/png;base64,"+png.toString("base64"));
  assert.ok(!JSON.stringify(result).includes(cf.apiToken));
});
test("Cloudflare rejects incomplete settings without sending prompts or falling back",async()=>{
  for(const cfg of [{accountId:"bad",apiToken:"token"},{accountId:cf.accountId},{apiToken:"token"}]){
    const create=createImageGenerator({...cfg,fetchImpl:async()=>assert.fail("unexpected network call")});
    await assert.rejects(create("a city"),e=>e.status===503 && /incomplete/.test(e.message));
  }
});
test("Cloudflare errors return actionable status and never leak tokens or prompts",async()=>{
  const logs=[];
  const create=createImageGenerator({...cf,log:x=>logs.push(x),fetchImpl:async()=>new Response('{"error":"secret prompt"}',{status:403})});
  await assert.rejects(create("secret prompt"),e=>e.status===503 && /token/.test(e.message) && !e.message.includes("secret prompt"));
  assert.deepEqual(logs,["Cloudflare Workers AI HTTP 403"]);
});
test("Cloudflare supports binary images and rejects invalid or oversized payloads",async()=>{
  assert.equal((await createImageGenerator({...cf,fetchImpl:async()=>imageResponse()})("a city")).mimeType,"image/png");
  for(const res of [cfJson({image:"not-real"}),cfJson({image:"a".repeat(MAX_IMAGE_BYTES*2)}),cfJson({image:Buffer.from("not an image").toString("base64")})]){
    const create=createImageGenerator({...cf,fetchImpl:async()=>res});
    await assert.rejects(create("a city"),e=>e.status===502);
  }
});
test("Cloudflare free tier limit returns cooldown and never tries another provider",async()=>{
  let calls=0;
  const create=createImageGenerator({...cf,fetchImpl:async()=>{calls++;return new Response("quota",{status:429,headers:{"retry-after":"120"}})},now:()=>1000});
  await assert.rejects(create("a city"),e=>e.status===429 && e.retryAfter===120);
  await assert.rejects(create("another city"),e=>e.status===429);
  assert.equal(calls,1);
});

test("Cloudflare schema rejection reports numeric provider diagnostics without raw messages",async()=>{
  const logs=[];
  const create=createImageGenerator({...cf,log:x=>logs.push(x),fetchImpl:async()=>new Response(JSON.stringify({success:false,errors:[{code:5006,message:"private data"}]}),{status:400,headers:{"content-type":"application/json"}})});
  await assert.rejects(create("secret prompt"),e=>e.status===502 && e.message.includes("code 5006") && !e.message.includes("private data"));
  assert.deepEqual(logs,["Cloudflare Workers AI HTTP 400, code 5006"]);
});
test("Cloudflare has a shorter local cooldown but preserves one in-flight request",async()=>{
  let now=1000;
  const create=createImageGenerator({...cf,now:()=>now,fetchImpl:async()=>cfJson({image:png.toString("base64")})});
  await create("one");
  await assert.rejects(create("two"),e=>e.status===429 && e.retryAfter===10);
  now+=10000;
  await create("two");
});
test("Cloudflare daily quota reports the UTC reset and does not fall back",async()=>{
  const create=createImageGenerator({...cf,now:()=>86399000,fetchImpl:async()=>new Response(JSON.stringify({errors:[{code:3036}]}),{status:429,headers:{"content-type":"application/json"}})});
  await assert.rejects(create("one"),e=>e.status===429 && e.retryAfter===1 && e.message.includes("midnight UTC"));
});
