import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateDocument,parseDocument,documentMessages,documentCommand,documentPrompt,documentFilename,generateDocument,pdfHasUnsupportedCharacters,workbookValues} from "./document-artifacts.mjs";
const report={title:"Solar & savings",sections:[{heading:"Summary",paragraphs:["A sample report — no fabricated numbers."],table:{headers:["Item","Cost"],rows:[["Panel",400]]}}]};
const sheet={title:"Sample budget",sheets:[{name:"Budget",rows:[["Item","Amount"],["Panel",400],["Labor",100],["Total",{formula:"SUM(B2:B3)"}],["Literal","=HYPERLINK(\n\"https://example.org\")"]]}]};
const deck={title:"Solar plan",slides:[{title:"Overview",bullets:["Measure demand","Compare options"]},{title:"Next steps",bullets:["Request quotes"]}]};
function unzipStored(bytes){
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out={},decoder=new TextDecoder();
  let i=0;while(data.getUint32(i,true)===0x04034b50){const n=data.getUint16(i+26,true),extra=data.getUint16(i+28,true),length=data.getUint32(i+18,true),name=decoder.decode(bytes.slice(i+30,i+30+n)),start=i+30+n+extra;out[name]=decoder.decode(bytes.slice(start,start+length));i=start+length;}
  assert.equal(data.getUint32(i,true),0x02014b50);return out;
}
test("Only explicit menu, slash or clear natural document requests select a format",()=>{
  assert.equal(documentCommand("document-xlsx","budget"),"xlsx");
  assert.equal(documentCommand("auto","/pptx AI slides"),"pptx");
  assert.equal(documentCommand("auto","Generate a PDF report about renewable energy"),"pdf");
  assert.equal(documentCommand("auto","Create an Excel workbook for my budget"),"xlsx");
  assert.equal(documentCommand("auto","What is a PDF?"),"");
  assert.equal(documentCommand("auto","Create a PDF parser in Python"),"");
  assert.equal(documentCommand("search","/docx draft"),"");
  assert.equal(documentPrompt("/docx write a report"),"write a report");
});
test("Draft parser only accepts one bounded JSON object matching the requested format",()=>{
  assert.deepEqual(parseDocument(JSON.stringify(report),"docx"),{format:"docx",...report});
  assert.deepEqual(parseDocument("\x60\x60\x60json\n"+JSON.stringify(report)+"\n\x60\x60\x60","pdf"),{format:"pdf",...report});
  for(const v of ["<script>alert(1)</script>","{}","x"+JSON.stringify(report),JSON.stringify({...report,format:"xlsx"}),JSON.stringify({...report,title:"X".repeat(101)})])assert.throws(()=>parseDocument(v,"pdf"));
  assert.throws(()=>validateDocument({...report,format:"pdf",sections:[{heading:"bad",paragraphs:[],table:{headers:["a","b"],rows:[[1]]}}]}));
  assert.throws(()=>documentMessages("exe","run it"));
  assert.throws(()=>documentMessages("pdf","a".repeat(8001)));
  assert.equal(documentMessages("pptx","test").length,2);
  assert.equal(documentMessages("pptx","test")[1].content,"test");
});
function pdfExtract(pdf){
  // Read the app's explicit ToUnicode CMaps, not the compressed embedded font.
  const maps=[...pdf.matchAll(/begincmap\n([\s\S]*?)endcmap/g)].map(match=>{
    const map=new Map();for(const block of match[1].matchAll(/beginbfchar\n([\s\S]*?)endbfchar/g)){
      for(const [,cid,value] of block[1].matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)){
        map.set(cid,String.fromCharCode(...value.match(/.{4}/g).map(v=>parseInt(v,16))));
      }
    }return map;
  });
  return [...pdf.matchAll(/\/F([12]) \d+ Tf [^\n]*?<([0-9A-F]*)> Tj ET/g)].map(([,face,hex])=>(hex.match(/.{4}/g)||[]).map(cid=>maps[Number(face)-1].get(cid)).join("")).join("\n");
}
test("PDF embeds fonts, maps selectable Unicode text and has exact cross-reference offsets",()=>{
  const bytes=generateDocument({...report,format:"pdf"}),pdf=new TextDecoder().decode(bytes);
  assert.match(pdf,/^%PDF-1.4/);assert.match(pdfExtract(pdf),/Solar & savings/);assert.match(pdf,/xref/);
  const offset=Number(pdf.match(/startxref\n(\d+)/)[1]);assert.equal(pdf.slice(offset,offset+4),"xref");
  assert.match(pdf,/\/Identity-H/);assert.match(pdf,/\/FontFile2/);assert.match(pdf,/\/ToUnicode/);
  const refs=pdf.slice(offset).match(/\d{10} 00000 n/g);
  refs.forEach((ref,i)=>assert.equal(pdf.slice(Number(ref.slice(0,10)),Number(ref.slice(0,10))+String(i+1).length+6),(i+1)+" 0 obj"));
  const more=generateDocument({format:"pdf",title:"Long report",sections:Array.from({length:7},()=>({heading:"Section",paragraphs:Array.from({length:5},()=>"Long text. ".repeat(94))}))});
  assert.ok(Number(new TextDecoder().decode(more).match(/\/Count (\d+)/)[1])>1);
});
test("PDF keeps common model punctuation, mathematical symbols, currency and emoji selectable",()=>{
  const text="AI → ML → LLMs: non‑breaking hyphen, ≥ ≤ ≈ ∑ α β ₹ € • ✓ ± × ÷ H₂O x² Café naïve 😀";
  const doc={format:"pdf",title:"AI • ML",sections:[{heading:"Examples",paragraphs:[text],table:{headers:["Amount","Accuracy"],rows:[["₹ 100","≥ 95%"]]}}]};
  assert.equal(pdfHasUnsupportedCharacters(doc),false);
  const extracted=pdfExtract(new TextDecoder().decode(generateDocument(doc))).replace(/\n/g," ");
  assert.ok(extracted.includes(text));assert.ok(extracted.includes("₹ 100"));assert.ok(extracted.includes("≥ 95%"));
});
test("Unsupported glyphs do not abort PDF generation and original Word output is preserved",()=>{
  const doc={...report,format:"pdf",title:"ગુજરાતી 中文"};
  assert.equal(pdfHasUnsupportedCharacters(doc),true);
  const extracted=pdfExtract(new TextDecoder().decode(generateDocument(doc)));
  assert.match(extracted,/\[U\+0A97\]/);assert.match(extracted,/Font notice/);
  const original=unzipStored(generateDocument({...doc,format:"docx"}));
  assert.match(original["word/document.xml"],/ગુજરાતી 中文/);
  const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.match(html,/Download Word instead/);
  const server=readFileSync(new URL("./server.js",import.meta.url),"utf8");
  assert.match(server,/\/vendor\/pdf-font-data\.mjs/);
});
test("Word package contains formatted heading styles, safe XML, genuine table cells",()=>{
  const files=unzipStored(generateDocument({...report,format:"docx"}));assert.ok(files["[Content_Types].xml"]);
  assert.match(files["word/document.xml"],/Solar &amp; savings/);assert.match(files["word/document.xml"],/<w:tbl>/);assert.match(files["word/styles.xml"],/Heading1/);
  assert.ok(!files["word/document.xml"].includes("<script>"));
});
test("Excel workbook exports typed numeric cells, explicit safe formulas, and literal strings",()=>{
  const files=unzipStored(generateDocument({...sheet,format:"xlsx"}));
  const xml=files["xl/worksheets/sheet1.xml"];
  assert.match(xml,/<c r="B2" s="\d+"><v>400<\/v>/);assert.match(xml,/<f>SUM\(B2:B3\)<\/f>/);assert.match(xml,/t="inlineStr"><is><t xml:space="preserve">=HYPERLINK/);
  assert.match(xml,/state="frozen"/);assert.ok(files["xl/styles.xml"]);
  for(const formula of ["HYPERLINK(A1)","SUM(B2:B100)","SUM(B2:B4)","SUM(B4:B4)","SUM(B3:B2)","SUM('Other'!A1:A2)"])assert.throws(()=>validateDocument({...sheet,format:"xlsx",sheets:[{name:"X",rows:[["a","b"],["x",1],["y",2],["z",{formula}]]}]}));
  assert.throws(()=>validateDocument({format:"xlsx",title:"x",sheets:[{name:"A",rows:[[1]]},{name:"a",rows:[[2]]}]}));
});
test("Twenty-order workbook supports real row profits and cross-sheet summary totals",()=>{
  const raw={title:"Sample sales dashboard",format:"xlsx",sheets:[
    {name:"Solar Orders",rows:[["Customer","Capacity (kW)","Revenue","Cost","Profit"],...Array.from({length:20},(_,i)=>["Customer "+(i+1),5+i,100000+i*1000,75000+i*500,{formula:"=C"+(i+2)+"-D"+(i+2)}])]},
    {name:"Summary",rows:[["Metric","Amount"],["Total revenue",{formula:"SUM('Solar Orders'!C2:C21)"}],["Total cost",{formula:"SUM('Solar Orders'!D2:D21)"}],["Total profit",{formula:"SUM('Solar Orders'!E2:E21)"}],["Margin",{formula:"(B2-B3)/B2"}],["Order count",{formula:"COUNT('Solar Orders'!C2:C21)"}]]}
  ]};
  const valid=parseDocument(JSON.stringify(raw),"xlsx");
  assert.equal(valid.sheets[0].rows.length,21);
  assert.equal(valid.sheets[0].rows[20][4].formula,"C21-D21");
  const files=unzipStored(generateDocument(valid));
  assert.match(files["xl/worksheets/sheet1.xml"],/<f>C21-D21<\/f>/);
  assert.ok(files["xl/worksheets/sheet2.xml"].includes("SUM(&apos;Solar Orders&apos;!E2:E21)"));
  assert.match(files["xl/worksheets/sheet2.xml"],/<f>\(B2-B3\)\/B2<\/f>/);
});
test("Safe formulas permit absolute references and quoted sheet names but reject injected and cyclic expressions",()=>{
  const workbook=formula=>({title:"Math",format:"xlsx",sheets:[{name:"A's data",rows:[["x", "y"],[8,2],["Result",{formula}]]},{name:"Summary",rows:[["Value",{formula:"'A''s data'!B3"}]]}]});
  assert.equal(validateDocument(workbook(" ( $A$2 - B2 ) * 2 ")).sheets[0].rows[2][1].formula,"($A$2-B2)*2");
  for(const formula of ["B3","Summary!B1","SUM(B2:B3)","'Wrong'!A1","SUM(B1:B100)","A101","M1","SUM(B2:B1)","WEBSERVICE(A2)","HYPERLINK(A2)","'https://x/[file.xlsx]Sheet'!A1","[file.xlsx]Sheet!A1","A2;B2","SUM(A2:B2)+cmd|'/C'!A1","A2%","A2^2","A2+B2 trailing","SUM(1,2)"])assert.throws(()=>validateDocument(workbook(formula)),formula);
  assert.throws(()=>validateDocument({title:"Cycle",format:"xlsx",sheets:[{name:"Sheet",rows:[[{formula:"B1"},{formula:"A1"}]]}]}));
});
test("Workbook numeric repair preserves leading-zero identifiers and caches correct totals",()=>{
  const raw={format:"xlsx",title:"Orders",sheets:[
    {name:"Orders",rows:[["Order ID","Capacity (kW)","Revenue","Cost","Profit"],["001","5","12000","8000",{formula:"C2-D2"}],["002","8",19000,13000,{formula:"C3-D3"}]]},
    {name:"Summary",rows:[["Metric","Value"],["Total capacity",{formula:"SUM(Orders!B2:B3)"}],["Total profit",{formula:"SUM(Orders!E2:E3)"}],["Orders",{formula:"COUNTA(Orders!A2:A3)"}],["Margin",{formula:"B3/SUM(Orders!C2:C3)"}]]}
  ]};
  const spec=validateDocument(raw);
  assert.equal(spec.sheets[0].rows[1][0],"001");assert.equal(spec.sheets[0].rows[1][1],5);
  const values=workbookValues(spec);
  assert.deepEqual(values[0][1],["001",5,12000,8000,4000]);
  assert.deepEqual(values[1].slice(1,4).map(r=>r[1]),[13,10000,2]);
  assert.ok(Math.abs(values[1][4][1]-10000/31000)<1e-12);
  const files=unzipStored(generateDocument(spec));
  assert.match(files["xl/worksheets/sheet1.xml"],/<f>C2-D2<\/f><v>4000<\/v>/);
  assert.match(files["xl/worksheets/sheet2.xml"],/<f>SUM\(&apos;Orders&apos;!B2:B3\)<\/f><v>13<\/v>/);
  assert.match(files["xl/worksheets/sheet1.xml"],/<autoFilter ref="A1:E3"\/>/);
});
test("Formula previews and caches respect operator precedence, error types and dependency order",()=>{
  const spec={format:"xlsx",title:"Calculation",sheets:[{name:"Data",rows:[["Value","Output"],[10,{formula:"B3*2+4"}],[5,{formula:"-(A2-2*A3)+3"}],[0,{formula:"A2/A4"}],["text",{formula:"A5+1"}],["Literal",{formula:"A5"}]]}]};
  const vals=workbookValues(spec)[0];
  assert.equal(vals[1][1],10);assert.equal(vals[2][1],3);assert.equal(vals[3][1],"#DIV/0!");assert.equal(vals[4][1],"#VALUE!");assert.equal(vals[5][1],"text");
  const x=unzipStored(generateDocument(spec))["xl/worksheets/sheet1.xml"];
  assert.match(x,/t="e"><f>A2\/A4<\/f><v>#DIV\/0!<\/v>/);
  assert.match(x,/t="str"><f>A5<\/f><v>text<\/v>/);
});
test("Word native lists, repeatable table headers and A4 page settings",()=>{
  const d={format:"docx",title:"List test",sections:[{heading:"Details",paragraphs:["- First\n- Second","1. Start\n2. Finish"],table:{headers:["Name","Value"],rows:[["Test",2]]}}]};
  const files=unzipStored(generateDocument(d)),body=files["word/document.xml"];
  assert.equal((body.match(/<w:numPr>/g)||[]).length,4);assert.ok(files["word/numbering.xml"].includes('w:val="decimal"'));
  assert.match(body,/<w:tblHeader\/>/);assert.match(body,/<w:cantSplit\/>/);assert.match(body,/w:pgSz w:w="11906" w:h="16838"/);
  assert.ok(!body.includes("- First"));assert.ok(!body.includes("1. Start"));
});
test("PDF uses A4 and repeats headers on multi-page tables",()=>{
  const d={format:"pdf",title:"Long table",sections:[{heading:"Table",paragraphs:["Overview"],table:{headers:["Header A","Header B","Header C","Header D","Header E"],rows:Array.from({length:20},(_,i)=>Array.from({length:5},()=>("Long sample row "+i+" ").repeat(12).slice(0,230)))}}]};
  const pdf=new TextDecoder().decode(generateDocument(d));
  assert.match(pdf,/\/MediaBox \[0 0 595 842\]/);
  assert.ok(Number(pdf.match(/\/Count (\d+)/)[1])>1);
  assert.ok((pdfExtract(pdf).match(/Header A/g)||[]).length>1);
});
test("Document prompts require usable numeric cells and distinguish illustrative business assumptions",()=>{
  assert.match(documentMessages("xlsx","test")[0].content,/never quoted numbers/);
  assert.match(documentMessages("pptx","test")[0].content,/does not browse/);
  assert.match(documentMessages("pptx","test")[0].content,/relative future milestones/);
  const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.match(html,/api\.workbookValues\(spec\)/);
});
test("PowerPoint package contains editable slides, master, layout, theme and internal relationships",()=>{
  const files=unzipStored(generateDocument({...deck,format:"pptx"}));
  assert.match(files["ppt/slides/slide1.xml"],/Measure demand/);
  assert.match(files["ppt/slides/slide2.xml"],/Request quotes/);
  for(const name of ["ppt/slideMasters/slideMaster1.xml","ppt/slideLayouts/slideLayout1.xml","ppt/theme/theme1.xml","ppt/_rels/presentation.xml.rels"])assert.ok(files[name]);
  assert.ok(Object.values(files).every(xml=>!xml.includes('TargetMode="External"')));
  assert.equal(documentFilename({title:"../a:b",format:"pptx"}),"-a-b.pptx");
});
test("Document route is authenticated, account-bound, bounded and does not persist generated binaries",()=>{
  const server=readFileSync(new URL("./server.js",import.meta.url),"utf8"),auth=readFileSync(new URL("./auth.mjs",import.meta.url),"utf8"),html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  assert.match(server,/app\.post\("\/document", authMiddleware/);assert.match(auth,/req\.path === "\/document"/);
  assert.match(server,/documentJobs\.has\(req\.user\.id\)/);assert.match(server,/documentJobs\.delete\(req\.user\.id\)/);
  assert.match(server,/documentMessages\(format,prompt\)/);assert.match(server,/generateDocument\(document\)/);
  assert.match(html,/document:spec/);assert.match(html,/await persistChats\(\)/);assert.match(html,/if\(temporaryChat\)return;/);
  assert.match(html,/documentRequest:documentFormat/);assert.match(html,/lastUserMessage\?\.documentRequest/);
  assert.match(html,/kind:"document"/);assert.match(html,/createDocumentCard\(message\.document\)/);
  assert.match(html,/textContent=String\(text\)/);assert.match(html,/new Blob\(\[data\],\{type:api\.mimeTypes\[spec\.format\]\}\)/);
});

test("Document drafting prohibits unverified test outcomes and labels unsupported verification as pending",()=>{
  const prompt=documentMessages("pdf","Write a quality verification report")[0].content;
  assert.match(prompt,/Never invent test execution/);
  assert.match(prompt,/Not tested \/ Pending verification/);
});
