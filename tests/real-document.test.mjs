import test from "node:test"
import assert from "node:assert/strict"
import {DOCUMENT_MAX_BYTES,DOCUMENT_TEXT_MAX_BYTES,selectDocument,validOwnerDocument,documentText} from "../src/document-contract.ts"
import {fetchPrivateDocument,readExactDocumentBody,documentResponse,createDocumentAdmission} from "../src/real-document.ts"
import {createHash} from "node:crypto"
import {inspectTelegram} from "../src/ingress.ts"
const token="12345:"+"x".repeat(32),owner=67890,secret="z".repeat(32),config={token,botId:12345,ownerId:owner,webhookSecret:secret}
const bytes=new TextEncoder().encode("synthetic log\n🦆"),id="a1234567-1234-4234-8234-123456789abc"
const raw={file_id:"fixture_file",file_unique_id:"fixture_unique",file_size:bytes.length,file_name:"résumé.log",mime_type:"text/plain"}
const doc=selectDocument(raw)
const response=(over={})=>Response.json({ok:true,result:{file_id:"fixture_alias",file_unique_id:doc.fileUniqueId,file_path:"documents/file.log",file_size:doc.bytes,...over}})
const download=(data=bytes,headers={"content-type":"application/octet-stream","content-length":String(data.length)})=>new Response(data,{headers})
test("Document metadata and explicit bounded input",()=>{
  assert.deepEqual(doc,{fileId:raw.file_id,fileUniqueId:raw.file_unique_id,bytes:raw.file_size,filename:raw.file_name,mimeType:raw.mime_type})
  for(const v of [null,[],{},...[-1,0,1.5,NaN,Infinity,DOCUMENT_MAX_BYTES+1,"1",undefined].map(file_size=>({...raw,file_size})),...['../x','x/y','x\\y','.', '..','x\0y','x\u202ey',' '.repeat(2),'x'.repeat(256)].map(file_name=>({...raw,file_name})),...['bad','text/html; charset=utf-8','https://bad','a'.repeat(128),null].map(mime_type=>({...raw,mime_type}))])assert.equal(selectDocument(v),null)
  for(const n of [1,DOCUMENT_MAX_BYTES-1,DOCUMENT_MAX_BYTES])assert.ok(selectDocument({...raw,file_size:n}))
  assert.deepEqual(selectDocument({...raw,file_name:undefined,mime_type:undefined}),{...doc,filename:"document",mimeType:"application/octet-stream"})
  assert.equal(selectDocument({...raw,mime_type:"TEXT/PLAIN"}).mimeType,"text/plain")
  assert.equal(validOwnerDocument({...doc,unexpected:true}),false)
  assert.ok(documentText('synthetic caption',doc).includes('epops_read_document'));assert.ok(!documentText('',doc).includes(raw.file_id));assert.ok(documentText('caption',null).includes('unavailable'))
})
test("Owner-only document ingress, optional caption, fallback, compatibility",async()=>{
 const payload={update_id:1,message:{chat:{type:"private",id:owner},from:{id:owner,is_bot:false},message_id:7,caption:"synthetic caption",document:raw}}
 const call=(value,enable=true,header=secret)=>inspectTelegram(new Request("https://fixture.invalid/telegram",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":header},body:JSON.stringify(value)}),owner,secret,true,12345,true,true,enable)
 const accepted=await call(payload);assert.deepEqual(accepted.message.document,doc);assert.ok(accepted.message.text.includes("synthetic caption"));assert.equal((await call(payload,false)).status,204);assert.equal((await call(payload,true,"wrong")).status,403)
 for(const field of [{chat:{type:"group",id:owner}},{from:{id:owner+1,is_bot:false}},{forward_origin:{}},{business_connection_id:"x"},{is_topic_message:true}])assert.equal((await call({...payload,message:{...payload.message,...field}})).status,204)
 for(const field of [{document:{...raw,file_size:DOCUMENT_MAX_BYTES+1}},{media_group_id:"group"}]){const r=await call({...payload,message:{...payload.message,...field}});assert.equal(r.message.document,undefined);assert.ok(r.message.text.includes("unavailable"))}
 assert.equal((await call({...payload,message:{...payload.message,caption:"x".repeat(1025)}})).status,400)
 const escaped=await call({...payload,message:{...payload.message,caption:"\0".repeat(1024)}});assert.ok(escaped.message.document);assert.ok(escaped.message.text.includes("\\u0000"))
})
test("Private provider calls fixed, metadata verified, exact bytes and inert output",async()=>{
 let calls=[];const send=async(url,init)=>{calls.push(url);assert.equal(init.redirect,"manual");assert.ok(init.signal);if(calls.length===1){assert.equal(url,`https://api.telegram.org/bot${token}/getFile`);assert.deepEqual(JSON.parse(init.body),{file_id:raw.file_id});return response()}assert.equal(url,`https://api.telegram.org/file/bot${token}/documents/file.log`);return download()}
 let checked=0;const out=await fetchPrivateDocument(config,doc,id,async()=>{checked++;return true},send);assert.equal(checked,3);assert.equal(calls.length,2);assert.equal(out.kind,"text");assert.equal(out.content[1].type,"text");assert.equal(out.content[1].text,new TextDecoder().decode(bytes));assert.ok(out.content[0].text.includes(doc.filename));assert.ok(!JSON.stringify(out).includes(token));
 calls=[];const binary=await fetchPrivateDocument(config,{...doc,filename:"fixture.bin",mimeType:"application/octet-stream"},id,async()=>true,send);const result=await documentResponse({id:1,jsonrpc:"2.0"},binary,()=>{},Date.now()+10000).json();assert.deepEqual(result.result.content[1],{type:"resource",resource:{uri:`epops:document:${id}`,mimeType:"application/octet-stream",blob:Buffer.from(bytes).toString("base64")}})
})
test("Documents reject wrong metadata, path, byte lengths, content, redirects, authorization and network ambiguity",async()=>{
 const malformed=[()=>response({file_unique_id:"other"}),()=>response({file_size:doc.bytes+1}),...['../x','/absolute','documents/%2f','documents/x?y','documents/./x','https://evil.invalid/x'].map(file_path=>()=>response({file_path})),()=>new Response('',{status:302,headers:{location:'https://evil.invalid'}}),()=>new Response('garbage',{headers:{'content-type':'application/json'}}),()=>new Response('x'.repeat(65537),{headers:{'content-type':'application/json'}})]
 for(const make of malformed){let n=0;assert.equal(await fetchPrivateDocument(config,doc,id,async()=>true,async()=>{n++;return make()}),null);assert.equal(n,1)}
 const badDownload=[()=>new Response('',{status:302}),()=>new Response('',{status:429}),()=>download(bytes,{"content-type":"image/png"}),()=>download(bytes,{"content-type":"application/octet-stream","content-length":"1"}),()=>download(bytes.slice(1)),()=>download(new Uint8Array(doc.bytes+1),{"content-type":"application/octet-stream"}),()=>{throw Error('timeout')}]
 for(const make of badDownload){let n=0;assert.equal(await fetchPrivateDocument(config,doc,id,async()=>true,async()=>++n===1?response():make()),null);assert.equal(n,2)}
 for(const stop of [1,2,3]){let n=0,a=0;assert.equal(await fetchPrivateDocument(config,doc,id,async()=>++a<stop,async()=>++n===1?response():download()),null);assert.equal(n,stop-1)}
})

const mib=1024*1024
function fixtureStream(size,fill=0x5a){let sent=0;return new ReadableStream({pull(c){if(sent===size){c.close();return}const length=Math.min(size-sent,32771);c.enqueue(new Uint8Array(length).fill(fill));sent+=length}})}
const digest=data=>createHash("sha256").update(data).digest("hex")
test("Exact body capacity, boundary rejection and abort without extra accumulation",async()=>{
 for(const size of [1,DOCUMENT_TEXT_MAX_BYTES-1,DOCUMENT_TEXT_MAX_BYTES,DOCUMENT_TEXT_MAX_BYTES+1,5*mib,10*mib,DOCUMENT_MAX_BYTES-1,DOCUMENT_MAX_BYTES]){
  const data=await readExactDocumentBody(new Response(fixtureStream(size)),size);assert.equal(data?.length,size);assert.equal(digest(data),digest(Buffer.alloc(size,0x5a)))
 }
 for(const size of [0,-1,DOCUMENT_MAX_BYTES+1,Infinity,1.5])assert.equal(await readExactDocumentBody(new Response(fixtureStream(1)),size),null)
 assert.equal(await readExactDocumentBody(new Response(fixtureStream(1)),2),null)
 let cancelled=false;const excess=new ReadableStream({pull(c){c.enqueue(new Uint8Array(2))},cancel(){cancelled=true}})
 assert.equal(await readExactDocumentBody(new Response(excess),1),null);assert.equal(cancelled,true)
})
test("Binary JSON stream is exact across chunk/padding boundaries, releases on drain, cancel and expiry",async()=>{
 const admission=createDocumentAdmission(),base={id:1,jsonrpc:"2.0"};const make=size=>({kind:"binary",summary:{type:"text",text:"synthetic"},uri:`epops:document:${id}`,data:new Uint8Array(size).fill(0x5a)})
 for(const size of [1,2,3,24575,24576,24577,5*mib,10*mib,DOCUMENT_MAX_BYTES]){
  const release=admission.acquire();assert.ok(release);assert.equal(admission.acquire(),null)
  const r=documentResponse(base,make(size),release,Date.now()+60000);assert.equal(r.headers.get("cache-control"),"no-store");const body=await r.json();const decoded=Buffer.from(body.result.content[1].resource.blob,"base64");assert.equal(decoded.length,size);assert.equal(digest(decoded),digest(Buffer.alloc(size,0x5a)));assert.equal(body.result.content[1].resource.blob.length,4*Math.ceil(size/3));assert.equal(body.id,1);assert.equal(body.result.isError,false)
 }
 const lease=admission.acquire();assert.ok(lease);const cancelled=documentResponse(base,make(10*mib),lease,Date.now()+60000);const reader=cancelled.body.getReader();await reader.read();assert.equal(admission.acquire(),null);await reader.cancel();const next=admission.acquire();assert.ok(next);next()
 let now=100;const expiredLease=admission.acquire();const expired=documentResponse(base,make(10*mib),expiredLease,101,()=>now);now=101;await assert.rejects(expired.json());const after=admission.acquire();assert.ok(after);after()
})
test("Recognized UTF-8 larger than direct text cap remains binary; exact size not silently truncated",async()=>{
 for(const size of [DOCUMENT_TEXT_MAX_BYTES,DOCUMENT_TEXT_MAX_BYTES+1]){
  const d={...doc,bytes:size};let n=0;const out=await fetchPrivateDocument(config,d,id,async()=>true,async()=>++n===1?response({file_size:size}):new Response(fixtureStream(size),{headers:{"content-type":"application/octet-stream"}}));assert.equal(out.kind,size===DOCUMENT_TEXT_MAX_BYTES?"text":"binary");if(out.kind==="text")assert.equal(out.content[1].text.length,size);else assert.equal(out.data.length,size)
 }
})
