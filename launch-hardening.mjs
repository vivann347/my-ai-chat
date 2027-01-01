// V4.3: bounded admission before JSON parsing or upstream work.
// Process-local by design; this is overload protection, not a distributed quota.
export const API_ROUTES = new Map([
  ["/health", ["GET"]],
  ["/auth/me", ["GET"]], ["/auth/workspace", ["GET"]], ["/auth/export", ["GET"]],
  ["/auth/signup", ["POST"]], ["/auth/login", ["POST"]], ["/auth/logout", ["POST"]],
  ["/auth/reset-password", ["POST"]], ["/auth/complete-reset", ["POST"]],
  ["/auth/resend-verification", ["POST"]], ["/auth/change-password", ["POST"]],
  ["/auth/delete-account", ["POST"]], ["/chats", ["GET","PUT"]],
  ["/memory", ["GET","PUT"]], ["/chat", ["POST"]], ["/image", ["POST"]], ["/document", ["POST"]]
]);
const MB=1024*1024;
export const bodyLimit=path=>path==="/chat"?23*MB:path==="/chats"?11*MB:64*1024;
export function createCapacityGate(limit) {
  if(!Number.isInteger(limit)||limit<1)throw Error("Invalid capacity");
  let active=0;
  const acquire=()=>{
    if(active>=limit)return null;
    active++;let released=false;
    return ()=>{if(!released){released=true;active--;}};
  };
  return {acquire,get active(){return active;},limit};
}
export function apiLane(path) {
  if(path==="/chat")return "chat";
  if(["/chats","/auth/workspace","/auth/export"].includes(path))return "history";
  if(["/image","/document"].includes(path))return "tools";
  return "account";
}
export function createApiAdmission({chat=3,history=3,tools=3,account=24}={}) {
  const gates={chat:createCapacityGate(chat),history:createCapacityGate(history),tools:createCapacityGate(tools),account:createCapacityGate(account)};
  return (req,res,next)=>{
    if(req.path==="/health"||!API_ROUTES.get(req.path)?.includes(req.method))return next();
    const release=gates[apiLane(req.path)].acquire();
    if(!release){
      res.set("Retry-After","3");
      return res.status(503).json({error:"My AI is busy. Nothing was submitted or saved by this request. Please try again shortly.",retryAfter:3});
    }
    res.once("finish",release);res.once("close",release);
    return next();
  };
}
// Fail early on declared sizes/unsupported transport; express still enforces
// actual streamed size and authenticates large bodies before parsing them.
export function validateApiTransport(req,res,next) {
  const methods=API_ROUTES.get(req.path);
  if(!methods||!methods.includes(req.method))return next();
  const bodyMethods=["POST","PUT","PATCH","DELETE"];
  const rawLength=req.get("content-length"),transfer=req.get("transfer-encoding");
  const hasBody=!!transfer||(rawLength!==undefined&&rawLength!=="0");
  const encoding=req.get("content-encoding");
  if(encoding&&encoding.toLowerCase()!=="identity")
    return res.status(415).json({error:"Compressed request bodies are not accepted."});
  if(rawLength!==undefined&&(!/^\d+$/.test(rawLength)||Number(rawLength)>bodyLimit(req.path)))
    return res.status(413).json({error:"Payload too large."});
  if(!bodyMethods.includes(req.method)&&hasBody)
    return res.status(400).json({error:"This request does not accept a body."});
  if(bodyMethods.includes(req.method)&&hasBody&&!/^application\/json(?:\s*;|$)/i.test(req.get("content-type")||""))
    return res.status(415).json({error:"JSON request required."});
  return next();
}
