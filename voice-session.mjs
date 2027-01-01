const LANGUAGES=new Set(["en-US","en-GB","en-IN","hi-IN","gu-IN"]);
export const voiceLanguage=value=>LANGUAGES.has(value)?value:"en-US";
export function spokenText(text){
  return String(text||"").replace(/```[\s\S]*?```/g," Code is available in the transcript. ")
    .replace(/!?(?:\[([^\]]*)\]\([^)]*\))/g,"$1").replace(/^#{1,6}\s+/gm,"")
    .replace(/[*_`~]/g,"").replace(/https?:\/\/\S+/g,"link").replace(/\s+/g," ").trim().slice(0,4000);
}
export function createVoiceSession({Recognition, synth, Utterance, request, onState=()=>{}, onTranscript=()=>{}, isCurrent=()=>true, setTimer=setTimeout, clearTimer=clearTimeout}){
  let active=false, revision=0, phase="idle", rec=null, controller=null, timer=null, turns=[], language="en-US", auto=true;
  let utterance=null;
  const ready=()=>active&&isCurrent();
  const tell=(state,message="")=>{phase=state;onState({phase,message,active,supported:!!Recognition&&!!synth&&!!Utterance});};
  const valid=id=>ready()&&id===revision;
  function stopRecognition(){const old=rec;rec=null;if(old){old.onresult=old.onend=old.onerror=null;try{old.abort();}catch{}}}
  function cancelPending(){
    revision++;clearTimer(timer);timer=null;stopRecognition();controller?.abort();controller=null;
    if(utterance){utterance.onend=utterance.onerror=null;utterance=null;}
    try{synth?.cancel();}catch{}
  }
  function end(){active=false;cancelPending();turns=[];onTranscript([]);tell("idle");}
  function pause(){if(!active)return;cancelPending();tell("paused","Tap the microphone to continue.");}
  function listen(){
    if(!ready())return;
    if(!Recognition||!synth||!Utterance){tell("error","Voice is unavailable in this browser. Try a supported browser or use text chat.");return;}
    cancelPending();const id=revision;let captured=false;
    tell("listening","Listening… Speak your question or answer.");
    try{
      const r=new Recognition();rec=r;r.lang=language;r.continuous=false;r.interimResults=true;r.maxAlternatives=1;
      r.onresult=event=>{
        if(!valid(id)||captured)return;
        let final="",preview="";
        for(let i=0;i<event.results.length;i++){const result=event.results[i];const text=String(result[0]?.transcript||"");if(result.isFinal)final+=text+" ";else preview+=text+" ";}
        if(final.trim()){captured=true;stopRecognition();submit(final.trim());}
        else tell("listening",preview.trim()||"Listening…");
      };
      r.onerror=event=>{if(!valid(id)||captured)return;cancelPending();tell("error",event.error==="not-allowed"||event.error==="service-not-allowed"?"Microphone permission or speech service denied. Allow access and tap to retry.":"Speech recognition stopped. Tap the microphone to try again.");};
      r.onend=()=>{if(!valid(id)||captured)return;rec=null;clearTimer(timer);tell("paused","No speech detected. Tap to listen again.");};
      r.start();timer=setTimer(()=>{if(valid(id)&&phase==="listening"){cancelPending();tell("paused","Listening timed out. Tap to continue.");}},45000);
    }catch{cancelPending();tell("error","Could not start the microphone. Check browser permissions.");}
  }
  function speak(text,id){
    if(!valid(id))return;
    const content=spokenText(text);
    if(!content||!synth||!Utterance){tell("paused","Read the transcript or tap to continue.");return;}
    tell("speaking","Speaking…");
    try{
      const u=new Utterance(content);utterance=u;u.lang=language;u.rate=1;u.pitch=1;
      const voices=synth.getVoices?.()||[];
      u.voice=voices.find(v=>v.lang===language&&v.localService)||voices.find(v=>v.lang===language)||voices.find(v=>v.lang?.startsWith(language.split("-")[0]))||null;
      const done=()=>{if(!valid(id)||phase!=="speaking")return;utterance=null;clearTimer(timer);if(auto)listen();else tell("paused","Tap to speak again.");};
      u.onend=done;u.onerror=()=>{if(!valid(id))return;cancelPending();tell("error","Audio playback failed. Read the transcript and tap to continue.");};
      timer=setTimer(()=>{if(valid(id)&&phase==="speaking"){cancelPending();tell("paused","Audio playback timed out. Tap to continue.");}},90000);
      synth.speak(u);
    }catch{cancelPending();tell("error","Speech playback is unavailable. Tap to continue.");}
  }
  async function submit(value){
    const text=String(value||"").trim().slice(0,6000);
    if(!ready()||!text||phase==="thinking")return;
    cancelPending();const id=revision;
    const prior=turns.slice(-20);turns=[...prior,{sender:"user",text}];onTranscript(turns.slice());
    const c=new AbortController();controller=c;tell("thinking","Thinking…");let reply="";
    try{
      await request(turns.map(m=>({...m})),delta=>{if(valid(id)){reply=(reply+String(delta)).slice(0,12000);onTranscript([...turns,{sender:"bot",text:reply}]);}},c.signal);
      if(!valid(id)||c.signal.aborted)return;
      if(!reply.trim())throw Error("Empty voice response.");
      turns=[...turns,{sender:"bot",text:reply}];onTranscript(turns.slice());controller=null;speak(reply,id);
    }catch(error){if(!valid(id))return;controller=null;tell("error",String(error?.message||"Voice request failed. Try again.").slice(0,220));}
  }
  function start({lang="en-US",handsFree=true}={}){end();active=true;language=voiceLanguage(lang);auto=handsFree===true;tell("paused","Press Start listening when ready. Speaking practice is optional.");}
  function configure({lang,handsFree}={}){if(typeof handsFree==="boolean")auto=handsFree;if(lang)language=voiceLanguage(lang);}
  return {start,listen,submit,pause,end,configure,get active(){return active},get phase(){return phase},get transcript(){return turns.map(m=>({...m}))}};
}
if(typeof window!=="undefined")window.MyAIVoice={createVoiceSession,spokenText,voiceLanguage};
