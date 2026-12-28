export const CAPTURE_SLOT = "probe:callback-origin:v1"
export const CAPTURE_TTL_SECONDS = 600

type CallbackMode = {
  CALLBACK_CAPTURE_ENABLED?: string
  CALLBACK_DELIVERY_ENABLED?: string
  CALLBACK_ORIGIN?: string
  STORAGE_KEY?: string
}
const off=(value:unknown)=>value===undefined||value==="false"
export function callbackMode(env: CallbackMode): "capture" | "delivery" | "disabled" {
  if(env.CALLBACK_CAPTURE_ENABLED==="true" && off(env.CALLBACK_DELIVERY_ENABLED) && !env.CALLBACK_ORIGIN && !env.STORAGE_KEY) return "capture"
  if(env.CALLBACK_DELIVERY_ENABLED==="true" && off(env.CALLBACK_CAPTURE_ENABLED) && env.CALLBACK_ORIGIN && env.STORAGE_KEY) return "delivery"
  return "disabled"
}

/** This is only a provider origin syntax check, not DNS validation or outbound
 * authority. The owner must review the exact observed canonical origin. */
export function providerOrigin(value:unknown):string|null {
  if(typeof value!=="string"||value.length<1||value.length>4096||value.trim()!==value||/[\\\x00-\x20\x7f]/.test(value))return null
  try{
    const u=new URL(value),host=u.hostname
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||host.length>253||
       !host.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return null
    if(!["openai.com","chatgpt.com"].some(domain=>host===domain||host.endsWith("."+domain)))return null
    return u.origin
  }catch{return null}
}

/** One expiring origin-only slot. KV is eventually consistent, not a CAS;
 * under concurrent requests the stored value is an observation to review,
 * never automatic authority. Never extend or overwrite a visible observation. */
export async function captureProviderOrigin(kv:KVNamespace|undefined,origin:string):Promise<void>{
  if(!kv||providerOrigin(origin)!==origin)throw Error("callback")
  const existing=await kv.get(CAPTURE_SLOT)
  if(existing===null)await kv.put(CAPTURE_SLOT,origin,{expirationTtl:CAPTURE_TTL_SECONDS})
}
