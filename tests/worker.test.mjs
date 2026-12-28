import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {build} from "esbuild"
import {Miniflare,Response} from "miniflare"
import {createHash,randomBytes,createHmac} from "node:crypto"

test("Worker OAuth + D1 + signed synthetic event + correlated reply",async t=>{
  const origin="https://teledot.example.org"
  const redirect="https://chatgpt.com/connector/oauth/fixture"
  const owner=randomBytes(32).toString("hex")
  const key=randomBytes(32)
  let data, oversizedChallenge=false, verificationCalls=0
  const bundle=await build({entryPoints:["src/worker.ts"],external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  const mf=new Miniflare({
    modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],
    ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1001",simple:{limit:100,period:60}}},kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    bindings:{ORIGIN:origin,OWNER_KEY:owner,REDIRECT_URI:redirect,
      STORAGE_KEY:randomBytes(32).toString("base64"),CALLBACK_ORIGIN:"https://fixture.openai.com"},
    outboundService:async req=>{
      assert.equal(req.url,"https://fixture.openai.com/test")
      const body=await req.text(),h=req.headers
      const mac=createHmac("sha256",key).update([h.get("webhook-id"),h.get("webhook-timestamp"),body].join(".")).digest("base64")
      assert.equal(h.get("webhook-signature"),"v1,"+mac)
      const event=JSON.parse(body)
      if(event.type==="verification"){verificationCalls++;return Response.json({challenge:event.challenge,padding:oversizedChallenge?"x".repeat(4096):""})}
      data=event.data
      return Response.json({})
    }
  })
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  await db.exec(readFileSync("migrations/0001_probe.sql","utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const send=(path,init={})=>mf.dispatchFetch(origin+path,{redirect:"manual",...init})
  const json=(path,payload,headers={})=>send(path,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(payload)})
  assert.equal((await send("/probe")).status,403)
  assert.equal((await json("/api",{})).status,401)
  assert.equal((await json("/mcp",{})).status,404)
  assert.equal((await (await send("/.well-known/oauth-protected-resource/api")).json()).resource,origin+"/api")
  assert.equal((await json("/register",{client_name:"Fixture",redirect_uris:["https://other.invalid/callback"],token_endpoint_auth_method:"none"})).status,400)
  assert.equal((await json("/register",{client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"client_secret_basic"})).status,400)
  assert.equal((await send("/register",{method:"POST",body:"x".repeat(262145),headers:{"content-type":"application/json"}})).status,413)
  const client=await json("/register",{client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})
  assert.equal(client.status,201)
  const {client_id}=await client.json()
  const verifier=randomBytes(48).toString("base64url")
  const args={client_id,redirect_uri:redirect,resource:origin+"/api"}
  const authorization={...args,response_type:"code",scope:"probe",state:"abc",
    code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}
  const wrongAudience=await send("/authorize?"+new URLSearchParams({...authorization,resource:origin+"/other"}))
  assert.notEqual(wrongAudience.status,200)
  const page=await send("/authorize?"+new URLSearchParams(authorization))
  assert.equal(page.status,200)
  const handle=(await page.text()).match(/name="handle" value="([^"]+)"/)[1]
  const consent=await send("/authorize",{method:"POST",headers:{origin,cookie:page.headers.get("set-cookie").split(";")[0]},
    body:new URLSearchParams({handle,key:owner,decision:"approve"})})
  assert.equal(consent.status,302)
  const code=new URL(consent.headers.get("location")).searchParams.get("code")
  const deniedToken=await send("/token",{method:"POST",body:new URLSearchParams({...args,resource:origin+"/other",code,code_verifier:verifier,grant_type:"authorization_code"})})
  assert.equal(deniedToken.status,400)
  const token=await send("/token",{method:"POST",body:new URLSearchParams({...args,code,code_verifier:verifier,grant_type:"authorization_code"})})
  assert.equal(token.status,200)
  const auth={authorization:"Bearer "+(await token.json()).access_token}
  const call=async(method,params={})=>{
    const r=await json("/api",{jsonrpc:"2.0",id:1,method,params},auth)
    assert.equal(r.status,200)
    return r.json()
  }
  const name=(await call("events/list")).result.events[0].name
  const identity={name,arguments:{},delivery:{mode:"webhook",url:"https://fixture.openai.com/test"}}
  const subscribe={...identity,delivery:{...identity.delivery,secret:"whsec_"+key.toString("base64")}}
  assert.ok((await call("events/subscribe",{...subscribe,delivery:{...subscribe.delivery,url:"https://other.invalid"}})).error)
  oversizedChallenge=true
  assert.ok((await call("events/subscribe",subscribe)).error)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM subscriptions").first()).n,0)
  assert.equal(verificationCalls,1)
  oversizedChallenge=false
  assert.ok((await call("events/subscribe",subscribe)).result?.id)
  assert.equal((await send("/api",{method:"POST",body:"x".repeat(262145),headers:{...auth,"content-type":"application/json"}})).status,413)
  const headers={authorization:"Bearer "+owner}
  const result=await (await send("/probe",{method:"POST",headers})).json()
  assert.equal(result.received,true)
  const status=async()=> (await send("/probe?id="+result.id,{headers})).json()
  assert.deepEqual(await status(),{received:1,replied:0})
  assert.equal((await call("tools/call",{name:"teledot_reply",arguments:data})).result.isError,false)
  assert.deepEqual(await status(),{received:1,replied:1})
  await call("events/unsubscribe",identity)
  assert.equal((await send("/probe",{method:"POST",headers})).status,409)
})


test("Unconfigured probe and unavailable admission leave discovery inert",async t=>{
  const origin="https://teledot.example.org"
  const bundle=await build({entryPoints:["src/worker.ts"],external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    bindings:{ORIGIN:origin,OWNER_KEY:randomBytes(32).toString("hex"),REDIRECT_URI:"https://chatgpt.com/connector/oauth/fixture"},
    outboundService:async()=>{throw Error("unexpected outbound")}})
  t.after(()=>mf.dispose())
  assert.equal((await mf.dispatchFetch(origin+"/.well-known/oauth-protected-resource/api")).status,200)
  assert.equal((await mf.dispatchFetch(origin+"/api",{method:"POST",body:"{}"})).status,401)
  assert.equal((await mf.dispatchFetch(origin+"/register",{method:"POST",body:"{}"})).status,503)
  assert.equal((await mf.dispatchFetch(origin+"/authorize")).status,503)
  assert.equal((await mf.dispatchFetch(origin+"/token",{method:"POST",body:""})).status,503)
  const kv=await mf.getKVNamespace("OAUTH_KV")
  assert.equal((await kv.list()).keys.length,0)
})

test("Native admission denies excess DCR before registration storage",async t=>{
  const origin="https://teledot.example.org", redirect="https://chatgpt.com/connector/oauth/fixture"
  const bundle=await build({entryPoints:["src/worker.ts"],external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1002",simple:{limit:1,period:60}}},
    bindings:{ORIGIN:origin,OWNER_KEY:randomBytes(32).toString("hex"),REDIRECT_URI:redirect},
    outboundService:async()=>{throw Error("unexpected outbound")}})
  t.after(()=>mf.dispose())
  const register=()=>mf.dispatchFetch(origin+"/register",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})})
  assert.equal((await register()).status,201)
  const kv=await mf.getKVNamespace("OAUTH_KV")
  const previous=(await kv.list()).keys.map(x=>x.name).sort()
  assert.equal((await register()).status,429)
  assert.deepEqual((await kv.list()).keys.map(x=>x.name).sort(),previous)
})
