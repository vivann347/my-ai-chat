import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, SESSION_DAYS, credentials, validPassword, parseCookies, createGateway, registerAuth } from "../auth.mjs";

const user = {id:"e3a9faaf-53ea-43c3-9bc1-4489fc9e1248",email:"vivan@example.test",user_metadata:{name:"Test"}};
const session = {access_token:"access",refresh_token:"refresh",user};
const origin = "https://example.test";
function harness(override={}) {
  const routes=new Map(), middleware=[];
  const app = {use(fn){middleware.push(fn)},post(path,...fn){routes.set("POST "+path,fn)},get(path,...fn){routes.set("GET "+path,fn)},put(path,...fn){routes.set("PUT "+path,fn)}};
  const gateway={login:async()=>session,signup:async()=>session,user:async()=>user,refresh:async()=>session,chats:async()=>[],saveChats:async()=>{},recover:async()=>{},logout:async()=>{},updatePassword:async()=>{},...override};
  const auth=registerAuth(app,gateway,{secure:true,origin});
  function makeReq({path="/",method="GET",cookie="",body={},clientOrigin=origin,account=user.id}={}){
    return {path,method,headers:{cookie},ip:"127.0.0.1",body,get(name){return {"origin":clientOrigin,"x-workspace-user":account}[name]}};
  }
  function makeRes(){
    return {statusCode:200,body:null,cookies:[],clears:[],status(n){this.statusCode=n;return this},json(body){this.body=body;return this},cookie(k,v,o){this.cookies.push({k,v,o});return this},clearCookie(k,o){this.clears.push({k,o});return this},set(){}};
  }
  function run(method,path,req,res) {
    return routes.get(method+" "+path).at(-1)(req,res);
  }
  async function authenticate(req,res) {
    let error;let called=false;
    await auth(req,res,e=>{called=true;error=e});
    assert.ok(called); return error;
  }
  return {routes,middleware,makeReq,makeRes,run,authenticate};
}
test("signup validates email and new passwords; passwords are not normalized",()=>{
  assert.throws(()=>credentials({email:"bad",password:"12345678",name:"X"},{signup:true}),ApiError);
  assert.throws(()=>credentials({email:"a@b.co",password:"short",name:"X"},{signup:true}),ApiError);
  assert.equal(credentials({email:" V@EXAMPLE.COM ",password:"  value  ",remember:true}).email,"v@example.com");
  assert.equal(credentials({email:"a@b.co",password:"  value  "}).password,"  value  ");
  assert.throws(()=>validPassword("short"),ApiError);
});
test("Remember Me sets secure HttpOnly persistent cookies; unchecked sets session cookies",async()=>{
  const h=harness();
  for(const remember of [true,false]){
    const res=h.makeRes();
    await h.run("POST","/auth/login",h.makeReq({body:{email:user.email,password:"password",remember}}),res);
    assert.equal(res.cookies.length,3);
    assert.equal(res.body.user.id,user.id);
    assert.equal(res.body.token,undefined);
    for(const cookie of res.cookies){assert.equal(cookie.o.httpOnly,true);assert.equal(cookie.o.secure,true);assert.equal(cookie.o.sameSite,"lax");assert.equal(cookie.o.maxAge,remember?SESSION_DAYS*86400000:undefined)}
  }
});
test("signup without confirmed email returns instructions, not cookies",async()=>{
  const h=harness({signup:async()=>user}),res=h.makeRes();
  await h.run("POST","/auth/signup",h.makeReq({body:{name:"Test",email:user.email,password:"password"}}),res);
  assert.equal(res.body.confirmationRequired,true);assert.equal(res.cookies.length,0);
});
test("expired access token is renewed, preserving Remember Me",async()=>{
  const h=harness({user:async token=>{if(token==="old")throw new ApiError(401,"expired");return user}}),res=h.makeRes();
  const req=h.makeReq({cookie:"myai_v2_access=old; myai_v2_refresh=refresh; myai_v2_remember=1"});
  assert.equal(await h.authenticate(req,res),undefined);assert.equal(req.token,"access");assert.equal(res.cookies[0].o.maxAge,SESSION_DAYS*86400000);
});
test("temporary network failure does not clear saved cookies",async()=>{
  const h=harness({user:async()=>{throw new ApiError(503,"offline")}}),res=h.makeRes();
  const err=await h.authenticate(h.makeReq({cookie:"myai_v2_access=old"}),res);
  assert.equal(err.status,503);assert.equal(res.clears.length,0);
});
test("invalid refresh clears cookies; missing cookie rejects access",async()=>{
  const h=harness({refresh:async()=>{throw new ApiError(401,"expired")}}),res=h.makeRes();
  assert.equal((await h.authenticate(h.makeReq({cookie:"myai_v2_refresh=expired"}),res)).status,401);
  assert.equal(res.clears.length,3);
  assert.equal((await h.authenticate(h.makeReq(),h.makeRes())).status,401);
});
test("account mismatch prevents cross-tab chat access",async()=>{
  const h=harness(),req=h.makeReq({path:"/chats",cookie:"myai_v2_access=access",account:"other"}),res=h.makeRes();
  assert.equal((await h.authenticate(req,res)).status,409);
});
test("cross-origin mutations are blocked",()=>{
  const h=harness(),res=h.makeRes();let proceeded=false;
  h.middleware[0](h.makeReq({method:"PUT",clientOrigin:"https://evil.test"}),res,()=>proceeded=true);
  assert.equal(res.statusCode,403);assert.equal(proceeded,false);
});
test("recovery requires a verified token; name cannot reset an account",async()=>{
  const h=harness(),res=h.makeRes();
  await assert.rejects(h.run("POST","/auth/complete-reset",h.makeReq({body:{email:user.email,name:"Test",newPassword:"newpassword"}}),res),ApiError);
});
test("logout clears all cookies",async()=>{
  const h=harness(),res=h.makeRes();
  await h.run("POST","/auth/logout",h.makeReq({cookie:"myai_v2_access=access"}),res);
  assert.equal(res.clears.length,3);assert.equal(res.body.revoked,true);
});
test("Supabase gateway reads only the verified user's row with their JWT, not an admin secret",async()=>{
  let call;
  const rows=[{chats:[{id:"one",title:"hello",messages:[]}],updated_at:"2026-12-28T12:00:00Z"}];
  const gateway=createGateway({url:"https://abc.supabase.co",key:"public",appUrl:origin,fetcher:async(url,options)=>{call={url,options};return new Response(JSON.stringify(rows),{status:200})}});
  const result=await gateway.chats("user-jwt",user.id);
  assert.deepEqual(Array.isArray(result)?result:result.chats,rows[0].chats);
  assert.equal(call.options.headers.Authorization,"Bearer user-jwt");
  assert.equal(call.options.headers.apikey,"public");
  assert.equal(call.url.searchParams.get("user_id"),"eq."+user.id);
  assert.match(call.url.pathname,/user_chats$/);
});
test("cookie parser handles URI escapes and malformed input",()=>{
  assert.equal(parseCookies("a=hello%20world; b=x").a,"hello world");
  assert.doesNotThrow(()=>parseCookies("a=%broken"));
});
