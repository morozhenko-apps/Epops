import {createDocumentAdmission,type DocumentAdmission} from "./real-document.ts"
import { DOCUMENT_TOOL } from "./document-contract.ts"
import { AuthorizationError, OAuthProvider, getOAuthApi, type OAuthProviderOptions, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider"
import { rpc, probe, type Settings } from "./transport.ts"
import {realFeatureEnabled,type RealFeatureSettings} from "./real-features.ts"
import { telegramIngress, maintainRealMessages, replyRealMessage, readPrivatePhoto, readPrivateDocument, notifyRealOwner } from "./real-runtime.ts"
import { NOTIFY_TOOL } from "./notification-contract.ts"
import { PHOTO_TOOL } from "./photo-contract.ts"
import { realRpc } from "./real-subscription.ts"
import { exactOwnerScope, PROBE_SUBJECT, MESSAGE_SUBJECT, verifiedMessageGrant, type MessageGrant } from "./message-scope.ts"
import { BodyLimitError, boundedRequest } from "./bounded-body.ts"
import { CHATGPT_REDIRECT, exactAuthorization, exactAuthorizationLocation } from "./oauth-contract.ts"

type Env = Settings & RealFeatureSettings & {
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: OAuthHelpers
  ORIGIN: string
  REDIRECT_URI: string
  OWNER_KEY: string
  REAL_STORAGE_KEY?: string
  TELEGRAM_BOT_TOKEN?: string
  TELEGRAM_OWNER_ID?: string
  TELEGRAM_WEBHOOK_SECRET?: string
  PROBE_ADMISSION_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> }
}
const fail = (status:number) => new Response(null,{status,headers:{"Cache-Control":"no-store"}})
function pairingConfigured(env:Env) {
  if (typeof env.OWNER_KEY!=="string" || !/^[a-f0-9]{64}$/.test(env.OWNER_KEY)) return false
  return env.REDIRECT_URI===CHATGPT_REDIRECT
}
async function admission(env:Env,key:string):Promise<Response|null> {
  if (!pairingConfigured(env) || typeof env.PROBE_ADMISSION_LIMIT?.limit!=="function") return fail(503)
  try {
    const result=await env.PROBE_ADMISSION_LIMIT.limit({key})
    return result?.success===true?null:fail(result?.success===false?429:503)
  } catch { return fail(503) }
}
function matches(env:Env,value:unknown) {
  if(typeof value!=="string" || !pairingConfigured(env)) return false
  const encode = (s:string)=>new TextEncoder().encode(s)
  const a=encode(env.OWNER_KEY), b=encode(value)
  return a.length===b.length && crypto.subtle.timingSafeEqual(a,b)
}
async function authorize(req:Request,env:Env) {
  const oauth = env.OAUTH_PROVIDER
  if(req.method==="GET"){
    let auth:AuthRequest
    try { auth=await oauth.parseAuthRequest(req) }
    catch (error) {
      if(error instanceof AuthorizationError && error.redirectUri===CHATGPT_REDIRECT && error.issuer===env.ORIGIN &&
        exactAuthorizationLocation(error.redirectTo,env.ORIGIN,error.state,"error"))
        return new Response(null,{status:302,headers:{Location:error.redirectTo!,"Cache-Control":"no-store"}})
      return fail(400)
    }
    const scope=exactOwnerScope(auth.scope,realFeatureEnabled(env,"message"))
    if(!exactAuthorization(auth,env.ORIGIN)||!scope) return fail(403)
    const details = await oauth.describeConsent(auth)
    const consent = await oauth.beginConsent(auth)
    const escape = (s:string)=>s.replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";")
    consent.headers.set("Content-Type","text/html; charset=utf-8")
    consent.headers.set("Cache-Control","no-store")
    consent.headers.set("Referrer-Policy","strict-origin")
    return new Response(`<!doctype html><title>Epops access</title>
      <h1>Connect Epops to chatgpt.com?</h1>
      <p>Unverified client name: ${escape(details.clientName)}. Requested scopes: ${escape(details.scope.join(", "))}.</p>
      <p>${scope==="message"?"Allow private owner message subscriptions and replies.":"Allow synthetic event subscriptions and replies."} Only continue if you initiated this connection.</p>
      <form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}">
      <label>Owner key <input type="password" name="key" autocomplete="off"></label>
      <button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></form>`,
      {headers:consent.headers})
  }
  if(req.method!=="POST" || req.headers.get("Origin")!==env.ORIGIN) return fail(403)
  const form = await req.formData()
  const handle = String(form.get("handle"))
  if(form.get("decision")!=="approve"){
    const denied=await oauth.denyConsent(req,handle)
    if(!exactAuthorization(denied.request,env.ORIGIN)||!exactAuthorizationLocation(denied.headers.get("Location"),env.ORIGIN,denied.request.state,"error"))return fail(403)
    return new Response(null,{status:302,headers:denied.headers})
  }
  if(!matches(env,form.get("key"))) return fail(403)
  const approved=await oauth.approveConsent(req,handle)
  const scope=exactOwnerScope(approved.request.scope,realFeatureEnabled(env,"message"))
  if(!exactAuthorization(approved.request,env.ORIGIN)||!scope)return fail(403)
  const {redirectTo}=await oauth.completeAuthorization({request:approved.request,
    userId:scope==="message"?MESSAGE_SUBJECT:PROBE_SUBJECT,metadata:{},scope:[scope],
    props:scope==="message"?{role:"owner",scope:"message"}:{role:"owner"}})
  if(!exactAuthorizationLocation(redirectTo,env.ORIGIN,approved.request.state,"code"))return fail(403)
  approved.headers.set("Location",redirectTo)
  return new Response(null,{status:302,headers:approved.headers})
}
async function mcp(req:Request,env:Env,documentAdmission:DocumentAdmission,grant?:MessageGrant,clock=Date.now) {
  if(req.method!=="POST") return fail(405)
  if(!req.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return fail(415)
  const msg = await req.json<any>()
  if(msg?.jsonrpc!=="2.0" || typeof msg.method!=="string") return fail(400)
  if(msg.id===undefined) return msg.method.startsWith("notifications/")?fail(202):fail(400)
  const base={id:msg.id,jsonrpc:"2.0"}
  try {
    if(grant&&msg.method==="tools/call"&&msg.params?.name===NOTIFY_TOOL){
      const denied=await admission(env,"notify")
      if(denied)return denied
      return Response.json({...base,result:await notifyRealOwner(env,grant,msg.params,clock)})
    }
    if(grant&&msg.method==="tools/call"&&msg.params?.name===DOCUMENT_TOOL)return await readPrivateDocument(env,grant,msg.params,base,documentAdmission,clock)
    return Response.json({...base,result:await (grant?(msg.method==="tools/call"?(msg.params?.name===PHOTO_TOOL?readPrivatePhoto(env,grant,msg.params,clock):replyRealMessage(env,grant,msg.params??{},clock)):realRpc(env,grant,msg.method,msg.params??{})):rpc(env,msg.method,msg.params??{}))})
  } catch(e) {
    const reason = e instanceof Error ? e.message : ""
    const error = reason==="callback" ? {code:-32015,message:"Callback verification failed",data:{reason:"challenge_failed"}} :
      reason==="method" ? {code:-32601,message:"Method not found"} :
      {code:-32602,message:"Request rejected"}
    return Response.json({...base,error})
  }
}
function providerOptions(env:Env,documentAdmission:DocumentAdmission,clock=Date.now):OAuthProviderOptions<Env>{
  return {
    apiRoute:"/api",authorizeEndpoint:"/authorize",tokenEndpoint:"/token",
    clientRegistrationEndpoint:"/register", clientRegistrationTTL:90*24*60*60,
    clientRegistrationCallback({clientMetadata}){
      const redirects=clientMetadata.redirect_uris
      if(!Array.isArray(redirects)||redirects.length!==1||redirects[0]!==env.REDIRECT_URI||
         clientMetadata.token_endpoint_auth_method!=="none") return {code:"invalid_client_metadata"}
    },
    scopesSupported:realFeatureEnabled(env,"message")?["probe","message"]:["probe"],
    ...(realFeatureEnabled(env,"message")?{}:{requiredScopes:["probe"]}),
    resourceMetadata:{resource:env.ORIGIN+"/api",authorization_servers:[env.ORIGIN]},
    apiHandler:{async fetch(request,bindings,context){
      const verified = context as unknown as {props?:{role:string,scope?:string},auth?:{scope:string[],audience:string,userId?:string,token?:string,clientId?:string}}
      const scope=exactOwnerScope(verified.auth?.scope,realFeatureEnabled(bindings,"message"))
      if(new URL(request.url).pathname!=="/api"||verified.props?.role!=="owner"||!scope||
        verified.auth?.audience!==bindings.ORIGIN+"/api"||
        verified.auth.userId!==(scope==="message"?MESSAGE_SUBJECT:PROBE_SUBJECT))return fail(403)
      const denied=await admission(bindings,"mcp")
      if(denied)return denied
      if(scope==="message"){
        if(verified.props.scope!=="message")return fail(403)
        const grant=await verifiedMessageGrant(bindings.OAUTH_PROVIDER,verified.auth,bindings.ORIGIN)
        if(!grant)return fail(403)
        return mcp(await boundedRequest(request),bindings,documentAdmission,grant,clock)
  }
      return mcp(await boundedRequest(request),bindings,documentAdmission)
    }},
    defaultHandler:{async fetch(request,bindings){
      return new URL(request.url).pathname==="/authorize"?authorize(request,bindings):fail(404)
    }}
  }
}
export function createWorker(clock=Date.now,albumWait?:(ms:number)=>Promise<void>){
  const documentAdmission=createDocumentAdmission()
  return {
  async scheduled(_controller:ScheduledController,env:Env,ctx:ExecutionContext){
    const helpers=getOAuthApi(providerOptions(env,documentAdmission,clock),env)
    ctx.waitUntil(maintainRealMessages({...env,OAUTH_PROVIDER:helpers},clock))
  },
  async fetch(req:Request,env:Env,ctx:ExecutionContext) {
    try {
      const url=new URL(req.url)
      if(url.origin!==env.ORIGIN || url.protocol!=="https:") return fail(403)
      if(["/register","/authorize","/token"].includes(url.pathname)){
        const denied=await admission(env,url.pathname)
        if(denied) return denied
        req=await boundedRequest(req)
      }
      if(url.pathname==="/probe"){
        const token=req.headers.get("Authorization")
        if(!token?.startsWith("Bearer ") || !matches(env,token.slice(7))) return fail(403)
        const denied=await admission(env,"probe")
        if(denied) return denied
        if(req.method==="POST") return await probe(env)
        if(req.method!=="GET") return fail(405)
        const row=await env.DB.prepare("SELECT received,replied FROM probes WHERE id=? AND expires>?")
          .bind(url.searchParams.get("id"),Date.now()).first()
        return row?Response.json(row,{headers:{"Cache-Control":"no-store"}}):fail(404)
      }
      if(url.pathname==="/telegram"){
        const helpers=getOAuthApi(providerOptions(env,documentAdmission,clock),env)
        return telegramIngress(req,{...env,OAUTH_PROVIDER:helpers},ctx,clock,albumWait)
      }
      const provider=new OAuthProvider<Env>(providerOptions(env,documentAdmission,clock))
      return await provider.fetch(req,env,ctx)
    } catch(e) {return fail(e instanceof BodyLimitError?413:400)}
  }
  }
}
export default createWorker()
