import test from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { probe, fixtureUrl } from "./probe.mjs"
import { signedDelivery, signingKey } from "../src/events.ts"

const key = Buffer.alloc(32,7)
const delivery = {mode:"webhook",url:fixtureUrl}
const identity = {name:"teledot.message.received",arguments:{},delivery}
const sub = {...identity,delivery:{...delivery,secret:"whsec_"+key.toString("base64")}}
const response = data => ({name:"teledot_reply",arguments:data})
function receiver({headers:h,body}) {
  const id = h["webhook-id"]
  const sig = createHmac("sha256",key).update([id,h["webhook-timestamp"],body].join(".")).digest("base64")
  assert.equal(h["webhook-signature"],"v1,"+sig)
  assert.equal(h["x-mcp-subscription-id"],"sub_fixture")
  const event = JSON.parse(body)
  if (event.type === "verification") return {ok:true,challenge:event.challenge}
  assert.equal(event.eventId,id)
  assert.equal(event.name,identity.name)
  return {ok:true}
}
test("signed receipt and correlated tool reply are independent",async()=>{
  const {call,emit} = probe("owner",receiver)
  assert.equal((await call("owner","events/list")).events[0].name,identity.name)
  assert.equal((await call("owner","tools/list")).tools[0].name,"teledot_reply")
  await call("owner","events/subscribe",sub)
  const a = await emit(), b = await emit()
  assert.deepEqual(a.status(),{received:true,reply:undefined})
  await assert.rejects(call("other","tools/call",response(a.data)),/forbidden/)
  await assert.rejects(call("owner","tools/call",response({...a.data,request_id:"unknown"})),/invalid_reply/)
  for(const item of [b,b,a]) await call("owner","tools/call",response(item.data))
  assert.equal(a.status().reply,a.data.text)
  assert.equal(b.status().reply,b.data.text)
  await assert.rejects(call("owner","tools/call",response({...a.data,text:"changed"})),/conflict/)
})
test("deny failed challenge and foreign callbacks",async()=>{
  const {call,emit} = probe("owner",()=>({ok:true,challenge:"wrong"}))
  await assert.rejects(call("owner","events/subscribe",sub),/verification_failed/)
  await assert.rejects(call("owner","events/subscribe",{...sub,delivery:{...sub.delivery,url:"https://other.invalid"}}),/invalid_subscription/)
  await assert.rejects(emit(),/inactive/)
})
test("refresh, expiry, idempotent revocation",async()=>{
  let t = 0
  const {call,emit} = probe("owner",receiver,()=>t)
  const first = await call("owner","events/subscribe",{...sub,ttlMs:100})
  t = 80
  assert.equal((await call("owner","events/subscribe",{...sub,ttlMs:100})).id,first.id)
  t = 101
  await emit()
  t = 180
  await assert.rejects(emit(),/inactive/)
  await call("owner","events/subscribe",sub)
  for(let i=0;i<2;i++) await call("owner","events/unsubscribe",identity)
  await assert.rejects(emit(),/inactive/)
})
test("revocation wins over in-flight verification",async()=>{
  const {call,emit} = probe("owner",receiver)
  const pending = call("owner","events/subscribe",sub)
  await call("owner","events/unsubscribe",identity)
  await assert.rejects(pending,/verification_failed/)
  await assert.rejects(emit(),/inactive/)
})
test("reject malformed keys and oversized UTF-8 envelope",async()=>{
  await assert.rejects(signingKey("whsec_AA=="),/invalid_secret/)
  const k = await signingKey(sub.delivery.secret)
  await assert.rejects(signedDelivery(k,"sub","id",{text:"я".repeat(131072)},0),/oversize/)
})
