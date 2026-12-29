import {EPOPS_VERSION} from "./version.ts"
import { catalog, fields, eventName, replyName, signingKey, signedDelivery } from "./events.ts"
import { boundedBody, CHALLENGE_LIMIT } from "./bounded-body.ts"
import { assertPublicCallbackDns } from "./public-callback-dns.ts"
import { callbackMode, captureProviderOrigin, providerOrigin } from "./callback-origin.ts"

export type Settings = {
  DB: D1Database
  STORAGE_KEY: string
  CALLBACK_ORIGIN: string
  CALLBACK_CAPTURE_ENABLED?: string
  CALLBACK_DELIVERY_ENABLED?: string
  OAUTH_KV?: KVNamespace
}
type Row = { id:string, sealed:string, expires:number }
type Target = { url:string, secret:string, previous?:string, rotateUntil?:number }
const bytes = (s:string) => new TextEncoder().encode(s)
const encode = (a:ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(a)))
const decode = (s:string) => Uint8Array.from(atob(s),c=>c.charCodeAt(0))
const uuid = () => crypto.randomUUID()
const keyFor = (env:Settings) => crypto.subtle.importKey("raw",decode(env.STORAGE_KEY),"AES-GCM",false,["encrypt","decrypt"])
async function seal(env:Settings,id:string,target:Target) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:bytes(id)},
    await keyFor(env),bytes(JSON.stringify(target)))
  return encode(iv.buffer)+"."+encode(data)
}
async function open(env:Settings,row:Row):Promise<Target> {
  const [iv,data] = row.sealed.split(".")
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    {name:"AES-GCM",iv:decode(iv),additionalData:bytes(row.id)},await keyFor(env),decode(data))))
}
function check(env:Settings,dest:string) {
  const origin=providerOrigin(dest)
  if (callbackMode(env)!=="delivery"||!origin||origin!==env.CALLBACK_ORIGIN)throw Error("callback_denied")
}
async function post(env:Settings,target:Target,id:string,eventId:string,value:object) {
  check(env,target.url)
  const now = Date.now()
  const packet = await signedDelivery(await signingKey(target.secret),id,eventId,value,now)
  if (target.previous && now < (target.rotateUntil ?? 0)) {
    const old = await signedDelivery(await signingKey(target.previous),id,eventId,value,now)
    packet.headers["webhook-signature"] += " "+old.headers["webhook-signature"]
  }
  await assertPublicCallbackDns(env.CALLBACK_ORIGIN)
  return fetch(target.url,{method:"POST",...packet,redirect:"manual",signal:AbortSignal.timeout(8000)})
}
const versions = ["2025-03-26","2025-06-18","2025-11-25"]
export async function rpc(env:Settings,method:string,p:any) {
  switch(method) {
    case "initialize": return {protocolVersion:versions.includes(p.protocolVersion)?p.protocolVersion:versions.at(-1),
      capabilities:{events:{},tools:{}},serverInfo:{name:"epops",version:EPOPS_VERSION}}
    case "ping": return {}
    case "events/list": return {events:[catalog]}
    case "tools/list": return {tools:[{name:replyName,description:"Echo a pending synthetic probe marker.",inputSchema:fields}]}
    case "tools/call": {
      if(callbackMode(env)!=="delivery")throw Error("invalid")
      const a = p.arguments
      if(p.name!==replyName || typeof a?.request_id!=="string" || typeof a.text!=="string" ||
          Object.keys(a).length!==2) throw Error("invalid")
      const result = await env.DB.prepare(
        "UPDATE probes SET replied=1 WHERE id=? AND marker=? AND expires>? AND sub IN (SELECT id FROM subscriptions WHERE expires>?)"
      ).bind(a.request_id,a.text,Date.now(),Date.now()).run()
      return {isError:!result.meta.changes,content:[{type:"text",text:result.meta.changes?"accepted":"unknown or expired probe"}]}
    }
    case "events/subscribe":
    case "events/unsubscribe": break
    default: throw Error("method")
  }
  const d = p.delivery
  if(p.name!==eventName || JSON.stringify(p.arguments??{})!=="{}" ||
    d?.mode!=="webhook" || typeof d.url!=="string" || d.url.length>4096) throw Error("invalid")
  if(callbackMode(env)==="capture"&&method==="events/subscribe"){
    const origin=providerOrigin(d.url)
    if(!origin)throw Error("invalid")
    await signingKey(d.secret) // Validate format, never persist the signing material.
    await captureProviderOrigin(env.OAUTH_KV,origin)
    throw Error("callback") // No verification or active subscription occurred.
  }
  check(env,d.url)
  // One owner and one event with no filters per isolated deployment.
  const id = encode(await crypto.subtle.digest("SHA-256",bytes(d.url))).replaceAll("/","_").replaceAll("+","-").replaceAll("=","")
  if(method==="events/unsubscribe"){
    await env.DB.prepare("DELETE FROM subscriptions WHERE id=?").bind(id).run()
    return {}
  }
  const ttl = p.ttlMs ?? 3600000
  if(!Number.isSafeInteger(ttl)||ttl<=0) throw Error("invalid")
  const old = await env.DB.prepare("SELECT * FROM subscriptions WHERE id=?").bind(id).first<Row>()
  const target:Target = {url:d.url,secret:d.secret}
  if(old && old.expires>Date.now()){
    const last = await open(env,old)
    if(last.secret!==target.secret) Object.assign(target,{previous:last.secret,rotateUntil:Date.now()+60000})
    else if((last.rotateUntil??0)>Date.now()) Object.assign(target,last)
  }
  const challenge = uuid()
  try {
    const res = await post(env,target,id,uuid(),{type:"verification",challenge})
    if(!res.ok) throw Error()
    const value = JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(await boundedBody(res,CHALLENGE_LIMIT))).challenge
    if(typeof value!=="string" || bytes(value).length!==challenge.length ||
      !crypto.subtle.timingSafeEqual(bytes(value),bytes(challenge))) throw Error()
  } catch {throw Error("callback")}
  const until = Date.now()+Math.min(ttl,3600000)
  const encrypted = await seal(env,id,target)
  const result = old
    ? await env.DB.prepare("UPDATE subscriptions SET sealed=?,expires=? WHERE id=? AND sealed=?").bind(encrypted,until,id,old.sealed).run()
    : await env.DB.prepare("INSERT OR IGNORE INTO subscriptions VALUES(?,?,?)").bind(id,encrypted,until).run()
  if(!result.meta.changes) throw Error("concurrent")
  return {id,refreshBefore:new Date(until).toISOString(),cursor:null,truncated:false}
}

export async function probe(env:Settings) {
  if(callbackMode(env)!=="delivery")return new Response(null,{status:503,headers:{"Cache-Control":"no-store"}})
  const now = Date.now()
  await env.DB.batch(["probes","subscriptions"].map(table=>env.DB.prepare("DELETE FROM "+table+" WHERE expires<=?").bind(now)))
  const rows = await env.DB.prepare("SELECT * FROM subscriptions WHERE expires>? LIMIT 2").bind(now).all<Row>()
  if(rows.results.length!==1) return Response.json({active:rows.results.length},{status:409})
  const row = rows.results[0], id=uuid(), marker=uuid(), eventId=uuid()
  const target = await open(env,row)
  await env.DB.prepare("INSERT INTO probes(id,marker,expires,sub) VALUES(?,?,?,?)").bind(id,marker,now+600000,row.id).run()
  const event = {eventId,name:eventName,timestamp:new Date(now).toISOString(),data:{request_id:id,text:marker},cursor:null}
  const result = await post(env,target,row.id,eventId,event)
  await result.body?.cancel()
  if(result.ok) await env.DB.prepare("UPDATE probes SET received=1 WHERE id=?").bind(id).run()
  if(result.status===410) await env.DB.prepare("DELETE FROM subscriptions WHERE id=? AND sealed=?").bind(row.id,row.sealed).run()
  return Response.json({id,received:result.ok,status:result.status})
}
