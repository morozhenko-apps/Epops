import test from "node:test"
import assert from "node:assert/strict"
import {build} from "esbuild"
import {Miniflare} from "miniflare"
import {createHash,randomBytes} from "node:crypto"

const DCR_TTL=90*24*60*60
test("Actual provider DCR lifetime survives one-hour token expiry, renews only on successful exchange",async t=>{
  const origin="https://epops.example.org",redirect="https://chatgpt.com/connector_platform_oauth_redirect"
  const owner=randomBytes(32).toString("hex")
  // Only this isolated test isolate uses a controlled provider wall clock.
  // Local KV expiration metadata remains real and is checked independently.
  const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
    import worker from "./src/worker.ts";
    let clock=Date.now();Date.now=()=>clock;
    export default {async fetch(req,env,ctx){
      const path=new URL(req.url).pathname;
      if(path==="/__fixture/advance"){clock+=Number(await req.text());return new Response(null,{status:204})}
      return worker.fetch(req,env,ctx);
    }}`},external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1007",simple:{limit:100,period:60}}},
    bindings:{ORIGIN:origin,OWNER_KEY:owner,REDIRECT_URI:redirect},
    outboundService:async()=>{throw Error("unexpected outbound")}})
  t.after(()=>mf.dispose())
  const kv=await mf.getKVNamespace("OAUTH_KV")
  const send=(path,init={})=>mf.dispatchFetch(origin+path,{redirect:"manual",...init})
  const json=(path,payload,headers={})=>send(path,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(payload)})
  const register=async()=>{
    const r=await json("/register",{client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})
    assert.equal(r.status,201);return (await r.json()).client_id
  }
  const registrationStart=Math.floor(Date.now()/1000)
  const client=await register(),unused=await register()
  const registrationEnd=Math.ceil(Date.now()/1000)
  const key=id=>"client:"+id
  const get=id=>kv.get(key(id),"json")
  const expiration=async id=>{
    const listed=await kv.list({prefix:key(id)});const row=listed.keys.find(k=>k.name===key(id))
    assert.ok(row);assert.ok(Number.isSafeInteger(row.expiration));return row.expiration
  }
  const original=await get(client),unusedOriginal=await get(unused)
  for(const record of [original,unusedOriginal])assert.equal(record.registrationExpiresAt-record.registrationDate,DCR_TTL)
  // Actual KV stores a finite absolute TTL; physical test time is not rewound.
  const unusedExpiration=await expiration(unused)
  for(const expiry of [unusedExpiration,await expiration(client)]){
    assert.ok(expiry>=registrationStart+DCR_TTL-1 && expiry<=registrationEnd+DCR_TTL+1)
  }
  const verifier=randomBytes(48).toString("base64url"),params={client_id:client,redirect_uri:redirect,resource:origin+"/api",
    response_type:"code",scope:"probe",state:"fixture",code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier).digest("base64url")}
  const page=await send("/authorize?"+new URLSearchParams(params));assert.equal(page.status,200)
  const handle=(await page.text()).match(/name="handle" value="([^"]+)"/)[1]
  const consent=await send("/authorize",{method:"POST",headers:{origin,cookie:page.headers.get("set-cookie").split(";")[0]},
    body:new URLSearchParams({handle,key:owner,decision:"approve"})});assert.equal(consent.status,302)
  const code=new URL(consent.headers.get("Location")).searchParams.get("code")
  const issued=await send("/token",{method:"POST",body:new URLSearchParams({client_id:client,redirect_uri:redirect,resource:origin+"/api",
    code,code_verifier:verifier,grant_type:"authorization_code"})});assert.equal(issued.status,200)
  const token=await issued.json();assert.equal(token.expires_in,3600)
  assert.equal((await get(client)).registrationExpiresAt,original.registrationExpiresAt)
  const call=async access=>json("/api",{jsonrpc:"2.0",id:1,method:"ping"},{authorization:"Bearer "+access})
  assert.equal((await call(token.access_token)).status,200)
  assert.equal((await send("/__fixture/advance",{method:"POST",body:"3601000"})).status,204)
  assert.equal((await call(token.access_token)).status,401)
  assert.ok(await get(client));assert.ok(await expiration(client)>original.registrationDate+3601)
  const refresh=async(id,value)=>send("/token",{method:"POST",body:new URLSearchParams({client_id:id,grant_type:"refresh_token",
    refresh_token:value,resource:origin+"/api",scope:"probe"})})
  const refreshed=await refresh(client,token.refresh_token);assert.equal(refreshed.status,200)
  const next=await refreshed.json();assert.equal((await call(next.access_token)).status,200)
  const denied=await refresh(unused,"synthetic-invalid-refresh-token");assert.equal(denied.status,400)
  assert.deepEqual(await get(unused),unusedOriginal);assert.equal(await expiration(unused),unusedExpiration)
  // Age only the isolated client fixture's expiry stamp to exercise the
  // pinned provider's actual successful-exchange sliding-renewal path.
  const preceding=await get(client),fakeNow=original.registrationDate+3601
  await kv.put(key(client),JSON.stringify({...preceding,registrationExpiresAt:fakeNow+60}),{expirationTtl:60})
  const renewalStart=Math.floor(Date.now()/1000)
  const renewed=await refresh(client,next.refresh_token);assert.equal(renewed.status,200)
  const renewalEnd=Math.ceil(Date.now()/1000)
  const latest=await renewed.json(),renewedRecord=await get(client)
  assert.ok(renewedRecord.registrationExpiresAt>=fakeNow+DCR_TTL-2)
  assert.ok(renewedRecord.registrationExpiresAt<=fakeNow+DCR_TTL+2)
  const renewedExpiration=await expiration(client)
  assert.ok(renewedExpiration>=renewalStart+DCR_TTL-1&&renewedExpiration<=renewalEnd+DCR_TTL+1)
  // A finite registration record remains after revoking its grant, but no
  // longer provides protected-resource authority without fresh consent.
  const metadata=await (await send("/.well-known/oauth-authorization-server")).json()
  const revoked=await send(new URL(metadata.revocation_endpoint).pathname,{method:"POST",
    body:new URLSearchParams({client_id:client,token:latest.refresh_token,token_type_hint:"refresh_token"})})
  assert.equal(revoked.status,200)
  assert.equal((await call(latest.access_token)).status,401)
  assert.ok(await get(client))
})
