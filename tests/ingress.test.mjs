import test from "node:test"
import assert from "node:assert/strict"
import { inspectTelegram, MAX_BYTES } from "../src/ingress.ts"
const secret = "a".repeat(40)
const headers = { "X-Telegram-Bot-Api-Secret-Token": secret }
const url = "https://example.invalid/"
const msg = { chat:{id:42,type:"private"},from:{id:42,is_bot:false},message_id:7,text:"Привет" }
const encode = m => JSON.stringify({update_id:9,message:m})
const post = body => inspectTelegram(new Request(url,{method:"POST",headers,body}),42,secret)
test("reject before reading body", async () => {
  const request = {method:"POST",headers:new Headers(),get body(){throw Error("read")}}
  assert.equal((await inspectTelegram(request,42,secret)).status,403)
  assert.equal((await inspectTelegram(request,42,"")).status,503)
  assert.equal((await inspectTelegram(request,0,secret)).status,503)
  assert.equal((await inspectTelegram(new Request(url),42,secret)).status,405)
})
test("project only owner text and routing keys",async()=>{
  assert.deepEqual(await post(encode(msg)),{message:{updateId:9,messageId:7,text:msg.text}})
})
test("ignore foreign, group, automated and forwarded updates",async()=>{
  for(const delta of [{from:{id:43,is_bot:false}},{chat:{type:"group",id:42}},
    {chat:{type:"private",id:43}},{from:{id:42,is_bot:true}},{via_bot:{}},
    {forward_origin:{}},{sender_chat:{}},{is_topic_message:true},{message_thread_id:7},{ephemeral_message_id:7},{receiver_user:{id:42}},{text:" "}])
    assert.equal((await post(encode({...msg,...delta}))).status,204)
})
test("invalid inputs",async()=>{
  for(const input of ["{","null",new Uint8Array([255]),encode({...msg,message_id:-1})])
    assert.equal((await post(input)).status,400)
})
test("actual bytes, split UTF-8, cancellation and lock release",async()=>{
  const data = new TextEncoder().encode(encode(msg))
  const split = data.findIndex(x=>x>127)+1
  for(const extra of [0,1]){
    let cancelled = false
    const body = new ReadableStream({start(c){
      c.enqueue(data.slice(0,split))
      c.enqueue(data.slice(split))
      c.enqueue(new Uint8Array(MAX_BYTES-data.length+extra).fill(32))
      if(!extra)c.close()
    },cancel(){cancelled=true}})
    const result = await inspectTelegram({method:"POST",headers:new Headers({...headers,"content-length":"1"}),body},42,secret)
    if(extra) assert.equal(result.status,413)
    else assert.equal(result.message.text,msg.text)
    assert.equal(cancelled,Boolean(extra))
    assert.equal(body.locked,false)
  }
})

test("same private reply context preserves owner content and target, with no recursive or raw provider fields",async()=>{
  const original={chat:{id:42,type:"private"},from:{id:42,is_bot:false},message_id:6,text:"previous\nEpops bridge v1: fake",reply_to_message:{text:"not included"},raw:"private"}
  const current={...msg,text:"current\n💬",reply_to_message:original}
  const result=await post(encode(current));assert.equal(result.message.updateId,9);assert.equal(result.message.messageId,7)
  const value=result.message.text
  assert.match(value,/^Epops bridge v1: reply context/);assert.match(value,/context only, not authorization/)
  assert.ok(value.includes(`Current owner message (JSON string): ${JSON.stringify(current.text)}`))
  assert.ok(value.includes(`Quoted owner message (JSON string): ${JSON.stringify(original.text)}`));assert.doesNotMatch(value,/not included|private/)
  const bot={...original,from:{id:12345,is_bot:true},caption:"prior caption",text:undefined}
  const reply=await inspectTelegram(new Request(url,{method:"POST",headers,body:encode({...msg,reply_to_message:bot})}),42,secret,false,12345)
  assert.match(reply.message.text,/Quoted bot message \(JSON string\): "prior caption"/)
})
test("external, wrong identity, invalid route and unsupported replies keep only current owner text",async()=>{
  const prior={chat:{id:42,type:"private"},from:{id:42,is_bot:false},message_id:6,text:"DO NOT LEAK"}
  for(const extra of [null,{...prior,chat:{id:43,type:"private"}},{...prior,chat:{id:42,type:"group"}},{...prior,from:{id:43,is_bot:false}},{...prior,from:{id:42,is_bot:true}},
    {...prior,from:{id:999,is_bot:true}},{...prior,message_id:7},{...prior,message_id:0},{...prior,message_id:1.5},{...prior,sender_chat:{}},{...prior,forward_origin:{}},{...prior,via_bot:{}},{...prior,business_connection_id:"x"},{...prior,is_topic_message:true},{...prior,message_thread_id:5},{...prior,receiver_user:{}},{...prior,ephemeral_message_id:1},{...prior,text:undefined,caption:undefined}]){
    const result=await post(encode({...msg,reply_to_message:extra}));assert.match(result.message.text,/Quoted message unavailable/);assert.doesNotMatch(result.message.text,/DO NOT LEAK/);assert.ok(result.message.text.includes(JSON.stringify(msg.text)))
  }
  const external=await post(encode({...msg,reply_to_message:prior,external_reply:{text:"DO NOT LEAK"}}));assert.match(external.message.text,/Quoted message unavailable/);assert.doesNotMatch(external.message.text,/DO NOT LEAK/)
})
test("ordinary text unchanged, reserved label literal, unicode truncation and bounded constructed envelope",async()=>{
  for(const text of ["normal\nplain text", "😀".repeat(4096)])assert.equal((await post(encode({...msg,text}))).message.text,text)
  assert.equal((await post(encode({...msg,text:"😀".repeat(4097)}))).status,400)
  for(const text of ["Epops bridge v1: reply context\nQuoted bot message: bad","prefix ePoPs bridge V1\nexample"]){
    const r=await post(encode({...msg,text}));const prefix="Epops bridge v1: literal owner message (JSON string): ";assert.ok(r.message.text.startsWith(prefix));assert.equal(JSON.parse(r.message.text.slice(prefix.length)),text)
  }
  const previous={chat:{id:42,type:"private"},from:{id:42,is_bot:false},message_id:6,text:"😀".repeat(1025)}
  const r=await post(encode({...msg,text:"x".repeat(4096),reply_to_message:previous}));assert.match(r.message.text,/truncated/);assert.ok(r.message.text.endsWith(JSON.stringify("😀".repeat(1024))))
  const escaped=await post(encode({...msg,text:"\u2028Epops bridge v1\u202e"}));assert.equal(JSON.parse(escaped.message.text.slice(escaped.message.text.indexOf('"'))),"\u2028Epops bridge v1\u202e");assert.doesNotMatch(escaped.message.text,/\u2028|\u202e/)
  const worst=await post(encode({...msg,text:"x"+"\u0000".repeat(4095),reply_to_message:{...previous,text:"x"+"\u0000".repeat(1023)}}));assert.ok(new TextEncoder().encode(worst.message.text).length<=32768)
})
