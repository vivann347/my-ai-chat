// Local-only synthetic overload exercise. No real accounts, providers, or
// production endpoint. Run: node launch-load.mjs
import express from "express";
import http from "node:http";
import {performance} from "node:perf_hooks";
import assert from "node:assert/strict";
import {createApiAdmission,apiLane} from "./launch-hardening.mjs";
const app=express(),active={},peak={};
app.use(createApiAdmission());
app.get("/health",(_,res)=>res.json({ok:true}));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function mock(req,res){
  const lane=apiLane(req.path);
  active[lane]=(active[lane]||0)+1;peak[lane]=Math.max(peak[lane]||0,active[lane]);
  try{await pause(120);res.json({mock:true});}
  finally{active[lane]--;}
}
app.post("/chat",mock);app.put("/chats",mock);app.post("/auth/login",mock);
const server=app.listen(0,"127.0.0.1");
await new Promise(r=>server.once("listening",r));
const port=server.address().port,agent=new http.Agent({keepAlive:true,maxSockets:1000});
const call=(path,method)=>new Promise((resolve,reject)=>{
  const start=performance.now(),req=http.request({hostname:"127.0.0.1",port,path,method,agent,timeout:10000,headers:{"Content-Type":"application/json","Content-Length":"0"}},res=>{
    res.resume();res.once("end",()=>resolve({status:res.statusCode,ms:performance.now()-start,retry:res.headers["retry-after"]}));
  });
  req.on("error",reject);req.on("timeout",()=>req.destroy(Error("Local request timeout")));req.end();
});
try{
  const before=process.memoryUsage().rss,start=performance.now();
  const burst=Array.from({length:1000},(_,i)=>i<700?call("/chat","POST"):i<850?call("/chats","PUT"):call("/auth/login","POST"));
  const health=call("/health","GET");
  const results=await Promise.all(burst),probe=await health,after=process.memoryUsage().rss;
  const sorted=results.map(r=>r.ms).sort((a,b)=>a-b),accepted=results.filter(r=>r.status===200).length,rejected=results.filter(r=>r.status===503).length;
  assert.equal(accepted+rejected,1000);assert.ok(rejected>0);assert.ok(accepted>0);
  assert.ok(results.filter(r=>r.status===503).every(r=>r.retry==="3"));
  assert.ok(peak.chat<=3&&peak.history<=3&&peak.account<=24);
  assert.equal(probe.status,200);assert.equal((await call("/chat","POST")).status,200);
  console.log(JSON.stringify({synthetic:true,requests:1000,accepted,controlledOverload:rejected,unexpected:1000-accepted-rejected,peak,healthMs:Math.round(probe.ms),p50Ms:Math.round(sorted[499]),p95Ms:Math.round(sorted[949]),p99Ms:Math.round(sorted[989]),elapsedMs:Math.round(performance.now()-start),rssDeltaMiB:Math.round((after-before)/1048576)},null,2));
}finally{agent.destroy();await new Promise(r=>server.close(r));}
