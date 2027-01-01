
import {createWindowLimiter} from "./request-policy.mjs";
import {createCapacityGate} from "./launch-hardening.mjs";
import {randomUUID,createHash} from "node:crypto";

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
// Browser storage policies cap persistent cookies. Refreshing a verified
// remembered session renews this lifetime without storing a password.
export const SESSION_DAYS = 400;
const MAX_CHAT_BYTES = 10 * 1024 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function credentials(body = {}, { signup = false } = {}) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!EMAIL.test(email) || email.length > 254 || !password || password.length > 128 ||
      (signup && (!name || name.length > 100 || password.length < 8))) {
    throw new ApiError(400, signup ? "Enter a valid name, email and password (8–128 characters)." : "Enter a valid email and password.");
  }
  return { email, password, name, remember: body.remember === true };
}
export function validPassword(value) {
  if (typeof value !== "string" || value.length < 8 || value.length > 128)
    throw new ApiError(400, "Use a password between 8 and 128 characters.");
  return value;
}
export function freshEmailRecovery(token, now=Date.now()) {
  try {
    const parts=String(token).split(".");if(parts.length!==3)return false;
    const claims=JSON.parse(Buffer.from(parts[1],"base64url").toString());
    const current=now/1000;
    return claims.role==="authenticated"&&Array.isArray(claims.amr)&&claims.amr.some(method=>
      ["recovery","otp"].includes(method?.method)&&typeof method.timestamp==="number"&&method.timestamp>=current-900&&method.timestamp<=current+5);
  }catch{return false;}
}
export function validChatRevision(value) {
  return value===null||(typeof value==="string"&&value.length<=40&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value)));
}
const CHAT_CONFLICT="Saved chats changed in another tab, or this page is outdated. Export any unsaved conversation before reloading. Nothing was overwritten.";
export function validateChatSnapshot(chats) {
  if (!Array.isArray(chats) || Buffer.byteLength(JSON.stringify(chats)) > MAX_CHAT_BYTES) throw new ApiError(413,"Chat history is too large (10 MB maximum). Export or remove old conversations.");
  const ids=new Set();
  for(const chat of chats){
    if(!chat||typeof chat.id!=="string"||!chat.id||chat.id.length>128||ids.has(chat.id)||!Array.isArray(chat.messages))throw new ApiError(400,"Invalid conversation history.");
    ids.add(chat.id);
    for(const m of chat.messages){
      if(!m||!["user","bot"].includes(m.sender)||typeof m.text!=="string"||
        (m.attachments!==undefined&&(!Array.isArray(m.attachments)||m.attachments.some(a=>!a||typeof a!=="object"||typeof a.name!=="string"||typeof a.kind!=="string"))))
        throw new ApiError(400,"Invalid saved message.");
    }
  }
}
export function publicUser(user) {
  return { id: user.id, email: user.email, name: user.user_metadata?.name || user.email?.split("@")[0] || "User" };
}

export function createGateway({ url, key, appUrl, fetcher = globalThis.fetch, maxConcurrent = 24, maxDataConcurrent = 6 }) {
  if (!url || !key || !appUrl) throw new Error("Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and APP_URL.");
  const base = new URL(url);
  if (base.protocol !== "https:" || !base.hostname.endsWith(".supabase.co")) throw new Error("SUPABASE_URL must be your HTTPS supabase.co project URL.");
  const redirect = new URL(appUrl);
  if (redirect.protocol !== "https:" && redirect.hostname !== "localhost" && redirect.hostname !== "127.0.0.1") throw new Error("APP_URL requires HTTPS or localhost.");
  const accountCapacity=createCapacityGate(maxConcurrent),dataCapacity=createCapacityGate(maxDataConcurrent);
  async function request(path, { method = "GET", body, token, headers = {}, timeoutMs = 20000 } = {}) {
    const release=(path.startsWith("/rest/")?dataCapacity:accountCapacity).acquire();
    if(!release){
      const error=new ApiError(503,"Account service is busy. Try again shortly.");error.retryAfter=3;throw error;
    }
    try {
    let response;
    try {
      response = await fetcher(new URL(path, base), {
        method, redirect:"error", headers: { apikey: key, ...(token ? { Authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs)
      });
    } catch { throw new ApiError(503, "Account service temporarily unavailable. Try again shortly."); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 429) throw new ApiError(429, "Too many requests. Please wait and try again.");
      if (response.status >= 500) throw new ApiError(503, "Account service temporarily unavailable. Try again shortly.");
      const code = data.error_code || data.code || "";
      if (code === "email_not_confirmed") throw new ApiError(401, "Confirm your email before signing in.");
      if (code === "email_address_not_authorized") throw new ApiError(400, "Email delivery is restricted. Ask the app owner to configure SMTP.");
      if (code === "weak_password") throw new ApiError(400, "Choose a stronger password.");
      if (response.status === 401 || response.status === 403 || ["invalid_grant","refresh_token_not_found","refresh_token_already_used","invalid_credentials"].includes(code) || data.error === "invalid_grant") {
        throw new ApiError(401, "Invalid credentials or expired session.");
      }
      if (path === "/rest/v1/rpc/delete_my_ai_account" && (response.status===404 || code==="PGRST202"))
        throw new ApiError(503,"Account deletion is not enabled. Contact the app owner.");
      if (path.startsWith("/rest/v1/user_memory")) throw new ApiError(503, "Memory storage is unavailable. Ask the app owner to run the V2.8 migration or try again later.");
      if (path.startsWith("/rest/")) throw new ApiError(503, "Could not access saved chats. Check database setup.");
      throw new ApiError(400, "Authentication request could not be completed. Check your details or email.");
    }
    return data;
    } finally { release(); }
  }
  return {
    deleteOwnAccount(token) { return request("/rest/v1/rpc/delete_my_ai_account",{method:"POST",token,body:{}}); },
    signup({email,password,name}) { return request("/auth/v1/signup?redirect_to=" + encodeURIComponent(redirect.href), {method:"POST",body:{email,password,data:{name}}}); },
    login({email,password}) { return request("/auth/v1/token?grant_type=password", {method:"POST",body:{email,password}}); },
    refresh(refreshToken) { return request("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:refreshToken}}); },
    user(token) { return request("/auth/v1/user",{token}); },
    resend(email) { return request("/auth/v1/resend?redirect_to="+encodeURIComponent(redirect.href),{method:"POST",body:{type:"signup",email}}); },
    recover(email) { return request("/auth/v1/recover?redirect_to=" + encodeURIComponent(redirect.href),{method:"POST",body:{email}}); },
    updatePassword(token,password) { return request("/auth/v1/user",{method:"PUT",token,body:{password}}); },
    logout(token,scope="local") { return request("/auth/v1/logout?scope="+scope,{method:"POST",token}); },
    async memory(token,id) {
      const rows=await request("/rest/v1/user_memory?select=enabled,entries,version&user_id=eq."+encodeURIComponent(id),{token,timeoutMs:4000});
      return rows?.[0] || null;
    },
    async saveMemory(token,id,state) {
      const record={enabled:state.enabled,entries:state.entries,version:randomUUID(),updated_at:new Date().toISOString()};
      const rows=state.version===null
        ?await request("/rest/v1/user_memory?on_conflict=user_id",{method:"POST",token,headers:{Prefer:"resolution=ignore-duplicates,return=representation"},body:{user_id:id,...record}})
        :await request("/rest/v1/user_memory?user_id=eq."+encodeURIComponent(id)+"&version=eq."+encodeURIComponent(state.version),{method:"PATCH",token,headers:{Prefer:"return=representation"},body:record});
      if(!Array.isArray(rows)||rows.length!==1)throw new ApiError(409,"Memory changed in another tab. Reload the saved memories and try again.");
      return rows[0];
    },
    async chats(token,id) {
      const rows = await request("/rest/v1/user_chats?select=chats,updated_at&user_id=eq." + encodeURIComponent(id),{token});
      if(!Array.isArray(rows)||rows.length>1)throw new ApiError(503,"Could not load saved conversations.");
      if(!rows.length)return {chats:[],revision:null};
      if(!Array.isArray(rows[0].chats)||!validChatRevision(rows[0].updated_at)||rows[0].updated_at===null)
        throw new ApiError(503,"Saved conversations could not be loaded safely.");
      return {chats:rows[0].chats,revision:rows[0].updated_at};
    },
    async saveChats(token,id,chats,revision) {
      if(!validChatRevision(revision))throw new ApiError(409,CHAT_CONFLICT);
      validateChatSnapshot(chats);
      // Ensure the revision moves forward even when two writes share a millisecond.
      const updated_at=new Date(Math.max(Date.now(),revision===null?0:Date.parse(revision)+1)).toISOString();
      const record={chats,updated_at};
      const rows=revision===null
        ?await request("/rest/v1/user_chats?on_conflict=user_id&select=updated_at",{method:"POST",token,headers:{Prefer:"resolution=ignore-duplicates,return=representation"},body:{user_id:id,...record}})
        :await request("/rest/v1/user_chats?user_id=eq."+encodeURIComponent(id)+"&updated_at=eq."+encodeURIComponent(revision)+"&select=updated_at",{method:"PATCH",token,headers:{Prefer:"return=representation"},body:record});
      if(!Array.isArray(rows)||rows.length!==1||!validChatRevision(rows[0].updated_at)||rows[0].updated_at===null)throw new ApiError(409,CHAT_CONFLICT);
      return rows[0].updated_at;
    }
  };
}

const COOKIE_ACCESS = "myai_v2_access";
const COOKIE_REFRESH = "myai_v2_refresh";
const COOKIE_REMEMBER = "myai_v2_remember";
export function parseCookies(header = "") {
  const cookies=Object.create(null),duplicates=new Set();
  for(const field of String(header).split(";")){
    const v=field.trim(),i=v.indexOf("=");if(i<1)continue;
    const name=v.slice(0,i);
    if(Object.hasOwn(cookies,name)||duplicates.has(name)){delete cookies[name];duplicates.add(name);continue;}
    try{cookies[name]=decodeURIComponent(v.slice(i+1));}catch{}
  }
  return cookies;
}
export function registerAuth(app, gateway, { secure, origin, parseChatHistory=(_req,_res,next)=>next() }) {
  const baseCookie = { httpOnly:true, secure, sameSite:"lax", path:"/" };
  const refreshes = new Map();
  function clear(res) {
    for (const cookie of [COOKIE_ACCESS,COOKIE_REFRESH,COOKIE_REMEMBER]) res.clearCookie(cookie,baseCookie);
  }
  function setSession(res, data, remember) {
    if (!data.access_token || !data.refresh_token) throw new ApiError(503,"Account service did not return a session.");
    const opts = { ...baseCookie,...(remember?{maxAge:SESSION_DAYS*86400000}:{}) };
    res.cookie(COOKIE_ACCESS,data.access_token,opts);
    res.cookie(COOKIE_REFRESH,data.refresh_token,opts);
    res.cookie(COOKIE_REMEMBER,remember?"1":"0",opts);
  }
  async function renew(token) {
    if (!refreshes.has(token)) {
      if(refreshes.size>=256)throw new ApiError(429,"Account service is busy. Try again shortly.");
      const promise = gateway.refresh(token).finally(() => setTimeout(()=>refreshes.delete(token),3000).unref?.());
      refreshes.set(token,promise);
    }
    return refreshes.get(token);
  }
  // Prevent cross-site mutations. Access tokens are never returned in JSON.
  app.use((req,res,next)=>{
    if (["POST","PUT","PATCH","DELETE"].includes(req.method)) {
      if (req.get("origin") !== origin || req.get("sec-fetch-site") === "cross-site") return res.status(403).json({error:"Requests must originate from this app."});
    }
    if (req.path.startsWith("/auth") || req.path.startsWith("/chat") || req.path === "/image" || req.path === "/document" || req.path === "/memory") res.set("Cache-Control","no-store");
    next();
  });
  const throttleAuth=createWindowLimiter({limit:15,maxKeys:4096});
  const throttlePrivate=createWindowLimiter({limit:120,maxKeys:4096});
  const throttleIdentity=createWindowLimiter({limit:12,maxKeys:4096,windowMs:60000});
  const throttleAccount=createWindowLimiter({limit:120,maxKeys:4096});
  const throttleLogout=createWindowLimiter({limit:30,maxKeys:4096});
  function throttle(req,res,next) {
    const email=typeof req.body?.email==="string"?req.body.email.trim().toLowerCase().slice(0,254):"";
    const wait=throttleAuth(req.ip)||(email?throttleIdentity(createHash("sha256").update(email).digest("hex")):0);
    if(wait){res.set("Retry-After",String(wait));return res.status(429).json({error:"Too many requests. Try again shortly."});}
    next();
  }
  async function authMiddleware(req,res,next) {
    const wait=throttlePrivate(req.ip);
    if(wait){res.set("Retry-After",String(wait));return next(new ApiError(429,"Too many requests. Try again shortly."));}
    const cookies = parseCookies(req.headers.cookie);
    let token = cookies[COOKIE_ACCESS];
    try {
      if(token) {
        try { req.user = await gateway.user(token); }
        catch(e) { if(e.status !== 401) throw e; token = null; }
      }
      if(!token) {
        if(!cookies[COOKIE_REFRESH]) throw new ApiError(401,"Please sign in.");
        const session = await renew(cookies[COOKIE_REFRESH]);
        setSession(res,session,cookies[COOKIE_REMEMBER]==="1");
        token = session.access_token;
        req.user = session.user || await gateway.user(token);
      }
      if(!req.user||typeof req.user.id!=="string"||!req.user.id)throw new ApiError(503,"Account service did not verify your identity.");
      // A different account may have signed in in another browser tab.
      if ((req.path === "/chats" || req.path === "/chat" || req.path === "/image" || req.path === "/document" || req.path === "/memory" || req.path === "/auth/change-password" || req.path === "/auth/export" || req.path === "/auth/delete-account") && req.get("x-workspace-user") !== req.user.id) {
        throw new ApiError(409,"The signed-in account changed. Reload the workspace before continuing.");
      }
      const accountWait=throttleAccount(req.user.id);
      if(accountWait){res.set("Retry-After",String(accountWait));throw new ApiError(429,"Too many requests. Try again shortly.");}
      req.token=token; next();
    } catch(e) {
      if(e.status===401 || (e.status===400 && cookies[COOKIE_REFRESH])) { clear(res); next(new ApiError(401,"Your session has expired. Please sign in.")); }
      else next(e);
    }
  }
  app.post("/auth/signup",throttle, async(req,res)=>{
    const input=credentials(req.body,{signup:true});
    const data=await gateway.signup(input);
    if(!data.access_token) return res.status(201).json({confirmationRequired:true,message:"Check your email to confirm your account, then sign in."});
    setSession(res,data,input.remember);
    res.status(201).json({user:publicUser(data.user)});
  });
  app.post("/auth/login",throttle,async(req,res)=>{
    const input=credentials(req.body);
    const data=await gateway.login(input);
    setSession(res,data,input.remember);
    res.json({user:publicUser(data.user)});
  });
  app.get("/auth/me",authMiddleware,(req,res)=>res.json({user:publicUser(req.user)}));
  // Bootstrap from the verified session, never a client-supplied account ID.
  // Keep this route private; a single auth verification loads the workspace.
  app.get("/auth/workspace",authMiddleware,async(req,res)=>{
    const saved=await gateway.chats(req.token,req.user.id);
    res.json({user:publicUser(req.user),chats:saved.chats,revision:saved.revision});
  });
  app.post("/auth/resend-verification",throttle,async(req,res)=>{
    const email=typeof req.body?.email==="string"?req.body.email.trim().toLowerCase():"";
    if(!EMAIL.test(email)||email.length>254)throw new ApiError(400,"Enter a valid email address.");
    await gateway.resend(email);
    res.json({message:"If your account still requires confirmation, check your email for a verification link."});
  });
  app.post("/auth/reset-password",throttle,async(req,res)=>{
    const email=typeof req.body?.email==="string"?req.body.email.trim().toLowerCase():"";
    if(!EMAIL.test(email)||email.length>254) throw new ApiError(400,"Enter a valid email address.");
    await gateway.recover(email);
    res.json({message:"If the account exists, a recovery link will be sent to its email address."});
  });
  app.post("/auth/complete-reset",throttle,async(req,res)=>{
    const token=typeof req.body?.recoveryToken==="string"?req.body.recoveryToken:"";
    if(!token||token.length>8192) throw new ApiError(400,"Open the recovery link from your email first.");
    const password=validPassword(req.body?.newPassword);
    await gateway.user(token); // Verify the JWT with Supabase before trusting its claims.
    if(!freshEmailRecovery(token))throw new ApiError(401,"Open a fresh recovery email link and try again.");
    await gateway.updatePassword(token,password);
    // Revoke refresh sessions; existing access tokens may remain valid until expiry.
    try { await gateway.logout(token,"global"); } catch { /* Password update is already committed. */ }
    clear(res); res.json({success:true});
  });
  app.post("/auth/change-password",authMiddleware,throttle,async(req,res)=>{
    const password=validPassword(req.body?.newPassword);
    const verified=await gateway.login(credentials({email:req.user.email,password:req.body?.currentPassword}));
    if(verified.user?.id!==req.user.id) throw new ApiError(401,"Current password is incorrect.");
    try { await gateway.updatePassword(req.token,password); }
    catch(error){try{await gateway.logout(verified.access_token,"local");}catch{}throw error;}
    try { await gateway.logout(req.token,"global"); } catch { /* Update already committed. */ }
    try { await gateway.logout(verified.access_token,"local"); } catch {}
    clear(res); res.json({success:true,signInAgain:true});
  });
  app.get("/auth/export",authMiddleware,async(req,res)=>{
    const [saved,memoryResult]=await Promise.all([gateway.chats(req.token,req.user.id),gateway.memory(req.token,req.user.id).then(value=>({available:true,value})).catch(()=>({available:false,value:null}))]);
    const memory=memoryResult.value;
    res.json({format:"my-ai-account-export",version:1,exportedAt:new Date().toISOString(),profile:publicUser(req.user),chats:saved.chats,memory:{available:memoryResult.available,enabled:memory?.enabled===true,entries:Array.isArray(memory?.entries)?memory.entries:[]}});
  });
  app.post("/auth/delete-account",authMiddleware,throttle,async(req,res)=>{
    if(req.body?.confirmation!=="DELETE"||typeof req.body?.currentPassword!=="string")
      throw new ApiError(400,"Type DELETE and confirm your current password.");
    const verified=await gateway.login(credentials({email:req.user.email,password:req.body?.currentPassword}));
    if(verified.user?.id!==req.user.id||typeof verified.access_token!=="string"||!verified.access_token)
      throw new ApiError(401,"Current password is incorrect.");
    try{
      const deleted=await gateway.deleteOwnAccount(verified.access_token);
      if(deleted!==true)throw new ApiError(503,"Account deletion was not confirmed. Contact the app owner.");
    }catch(error){
      // A fresh password session is not persisted on this device.
      try{await gateway.logout(verified.access_token,"local");}catch{}
      throw error;
    }
    clear(res);res.json({success:true});
  });
  app.post("/auth/logout",async(req,res)=>{
    const cookies=parseCookies(req.headers.cookie);
    let revoked=true;
    if(cookies[COOKIE_ACCESS]||cookies[COOKIE_REFRESH]){
      const wait=throttleLogout(req.ip);
      if(wait){res.set("Retry-After",String(wait));throw new ApiError(429,"Too many sign-out requests. Try again shortly.");}
    }
    try {
      let token=cookies[COOKIE_ACCESS],user;
      if(token) {try{user=await gateway.user(token);}catch(e){if(e.status!==401)throw e;token=null;}}
      if(!token&&cookies[COOKIE_REFRESH]){const renewed=await renew(cookies[COOKIE_REFRESH]);token=renewed.access_token;user=renewed.user||await gateway.user(token);}
      if(token&&user?.id!==req.get("x-workspace-user"))throw new ApiError(409,"The signed-in account changed. Reload before signing out.");
      if(token)await gateway.logout(token);
    } catch(e) {if(e.status===409)throw e;revoked=e.status===401;}
    clear(res);res.json({success:true,revoked});
  });
  app.get("/chats",authMiddleware,async(req,res)=>res.json(await gateway.chats(req.token,req.user.id)));
  app.put("/chats",authMiddleware,parseChatHistory,async(req,res)=>{const revision=await gateway.saveChats(req.token,req.user.id,req.body?.chats,req.body?.revision);res.json({success:true,revision});});
  return authMiddleware;
}
