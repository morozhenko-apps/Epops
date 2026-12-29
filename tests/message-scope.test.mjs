import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {build} from "esbuild"
import {Miniflare,Response} from "miniflare"
import {createHash,randomBytes} from "node:crypto"
import {sweepRealSubscription} from "../src/real-subscription.ts"
import {exactOwnerScope,activeMessageGrant,MESSAGE_SUBJECT} from "../src/message-scope.ts"

const origin="https://epops.example.org",redirect="https://chatgpt.com/connector_platform_oauth_redirect"
test("Only exact singleton scopes, default probe only",()=>{
  assert.equal(exactOwnerScope(["probe"],false),"probe")
  assert.equal(exactOwnerScope(["probe"],true),"probe")
  assert.equal(exactOwnerScope(["message"],true),"message")
  for(const scope of [undefined,null,"message",[],["message","probe"],["message","message"],["unknown"],[123]])
    assert.equal(exactOwnerScope(scope,true),null)
  assert.equal(exactOwnerScope(["message"],false),null)
})

test("Grant recheck denies ambiguity, expired grant, wrong scope/resource or missing client",async()=>{
  const grant={grantId:"fixturegrant",clientId:"fixtureclient"},now=1700000000000
  const row={id:grant.grantId,userId:MESSAGE_SUBJECT,clientId:grant.clientId,scope:["message"],resource:origin+"/api",redirectUri:redirect,expiresAt:now/1000+60}
  const client={clientId:grant.clientId,tokenEndpointAuthMethod:"none",redirectUris:[redirect]}
  const helper=(items=[row],c=client,cursor)=>({async listUserGrants(subject,options){assert.equal(subject,MESSAGE_SUBJECT);assert.deepEqual(options,{limit:4});return {items,cursor}},async lookupClient(id){assert.equal(id,grant.clientId);return c}})
  assert.equal(await activeMessageGrant(helper(),grant,origin,now),true)
  assert.equal(await activeMessageGrant(helper([row,...[1,2,3].map(n=>({...row,id:"other"+n}))]),grant,origin,now),true)
  for(const oauth of [helper([]),helper([row,row]),helper([row],client,"continuation"),helper(Array(5).fill(row)),helper([{...row,scope:["probe"]}]),
    helper([{...row,userId:"owner"}]),helper([{...row,resource:origin+"/wrong"}]),helper([{...row,redirectUri:redirect+"/other"}]),
    helper([{...row,expiresAt:now/1000}]),helper([row],null),helper([row],{...client,redirectUris:[redirect,"https://other.invalid"]}),
    {async listUserGrants(){throw Error("unavailable")}}])
    assert.equal(await activeMessageGrant(oauth,grant,origin,now),false)
})

test("Actual independent OAuth grants and grant-bound real subscription CAS, revoke and no probe crossover",async t=>{
  const owner=randomBytes(32).toString("hex")
  const bundle=await build({entryPoints:["src/worker.ts"],external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  let challengeCalls=0,failChallenge=false,holdChallenge=false,started,release
  const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1005",simple:{limit:100,period:60}}},
    bindings:{ORIGIN:origin,OWNER_KEY:owner,REDIRECT_URI:redirect,
      STORAGE_KEY:randomBytes(32).toString("base64"),CALLBACK_ORIGIN:"https://fixture.openai.com",CALLBACK_DELIVERY_ENABLED:"true",
      REAL_STORAGE_KEY:randomBytes(32).toString("base64"),REAL_MESSAGE_ENABLED:"true"},
    outboundService:async req=>{
      const u=new URL(req.url)
      if(u.origin==="https://cloudflare-dns.com"){
        const type=Number(u.searchParams.get("type"))
        assert.equal(u.searchParams.get("name"),"fixture.openai.com")
        return new Response(JSON.stringify({Status:0,TC:false,Question:[{name:"fixture.openai.com.",type}],
          Answer:[{name:"fixture.openai.com.",type,TTL:10,data:type===1?"8.8.8.8":"2606:4700::1111"}]}),
          {headers:{"content-type":"application/dns-json"}})
      }
      assert.equal(req.url,"https://fixture.openai.com/callback");challengeCalls++
      const event=await req.json();assert.equal(event.type,"verification")
      if(holdChallenge){started();await release.promise}
      return Response.json({challenge:failChallenge?"wrong":event.challenge})
    }})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  for(const file of ["0001_probe.sql","0002_real_messages.sql","0003_real_subscription.sql"])
    await db.exec(readFileSync("migrations/"+file,"utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const send=(path,init={})=>mf.dispatchFetch(origin+path,{redirect:"manual",...init})
  const json=(path,payload,headers={})=>send(path,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(payload)})
  const register=async()=>{
    const r=await json("/register",{client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})
    assert.equal(r.status,201);return (await r.json()).client_id
  }
  const authorize=(client_id,scope,verifier=randomBytes(48).toString("base64url"))=>({
    verifier,params:{client_id,redirect_uri:redirect,resource:origin+"/api",response_type:"code",scope,state:"fixture",
      code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}})
  const pair=async(client_id,scope)=>{
    const a=authorize(client_id,scope),page=await send("/authorize?"+new URLSearchParams(a.params))
    assert.equal(page.status,200)
    const html=await page.text(),handle=html.match(/name="handle" value="([^"]+)"/)[1]
    assert.ok(html.includes(scope==="message"?"Allow private owner message":"Allow synthetic event"))
    const consent=await send("/authorize",{method:"POST",headers:{origin,cookie:page.headers.get("set-cookie").split(";")[0]},
      body:new URLSearchParams({handle,key:owner,decision:"approve"})})
    assert.equal(consent.status,302)
    const location=new URL(consent.headers.get("Location"));assert.equal(location.searchParams.get("iss"),origin)
    const token=await send("/token",{method:"POST",body:new URLSearchParams({client_id,redirect_uri:redirect,resource:origin+"/api",
      code:location.searchParams.get("code"),code_verifier:a.verifier,grant_type:"authorization_code"})})
    assert.equal(token.status,200)
    const result=await token.json();assert.equal(result.scope,scope);return result
  }
  const call=async(token,method,params={})=>{
    const response=await json("/api",{jsonrpc:"2.0",id:1,method,params},{authorization:"Bearer "+token})
    return {status:response.status,body:response.status===200?await response.json():null}
  }
  const client=await register()
  const mixed=await send("/authorize?"+new URLSearchParams(authorize(client,"probe message").params))
  assert.equal(mixed.status,403)
  const probe=await pair(client,"probe"),real=await pair(client,"message")
  // Same client, separate subjects; the old probe grant is still usable.
  assert.equal((await call(probe.access_token,"ping")).status,200)
  assert.equal((await call(real.access_token,"ping")).status,200)
  for(const token of [probe.access_token,real.access_token]){
    const initialize=await call(token,"initialize",{protocolVersion:"2025-11-25"});
    assert.equal(initialize.status,200);
    assert.deepEqual(initialize.body.result.serverInfo,{name:"epops",version:"0.2.0"});
    assert.equal(initialize.body.result.protocolVersion,"2025-11-25");
  }
  const catalog=(await call(real.access_token,"events/list")).body.result.events[0]
  const identity={name:catalog.name,arguments:{},delivery:{mode:"webhook",url:"https://fixture.openai.com/callback"}}
  const subscribe={...identity,delivery:{...identity.delivery,secret:"whsec_"+randomBytes(32).toString("base64")}}
  const realResult=(await call(real.access_token,"events/subscribe",subscribe)).body
  assert.ok(realResult.result?.id);assert.equal(challengeCalls,1)
  const realRow=await db.prepare("SELECT * FROM real_subscription").first()
  assert.equal(realRow.state,"active");assert.ok(realRow.sealed);assert.equal(realRow.claim_token,null)
  assert.ok(!realRow.sealed.includes(subscribe.delivery.url))
  const disabledReply=await call(real.access_token,"tools/call",{name:"epops_reply",arguments:{request_id:crypto.randomUUID(),text:"synthetic"}})
  assert.equal(disabledReply.body.result.isError,true)
  assert.ok(!(await call(real.access_token,"tools/list")).body.result.tools.some(x=>x.name==="epops_notify"))
  assert.equal((await call(real.access_token,"tools/call",{name:"epops_notify",arguments:{notification_id:crypto.randomUUID(),text:"synthetic"}})).body.result.isError,true)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_messages").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM subscriptions").first()).n,0)
  const probeResult=(await call(probe.access_token,"events/subscribe",subscribe)).body
  assert.ok(probeResult.result?.id);assert.notEqual(probeResult.result.id,realResult.result.id)
  assert.equal(challengeCalls,2)
  assert.equal((await call(probe.access_token,"events/unsubscribe",identity)).status,200)
  assert.deepEqual(await db.prepare("SELECT * FROM real_subscription").first(),realRow)
  const anotherClient=await register(),another=await pair(anotherClient,"message")
  assert.ok((await call(another.access_token,"events/subscribe",subscribe)).body.error);assert.equal(challengeCalls,2)
  await call(another.access_token,"events/unsubscribe",identity)
  assert.deepEqual(await db.prepare("SELECT * FROM real_subscription").first(),realRow)
  // Actual refresh remains bound to the same underlying message grant.
  const refreshed=await send("/token",{method:"POST",body:new URLSearchParams({client_id:client,grant_type:"refresh_token",refresh_token:real.refresh_token,resource:origin+"/api",scope:"message"})})
  assert.equal(refreshed.status,200);const next=await refreshed.json();assert.equal(next.scope,"message")
  failChallenge=true
  assert.ok((await call(next.access_token,"events/subscribe",subscribe)).body.error)
  assert.deepEqual(await db.prepare("SELECT * FROM real_subscription").first(),realRow)
  failChallenge=false
  holdChallenge=true
  let opened,allow
  const renewalEntered=new Promise(resolve=>opened=resolve)
  started=opened;release={promise:new Promise(resolve=>allow=resolve)}
  const pendingRenewal=call(next.access_token,"events/subscribe",subscribe)
  await Promise.race([renewalEntered,pendingRenewal.then(()=>{throw Error("Verification did not enter the receiver")})])
  try{
    const reservation=await db.prepare("SELECT * FROM real_subscription").first()
    const oldExpiry=reservation.claim_until_ms-1
    await db.prepare("UPDATE real_subscription SET expires_at_ms=?").bind(oldExpiry).run()
    await sweepRealSubscription({DB:db},oldExpiry)
    const pending=await db.prepare("SELECT * FROM real_subscription").first()
    assert.equal(pending.state,"pending");assert.equal(pending.sealed,null);assert.equal(pending.claim_token,reservation.claim_token)
    assert.equal(await db.prepare("SELECT id FROM real_subscription WHERE state='active' AND expires_at_ms>?").bind(oldExpiry).first(),null)
  }finally{allow()}
  assert.ok((await pendingRenewal).body.result?.id)
  const renewed=await db.prepare("SELECT * FROM real_subscription").first()
  assert.equal(renewed.state,"active");assert.ok(renewed.sealed);assert.equal(renewed.claim_token,null)
  holdChallenge=true
  const entered=new Promise(resolve=>started=resolve)
  let resume;release={promise:new Promise(resolve=>resume=resolve)}
  const renewal=call(next.access_token,"events/subscribe",subscribe)
  await Promise.race([entered,renewal.then(()=>{throw Error("Verification did not enter the receiver")})])
  try{
    await call(next.access_token,"events/unsubscribe",identity)
  }finally{resume()}
  assert.ok((await renewal).body.error)
  assert.equal(await db.prepare("SELECT * FROM real_subscription").first(),null)
  holdChallenge=false
  const meta=await (await send("/.well-known/oauth-authorization-server")).json()
  assert.ok(meta.revocation_endpoint)
  const revoked=await send(new URL(meta.revocation_endpoint).pathname,{method:"POST",
    body:new URLSearchParams({client_id:client,token:next.refresh_token,token_type_hint:"refresh_token"})})
  assert.equal(revoked.status,200)
  assert.ok([401,403].includes((await call(next.access_token,"events/subscribe",subscribe)).status))
  assert.equal((await call(probe.access_token,"ping")).status,200)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_messages").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM probes").first()).n,0)
})
