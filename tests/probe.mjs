import { timingSafeEqual } from "node:crypto"
import { catalog, fields, eventName, replyName, signingKey, signedDelivery } from "../src/events.ts"

export const fixtureUrl = "https://receiver.invalid/callback"
export function probe(owner, receive, now = Date.now) {
  if (!owner) throw Error("no_owner")
  let active, generation = 0
  const pending = new Map()
  const send = (key,id,value) => signedDelivery(key,"sub_fixture",id,value,now())
  function live() {
    if (!active || active.until <= now()) throw Error("inactive")
  }
  async function call(principal, method, p = {}) {
    if (principal !== owner) throw Error("forbidden")
    if (method === "events/list") return {events:[catalog]}
    if (method === "tools/list") return {tools:[{
      name:replyName, description:"Reply to a pending owner request.", inputSchema:fields
    }]}
    if (method === "tools/call") {
      live()
      const a = p.arguments
      if (p.name !== replyName || typeof a?.text !== "string" || !a.text.trim() ||
          Object.keys(a).length !== 2 || !pending.has(a.request_id)) throw Error("invalid_reply")
      const item = pending.get(a.request_id)
      if (item.reply !== undefined && item.reply !== a.text) throw Error("conflict")
      item.reply = a.text
      return {content:[{type:"text",text:"accepted"}]}
    }
    if (p.name !== eventName || p.delivery?.mode !== "webhook" ||
        p.delivery.url !== fixtureUrl || JSON.stringify(p.arguments) !== "{}")
      throw Error("invalid_subscription")
    if (method === "events/unsubscribe") {
      generation++
      active = undefined
      pending.clear()
      return {}
    }
    if (method !== "events/subscribe") throw Error("unknown_method")
    const ttl = p.ttlMs ?? 60000
    if (!Number.isSafeInteger(ttl) || ttl < 1) throw Error("invalid_ttl")
    const revision = ++generation
    const key = await signingKey(p.delivery.secret)
    const challenge = crypto.randomUUID()
    const result = await receive(await send(key,crypto.randomUUID(),{type:"verification",challenge}))
    if (revision !== generation || !result.ok || typeof result.challenge !== "string" ||
        Buffer.byteLength(result.challenge) !== challenge.length ||
        !timingSafeEqual(Buffer.from(result.challenge),Buffer.from(challenge)))
      throw Error("verification_failed")
    if (active && active.until <= now()) pending.clear()
    active = {key,until:now()+Math.min(ttl,60000)}
    return {id:"sub_fixture",refreshBefore:new Date(active.until).toISOString(),cursor:null,truncated:false}
  }
  async function emit() {
    live()
    const sub = active
    const data = {request_id:crypto.randomUUID(),text:crypto.randomUUID()}
    const eventId = crypto.randomUUID()
    const packet = await send(sub.key,eventId,{eventId,name:eventName,
      timestamp:new Date(now()).toISOString(),data,cursor:null})
    live()
    if (sub !== active) throw Error("changed")
    const item = {received:false,reply:undefined}
    pending.set(data.request_id,item)
    item.received = (await receive(packet)).ok
    return {data, status:()=>({...item})}
  }
  return {call,emit}
}
