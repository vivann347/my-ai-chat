import {regular,bold as boldFont} from "./pdf-font-data.mjs";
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
// Parse a deliberately small spreadsheet expression language. No arbitrary function,
// external workbook, named range, URL, DDE, macro, array or injected XML can execute.
function workbookFormulas(sheets){
  const byName=new Map(sheets.map((s,i)=>[s.name.toLowerCase(),i]));
  const widths=sheets.map(s=>Math.max(...s.rows.map(r=>r.length)));
  const nodes=new Map();
  let edgeCount=0;
  sheets.forEach((s,si)=>s.rows.forEach((row,ri)=>row.forEach((cell,ci)=>{
    if(!cell?.formula)return;
    const id=si+":"+ri+":"+ci;
    const deps=new Set();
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
      for(let r=a.r;r<=b.r;r++)for(let c=a.c;c<=b.c;c++)add(a.sheet,r,c);
    };
    const atom=()=>{
      if(consume("(")){const x=expr();requireCh(")");return "("+x+")";}
      const aggregate=take(/^(SUM|AVERAGE|MIN|MAX|COUNT)\s*\(/i);
      if(aggregate){
        const a=ref();if(!a)fail();
        let out=a.text;
        if(consume(":")){const b=ref(a.sheet);if(!b)fail();addRange(a,b);out+=":"+b.address;}
        else add(a.sheet,a.r,a.c);
        requireCh(")");return aggregate[1].toUpperCase()+"("+out+")";
      }
      const a=ref();if(a){add(a.sheet,a.r,a.c);return a.text;}
      const n=take(/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?![A-Za-z0-9_.])/);
      if(n&&Number.isFinite(Number(n[0]))&&Number(n[0])<=1e15)return n[0];
      fail();
    };
    const unary=()=>consume("+")?"+"+unary():consume("-")?"-"+unary():atom();
    const term=()=>{let x=unary();for(;;){if(consume("*"))x+="*"+unary();else if(consume("/"))x+="/"+unary();else return x;}};
    const expr=()=>{let x=term();for(;;){if(consume("+"))x+="+"+term();else if(consume("-"))x+="-"+term();else return x;}};
    cell.formula=expr();ws();if(pos!==src.length||cell.formula.length>200)fail();
    nodes.set(id,{deps,dependents:[],pending:deps.size});
  })));
  // Topological validation also rejects indirect and cross-sheet circular references.
  for(const [id,node] of nodes)for(const dep of node.deps)nodes.get(dep).dependents.push(id);
  const queue=[...nodes].filter(([,n])=>!n.pending).map(([id])=>id);
  for(let i=0;i<queue.length;i++)for(const dep of nodes.get(queue[i]).dependents)if(--nodes.get(dep).pending===0)queue.push(dep);
  if(queue.length!==nodes.size)fail();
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
  const limits=format==="xlsx"?"1–4 sheets, up to 100 rows and 12 cells per row, unique valid sheet names up to 31 characters. First row is headers. Use only numbers, literal strings up to 240 characters, or formula objects such as {\"formula\":\"D2-E2\"} and {\"formula\":\"SUM(Orders!F2:F21)\"}. Formula objects support +, -, *, /, parentheses, cell references A1:L100, and SUM, AVERAGE, MIN, MAX, COUNT over one cell or rectangular range. Existing sheets can be referenced by name (quote names containing spaces, e.g. 'Solar Orders'!F2). All references must stay within actual sheet rows and columns, including references to other formulas, and must not create cycles. Use real numeric cells for sample amounts, not currency strings. Do not use other functions, external references, charts, or formula objects as headers.":format==="pptx"?"1–12 slides. Titles at most 85 characters. Each slide 1–5 short bullets at most 145 characters. Use a logical story.":"1–12 sections, heading up to 100 characters, 0–8 paragraphs per section (each at most 1200 characters). Optional table: 1–5 headers, 1–20 data rows, equal column counts, numbers or strings up to 240 characters. Omit table when not needed.";
  return [{role:"system",content:"Create a useful, accurate "+formats[format]+" document draft. Output ONLY one valid JSON object matching this schema: "+schema+"\n"+limits+" Title up to 100 characters. Do not invent sources, real-world data or credentials; label sample figures. Use plain text, no HTML or Markdown, no code, macros or external references. Provide complete, concise content and stay under 60,000 characters. "+(format==="pdf"?"Use Latin, Greek or Cyrillic text with common mathematical and currency symbols when possible. For other scripts, preserve the requested text; a Word alternative is available.":"")},{role:"user",content:prompt}];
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
  const para=(v,style="Normal")=>'<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr><w:r><w:t xml:space="preserve">'+esc(v)+'</w:t></w:r></w:p>';
  const tbl=t=>'<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>'+["top","left","bottom","right","insideH","insideV"].map(n=>'<w:'+n+' w:val="single" w:sz="4" w:color="D4DFDA"/>').join("")+'</w:tblBorders></w:tblPr><w:tblGrid>'+t.headers.map(()=>'<w:gridCol w:w="'+Math.floor(9360/t.headers.length)+'"/>').join("")+'</w:tblGrid>'+[t.headers,...t.rows].map((r,i)=>'<w:tr>'+r.map(v=>'<w:tc><w:tcPr><w:tcW w:w="'+Math.floor(9360/r.length)+'" w:type="dxa"/>'+(i===0?'<w:shd w:fill="DCEBE4"/>':"")+'</w:tcPr>'+para(v,i===0?"TableHeader":"Normal")+'</w:tc>').join("")+'</w:tr>').join("")+'</w:tbl>';
  const style=(id,name,size,color,bold=false)=>'<w:style w:type="paragraph" w:styleId="'+id+'"><w:name w:val="'+name+'"/><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/>'+(id==="Heading1"?'<w:keepNext/><w:outlineLvl w:val="0"/>':"")+'</w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>'+(bold?'<w:b/>':"")+'<w:color w:val="'+color+'"/><w:sz w:val="'+size+'"/></w:rPr></w:style>';
  return office("word/document.xml","word",{"word/document.xml":xml('<w:document xmlns:w="'+W+'"><w:body>'+para(doc.title,"Title")+doc.sections.map(s=>(s.heading?para(s.heading,"Heading1"):"")+s.paragraphs.map(p=>para(p)).join("")+(s.table?tbl(s.table):"")).join("")+'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1440" w:bottom="1080" w:left="1440"/></w:sectPr></w:body></w:document>'),"word/styles.xml":xml('<w:styles xmlns:w="'+W+'">'+style("Normal","Normal",22,"26352F")+style("Title","Title",48,"18392E",true)+style("Heading1","Heading 1",30,"205746",true)+style("TableHeader","Table header",22,"18392E",true)+'</w:styles>'),"word/_rels/document.xml.rels":rels([["rId1","styles","styles.xml"]])},[["word/document.xml","wordprocessingml.document.main"],["word/styles.xml","wordprocessingml.styles"]]);
}
function excel(doc){
  const files={},ov=[["xl/workbook.xml","spreadsheetml.sheet.main"],["xl/styles.xml","spreadsheetml.styles"]];
  files["xl/workbook.xml"]=xml('<workbook xmlns="'+S+'" xmlns:r="'+REL.slice(0,-1)+'"><sheets>'+doc.sheets.map((s,i)=>'<sheet name="'+esc(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("")+'</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>');
  files["xl/_rels/workbook.xml.rels"]=rels([...doc.sheets.map((_,i)=>["rId"+(i+1),"worksheet","worksheets/sheet"+(i+1)+".xml"]),["rId"+(doc.sheets.length+1),"styles","styles.xml"]]);
  files["xl/styles.xml"]=xml('<styleSheet xmlns="'+S+'"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF205746"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  doc.sheets.forEach((s,i)=>{
    const path="xl/worksheets/sheet"+(i+1)+".xml";ov.push([path,"spreadsheetml.worksheet"]);
    const width=Math.max(...s.rows.map(r=>r.length));
    const rows=s.rows.map((r,ri)=>'<row r="'+(ri+1)+'">'+r.map((v,ci)=>{
      const prefix='<c r="'+String.fromCharCode(65+ci)+(ri+1)+'"'+(ri===0?' s="1"':"");
      return v?.formula?prefix+'><f>'+esc(v.formula)+'</f></c>':typeof v==="number"?prefix+'><v>'+v+'</v></c>':prefix+' t="inlineStr"><is><t xml:space="preserve">'+esc(v)+'</t></is></c>';
    }).join("")+'</row>').join("");
    files[path]=xml('<worksheet xmlns="'+S+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="16"/><cols>'+Array.from({length:width},(_,c)=>'<col min="'+(c+1)+'" max="'+(c+1)+'" width="'+Math.min(50,Math.max(13,...s.rows.map(r=>String(r[c]?.formula??r[c]??"").length+3)))+'" customWidth="1"/>').join("")+'</cols><sheetData>'+rows+'</sheetData></worksheet>');
  });
  return office("xl/workbook.xml","excel",files,ov);
}
const slideW=12192000,slideH=6858000;
const group='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const pns=' xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+REL.slice(0,-1)+'"';
const colorMap='accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"';
function ppt(doc){
  const files={},ov=[["ppt/presentation.xml","presentationml.presentation.main"],["ppt/slideMasters/slideMaster1.xml","presentationml.slideMaster"],["ppt/slideLayouts/slideLayout1.xml","presentationml.slideLayout"],["ppt/theme/theme1.xml","theme"]];
  const shape=(id,x,y,w,h,lines,size,color,bold=false,fill=null,bullet=false)=>'<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="Text '+id+'"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="'+x+'" y="'+y+'"/><a:ext cx="'+w+'" cy="'+h+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'+(fill?'<a:solidFill><a:srgbClr val="'+fill+'"/></a:solidFill>':'<a:noFill/>')+'<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>'+(lines.length?lines:[""]).map(line=>'<a:p><a:pPr'+(bullet?' marL="350000" indent="-240000"':"")+'><a:lnSpc><a:spcPct val="112000"/></a:lnSpc><a:spcAft><a:spcPts val="1600"/></a:spcAft>'+(bullet?'<a:buChar char="•"/>':'<a:buNone/>')+'</a:pPr><a:r><a:rPr lang="en-US" sz="'+size+'" b="'+(bold?1:0)+'"><a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>'+esc(line)+'</a:t></a:r></a:p>').join("")+'</p:txBody></p:sp>';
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
    const dark=i===0,bg=dark?"18392E":"F7FAF8",fg=dark?"FFFFFF":"18392E",body=dark?"E1EEE8":"26352F";
    const shapes=shape(2,0,0,130000,slideH,[],1000,fg,false,"739C8D")+shape(3,660000,380000,10800000,480000,[doc.title],1450,dark?"CADDD5":"527267",true)+shape(4,660000,1000000,10800000,1160000,[s.title],3600,fg,true)+shape(5,780000,2430000,10500000,3600000,s.bullets,2200,body,false,null,true)+shape(6,10700000,6420000,900000,300000,[String(i+1)+" / "+doc.slides.length],1200,dark?"CADDD5":"527267");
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
  const pages=[];let cmds=[],y=730;
  const normal=fontWriter(regular,regularGlyphs),heavy=fontWriter(boldFont,boldGlyphs);
  const face=b=>b?heavy:normal;
  const text=(v,x,ty,size=11,bold=false,color="0.15 0.21 0.18")=>cmds.push("BT "+color+" rg /"+(bold?"F2":"F1")+" "+size+" Tf 1 0 0 1 "+x+" "+ty+" Tm "+face(bold).encode(printable(v))+" Tj ET");
  const finish=()=>{text("My AI  |  "+(pages.length+1),46,34,9,false,"0.35 0.43 0.40");pages.push(cmds.join("\n"));cmds=[];y=730;};
  const need=h=>{if(y-h<65)finish();};
  const lines=(v,size=11,bold=false)=>{for(const line of wrap(v,520,size,face(bold))){need(size+6);text(line,46,y,size,bold,bold?"0.12 0.34 0.27":undefined);y-=size+6;}};
  lines(doc.title,24,true);y-=14;
  if(pdfHasUnsupportedCharacters(doc)){
    lines("Font notice: unsupported characters are shown as [U+XXXX] codes. The original text is preserved in the chat preview and Word download.",10,false);y-=10;
  }
  for(const s of doc.sections){
    if(s.heading){need(45);lines(s.heading,15,true);y-=5;}
    for(const p of s.paragraphs){lines(p);y-=8;}
    if(s.table){
      const cols=s.table.headers.length,w=520/cols;let first=true;
      for(const row of [s.table.headers,...s.table.rows]){
        const wrapped=row.map(v=>wrap(v,w-12,9,face(first)));
        let offset=0,max=Math.max(...wrapped.map(v=>v.length));
        while(offset<max){need(20);const n=Math.min(max-offset,Math.floor((y-69)/13));if(n<=0){finish();continue;}const h=n*13+7;
          cmds.push((first?"0.89 0.94 0.91":"0.96 0.97 0.96")+" rg 46 "+(y-h+11)+" 520 "+h+" re f");
          wrapped.forEach((col,j)=>col.slice(offset,offset+n).forEach((v,k)=>text(v,52+j*w,y-k*13,9,first)));
          y-=h;offset+=n;
        }first=false;
      }y-=10;
    }
    y-=10;
  }
  if(cmds.length)finish();
  const objects=["",""];
  const add=o=>{objects.push(o);return objects.length;};
  const stream=(body,extra="")=>"<< /Length "+body.length+" "+extra+" >>\nstream\n"+body+"\nendstream";
  const normalId=normal.embed(add,stream),boldId=heavy.embed(add,stream);
  const pageIds=pages.map(p=>{
    const content=add(stream(p));
    return add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 "+normalId+" 0 R /F2 "+boldId+" 0 R >> >> /Contents "+content+" 0 R >>");
  });
  objects[0]="<< /Type /Catalog /Pages 2 0 R >>";
  objects[1]="<< /Type /Pages /Kids ["+pageIds.map(id=>id+" 0 R").join(" ")+"] /Count "+pages.length+" >>";
  let out="%PDF-1.4\n",offsets=[0];objects.forEach((o,i)=>{offsets.push(out.length);out+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});
  const xref=out.length;out+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(o=>String(o).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";return utf8.encode(out);
}
export function generateDocument(raw){const doc=validateDocument(raw);return ({pdf,docx:word,xlsx:excel,pptx:ppt})[doc.format](doc);}
if(typeof window!=="undefined")window.DocumentArtifacts=Object.freeze({formats,mimeTypes,validateDocument,documentCommand,documentPrompt,documentFilename,generateDocument,pdfHasUnsupportedCharacters});
