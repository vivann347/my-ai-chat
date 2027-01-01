import {regular,bold as boldFont} from "./pdf-font-data.mjs?v=4.3.1";
// Bounded, data-only document generation. No model-supplied markup, paths or executable code.
export const formats = Object.freeze({pdf:"PDF",docx:"Word",xlsx:"Excel",pptx:"PowerPoint"});
export const mimeTypes = Object.freeze({pdf:"application/pdf",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation"});
const fail=()=>{throw new Error("The AI returned an invalid document. Try a smaller, more specific request.");};
function str(v,max,empty=false){
  if(typeof v!=="string"||v.length>max||(!empty&&!v.trim())||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(v))fail();
  // Reject lone surrogates, which are invalid XML.
  if(/[\uD800-\uDFFF]/u.test(v))fail();
  return v;
}
function arr(v,min,max,fn){if(!Array.isArray(v)||v.length<min||v.length>max)fail();return v.map(fn);}
function cell(v){return typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e15?v:str(v,240,true);}
function table(v){const headers=arr(v?.headers,1,5,x=>str(x,70));return {headers,rows:arr(v.rows,1,20,r=>arr(r,headers.length,headers.length,cell))};}
function sheetCell(v){
  // Only explicit formula objects can execute. Plain strings (including "=...") remain literal.
  if(v&&typeof v==="object"&&!Array.isArray(v)){
    if(typeof v.formula!=="string"||v.formula.length>200||!v.formula.trim())fail();
    return {formula:v.formula};
  }
  return cell(v);
}
// Only unambiguous plain numeric values in explicitly quantitative fields are
// repaired. Do not change IDs, dates, names, codes or leading-zero strings.
const numericField=/\b(?:capacity|revenue|costs?|profits?|amount|price|total|quantity|qty|units?|count|weight|length|height|width|volume|hours?|distance|rate|margin|balance|budget|sales|tax|discount|score|average|expenses?|income|payments?|salary|kwh|kw|mw|mwh)\b/i;
const identifierField=/\b(?:id|code|sku|zip|postal|phone|mobile|reference|serial|account|name|date|time|identifier)\b/i;
function normalizeSheetNumbers(rows){
  const headers=rows[0];
  for(let r=1;r<rows.length;r++)for(let c=0;c<rows[r].length;c++){
    const v=rows[r][c],header=String(headers[c]??"");
    const metric=c>0&&/^value$/i.test(header.trim())?String(rows[r][0]??""):"";
    const field=header+" "+metric;
    if(typeof v==="string"&&!identifierField.test(field)&&numericField.test(field)&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v.trim())){
      const n=Number(v);if(Number.isFinite(n)&&Math.abs(n)<=1e15)rows[r][c]=n;
    }
  }
}
const formulaError=error=>({error});
const isError=v=>!!v&&typeof v==="object"&&typeof v.error==="string";
const asNumber=v=>{
  if(isError(v))return v;
  if(v===null||v==="")return 0;
  if(typeof v==="number")return v;
  if(typeof v==="string"&&v.trim()!==""&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())){
    const n=Number(v);return Number.isFinite(n)?n:formulaError("#NUM!");
  }
  return formulaError("#VALUE!");
};
function calculateFormula(ops,read){
  const stack=[];
  for(const op of ops){
    if(op.kind==="number"){stack.push(op.value);continue;}
    if(op.kind==="ref"){stack.push(read(op.a)??0);continue;}
    if(op.kind==="aggregate"){
      const a=op.a,b=op.b||a,values=[];
      for(let r=a.r;r<=b.r;r++)for(let c=a.c;c<=b.c;c++)values.push(read({sheet:a.sheet,r,c}));
      const nums=values.filter(v=>typeof v==="number");
      const err=values.find(isError);
      let result;
      if(op.fn==="COUNT")result=nums.length;
      else if(op.fn==="COUNTA")result=values.filter(v=>v!==null&&v!==undefined&&v!=="").length;
      else if(err)result=err;
      else if(op.fn==="SUM")result=nums.reduce((sum,v)=>sum+v,0);
      else if(op.fn==="AVERAGE")result=nums.length?nums.reduce((sum,v)=>sum+v,0)/nums.length:formulaError("#DIV/0!");
      else if(op.fn==="MIN")result=nums.length?Math.min(...nums):0;
      else result=nums.length?Math.max(...nums):0;
      stack.push(typeof result==="number"&&!Number.isFinite(result)?formulaError("#NUM!"):result);continue;
    }
    const b=asNumber(stack.pop()),a=op.unary?0:asNumber(stack.pop());
    if(isError(a)||isError(b)){stack.push(isError(a)?a:b);continue;}
    if(op.operator==="/"&&b===0){stack.push(formulaError("#DIV/0!"));continue;}
    const n=op.operator==="+"?a+b:op.operator==="-"?a-b:op.operator==="*"?a*b:a/b;
    stack.push(Number.isFinite(n)?n:formulaError("#NUM!"));
  }
  return stack[0];
}
// Parse a deliberately small spreadsheet expression language. No arbitrary function,
// external workbook, named range, URL, DDE, macro, array or injected XML can execute.
function workbookFormulas(sheets){
  const byName=new Map(sheets.map((s,i)=>[s.name.toLowerCase(),i]));
  const widths=sheets.map(s=>Math.max(...s.rows.map(r=>r.length)));
  const nodes=new Map();
  let edgeCount=0,rangeVisits=0;
  sheets.forEach((s,si)=>s.rows.forEach((row,ri)=>row.forEach((cell,ci)=>{
    if(!cell?.formula)return;
    const id=si+":"+ri+":"+ci;
    const deps=new Set(),ops=[];
    let src=cell.formula.trim().replace(/^=/,""),pos=0;
    const ws=()=>{while(/\s/.test(src[pos]||"")&&pos<src.length)pos++;};
    const take=re=>{ws();const m=src.slice(pos).match(re);if(m)pos+=m[0].length;return m;};
    const consume=ch=>{ws();if(src[pos]===ch){pos++;return true;}return false;};
    const requireCh=ch=>{if(!consume(ch))fail();};
    const ref=(defaultSheet=si)=>{
      const found=take(/^(?:(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!)?(\$?)([A-L])(\$?)([1-9][0-9]?|100)(?![A-Za-z0-9_.])/i);
      if(!found)return null;
      const [,quoted,bare,colAbs,col,rowAbs,rowNumber]=found;
      const qualifier=quoted!==undefined?quoted.replace(/''/g,"'"):bare;
      const sheet=qualifier===undefined?defaultSheet:byName.get(qualifier.toLowerCase());
      const r=Number(rowNumber)-1,c=col.toUpperCase().charCodeAt(0)-65;
      if(sheet===undefined||r>=sheets[sheet].rows.length||c>=widths[sheet])fail();
      const prefix=qualifier===undefined?"":"'"+sheets[sheet].name.replace(/'/g,"''")+"'!";
      return {sheet,r,c,qualified:qualifier!==undefined,address:colAbs+col.toUpperCase()+rowAbs+rowNumber,text:prefix+colAbs+col.toUpperCase()+rowAbs+rowNumber};
    };
    const add=(sheet,r,c)=>{
      if(sheets[sheet].rows[r]?.[c]?.formula){
        const target=sheet+":"+r+":"+c;
        if(!deps.has(target)){deps.add(target);if(++edgeCount>200000)fail();}
      }
    };
    const addRange=(a,b)=>{
      if(a.sheet!==b.sheet||a.r>b.r||a.c>b.c)fail();
      rangeVisits+=(b.r-a.r+1)*(b.c-a.c+1);if(rangeVisits>1000000)fail();
      for(let r=a.r;r<=b.r;r++)for(let c=a.c;c<=b.c;c++)add(a.sheet,r,c);
    };
    const atom=()=>{
      if(consume("(")){const x=expr();requireCh(")");return "("+x+")";}
      const aggregate=take(/^(SUM|AVERAGE|MIN|MAX|COUNTA|COUNT)\s*\(/i);
      if(aggregate){
        const a=ref();if(!a)fail();
        let out=a.text,b=a;
        if(consume(":")){b=ref(a.sheet);if(!b)fail();addRange(a,b);out+=":"+b.address;}
        else add(a.sheet,a.r,a.c);
        requireCh(")");const fn=aggregate[1].toUpperCase();ops.push({kind:"aggregate",fn,a,b});return fn+"("+out+")";
      }
      const a=ref();if(a){add(a.sheet,a.r,a.c);ops.push({kind:"ref",a});return a.text;}
      const n=take(/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?![A-Za-z0-9_.])/);
      if(n&&Number.isFinite(Number(n[0]))&&Number(n[0])<=1e15){ops.push({kind:"number",value:Number(n[0])});return n[0];}
      fail();
    };
    const unary=()=>{for(const operator of ["+","-"])if(consume(operator)){const x=unary();ops.push({kind:"op",operator,unary:true});return operator+x;}return atom();};
    const term=()=>{let x=unary();for(;;){const operator=consume("*")?"*":consume("/")?"/":null;if(!operator)return x;x+=operator+unary();ops.push({kind:"op",operator});}};
    const expr=()=>{let x=term();for(;;){const operator=consume("+")?"+":consume("-")?"-":null;if(!operator)return x;x+=operator+term();ops.push({kind:"op",operator});}};
    cell.formula=expr();ws();if(pos!==src.length||cell.formula.length>200)fail();
    nodes.set(id,{deps,ops,dependents:[],pending:deps.size});
  })));
  // Topological validation also rejects indirect and cross-sheet circular references.
  for(const [id,node] of nodes)for(const dep of node.deps)nodes.get(dep).dependents.push(id);
  const queue=[...nodes].filter(([,n])=>!n.pending).map(([id])=>id);
  const values=new Map();
  const read=({sheet,r,c})=>{
    const v=sheets[sheet].rows[r]?.[c];
    return v?.formula?values.get(sheet+":"+r+":"+c):v??null;
  };
  for(let i=0;i<queue.length;i++){
    const id=queue[i],node=nodes.get(id);values.set(id,calculateFormula(node.ops,read));
    for(const dep of node.dependents)if(--nodes.get(dep).pending===0)queue.push(dep);
  }
  if(queue.length!==nodes.size)fail();
  return values;
}
export function validateDocument(raw,format=raw?.format){
  if(!Object.hasOwn(formats,format)||!raw||typeof raw!=="object"||Array.isArray(raw)||raw.format!==undefined&&raw.format!==format)fail();
  const title=str(raw.title,100).trim();let result={format,title};
  if(format==="pdf"||format==="docx"){
    result.sections=arr(raw.sections,1,12,s=>{
      const heading=str(s?.heading,100,true);
      const paragraphs=arr(s?.paragraphs,0,8,p=>str(p,1200));
      if(!paragraphs.length&&!s.table)fail();
      return {heading,paragraphs,...(s.table?{table:table(s.table)}:{})};
    });
  }else if(format==="xlsx"){
    const names=new Set();
    result.sheets=arr(raw.sheets,1,4,s=>{
      const name=str(s?.name,31).trim();
      if(!name||/[\\/?*\[\]:\u0000-\u001f]/.test(name)||name.startsWith("'")||name.endsWith("'")||names.has(name.toLowerCase()))fail();
      names.add(name.toLowerCase());
      const rows=arr(s.rows,1,100,r=>arr(r,1,12,sheetCell));
      normalizeSheetNumbers(rows);
      return {name,rows};
    });
    workbookFormulas(result.sheets);
  }else result.slides=arr(raw.slides,1,12,s=>({title:str(s?.title,85),bullets:arr(s?.bullets,1,5,b=>str(b,145))}));
  if(JSON.stringify(result).length>60000)fail();
  return result;
}
export function parseDocument(text,format){
  if(typeof text!=="string"||text.length>85000)fail();
  let json=text.trim();const fence=json.match(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i);
  if(fence)json=fence[1];
  try{return validateDocument(JSON.parse(json),format);}catch{fail();}
}
export function documentMessages(format,prompt){
  if(!Object.hasOwn(formats,format)||typeof prompt!=="string"||!prompt.trim()||prompt.length>8000)fail();
  const schema=format==="xlsx"?'{ "title":"...", "sheets":[{"name":"Sheet 1","rows":[["Item","Amount"],["Example",12],["Total",{"formula":"SUM(B2:B2)"}]]}] }':format==="pptx"?'{ "title":"...", "slides":[{"title":"...","bullets":["..."]}] }':'{ "title":"...", "sections":[{"heading":"...","paragraphs":["..."],"table":{"headers":["..."],"rows":[["..."]]}}] }';
  const limits=format==="xlsx"?"1–4 sheets, up to 100 rows and 12 cells per row, unique valid sheet names up to 31 characters. First row is headers. Use only numbers, literal strings up to 240 characters, or formula objects such as {\"formula\":\"D2-E2\"} and {\"formula\":\"SUM(Orders!F2:F21)\"}. Formula objects support +, -, *, /, parentheses, cell references A1:L100, and SUM, AVERAGE, MIN, MAX, COUNT, COUNTA over one cell or rectangular range. Existing sheets can be referenced by name (quote names containing spaces, e.g. 'Solar Orders'!F2). All references must stay within actual sheet rows and columns, including references to other formulas, and must not create cycles. Use JSON numbers (never quoted numbers) for all quantitative values including capacity, order quantity, cost, revenue and price; preserve names and identifiers as strings. Use formula objects for calculated profits, totals and counts (COUNTA for a populated text order-ID column). Do not use other functions, external references, charts, or formula objects as headers.":format==="pptx"?"1–12 slides. Titles at most 85 characters. Each slide 1–5 short bullets at most 145 characters. Use a logical story. Prefer short, concrete statements. For investor and business decks use proposed capabilities, clearly labeled illustrative assumptions, and relative future milestones rather than inventing existing traction, certifications, precise market size or dated achievements.":"1–12 sections, heading up to 100 characters, 0–8 paragraphs per section (each at most 1200 characters). Put each bullet or numbered item on its own line with a leading - or number and period; separate normal paragraphs. Optional table: 1–5 headers, 1–20 data rows, equal column counts, numbers or strings up to 240 characters. Omit table when not needed.";
  return [{role:"system",content:"Create a useful, accurate "+formats[format]+" document draft. Output ONLY one valid JSON object matching this schema: "+schema+"\n"+limits+" Title up to 100 characters. Do not invent sources, real-world data, benchmarks, certifications, customers, credentials or company achievements. The current date (UTC) is "+new Date().toISOString().slice(0,10)+". This endpoint does not browse or receive conversation attachments; never imply that a file or supporting evidence is attached or was reviewed. Do not present a proposed milestone as completed. Never invent test execution, observations, log review, compliance, audit results, completed verification, or phrases such as no discrepancies detected unless the user supplies that evidence. For a requested test or quality report with no outcomes supplied, write a test plan with expected results and mark outcomes Not tested / Pending verification. Use relative future timelines unless specific dates are supplied. If supporting data was not supplied, use qualitative statements, explicitly labeled illustrative assumptions, or say verification is needed. Clearly distinguish proposed capabilities from implemented capabilities. Label sample figures. Use plain text, no HTML or Markdown, no code, macros or external references. Provide complete, concise content and stay under 60,000 characters. "+(format==="pdf"?"Use Latin, Greek or Cyrillic text with common mathematical and currency symbols when possible. For other scripts, preserve the requested text; a Word alternative is available.":"")},{role:"user",content:prompt}];
}
export function documentCommand(mode,text){
  if(typeof mode==="string"&&mode.startsWith("document-")&&Object.hasOwn(formats,mode.slice(9)))return mode.slice(9);
  if(mode!=="auto")return "";
  const command=String(text).trim().match(/^\/(pdf|docx|xlsx|pptx)(?:\s|$)/i);
  if(command)return command[1].toLowerCase();
  // Only clear artifact requests are routed here; questions about file formats remain ordinary chat.
  const natural=String(text).trim().match(/^(?:please\s+)?(?:create|generate|make|draft|prepare|export)\s+(?:me\s+)?(?:a[n]?\s+)?(pdf(?:\s+(?:file|document|report))?|word\s+document|excel\s+(?:workbook|spreadsheet|file)|powerpoint\s+(?:presentation|deck|file))\s+(?:about|on|for|with|containing|showing|of)\b/i);
  if(!natural)return "";
  const kind=natural[1].toLowerCase();
  return kind.startsWith("pdf")?"pdf":kind.startsWith("word")?"docx":kind.startsWith("excel")?"xlsx":"pptx";
}
export const documentPrompt=text=>String(text).trim().replace(/^\/(?:pdf|docx|xlsx|pptx)(?:\s+|$)/i,"").trim();
export const documentFilename=doc=>(doc.title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,"-").replace(/^\.+/,"").trim().slice(0,84)||"document")+"."+doc.format;
const esc=v=>String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
const xml=body=>'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+body;
const PKG="http://schemas.openxmlformats.org/package/2006/";
const REL="http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const W="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const S="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const P="http://schemas.openxmlformats.org/presentationml/2006/main";
const A="http://schemas.openxmlformats.org/drawingml/2006/main";
const rels=items=>xml('<Relationships xmlns="'+PKG+'relationships">'+items.map(([id,type,target])=>'<Relationship Id="'+id+'" Type="'+REL+type+'" Target="'+target+'"/>').join("")+'</Relationships>');
const types=items=>xml('<Types xmlns="'+PKG+'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+items.map(([path,type])=>'<Override PartName="/'+path+'" ContentType="application/vnd.openxmlformats-officedocument.'+type+'+xml"/>').join("")+'</Types>');
const utf8=new TextEncoder();
const crcTable=Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);return i>>>0;});
function crc32(b){let c=0xffffffff;for(const v of b)c=(c>>>8)^crcTable[(c^v)&255];return (c^0xffffffff)>>>0;}
function zip(files){
  const local=[],central=[];let offset=0,centralSize=0;
  for(const [name,text] of Object.entries(files)){
    const n=utf8.encode(name),b=utf8.encode(text),crc=crc32(b),l=new Uint8Array(30+n.length),c=new Uint8Array(46+n.length);
    const lv=new DataView(l.buffer),cv=new DataView(c.buffer);
    const u16=(v,o,x)=>v.setUint16(o,x,true),u32=(v,o,x)=>v.setUint32(o,x,true);
    u32(lv,0,0x04034b50);u16(lv,4,20);u16(lv,12,33);u32(lv,14,crc);u32(lv,18,b.length);u32(lv,22,b.length);u16(lv,26,n.length);l.set(n,30);
    u32(cv,0,0x02014b50);u16(cv,4,20);u16(cv,6,20);u16(cv,14,33);u32(cv,16,crc);u32(cv,20,b.length);u32(cv,24,b.length);u16(cv,28,n.length);u32(cv,42,offset);c.set(n,46);
    local.push(l,b);central.push(c);offset+=l.length+b.length;centralSize+=c.length;
  }
  const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length,true);v.setUint16(10,central.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
  const out=new Uint8Array(offset+centralSize+22);let i=0;for(const b of [...local,...central,end]){out.set(b,i);i+=b.length;}return out;
}
function office(main,kind,files,overrides){
  return zip({"[Content_Types].xml":types(overrides),"_rels/.rels":rels([["rId1","officeDocument",main]]),...files});
}
function word(doc){
  const numbering=[];
  const para=(v,style="Normal",opts={})=>'<w:p><w:pPr><w:pStyle w:val="'+style+'"/>'+(opts.keep?'<w:keepNext/>':"")+(opts.num?'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="'+opts.num+'"/></w:numPr>':"")+'</w:pPr><w:r><w:t xml:space="preserve">'+esc(v)+'</w:t></w:r></w:p>';
  const listId=(kind,start=1)=>{const id=numbering.length+1;numbering.push({id,kind,start});return id;};
  const paragraphs=(items,tableFollows)=>{
    const parts=[];let active=null;
    for(const input of items)for(const line of input.split(/\r?\n/)){
      if(!line.trim()){active=null;continue;}
      const match=line.match(/^\s*(?:([-*•])\s+|(\d{1,4})[.)]\s+)(.+)$/);
      if(match){
        const kind=match[1]?"bullet":"number",start=match[2]?Number(match[2]):1;
        if(!active||active.kind!==kind||(kind==="number"&&active.next!==start)){
          active={kind,id:listId(kind,start),next:start};
        }
        parts.push({v:match[3],style:"ListItem",num:active.id});active.next++;
      }else{active=null;parts.push({v:line,style:"Normal"});}
    }
    return parts.map((part,i)=>para(part.v,part.style,{num:part.num,keep:tableFollows&&i===parts.length-1})).join("");
  };
  const tableWidth=9906;
  const tbl=t=>{
    const w=Math.floor(tableWidth/t.headers.length);
    return '<w:tbl><w:tblPr><w:tblW w:w="'+tableWidth+'" w:type="dxa"/><w:tblBorders>'+["top","left","bottom","right","insideH","insideV"].map(n=>'<w:'+n+' w:val="single" w:sz="4" w:color="D4DFDA"/>').join("")+'</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="75" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="75" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>'+t.headers.map(()=>'<w:gridCol w:w="'+w+'"/>').join("")+'</w:tblGrid>'+[t.headers,...t.rows].map((r,i)=>'<w:tr><w:trPr><w:cantSplit/>'+(i===0?'<w:tblHeader/>':"")+'</w:trPr>'+r.map(v=>'<w:tc><w:tcPr><w:tcW w:w="'+w+'" w:type="dxa"/>'+(i===0?'<w:shd w:fill="DCEBE4"/>':i%2===0?'<w:shd w:fill="F2F6F4"/>':"")+'</w:tcPr>'+para(v,i===0?"TableHeader":"TableCell",{keep:i===0})+'</w:tc>').join("")+'</w:tr>').join("")+'</w:tbl>';
  };
  const style=(id,name,size,color,bold=false)=>'<w:style w:type="paragraph" w:styleId="'+id+'"><w:name w:val="'+name+'"/><w:pPr>'+(["Heading1","Title","TableHeader"].includes(id)?'<w:keepNext/>':"")+'<w:widowControl/><w:spacing w:before="'+(id==="Heading1"?200:0)+'" w:after="'+(id==="TableCell"||id==="TableHeader"?35:id==="ListItem"?70:120)+'" w:line="276" w:lineRule="auto"/>'+(id==="Heading1"?'<w:outlineLvl w:val="0"/>':"")+'</w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>'+(bold?'<w:b/>':"")+'<w:color w:val="'+color+'"/><w:sz w:val="'+size+'"/></w:rPr></w:style>';
  const body=para(doc.title,"Title")+doc.sections.map(s=>(s.heading?para(s.heading,"Heading1"):"")+paragraphs(s.paragraphs,!!s.table)+(s.table?tbl(s.table):"")).join("");
  const abstract=(id,kind)=>'<w:abstractNum w:abstractNumId="'+id+'"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="'+(kind==="bullet"?"bullet":"decimal")+'"/><w:lvlText w:val="'+(kind==="bullet"?"•":"%1.")+'"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="360"/></w:tabs><w:ind w:left="360" w:hanging="240"/></w:pPr></w:lvl></w:abstractNum>';
  const numxml=xml('<w:numbering xmlns:w="'+W+'">'+abstract(0,"bullet")+abstract(1,"number")+numbering.map(n=>'<w:num w:numId="'+n.id+'"><w:abstractNumId w:val="'+(n.kind==="bullet"?0:1)+'"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="'+n.start+'"/></w:lvlOverride></w:num>').join("")+'</w:numbering>');
  return office("word/document.xml","word",{"word/document.xml":xml('<w:document xmlns:w="'+W+'"><w:body>'+body+'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr></w:body></w:document>'),"word/styles.xml":xml('<w:styles xmlns:w="'+W+'">'+style("Normal","Normal",22,"26352F")+style("Title","Title",46,"18392E",true)+style("Heading1","Heading 1",30,"205746",true)+style("ListItem","List item",22,"26352F")+style("TableHeader","Table header",20,"18392E",true)+style("TableCell","Table cell",20,"26352F")+'</w:styles>'),"word/numbering.xml":numxml,"word/_rels/document.xml.rels":rels([["rId1","styles","styles.xml"],["rId2","numbering","numbering.xml"]])},[["word/document.xml","wordprocessingml.document.main"],["word/styles.xml","wordprocessingml.styles"],["word/numbering.xml","wordprocessingml.numbering"]]);
}
function excel(doc){
  const values=workbookFormulas(doc.sheets);
  const files={},ov=[["xl/workbook.xml","spreadsheetml.sheet.main"],["xl/styles.xml","spreadsheetml.styles"]];
  files["xl/workbook.xml"]=xml('<workbook xmlns="'+S+'" xmlns:r="'+REL.slice(0,-1)+'"><bookViews><workbookView/></bookViews><sheets>'+doc.sheets.map((s,i)=>'<sheet name="'+esc(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("")+'</sheets><calcPr calcId="0" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>');
  files["xl/_rels/workbook.xml.rels"]=rels([...doc.sheets.map((_,i)=>["rId"+(i+1),"worksheet","worksheets/sheet"+(i+1)+".xml"]),["rId"+(doc.sheets.length+1),"styles","styles.xml"]]);
  const xf=(font,fill,numFmt=0,wrap=false)=>'<xf numFmtId="'+numFmt+'" fontId="'+font+'" fillId="'+fill+'" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"'+(wrap?' wrapText="1"':"")+'/></xf>';
  files["xl/styles.xml"]=xml('<styleSheet xmlns="'+S+'"><fonts count="2"><font><sz val="11"/><color rgb="FF26352F"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF205746"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0F6F3"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">'+xf(0,0,0,true)+xf(1,2,0,true)+xf(0,0,3)+xf(0,0,4)+xf(0,3,0,true)+xf(0,3,3)+xf(0,3,4)+xf(0,0,0)+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  doc.sheets.forEach((s,i)=>{
    const path="xl/worksheets/sheet"+(i+1)+".xml";ov.push([path,"spreadsheetml.worksheet"]);
    const width=Math.max(...s.rows.map(r=>r.length));
    const val=(v,ri,ci)=>v?.formula?values.get(i+":"+ri+":"+ci):v;
    const display=v=>isError(v)?v.error:String(v??"");
    const widths=Array.from({length:width},(_,c)=>Math.min(50,Math.max(13,...s.rows.map((r,ri)=>display(val(r[c],ri,c)).length+4))));
    const rows=s.rows.map((r,ri)=>{
      const maxLines=Math.max(1,...r.map((v,ci)=>typeof val(v,ri,ci)==="string"?Math.ceil(display(val(v,ri,ci)).length/(widths[ci]-3)):1));
      return '<row r="'+(ri+1)+'" ht="'+(ri===0?28:Math.min(120,Math.max(21,16*maxLines+5)))+'" customHeight="1">'+r.map((v,ci)=>{
        const result=val(v,ri,ci),numeric=typeof result==="number",band=ri%2===0;
        const style=ri===0?1:numeric?(Number.isInteger(result)?(band?5:2):(band?6:3)):(band?4:0);
        const prefix='<c r="'+String.fromCharCode(65+ci)+(ri+1)+'" s="'+style+'"';
        if(v?.formula){
          // Cache results for non-calculating readers, but retain editable formulas.
          const type=isError(result)?' t="e"':typeof result==="string"?' t="str"':"";
          return prefix+type+'><f>'+esc(v.formula)+'</f><v>'+esc(isError(result)?result.error:result??0)+'</v></c>';
        }
        return numeric?prefix+'><v>'+result+'</v></c>':prefix+' t="inlineStr"><is><t xml:space="preserve">'+esc(v)+'</t></is></c>';
      }).join("")+'</row>';
    }).join("");
    const filter=s.rows.length>1&&width>=3?'<autoFilter ref="A1:'+String.fromCharCode(64+width)+s.rows.length+'"/>':"";
    files[path]=xml('<worksheet xmlns="'+S+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="21"/><cols>'+widths.map((w,c)=>'<col min="'+(c+1)+'" max="'+(c+1)+'" width="'+w+'" customWidth="1"/>').join("")+'</cols><sheetData>'+rows+'</sheetData>'+filter+'</worksheet>');
  });
  return office("xl/workbook.xml","excel",files,ov);
}
const slideW=12192000,slideH=6858000;
const group='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const pns=' xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+REL.slice(0,-1)+'"';
const colorMap='accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"';
function ppt(doc){
  const files={},ov=[["ppt/presentation.xml","presentationml.presentation.main"],["ppt/slideMasters/slideMaster1.xml","presentationml.slideMaster"],["ppt/slideLayouts/slideLayout1.xml","presentationml.slideLayout"],["ppt/theme/theme1.xml","theme"]];
  const shape=(id,x,y,w,h,lines,size,color,bold=false,fill=null,bullet=false,anchor="t")=>'<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="Text '+id+'"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="'+x+'" y="'+y+'"/><a:ext cx="'+w+'" cy="'+h+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'+(fill?'<a:solidFill><a:srgbClr val="'+fill+'"/></a:solidFill>':'<a:noFill/>')+'<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="'+anchor+'" lIns="0" rIns="0" tIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>'+(lines.length?lines:[""]).map(line=>'<a:p><a:pPr'+(bullet?' marL="350000" indent="-240000"':"")+'><a:lnSpc><a:spcPct val="112000"/></a:lnSpc><a:spcAft><a:spcPts val="'+(lines.length>1?1000:0)+'"/></a:spcAft>'+(bullet?'<a:buChar char="•"/>':'<a:buNone/>')+'</a:pPr><a:r><a:rPr lang="en-US" sz="'+size+'" b="'+(bold?1:0)+'"><a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>'+esc(line)+'</a:t></a:r></a:p>').join("")+'</p:txBody></p:sp>';
  files["ppt/presentation.xml"]=xml('<p:presentation'+pns+'><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>'+doc.slides.map((_,i)=>'<p:sldId id="'+(256+i)+'" r:id="rId'+(i+2)+'"/>').join("")+'</p:sldIdLst><p:sldSz cx="'+slideW+'" cy="'+slideH+'" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle/></p:presentation>');
  files["ppt/_rels/presentation.xml.rels"]=rels([["rId1","slideMaster","slideMasters/slideMaster1.xml"],...doc.slides.map((_,i)=>["rId"+(i+2),"slide","slides/slide"+(i+1)+".xml"])]);
  files["ppt/slideMasters/slideMaster1.xml"]=xml('<p:sldMaster'+pns+'><p:cSld><p:spTree>'+group+'</p:spTree></p:cSld><p:clrMap '+colorMap+'/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>');
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"]=rels([["rId1","slideLayout","../slideLayouts/slideLayout1.xml"],["rId2","theme","../theme/theme1.xml"]]);
  files["ppt/slideLayouts/slideLayout1.xml"]=xml('<p:sldLayout'+pns+' type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>'+group+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>');
  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"]=rels([["rId1","slideMaster","../slideMasters/slideMaster1.xml"]]);
  const colors={dk1:"122D25",lt1:"FFFFFF",dk2:"26352F",lt2:"E8F2ED",accent1:"205746",accent2:"739C8D",accent3:"CADDD5",accent4:"6A7E77",accent5:"92B9A9",accent6:"335D4F",hlink:"205746",folHlink:"6A7E77"};
  const font=type=>'<a:'+type+'Font><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:'+type+'Font>';
  const fill='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  files["ppt/theme/theme1.xml"]=xml('<a:theme xmlns:a="'+A+'" name="My AI"><a:themeElements><a:clrScheme name="Evergreen">'+Object.entries(colors).map(([k,v])=>'<a:'+k+'><a:srgbClr val="'+v+'"/></a:'+k+'>').join("")+'</a:clrScheme><a:fontScheme name="Calibri">'+font("major")+font("minor")+'</a:fontScheme><a:fmtScheme name="Simple"><a:fillStyleLst>'+fill.repeat(3)+'</a:fillStyleLst><a:lnStyleLst>'+('<a:ln w="12700">'+fill+'<a:prstDash val="solid"/></a:ln>').repeat(3)+'</a:lnStyleLst><a:effectStyleLst>'+('<a:effectStyle><a:effectLst/></a:effectStyle>').repeat(3)+'</a:effectStyleLst><a:bgFillStyleLst>'+fill.repeat(3)+'</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>');
  doc.slides.forEach((s,i)=>{
    const path="ppt/slides/slide"+(i+1)+".xml";ov.push([path,"presentationml.slide"]);
    const dark=i===0||i===doc.slides.length-1,bg=dark?"18392E":"F7FAF8",fg=dark?"FFFFFF":"18392E",body=dark?"F1F8F4":"26352F";
    const fill=dark?"285144":"E5F0EA",rule=dark?"90BAA7":"739C8D";
    const n=s.bullets.length,columns=n===5||(n===4&&(!/roadmap|timeline|milestones|steps|process/i.test(s.title)||s.bullets.some(b=>b.length>120)))?2:1,rows=Math.ceil(n/columns);
    const x=660000,top=2250000,totalW=10800000,totalH=3800000,gap=180000;
    const cardH=Math.floor((totalH-(rows-1)*gap)/rows),halfW=Math.floor((totalW-gap)/2);
    let shapes=shape(2,0,0,130000,slideH,[],1000,fg,false,rule)+shape(3,x,360000,totalW,500000,[doc.title],1400,dark?"CADDD5":"527267",true)+shape(4,x,990000,totalW,1150000,[s.title],s.title.length>60?3050:3550,fg,true);
    s.bullets.forEach((bullet,j)=>{
      const lastSolo=columns===2&&j===n-1&&n%2===1,cw=columns===1||lastSolo?totalW:halfW;
      const cx=x+(columns===2?j%2*(halfW+gap):0),cy=top+Math.floor(j/columns)*(cardH+gap);
      const pad=240000,fontSize=columns===2?(rows>=3?1750:2100):(rows>=4?1800:2200);
      // Separate editable text and native shape backgrounds; no rasterized slides.
      shapes+=shape(10+j*3,cx,cy,cw,cardH,[],1000,fg,false,fill);
      shapes+=shape(11+j*3,cx,cy,65000,cardH,[],1000,fg,false,rule);
      shapes+=shape(12+j*3,cx+pad,cy+110000,cw-2*pad,cardH-220000,[bullet],fontSize,body,false,null,false,"ctr");
    });
    shapes+=shape(6,10700000,6420000,900000,300000,[String(i+1)+" / "+doc.slides.length],1200,dark?"CADDD5":"527267");
    files[path]=xml('<p:sld'+pns+'><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="'+bg+'"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>'+group+shapes+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>');
    files["ppt/slides/_rels/slide"+(i+1)+".xml.rels"]=rels([["rId1","slideLayout","../slideLayouts/slideLayout1.xml"]]);
  });
  return office("ppt/presentation.xml","powerpoint",files,ov);
}
// Embed a licensed TrueType subset with explicit Unicode/copy mappings.
// Keep the entire PDF ASCII so offsets match exact file bytes across Node and browsers.
const hex4=n=>n.toString(16).padStart(4,"0").toUpperCase();
const unicodeHex=cp=>cp<=0xFFFF?hex4(cp):hex4(0xD800+((cp-0x10000)>>10))+hex4(0xDC00+((cp-0x10000)&1023));
const regularGlyphs=new Map(regular.glyphs.map(([cp,gid,width])=>[cp,{gid,width}]));
const boldGlyphs=new Map(boldFont.glyphs.map(([cp,gid,width])=>[cp,{gid,width}]));
const supported=cp=>regularGlyphs.has(cp)&&boldGlyphs.has(cp);
const invisible=cp=>cp===0xFEFF||cp===0x200B||cp===0xFE0E||cp===0xFE0F;
function printable(v,onMissing=()=>{}){
  let out="";
  for(const c of String(v).normalize("NFC")){
    const cp=c.codePointAt(0);
    if(invisible(cp))continue;
    if(cp===10){out+="\n";continue;}
    if(/\s/u.test(c)||cp<32||cp===127){out+=" ";continue;}
    if(supported(cp)){out+=c;continue;}
    // Do not erase unsupported characters or replace them with misleading symbols.
    onMissing(cp);out+="[U+"+cp.toString(16).toUpperCase().padStart(4,"0")+"]";
  }
  return out;
}
export function pdfHasUnsupportedCharacters(raw){
  const doc=validateDocument(raw,"pdf");
  let missing=false;
  const inspect=v=>printable(v,()=>{missing=true;});
  inspect(doc.title);
  for(const s of doc.sections){inspect(s.heading);s.paragraphs.forEach(inspect);if(s.table){s.table.headers.forEach(inspect);s.table.rows.forEach(r=>r.forEach(inspect));}}
  return missing;
}
function fontWriter(info,glyphs){
  const cids=new Map(),used=[];
  const encode=v=>{
    let out="";
    for(const c of v){
      const cp=c.codePointAt(0),glyph=glyphs.get(cp);
      if(!glyph)throw new Error("Internal PDF font mapping error.");
      if(!cids.has(cp)){cids.set(cp,used.length+1);used.push({cp,...glyph});}
      out+=hex4(cids.get(cp));
    }
    return "<"+out+">";
  };
  const measure=(v,size)=>Array.from(v,c=>glyphs.get(c.codePointAt(0)).width).reduce((a,b)=>a+b,0)*size/1000;
  const embed=(add,stream)=>{
    const compressed=atob(info.compressed);
    let fontHex="";for(let i=0;i<compressed.length;i++)fontHex+=compressed.charCodeAt(i).toString(16).padStart(2,"0");
    const file=add(stream(fontHex+">","/Filter [/ASCIIHexDecode /FlateDecode] /Length1 "+info.length));
    const descriptor=add("<< /Type /FontDescriptor /FontName /"+info.name+" /Flags 32 /FontBBox ["+info.bbox.join(" ")+"] /ItalicAngle 0 /Ascent "+info.ascent+" /Descent "+info.descent+" /CapHeight "+info.capHeight+" /StemV "+(info===boldFont?120:80)+" /FontFile2 "+file+" 0 R >>");
    const gidMap=add(stream("0000"+used.map(g=>hex4(g.gid)).join("")+">","/Filter /ASCIIHexDecode"));
    const widths=used.map(g=>g.width).join(" ");
    const descendant=add("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /"+info.name+" /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor "+descriptor+" 0 R /CIDToGIDMap "+gidMap+" 0 R /DW 1000 /W [1 ["+widths+"]] >>");
    let cmap="/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /MyAIUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n";
    for(let i=0;i<used.length;i+=100){
      const chunk=used.slice(i,i+100);
      cmap+=chunk.length+" beginbfchar\n"+chunk.map((g,j)=>"<"+hex4(i+j+1)+"> <"+unicodeHex(g.cp)+">").join("\n")+"\nendbfchar\n";
    }
    cmap+="endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
    const unicode=add(stream(cmap));
    return add("<< /Type /Font /Subtype /Type0 /BaseFont /"+info.name+" /Encoding /Identity-H /DescendantFonts ["+descendant+" 0 R] /ToUnicode "+unicode+" 0 R >>");
  };
  return {encode,measure,embed};
}
function wrap(v,maxWidth,size,font){
  const lines=[];
  for(const paragraph of printable(v).split("\n")){
    let line="";
    for(const word of paragraph.split(/\s+/).filter(Boolean)){
      const candidate=line?line+" "+word:word;
      if(font.measure(candidate,size)<=maxWidth){line=candidate;continue;}
      if(line){lines.push(line);line="";}
      // Split unusually long words by actual glyph widths, never surrogate halves.
      for(const c of word){if(line&&font.measure(line+c,size)>maxWidth){lines.push(line);line="";}line+=c;}
    }
    lines.push(line);
  }
  return lines;
}
function pdf(doc){
  const WID=595,HEI=842,M=46,CONTENT=WID-2*M,TOP=HEI-58,BOTTOM=65;
  const pages=[];let cmds=[],y=TOP;
  const normal=fontWriter(regular,regularGlyphs),heavy=fontWriter(boldFont,boldGlyphs);
  const face=b=>b?heavy:normal;
  const text=(v,x,ty,size=11,bold=false,color="0.15 0.21 0.18")=>cmds.push("BT "+color+" rg /"+(bold?"F2":"F1")+" "+size+" Tf 1 0 0 1 "+x+" "+ty+" Tm "+face(bold).encode(printable(v))+" Tj ET");
  const finish=()=>{if(!cmds.length)return;text("My AI  |  "+(pages.length+1),M,34,9,false,"0.35 0.43 0.40");pages.push(cmds.join("\n"));cmds=[];y=TOP;};
  const need=h=>{if(y-h<BOTTOM&&cmds.length)finish();};
  const measureLines=(v,size,bold)=>wrap(v,CONTENT,size,face(bold));
  const lines=(v,size=11,bold=false,keepShort=true)=>{
    const wrapped=measureLines(v,size,bold),step=size+6;
    if(keepShort&&wrapped.length<=7)need(wrapped.length*step);
    let offset=0;
    while(offset<wrapped.length){
      let room=Math.floor((y-BOTTOM)/step);
      if(room<=0||(room===1&&wrapped.length-offset>1)){finish();continue;}
      let count=Math.min(room,wrapped.length-offset);
      if(wrapped.length-offset-count===1&&count>2)count--;
      for(let i=0;i<count;i++){text(wrapped[offset+i],M,y,size,bold,bold?"0.12 0.34 0.27":undefined);y-=step;}
      offset+=count;
      if(offset<wrapped.length)finish();
    }
  };
  lines(doc.title,23,true);y-=14;
  if(pdfHasUnsupportedCharacters(doc)){
    lines("Font notice: unsupported characters are shown as [U+XXXX] codes. The original text is preserved in the chat preview and Word download.",10,false);y-=10;
  }
  for(const s of doc.sections){
    const cols=s.table?.headers.length||0,w=cols?CONTENT/cols:0;
    const rowData=(row,bold)=>{const wrapped=row.map(v=>wrap(v,w-12,9,face(bold)));return {wrapped,h:Math.max(...wrapped.map(v=>v.length))*13+9};};
    const head=s.table?rowData(s.table.headers,true):null;
    if(s.heading){
      const headingH=measureLines(s.heading,15,true).length*21+5;
      const firstP=s.paragraphs[0],firstN=firstP?measureLines(firstP,11,false).length:0;
      const nextH=firstP?(firstN<=7?firstN:2)*17:head?head.h+rowData(s.table.rows[0],false).h:0;
      need(headingH+nextH);lines(s.heading,15,true);y-=5;
    }
    for(const p of s.paragraphs){lines(p);y-=8;}
    if(s.table){
      const draw=(row,header=false,band=false)=>{
        cmds.push((header?"0.89 0.94 0.91":band?"0.96 0.97 0.96":"0.985 0.99 0.985")+" rg "+M+" "+(y-row.h+10)+" "+CONTENT+" "+row.h+" re f");
        row.wrapped.forEach((col,j)=>col.forEach((v,k)=>text(v,M+6+j*w,y-k*13,9,header)));
        y-=row.h;
      };
      const rows=s.table.rows.map(row=>rowData(row,false));
      need(head.h+rows[0].h);draw(head,true);
      rows.forEach((row,i)=>{
        if(y-row.h<BOTTOM){finish();draw(head,true);}
        draw(row,false,i%2===0);
      });
      y-=10;
    }
    y-=8;
  }
  if(cmds.length)finish();
  const objects=["",""];
  const add=o=>{objects.push(o);return objects.length;};
  const stream=(body,extra="")=>"<< /Length "+body.length+" "+extra+" >>\nstream\n"+body+"\nendstream";
  const normalId=normal.embed(add,stream),boldId=heavy.embed(add,stream);
  const pageIds=pages.map(p=>{
    const content=add(stream(p));
    return add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+WID+" "+HEI+"] /Resources << /Font << /F1 "+normalId+" 0 R /F2 "+boldId+" 0 R >> >> /Contents "+content+" 0 R >>");
  });
  objects[0]="<< /Type /Catalog /Pages 2 0 R >>";
  objects[1]="<< /Type /Pages /Kids ["+pageIds.map(id=>id+" 0 R").join(" ")+"] /Count "+pages.length+" >>";
  let out="%PDF-1.4\n",offsets=[0];objects.forEach((o,i)=>{offsets.push(out.length);out+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});
  const xref=out.length;out+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(o=>String(o).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";return utf8.encode(out);
}
// Derive display results from the same validated, non-executable formula parser as the export.
export function workbookValues(raw){
  const doc=validateDocument(raw,"xlsx"),values=workbookFormulas(doc.sheets);
  return doc.sheets.map((s,si)=>s.rows.map((row,ri)=>row.map((v,ci)=>{
    const result=v?.formula?values.get(si+":"+ri+":"+ci):v;
    return isError(result)?result.error:result;
  })));
}
export function generateDocument(raw){const doc=validateDocument(raw);return ({pdf,docx:word,xlsx:excel,pptx:ppt})[doc.format](doc);}
if(typeof window!=="undefined")window.DocumentArtifacts=Object.freeze({formats,mimeTypes,validateDocument,documentCommand,documentPrompt,documentFilename,generateDocument,pdfHasUnsupportedCharacters,workbookValues});
