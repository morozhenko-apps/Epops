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
