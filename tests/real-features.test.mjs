import test from "node:test"
import assert from "node:assert/strict"
import {build} from "esbuild"
import {Miniflare} from "miniflare"
import {createHash,randomBytes} from "node:crypto"
import {realFeatureEnabled} from "../src/real-features.ts"

const flags={message:"REAL_MESSAGE_ENABLED",transport:"REAL_TRANSPORT_ENABLED",photo:"REAL_PHOTO_ENABLED",
  notification:"REAL_NOTIFY_ENABLED",reaction:"REAL_REACTION_ENABLED",album:"REAL_ALBUM_ENABLED"}
const features=Object.keys(flags),flagNames=Object.values(flags)
const state=(env)=>features.map(feature=>realFeatureEnabled(env,feature))
const off=features.map(()=>false),on=features.map(()=>true)
test("Given every legacy combination When new switch absent Then each exact old gate is preserved",()=>{
  for(let n=0;n<64;n++){
    const expected=features.map((_,i)=>Boolean(n&(1<<i)))
    const env=Object.fromEntries(flagNames.map((flag,i)=>[flag,expected[i]?"true":"false"]))
    assert.deepEqual(state(env),expected)
    assert.deepEqual(state({...env,REAL_ENABLED:"false"}),off)
    assert.deepEqual(state({...env,REAL_ENABLED:"true"}),off)
    const onlyTrue=Object.fromEntries(flagNames.filter((_,i)=>expected[i]).map(flag=>[flag,"true"]))
    assert.deepEqual(state(onlyTrue),expected)
  }
  assert.deepEqual(state({}),off)
})
test("Given explicit unified switch When exact or malformed/mixed Then no implicit authority",()=>{
  assert.deepEqual(state({REAL_ENABLED:"true"}),on)
  assert.deepEqual(state({REAL_ENABLED:"false"}),off)
  for(const value of ["","TRUE","False","0","1"," true","true ",true,false,null,0,1,{},[]]){
    assert.deepEqual(state({REAL_ENABLED:value}),off)
    assert.deepEqual(state({REAL_ENABLED:value,...Object.fromEntries(flagNames.map(x=>[x,"true"]))}),off)
  }
  for(const flag of flagNames){
    for(const value of ["true","false","",null,true,"TRUE","1"]){
      assert.deepEqual(state({REAL_ENABLED:"true",[flag]:value}),off)
      assert.deepEqual(state({REAL_ENABLED:"false",[flag]:value}),off)
      const expected=features.map(feature=>flags[feature]===flag&&value==="true")
      assert.deepEqual(state({[flag]:value}),expected)
    }
  }
})
test("Actual Workerd explicit false or mixed true denies message pairing and ingress, preserves probe",async t=>{
  const origin="https://epops.example.org",redirect="https://chatgpt.com/connector_platform_oauth_redirect"
  const bundle=await build({entryPoints:["src/worker.ts"],external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  for(const unified of ["false","true","invalid"]){
    await t.test("disabled "+unified,async t=>{
      let outbound=0
      const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
        compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
        ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1007",simple:{limit:100,period:60}}},
        bindings:{ORIGIN:origin,OWNER_KEY:randomBytes(32).toString("hex"),REDIRECT_URI:redirect,
          STORAGE_KEY:randomBytes(32).toString("base64"),REAL_STORAGE_KEY:randomBytes(32).toString("base64"),
          CALLBACK_ORIGIN:"https://fixture.openai.com",TELEGRAM_BOT_TOKEN:"12345:"+"x".repeat(32),
          TELEGRAM_OWNER_ID:"67890",TELEGRAM_WEBHOOK_SECRET:"z".repeat(32),
          REAL_ENABLED:unified,...Object.fromEntries(flagNames.map(x=>[x,"true"]))},
        outboundService:async()=>{outbound++;return new Response(null,{status:500})}})
      t.after(()=>mf.dispose())
      const fetch=(path,init={})=>mf.dispatchFetch(origin+path,{redirect:"manual",...init})
      const discovery=await fetch("/.well-known/oauth-authorization-server")
      assert.equal(discovery.status,200);assert.deepEqual((await discovery.json()).scopes_supported,["probe"])
      const registration=await fetch("/register",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})})
      assert.equal(registration.status,201)
      const client_id=(await registration.json()).client_id
      const verifier=randomBytes(48).toString("base64url"),params={client_id,redirect_uri:redirect,resource:origin+"/api",response_type:"code",
        scope:"message",state:"fixture",code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}
      assert.equal((await fetch("/authorize?"+new URLSearchParams(params))).status,403)
      assert.equal((await fetch("/telegram",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":"z".repeat(32)},
        body:JSON.stringify({update_id:1,message:{chat:{type:"private",id:67890},from:{id:67890,is_bot:false},message_id:1,text:"synthetic"}})})).status,503)
      assert.equal(outbound,0)
    })
  }
})
