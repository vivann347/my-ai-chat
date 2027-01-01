import test from "node:test";
import assert from "node:assert/strict";
import {requestTextCompletion, DEFAULT_TEXT_MODEL, BACKUP_TEXT_MODEL, retryDelay} from "./text-provider.mjs";
import {providerError} from "./chat-stream.mjs";
function setup(responses, overrides={}) {
  const calls=[], logs=[];
  const go=()=>requestTextCompletion({
    apiKey:"private-test-token", model:DEFAULT_TEXT_MODEL, stream:true,
    messages:[{role:"user",content:"private test prompt"}],
    fetchImpl:async (url,opts)=>{calls.push({url,opts});return responses.shift()},
    log:message=>logs.push(message), ...overrides
  });
  return {go,calls,logs};
}
const ok=()=>new Response("data: [DONE]\n\n");
const fail=(status,code="",retryAfter)=>new Response(JSON.stringify({error:{message:"private test prompt",code}}),{status,headers:retryAfter?{"Retry-After":String(retryAfter)}:{}});
test("Successful primary text completion never makes a second request",async()=>{
  const s=setup([ok()]); const r=await s.go();
  assert.equal(r.fallback,false); assert.equal(s.calls.length,1);
  assert.equal(JSON.parse(s.calls[0].opts.body).model,DEFAULT_TEXT_MODEL);
});
test("Retries transient or unavailable model errors once with another documented free-plan model",async()=>{
  for(const status of [404,408,498,500,502,503,504]) {
    const s=setup([fail(status),ok()]); const result=await s.go();
    assert.equal(result.fallback,true); assert.equal(result.model,BACKUP_TEXT_MODEL);
    assert.equal(s.calls.length,2); assert.equal(s.calls[0].url,s.calls[1].url);
    assert.equal(JSON.parse(s.calls[1].opts.body).model,BACKUP_TEXT_MODEL);
    assert.ok(!s.logs.join(" ").includes("private"));
  }
  const s=setup([fail(503),fail(502)]); const r=await s.go();
  assert.equal(s.calls.length,2); assert.equal(r.status,502);
});
test("Decommissioned model is eligible for fallback, ordinary invalid requests are not",async()=>{
  const s=setup([fail(400,"model_decommissioned"),ok()]);
  assert.equal((await s.go()).fallback,true);
  const normal=setup([fail(400,"invalid_request_error")]);
  assert.equal((await normal.go()).status,400); assert.equal(normal.calls.length,1);
});
test("No fallback for quota, authentication, permission, too-large, semantic, or vision failures",async()=>{
  for(const status of [401,403,413,422,429]) {
    const s=setup([fail(status)]); assert.equal((await s.go()).status,status); assert.equal(s.calls.length,1);
  }
  const vision=setup([fail(503)],{vision:true});
  assert.equal((await vision.go()).status,503); assert.equal(vision.calls.length,1);
});
test("Retry-After is respected, numeric diagnostics are included without provider content",async()=>{
  const s=setup([fail(503,"",22)]); const r=await s.go();
  assert.equal(r.retryAfter,22); assert.equal(s.calls.length,1);
  assert.match(providerError(r.status,r.code,r.retryAfter),/HTTP 503.*22 seconds/);
  assert.match(providerError(413),/too large.*413/);
  assert.equal(retryDelay("0"),0);
  assert.equal(retryDelay("nonsense"),0);
  assert.equal(retryDelay("9000000"),86400);
});
test("Does not switch to an identical backup model; cancellation halts before inference", async()=>{
  const s=setup([fail(503),ok()],{model:BACKUP_TEXT_MODEL});
  assert.equal((await s.go()).model,DEFAULT_TEXT_MODEL);
  const controller=new AbortController();controller.abort();
  const aborted=setup([ok()],{signal:controller.signal});
  await assert.rejects(aborted.go()); assert.equal(aborted.calls.length,0);
});
