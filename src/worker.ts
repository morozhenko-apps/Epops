import { AuthorizationError, OAuthProvider, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider"
import { rpc, probe, type Settings } from "./transport.ts"
import { BodyLimitError, boundedRequest } from "./bounded-body.ts"
import { CHATGPT_REDIRECT, exactAuthorization, exactAuthorizationLocation } from "./oauth-contract.ts"

type Env = Settings & {
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: OAuthHelpers
  ORIGIN: string
  REDIRECT_URI: string
  OWNER_KEY: string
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
    if(!exactAuthorization(auth,env.ORIGIN)) return fail(403)
    const details = await oauth.describeConsent(auth)
    const consent = await oauth.beginConsent(auth)
    const escape = (s:string)=>s.replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";")
    consent.headers.set("Content-Type","text/html; charset=utf-8")
    consent.headers.set("Cache-Control","no-store")
    consent.headers.set("Referrer-Policy","strict-origin")
    return new Response(`<!doctype html><title>Epops access</title>
      <h1>Connect Epops to chatgpt.com?</h1>
      <p>Unverified client name: ${escape(details.clientName)}. Requested scopes: ${escape(details.scope.join(", "))}.</p>
      <p>Allow synthetic event subscriptions and replies. Only continue if you initiated this connection.</p>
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
  const approved=await oauth.approveConsent(req,handle,{scope:["probe"]})
  if(!exactAuthorization(approved.request,env.ORIGIN))return fail(403)
  const {redirectTo}=await oauth.completeAuthorization({request:approved.request,
    userId:"owner",metadata:{},scope:approved.request.scope,props:{role:"owner"}})
  if(!exactAuthorizationLocation(redirectTo,env.ORIGIN,approved.request.state,"code"))return fail(403)
  approved.headers.set("Location",redirectTo)
  return new Response(null,{status:302,headers:approved.headers})
}
async function mcp(req:Request,env:Env) {
  if(req.method!=="POST") return fail(405)
  if(!req.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return fail(415)
  const msg = await req.json<any>()
  if(msg?.jsonrpc!=="2.0" || typeof msg.method!=="string") return fail(400)
  if(msg.id===undefined) return msg.method.startsWith("notifications/")?fail(202):fail(400)
  const base={id:msg.id,jsonrpc:"2.0"}
  try {
    return Response.json({...base,result:await rpc(env,msg.method,msg.params??{})})
  } catch(e) {
    const reason = e instanceof Error ? e.message : ""
    const error = reason==="callback" ? {code:-32015,message:"Callback verification failed",data:{reason:"challenge_failed"}} :
      reason==="method" ? {code:-32601,message:"Method not found"} :
      {code:-32602,message:"Request rejected"}
    return Response.json({...base,error})
  }
}
export default {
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
      const provider = new OAuthProvider<Env>({
        apiRoute:"/api",authorizeEndpoint:"/authorize",tokenEndpoint:"/token",
        clientRegistrationEndpoint:"/register", clientRegistrationTTL:3600,
        clientRegistrationCallback({clientMetadata}){
          const redirects=clientMetadata.redirect_uris
          if(!Array.isArray(redirects)||redirects.length!==1||redirects[0]!==env.REDIRECT_URI||
             clientMetadata.token_endpoint_auth_method!=="none") return {code:"invalid_client_metadata"}
        },
        scopesSupported:["probe"],requiredScopes:["probe"],
        resourceMetadata:{resource:env.ORIGIN+"/api",authorization_servers:[env.ORIGIN]},
        apiHandler:{async fetch(request,bindings,context){
          const verified = context as unknown as {props?:{role:string},auth?:{scope:string[],audience:string,userId?:string}}
          if(new URL(request.url).pathname!=="/api" || verified.props?.role!=="owner" ||
            !verified.auth?.scope.includes("probe") || verified.auth.audience!==bindings.ORIGIN+"/api" ||
            verified.auth.userId!=="owner") return fail(403)
          const denied=await admission(bindings,"mcp")
          if(denied) return denied
          return mcp(await boundedRequest(request),bindings)
        }},
        defaultHandler:{async fetch(request,bindings){
          return new URL(request.url).pathname==="/authorize"?authorize(request,bindings):fail(404)
        }}
      })
      return await provider.fetch(req,env,ctx)
    } catch(e) {return fail(e instanceof BodyLimitError?413:400)}
  }
}
