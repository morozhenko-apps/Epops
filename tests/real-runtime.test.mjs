import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {build} from "esbuild"
import {Miniflare,Response} from "miniflare"
import {createHash,createHmac,randomBytes} from "node:crypto"
import {telegramConfig,sendTelegramReply,sendTelegramNotification,validReplyText} from "../src/real-telegram.ts"

const botToken="12345:"+ "x".repeat(32),ownerId=67890,secret="z".repeat(32)
const config=telegramConfig({TELEGRAM_BOT_TOKEN:botToken,TELEGRAM_OWNER_ID:String(ownerId),TELEGRAM_WEBHOOK_SECRET:secret})
const route={botId:12345,ownerId,messageId:8}
const telegramReceipt=(r=route)=>({ok:true,result:{message_id:99,chat:{type:"private",id:r.ownerId},reply_to_message:{message_id:r.messageId}}})
test("Telegram adapter exact native request, bounded receipt and terminal uncertainty",async()=>{
  assert.equal(config.botId,12345)
  for(const override of [{TELEGRAM_BOT_TOKEN:"invalid"},{TELEGRAM_OWNER_ID:"0"},{TELEGRAM_OWNER_ID:"1e2"},{TELEGRAM_WEBHOOK_SECRET:"short"}])
    assert.equal(telegramConfig({TELEGRAM_BOT_TOKEN:botToken,TELEGRAM_OWNER_ID:String(ownerId),TELEGRAM_WEBHOOK_SECRET:secret,...override}),null)
  assert.equal(validReplyText("x".repeat(4096)),true);assert.equal(validReplyText("x".repeat(4097)),false)
  assert.equal(validReplyText(" "),false);assert.equal(validReplyText(null),false)
  let calls=0
  const send=response=>async(url,init)=>{
    calls++;assert.equal(url,"https://api.telegram.org/bot"+botToken+"/sendMessage")
    assert.equal(init.method,"POST");assert.equal(init.redirect,"manual");assert.ok(init.signal)
    assert.deepEqual(JSON.parse(init.body),{chat_id:ownerId,text:"synthetic",reply_parameters:{message_id:8,allow_sending_without_reply:false}})
    if(response instanceof Error)throw response
    return response
  }
  assert.equal(await sendTelegramReply(config,route,"synthetic",send(Response.json(telegramReceipt()))),"replied")
  for(const [response,outcome] of [
    [Response.json({ok:false,error_code:429},{status:429}),"failed"],
    [Response.json({ok:false,error_code:403},{status:403}),"failed"],
    [Response.json({ok:false,error_code:400},{status:500}),"unknown"],
    [Response.json({ok:true,result:{message_id:99,chat:{type:"private",id:1},reply_to_message:{message_id:8}}}),"unknown"],
    [Response.json({ok:true,result:{message_id:99,chat:{type:"private",id:ownerId}}}),"unknown"],
    [Response.json(telegramReceipt({...route,messageId:9})),"unknown"],
    [new Response("",{status:302,headers:{location:"https://other.invalid"}}),"unknown"],
    [new Response("x".repeat(65537),{headers:{"content-type":"application/json"}}),"unknown"],
    [new Error("timeout"),"unknown"]
  ])assert.equal(await sendTelegramReply(config,route,"synthetic",send(response)),outcome)
  const before=calls
  assert.equal(await sendTelegramReply(config,{...route,ownerId:1},"synthetic",send(Response.json(telegramReceipt()))),"failed")
  assert.equal(await sendTelegramReply(config,route,"x".repeat(4097),send(Response.json(telegramReceipt()))),"failed")
  assert.equal(calls,before)
})

test("Notification adapter has no reply or caller-supplied recipient and fails closed",async()=>{
  let calls=0
  for(const [response,outcome] of [
    [Response.json({ok:true,result:{message_id:99,chat:{type:"private",id:ownerId}}}),"sent"],
    [Response.json({ok:true,result:{message_id:99,chat:{type:"group",id:ownerId}}}),"unknown"],
    [Response.json({ok:true,result:{message_id:99,chat:{type:"private",id:1}}}),"unknown"],
    [Response.json({ok:true,result:{message_id:0,chat:{type:"private",id:ownerId}}}),"unknown"],
    [Response.json({ok:false,error_code:429},{status:429}),"failed"],
    [new Response("",{status:302,headers:{location:"https://other.invalid"}}),"unknown"],
    [new Response("x".repeat(65537),{headers:{"content-type":"application/json"}}),"unknown"]
  ])assert.equal(await sendTelegramNotification(config,"synthetic",async(url,init)=>{
    calls++;assert.equal(url,"https://api.telegram.org/bot"+botToken+"/sendMessage")
    assert.equal(init.redirect,"manual");assert.equal(init.method,"POST")
    assert.deepEqual(JSON.parse(init.body),{chat_id:ownerId,text:"synthetic"})
    return response
  }),outcome)
  const before=calls
  assert.equal(await sendTelegramNotification({...config,botId:1},"synthetic",async()=>{calls++;throw Error("unexpected")}),"failed")
  assert.equal(calls,before)
})

for(const mode of ["legacy","unified"])test("Actual Workerd private ingress, stable retry, grant-bound reverse replies and expiry ("+mode+")",async t=>{
  const origin="https://epops.example.org",redirect="https://chatgpt.com/connector_platform_oauth_redirect"
  const owner=randomBytes(32).toString("hex"),signing=randomBytes(32)
  // Test-only wrapper controls the injected clock and awaits the actual Worker
  // waitUntil promises; no production test route or clock binding exists.
  const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
    import {createWorker} from "./src/worker.ts";
    let clock=Date.now(),override;
    const wait=async ms=>{const result=await fetch("https://fixture-clock.invalid/wake",{method:"POST",body:String(ms)});if(!result.ok)throw Error("fixture wake");await result.body?.cancel();clock+=ms};
    const worker=createWorker(()=>clock,wait);
    export default {async fetch(req,env,ctx){
      const path=new URL(req.url).pathname;
      if(path==="/__fixture/advance"){clock+=Number(await req.text());return new Response(null,{status:204})}
      if(path==="/__fixture/real-switch"){override=await req.text();return new Response(null,{status:204})}
      if(override!==undefined)env={...env,REAL_ENABLED:override};
      if(path==="/__fixture/scheduled"||path==="/telegram"){
        const pending=[];const testCtx={waitUntil(p){pending.push(p);ctx.waitUntil(p)}};
        if(path==="/__fixture/scheduled"){await worker.scheduled({},env,testCtx);await Promise.all(pending);return new Response(null,{status:204})}
        const result=await worker.fetch(req,env,testCtx);await Promise.all(pending);return result;
      }
      return worker.fetch(req,env,ctx)
    }}`},external:["cloudflare:workers"],bundle:true,format:"esm",write:false,target:"es2022"})
  const deliveries=[],telegram=[],photoRequests=[],documentRequests=[]
  const documentBytes=Buffer.from("synthetic private log\n")
  const mib=1024*1024;let largeEntered,largeRelease,holdLarge=false
  const largeRequests=[]
  const fixtureStream=size=>{let sent=0;return new ReadableStream({pull(c){if(sent===size){c.close();return}const n=Math.min(size-sent,32771);c.enqueue(new Uint8Array(n).fill(0x5a));sent+=n}})}
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC","base64")
  let holdPhoto=false,photoEntered,releasePhoto
  let callbackStatus=200,telegramMode="positive"
  const notifications=[]
  let albumWakeEntered,releaseAlbumWake
  const mf=new Miniflare({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-06-01",
    compatibilityFlags:["global_fetch_strictly_public"],kvNamespaces:["OAUTH_KV"],d1Databases:["DB"],
    ratelimits:{PROBE_ADMISSION_LIMIT:{namespace_id:"1006",simple:{limit:100,period:60}}},
    bindings:{ORIGIN:origin,OWNER_KEY:owner,REDIRECT_URI:redirect,
      STORAGE_KEY:randomBytes(32).toString("base64"),CALLBACK_ORIGIN:"https://fixture.openai.com",CALLBACK_DELIVERY_ENABLED:"true",
      REAL_STORAGE_KEY:randomBytes(32).toString("base64"),...(mode==="unified"?{REAL_ENABLED:"true"}:{REAL_MESSAGE_ENABLED:"true",REAL_TRANSPORT_ENABLED:"true",REAL_PHOTO_ENABLED:"true",REAL_NOTIFY_ENABLED:"true",REAL_REACTION_ENABLED:"true",REAL_ALBUM_ENABLED:"true"}),
      TELEGRAM_BOT_TOKEN:botToken,TELEGRAM_OWNER_ID:String(ownerId),TELEGRAM_WEBHOOK_SECRET:secret},
    outboundService:async req=>{
      const u=new URL(req.url)
      if(u.origin==="https://fixture-clock.invalid"){
        assert.equal(u.pathname,"/wake");assert.equal(await req.text(),"2000")
        albumWakeEntered();await releaseAlbumWake
        return new Response(null,{status:204})
      }
      if(u.origin==="https://cloudflare-dns.com"){
        const type=Number(u.searchParams.get("type"));assert.equal(u.searchParams.get("name"),"fixture.openai.com")
        return new Response(JSON.stringify({Status:0,TC:false,Question:[{name:"fixture.openai.com.",type}],
          Answer:[{name:"fixture.openai.com.",type,TTL:10,data:type===1?"8.8.8.8":"2606:4700::1111"}]}),
          {headers:{"content-type":"application/dns-json"}})
      }
      if(u.origin==="https://api.telegram.org"){
        if(u.pathname==="/bot"+botToken+"/getFile"){
          const payload=await req.json();if(payload.file_id==="fixture_document"){
            documentRequests.push("metadata");return new Response(JSON.stringify({ok:true,result:{file_id:"fixture_document_alias",file_unique_id:"fixture_document_unique",file_path:"documents/fixture.log",file_size:documentBytes.length}}),{headers:{"content-type":"application/json"}})
          }
          const large=/^fixture_large_(\d+)$/.exec(payload.file_id)
          if(large){const size=Number(large[1]);largeRequests.push(["metadata",size]);return new Response(JSON.stringify({ok:true,result:{file_id:payload.file_id,file_unique_id:payload.file_id+"_unique",file_path:`documents/large_${size}.bin`,file_size:size}}),{headers:{"content-type":"application/json"}})}
          assert.deepEqual(payload,{file_id:"fixture_file"})
          photoRequests.push("metadata")
          return new Response(JSON.stringify({ok:true,result:{file_id:"fixture_alias",file_unique_id:"fixture_unique",file_path:"photos/fixture.png",file_size:png.length}}),
            {headers:{"content-type":"application/json"}})
        }
        if(u.pathname==="/file/bot"+botToken+"/photos/fixture.png"){
          photoRequests.push("download")
          if(holdPhoto){photoEntered();await releasePhoto.promise}
          return new Response(png,{headers:{"content-type":"image/png","content-length":String(png.length)}})
        }
        if(u.pathname==="/file/bot"+botToken+"/documents/fixture.log"){
          documentRequests.push("download");return new Response(documentBytes,{headers:{"content-type":"application/octet-stream","content-length":String(documentBytes.length)}})
        }
        const large= /^\/file\/bot[^/]+\/documents\/large_(\d+)\.bin$/.exec(u.pathname)
        if(large){const size=Number(large[1]);largeRequests.push(["download",size]);if(holdLarge){largeEntered();await largeRelease.promise}return new Response(fixtureStream(size),{headers:{"content-type":"application/octet-stream","content-length":String(size)}})}
        assert.equal(u.pathname,"/bot"+botToken+"/sendMessage")
        const payload=await req.json()
        if(!payload.reply_parameters){
          notifications.push(payload)
          assert.deepEqual(Object.keys(payload).sort(),["chat_id","text"])
          assert.equal(payload.chat_id,ownerId)
          if(telegramMode==="unknown")return Response.json({ok:true,result:{message_id:99,chat:{type:"private",id:1}}})
          if(telegramMode==="failed")return Response.json({ok:false,error_code:429},{status:429})
          return Response.json({ok:true,result:{message_id:200+notifications.length,chat:{type:"private",id:ownerId}}})
        }
        telegram.push(payload)
        assert.equal(payload.chat_id,ownerId);assert.equal(payload.reply_parameters.allow_sending_without_reply,false)
        assert.deepEqual(Object.keys(payload).sort(),payload.entities?["chat_id","entities","reply_parameters","text"]:["chat_id","reply_parameters","text"])
        if(telegramMode==="unknown")return Response.json(telegramReceipt({ownerId:1,messageId:payload.reply_parameters.message_id}))
        if(telegramMode==="failed")return Response.json({ok:false,error_code:429},{status:429})
        return Response.json({...telegramReceipt({ownerId,messageId:payload.reply_parameters.message_id}),result:{...telegramReceipt({ownerId,messageId:payload.reply_parameters.message_id}).result,message_id:99+telegram.length}})
      }
      assert.equal(req.url,"https://fixture.openai.com/callback")
      const body=await req.text(),event=JSON.parse(body),h=req.headers
      const mac=createHmac("sha256",signing).update([h.get("webhook-id"),h.get("webhook-timestamp"),body].join(".")).digest("base64")
      assert.equal(h.get("webhook-signature"),"v1,"+mac)
      if(event.type==="verification")return Response.json({challenge:event.challenge})
      assert.equal(event.eventId,h.get("webhook-id"));deliveries.push(event)
      return new Response(null,{status:callbackStatus})
    }})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  for(const file of ["0001_probe.sql","0002_real_messages.sql","0003_real_subscription.sql","0004_real_message_grant.sql","0005_real_photo.sql","0006_real_notifications.sql","0007_real_reactions.sql","0008_real_albums.sql"])
    await db.exec(readFileSync("migrations/"+file,"utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const send=(path,init={})=>mf.dispatchFetch(origin+path,{redirect:"manual",...init})
  const json=(path,payload,headers={})=>send(path,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(payload)})
  const rows=async()=> (await db.prepare("SELECT request_id,event_id,update_id,state,event_attempts,sealed_text,sealed_route,sealed_media,dispatch_grant_id FROM real_messages ORDER BY update_id").all()).results
  const ingress=(updateId,messageId,text="synthetic",header=secret,chat=ownerId)=>json("/telegram",{update_id:updateId,
    message:{chat:{type:"private",id:chat},from:{id:chat,is_bot:false},message_id:messageId,text}},{"X-Telegram-Bot-Api-Secret-Token":header})
  const photoIngress=(updateId,messageId,caption)=>json("/telegram",{update_id:updateId,
    message:{chat:{type:"private",id:ownerId},from:{id:ownerId,is_bot:false},message_id:messageId,caption,
      photo:[{file_id:"fixture_file",file_unique_id:"fixture_unique",file_size:png.length,width:1,height:1}]}},{"X-Telegram-Bot-Api-Secret-Token":secret})
  const tick=()=>send("/__fixture/scheduled")
  const advance=ms=>send("/__fixture/advance",{method:"POST",body:String(ms)})
  const registration=await json("/register",{client_name:"Fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})
  assert.equal(registration.status,201);const client_id=(await registration.json()).client_id
  const pair=async (scope,client=client_id)=>{
    const verifier=randomBytes(48).toString("base64url"),params={client_id:client,redirect_uri:redirect,resource:origin+"/api",response_type:"code",scope,state:"fixture",
      code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}
    const page=await send("/authorize?"+new URLSearchParams(params));assert.equal(page.status,200)
    const handle=(await page.text()).match(/name="handle" value="([^"]+)"/)[1]
    const consent=await send("/authorize",{method:"POST",headers:{origin,cookie:page.headers.get("set-cookie").split(";")[0]},
      body:new URLSearchParams({handle,key:owner,decision:"approve"})});assert.equal(consent.status,302)
    const code=new URL(consent.headers.get("Location")).searchParams.get("code")
    const r=await send("/token",{method:"POST",body:new URLSearchParams({client_id:client,redirect_uri:redirect,resource:origin+"/api",code,
      code_verifier:verifier,grant_type:"authorization_code"})});assert.equal(r.status,200);return r.json()
  }
  const probe=await pair("probe"),real=await pair("message")
  const call=async(token,method,params={})=>{
    const r=await json("/api",{jsonrpc:"2.0",id:1,method,params},{authorization:"Bearer "+token})
    return {status:r.status,body:r.status===200?await r.json():null}
  }
  assert.equal((await ingress(1,11,"synthetic","wrong")).status,403)
  assert.equal((await ingress(1,11,"synthetic",secret,1)).status,204)
  assert.equal((await ingress(1,11,"x".repeat(4097))).status,400)
  assert.equal((await rows()).length,0)
  // Committed before a subscription exists, yet no dispatch attempt consumed.
  assert.equal((await ingress(1,11,"first synthetic")).status,204)
  await advance(1) // Distinct deterministic due times; equal-time jobs use their stable request ID.
  assert.equal((await ingress(2,22,"second synthetic")).status,204)
  assert.deepEqual((await rows()).map(r=>r.event_attempts),[0,0]);assert.equal(deliveries.length,0)
  const identity={name:"epops.message.received",arguments:{},delivery:{mode:"webhook",url:"https://fixture.openai.com/callback"}}
  const subscribe={...identity,delivery:{...identity.delivery,secret:"whsec_"+signing.toString("base64")}}
  assert.ok((await call(real.access_token,"events/subscribe",subscribe)).body.result?.id)
  const otherRegistration=await json("/register",{client_name:"Other fixture",redirect_uris:[redirect],token_endpoint_auth_method:"none"})
  assert.equal(otherRegistration.status,201)
  const other=await pair("message",(await otherRegistration.json()).client_id)
  // Actual message-only tool and one-shot durable notifications. Probe scope
  // cannot discover or call it, and callers cannot supply recipients.
  const notify=(token,id,text,extra={})=>call(token,"tools/call",{name:"epops_notify",arguments:{notification_id:id,text,...extra}})
  const noteId=crypto.randomUUID(),duplicateId=crypto.randomUUID()
  assert.ok((await call(real.access_token,"tools/list")).body.result.tools.some(x=>x.name==="epops_notify"))
  assert.ok(!(await call(probe.access_token,"tools/list")).body.result.tools.some(x=>x.name==="epops_notify"))
  assert.ok((await notify(probe.access_token,noteId,"synthetic")).body.error)
  assert.equal((await notify(other.access_token,noteId,"synthetic")).body.result.isError,true)
  assert.equal(notifications.length,0)
  for(const [id,text,extra] of [["invalid","synthetic",{}],[noteId," ",{}],[noteId,"x".repeat(4097),{}],[noteId,"synthetic",{chat_id:1}]]){
    assert.equal((await notify(real.access_token,id,text,extra)).body.result.isError,true)
  }
  assert.equal(notifications.length,0)
  assert.equal((await notify(real.access_token,noteId,"synthetic notice")).body.result.isError,false)
  assert.equal((await notify(real.access_token,noteId,"synthetic notice")).body.result.isError,false)
  assert.equal((await notify(other.access_token,noteId,"synthetic notice")).body.result.isError,true)
  assert.equal((await notify(real.access_token,noteId,"different")).body.result.isError,true)
  const concurrent=await Promise.all([notify(real.access_token,duplicateId,"duplicate"),notify(real.access_token,duplicateId,"duplicate")])
  assert.ok(concurrent.some(r=>r.body.result.isError===false));assert.equal(notifications.length,2)
  telegramMode="unknown";const unknownId=crypto.randomUUID()
  assert.equal((await notify(real.access_token,unknownId,"uncertain")).body.result.isError,true)
  assert.equal((await notify(real.access_token,unknownId,"uncertain")).body.result.isError,true)
  telegramMode="failed";const failedId=crypto.randomUUID()
  assert.equal((await notify(real.access_token,failedId,"rejected")).body.result.isError,true)
  assert.equal((await notify(real.access_token,failedId,"rejected")).body.result.isError,true)
  telegramMode="positive"
  // Four claimed, two remaining; concurrent distinct intents cannot exceed six.
  const count=await Promise.all(Array.from({length:3},()=>notify(real.access_token,crypto.randomUUID(),"bounded")))
  assert.equal(count.filter(r=>r.body.result.isError===false).length,2)
  assert.equal(notifications.length,6)
  const noteRows=(await db.prepare("SELECT * FROM real_notifications").all()).results
  assert.equal(noteRows.length,6)
  assert.equal(noteRows.find(r=>r.notification_id===unknownId).state,"unknown")
  assert.equal(noteRows.find(r=>r.notification_id===failedId).state,"failed")
  assert.ok(noteRows.every(r=>r.claim_token===null&&r.claim_until_ms===null&&/^[a-f0-9]{64}$/.test(r.content_tag)))
  assert.ok(!JSON.stringify(noteRows).includes("synthetic notice"))
  // Existing result remains observable at the rate limit; exact minute boundary admits again.
  assert.equal((await notify(real.access_token,noteId,"synthetic notice")).body.result.isError,false)
  await advance(60000)
  const lateId=crypto.randomUUID()
  assert.equal((await notify(real.access_token,lateId,"after window")).body.result.isError,false)
  assert.equal(notifications.length,7)
  const abandonedId=crypto.randomUUID()
  const at=(await db.prepare("SELECT accepted_at_ms FROM real_notifications WHERE notification_id=?").bind(lateId).first()).accepted_at_ms
  await db.prepare("INSERT INTO real_notifications VALUES(?,?,?,?,'sending',?,?)").bind(abandonedId,"a".repeat(64),at,at+604800000,crypto.randomUUID(),at+60000).run()
  await advance(60000)
  callbackStatus=503
  assert.equal((await tick()).status,204);assert.equal(deliveries.length,1)
  assert.equal((await rows())[0].state,"queued")
  assert.equal((await db.prepare("SELECT state FROM real_notifications WHERE notification_id=?").bind(abandonedId).first()).state,"unknown")
  assert.equal((await rows())[1].event_attempts,0) // One event per scheduled tick even with backlog.
  assert.equal((await ingress(1,11,"duplicate text")).status,204);assert.equal(deliveries.length,1)
  callbackStatus=200
  assert.equal((await advance(59999)).status,204);await tick();assert.equal(deliveries.length,2)
  assert.equal(deliveries[1].data.text,"second synthetic")
  assert.equal((await rows())[0].event_attempts,1) // First retry not yet due.
  await advance(1);await tick();assert.equal(deliveries.length,3)
  assert.deepEqual(deliveries[0],deliveries[2]);assert.equal((await rows())[0].state,"awaiting_reply")
  const [first,second]=await rows()
  assert.equal(second.state,"awaiting_reply")
  const reply=(token,id,text)=>call(token,"tools/call",{name:"epops_reply",arguments:{request_id:id,text}})
  // Probe grant knows a real ID but still cannot claim it.
  assert.equal((await reply(probe.access_token,second.request_id,"wrong scope")).body.result.isError,true)
  assert.equal(telegram.length,0)
  const replies=await Promise.all([reply(real.access_token,second.request_id,"second reply"),reply(real.access_token,second.request_id,"second reply")])
  assert.deepEqual(replies.map(r=>r.body.result.isError).sort(),[false,true])
  assert.equal(telegram.length,1);assert.equal(telegram[0].reply_parameters.message_id,22)
  telegramMode="unknown"
  assert.equal((await reply(real.access_token,first.request_id,"first reply")).body.result.isError,true)
  assert.equal(telegram.length,2);assert.equal(telegram[1].reply_parameters.message_id,11)
  assert.equal((await reply(real.access_token,first.request_id,"do not resend")).body.result.isError,true);assert.equal(telegram.length,2)
  const done=await rows();assert.deepEqual(done.map(r=>r.state),["unknown","replied"])
  for(const r of done){assert.equal(r.sealed_text,null);assert.equal(r.sealed_route,null);assert.equal(r.dispatch_grant_id,null)}
  const currentText="synthetic follow-up",previousText="prior synthetic bot text"
  const nested={chat:{type:"private",id:ownerId},from:{id:12345,is_bot:true},message_id:99,text:previousText}
  const contextPayload={update_id:3,message:{chat:{type:"private",id:ownerId},from:{id:ownerId,is_bot:false},message_id:33,text:currentText,reply_to_message:nested}}
  assert.equal((await json("/telegram",contextPayload,{"X-Telegram-Bot-Api-Secret-Token":secret})).status,204)
  const contextEvent=deliveries.at(-1),contextRow=(await rows())[2];assert.deepEqual(Object.keys(contextEvent.data).sort(),["request_id","text"])
  assert.equal(contextEvent.data.request_id,contextRow.request_id);assert.ok(contextEvent.data.text.includes(`Current owner message (JSON string): ${JSON.stringify(currentText)}`));assert.ok(contextEvent.data.text.includes(`Quoted bot message (JSON string): ${JSON.stringify(previousText)}`))
  assert.ok(!contextRow.sealed_text.includes(previousText));const beforeContextReplay=deliveries.length
  assert.equal((await json("/telegram",contextPayload,{"X-Telegram-Bot-Api-Secret-Token":secret})).status,204);assert.equal(deliveries.length,beforeContextReplay)
  telegramMode="failed";const third=(await rows())[2]
  assert.equal((await reply(real.access_token,third.request_id,"third reply")).body.result.isError,true)
  assert.equal((await rows())[2].state,"failed");assert.equal(telegram.length,3);assert.equal(telegram.at(-1).reply_parameters.message_id,33)
  // Photo uses the existing real event schema and an opaque request handle.
  assert.equal((await photoIngress(4,44,"synthetic photo caption")).status,204)
  const photo=(await rows())[3],event=deliveries.at(-1)
  assert.deepEqual(Object.keys(event.data).sort(),["request_id","text"])
  assert.equal(event.data.request_id,photo.request_id)
  assert.ok(event.data.text.includes("synthetic photo caption")&&event.data.text.includes("epops_read_photo"))
  assert.ok(!event.data.text.includes("fixture_file"));assert.ok(photo.sealed_media&&!photo.sealed_media.includes("fixture_file"))
  const readPhoto=(token,id)=>call(token,"tools/call",{name:"epops_read_photo",arguments:{request_id:id}})
  assert.ok((await readPhoto(probe.access_token,photo.request_id)).body.error);assert.equal(photoRequests.length,0)
  assert.equal((await readPhoto(real.access_token,crypto.randomUUID())).body.result.isError,true);assert.equal(photoRequests.length,0)
  assert.ok((await call(real.access_token,"tools/list")).body.result.tools.some(x=>x.name==="epops_read_photo"))
  const image=await readPhoto(real.access_token,photo.request_id)
  assert.deepEqual(image.body.result,{isError:false,content:[{type:"image",mimeType:"image/png",data:png.toString("base64")}]})
  assert.deepEqual(photoRequests,["metadata","download"])
  telegramMode="positive"
  assert.equal((await reply(real.access_token,photo.request_id,"photo understood")).body.result.isError,false)
  assert.equal((await rows())[3].sealed_media,null)
  assert.equal((await readPhoto(real.access_token,photo.request_id)).body.result.isError,true);assert.equal(photoRequests.length,2)
  // Actual signed informational callbacks, same wire, no reply or image authority.
  const reactionReceipts=(await db.prepare("SELECT * FROM real_reaction_receipts").all()).results
  const outbound=reactionReceipts.find(r=>r.intent_kind==="reply"&&r.intent_id===photo.request_id)
  assert.ok(outbound);assert.equal(reactionReceipts.filter(r=>r.intent_kind==="notification").length,5)
  assert.deepEqual(Object.keys(outbound).sort(),["accepted_at_ms","client_id","grant_id","intent_id","intent_kind","last_date","last_update_id","purge_at_ms","target_tag"])
  const reactionPayload={update_id:1001,message_reaction:{chat:{type:"private",id:ownerId},user:{id:ownerId,is_bot:false},
    message_id:99+telegram.length,date:Math.floor(outbound.accepted_at_ms/1000),old_reaction:[],new_reaction:[{type:"emoji",emoji:"👍"}]}}
  const react=payload=>json("/telegram",payload,{"X-Telegram-Bot-Api-Secret-Token":secret})
  const beforeReaction=deliveries.length
  assert.equal((await react(reactionPayload)).status,204);assert.equal(deliveries.length,beforeReaction+1)
  const reactionEvent=deliveries.at(-1),reactionId=reactionEvent.data.request_id
  assert.deepEqual(Object.keys(reactionEvent.data).sort(),["request_id","text"])
  assert.match(reactionEvent.data.text,/informational owner reaction. Do not reply/)
  assert.ok(reactionEvent.data.text.includes(photo.request_id))
  assert.equal((await reply(real.access_token,reactionId,"must not reply")).body.result.isError,true)
  assert.equal((await readPhoto(real.access_token,reactionId)).body.result.isError,true)
  assert.equal((await react(reactionPayload)).status,204);assert.equal(deliveries.length,beforeReaction+1)
  const unrelated={...reactionPayload,update_id:1002,message_reaction:{...reactionPayload.message_reaction,message_id:999999}}
  assert.equal((await react(unrelated)).status,204);assert.equal(deliveries.length,beforeReaction+1)
  const reactionRow=await db.prepare("SELECT kind,event_confirmed,sealed_text,sealed_route FROM real_messages WHERE request_id=?").bind(reactionId).first()
  assert.deepEqual(reactionRow,{kind:"reaction",event_confirmed:1,sealed_text:null,sealed_route:null})
  // One signed callback for two observed photos, including a captionless member.
  const album=(update_id,message_id,caption)=>json("/telegram",{update_id,message:{chat:{type:"private",id:ownerId},from:{id:ownerId,is_bot:false},
    message_id,media_group_id:"synthetic_album",...(caption===undefined?{}:{caption}),
    photo:[{file_id:"fixture_file",file_unique_id:"fixture_unique",file_size:png.length,width:1,height:1}]}},{"X-Telegram-Bot-Api-Secret-Token":secret})
  const albumStart=deliveries.length
  const waiting=new Promise(resolve=>albumWakeEntered=resolve)
  let resumeAlbumWake;releaseAlbumWake=new Promise(resolve=>resumeAlbumWake=resolve)
  const firstAlbum=album(2001,501,"second ordered")
  await Promise.race([waiting,firstAlbum.then(()=>{throw Error("Album did not reach isolated wake")})])
  assert.equal(deliveries.length,albumStart)
  try{
    assert.equal((await album(2002,500)).status,204)
    assert.equal(deliveries.length,albumStart)
  }finally{resumeAlbumWake()}
  assert.equal((await firstAlbum).status,204)
  assert.equal(deliveries.length,albumStart+1)
  const albumEvent=deliveries.at(-1),albumId=albumEvent.data.request_id
  assert.match(albumEvent.data.text,/2 observed photo slot/)
  assert.ok(albumEvent.data.text.indexOf("no caption")<albumEvent.data.text.indexOf("second ordered"))
  const indexed=(index)=>call(real.access_token,"tools/call",{name:"epops_read_photo",arguments:{request_id:albumId,photo_index:index}})
  const photoTool=(await call(real.access_token,"tools/list")).body.result.tools.find(x=>x.name==="epops_read_photo")
  assert.deepEqual(photoTool.inputSchema.properties.photo_index,{type:"integer",minimum:1,maximum:10})
  assert.equal((await indexed(1)).body.result.isError,false)
  assert.equal((await indexed(2)).body.result.isError,false)
  assert.equal((await indexed(3)).body.result.isError,true)
  assert.equal((await indexed(0)).body.result.isError,true)
  assert.equal((await reply(real.access_token,albumId,"both understood")).body.result.isError,false)
  assert.equal(telegram.at(-1).reply_parameters.message_id,500)
  assert.equal((await indexed(2)).body.result.isError,true)
  assert.equal((await album(2001,501,"duplicate")).status,204)
  assert.equal(deliveries.length,albumStart+1)
  assert.ok((await db.prepare("SELECT sealed FROM real_album_members").all()).results.every(r=>r.sealed===null))
  if(mode==="unified"){
    const beforeOff=await db.prepare("SELECT * FROM real_subscription").first()
    const before={deliveries:deliveries.length,telegram:telegram.length,notifications:notifications.length,photos:photoRequests.length}
    const setSwitch=value=>send("/__fixture/real-switch",{method:"POST",body:value})
    assert.equal((await setSwitch("false")).status,204)
    const disabled=await call(real.access_token,"tools/list")
    assert.ok(disabled.status!==200||disabled.body.error)
    assert.equal((await call(probe.access_token,"ping")).status,200)
    assert.equal((await ingress(3000,600,"disabled synthetic")).status,503)
    await tick()
    assert.deepEqual({deliveries:deliveries.length,telegram:telegram.length,notifications:notifications.length,photos:photoRequests.length},before)
    assert.deepEqual(await db.prepare("SELECT * FROM real_subscription").first(),beforeOff)
    assert.equal((await setSwitch("true")).status,204)
    assert.equal((await call(real.access_token,"ping")).status,200)
    assert.deepEqual(await db.prepare("SELECT * FROM real_subscription").first(),beforeOff)
  }
  // Revocation during download must prevent image result from leaving Worker.
  assert.equal((await photoIngress(5,55,"second synthetic photo")).status,204)
  const pendingPhoto=(await rows())[4]
  holdPhoto=true
  const renewalEntered=new Promise(resolve=>photoEntered=resolve)
  let allowRenewalPhoto;releasePhoto={promise:new Promise(resolve=>allowRenewalPhoto=resolve)}
  const renewalRead=readPhoto(real.access_token,pendingPhoto.request_id)
  await Promise.race([renewalEntered,renewalRead.then(()=>{throw Error("Photo did not reach isolated receiver")})])
  try{
    const beforeRenewal=await db.prepare("SELECT * FROM real_subscription").first()
    assert.ok((await call(real.access_token,"events/subscribe",subscribe)).body.result?.id)
    const afterRenewal=await db.prepare("SELECT * FROM real_subscription").first()
    assert.equal(afterRenewal.id,beforeRenewal.id);assert.notEqual(afterRenewal.sealed,beforeRenewal.sealed)
  }finally{allowRenewalPhoto()}
  assert.equal((await renewalRead).body.result.isError,false)
  // Document feature is unified-only and never mounts in probe or legacy catalogs.
  const tools=(await call(real.access_token,"tools/list")).body.result.tools
  assert.equal(tools.some(x=>x.name==="epops_read_document"),mode==="unified")
  assert.equal(!!tools.find(x=>x.name==="epops_reply").inputSchema.properties.format,mode==="unified")
  assert.ok(!(await call(probe.access_token,"tools/list")).body.result.tools.some(x=>x.name==="epops_read_document"))
  const docIngress=(update_id,mime_type="text/plain")=>json("/telegram",{update_id,message:{chat:{type:"private",id:ownerId},from:{id:ownerId,is_bot:false},message_id:700+update_id,caption:"synthetic document caption",document:{file_id:"fixture_document",file_unique_id:"fixture_document_unique",file_size:documentBytes.length,file_name:mime_type==="application/octet-stream"?"fixture.bin":"fixture.log",mime_type}}},{"X-Telegram-Bot-Api-Secret-Token":secret})
  const readDoc=(token,request_id)=>call(token,"tools/call",{name:"epops_read_document",arguments:{request_id}})
  const documentBefore=deliveries.length
  assert.equal((await docIngress(4000)).status,204)
  if(mode==="unified"){
    const row=(await rows()).find(r=>r.update_id===4000);assert.ok(row.sealed_media&&!row.sealed_media.includes("fixture_document"));assert.ok(deliveries.at(-1).data.text.includes("synthetic document caption"));assert.ok(!deliveries.at(-1).data.text.includes("fixture_document_unique"));assert.deepEqual(Object.keys(deliveries.at(-1).data).sort(),["request_id","text"])
    assert.ok((await readDoc(probe.access_token,row.request_id)).body.error);assert.equal((await readDoc(other.access_token,row.request_id)).body.result.isError,true)
    assert.equal((await readDoc(real.access_token,pendingPhoto.request_id)).body.result.isError,true);assert.equal((await readPhoto(real.access_token,row.request_id)).body.result.isError,true);assert.equal(documentRequests.length,0)
    const result=(await readDoc(real.access_token,row.request_id)).body.result;assert.equal(result.isError,false);assert.equal(result.content[1].text,documentBytes.toString());assert.deepEqual(documentRequests,["metadata","download"])
    assert.equal((await docIngress(4000)).status,204);assert.equal(deliveries.length,documentBefore+1)
    const formatted=await call(real.access_token,"tools/call",{name:"epops_reply",arguments:{request_id:row.request_id,text:"**understood**",format:"markdown"}});assert.equal(formatted.body.result.isError,false);assert.equal(telegram.at(-1).text,"understood");assert.deepEqual(telegram.at(-1).entities,[{type:"bold",offset:0,length:10}]);assert.equal((await rows()).find(r=>r.update_id===4000).sealed_media,null)
    assert.equal((await readDoc(real.access_token,row.request_id)).body.result.isError,true);assert.equal(documentRequests.length,2)
    assert.equal((await docIngress(4001,"application/octet-stream")).status,204)
    const binaryRow=(await rows()).find(r=>r.update_id===4001);const binary=(await readDoc(real.access_token,binaryRow.request_id)).body.result
    assert.equal(binary.isError,false);assert.deepEqual(binary.content[1],{type:"resource",resource:{uri:`epops:document:${binaryRow.request_id}`,mimeType:"application/octet-stream",blob:documentBytes.toString("base64")}})
    const largeIngress=(update_id,size)=>json("/telegram",{update_id,message:{chat:{type:"private",id:ownerId},from:{id:ownerId,is_bot:false},message_id:700+update_id,caption:"synthetic large document",document:{file_id:`fixture_large_${size}`,file_unique_id:`fixture_large_${size}_unique`,file_size:size,file_name:"fixture.log",mime_type:"text/plain"}}},{"X-Telegram-Bot-Api-Secret-Token":secret})
    const largeIds=[];for(const [offset,size] of [5*mib,10*mib,15*mib].entries()){assert.equal((await largeIngress(4010+offset,size)).status,204);const row=(await rows()).find(r=>r.update_id===4010+offset);assert.ok(row.sealed_media);largeIds.push(row.request_id)}
    const verifyLarge=(result,size)=>{assert.equal(result.body.result.isError,false);const resource=result.body.result.content[1].resource;assert.equal(resource.mimeType,"application/octet-stream");assert.equal(resource.blob.length,4*Math.ceil(size/3));const data=Buffer.from(resource.blob,"base64");assert.equal(data.length,size);assert.equal(createHash("sha256").update(data).digest("hex"),createHash("sha256").update(Buffer.alloc(size,0x5a)).digest("hex"))}
    holdLarge=true;const enteredLarge=new Promise(resolve=>largeEntered=resolve);let resumeLarge;largeRelease={promise:new Promise(resolve=>resumeLarge=resolve)}
    const firstLarge=readDoc(real.access_token,largeIds[0]);await Promise.race([enteredLarge,firstLarge.then(()=>{throw Error("Large document did not reach isolated provider")})])
    try{const before=largeRequests.length;const busy=await readDoc(real.access_token,largeIds[1]);assert.equal(busy.body.result.isError,true);assert.ok(busy.body.result.content[0].text.includes("active"));assert.equal(largeRequests.length,before)}finally{holdLarge=false;resumeLarge()}
    verifyLarge(await firstLarge,5*mib)
    verifyLarge(await readDoc(real.access_token,largeIds[1]),10*mib)
    verifyLarge(await readDoc(real.access_token,largeIds[2]),15*mib)
    assert.deepEqual(largeRequests,[["metadata",5*mib],["download",5*mib],["metadata",10*mib],["download",10*mib],["metadata",15*mib],["download",15*mib]])
    assert.equal((await largeIngress(4013,15*mib+1)).status,204);assert.equal((await rows()).find(r=>r.update_id===4013).sealed_media,null)
    assert.equal((await notify(real.access_token,noteId,"synthetic notice",{format:"markdown"})).body.result.isError,true);assert.equal((await notify(real.access_token,noteId,"synthetic notice",{format:"plain"})).body.result.isError,false)
  }else{assert.equal(deliveries.length,documentBefore);assert.ok(!(await rows()).some(r=>r.update_id===4000))}
  const entered=new Promise(resolve=>photoEntered=resolve)
  let resume;releasePhoto={promise:new Promise(resolve=>resume=resolve)}
  const pendingRead=readPhoto(real.access_token,pendingPhoto.request_id)
  await Promise.race([entered,pendingRead.then(()=>{throw Error("Photo did not reach isolated receiver")})])
  callbackStatus=503
  assert.equal((await ingress(6,66,"fourth synthetic")).status,204)
  const delivered=deliveries.length
  const meta=await (await send("/.well-known/oauth-authorization-server")).json()
  const revoked=await send(new URL(meta.revocation_endpoint).pathname,{method:"POST",
    body:new URLSearchParams({client_id,token:real.refresh_token,token_type_hint:"refresh_token"})});assert.equal(revoked.status,200)
  resume();assert.equal((await pendingRead).body.result.isError,true)
  const afterRevoke=await notify(real.access_token,crypto.randomUUID(),"revoked")
  assert.ok(afterRevoke.status!==200||afterRevoke.body.error||afterRevoke.body.result.isError)
  assert.equal(notifications.length,7)
  await advance(60000);await tick();assert.equal(deliveries.length,delivered)
  assert.equal((await rows())[5].state,"queued")
  await advance(24*60*60*1000);await tick()
  const expired=(await rows())[5];assert.equal(expired.state,"expired");assert.equal(expired.sealed_text,null);assert.equal(expired.sealed_route,null)
  assert.equal((await rows())[4].sealed_media,null)
  if(mode==="unified")for(const id of [4001,4010,4011,4012])assert.equal((await rows()).find(r=>r.update_id===id).sealed_media,null)
  assert.equal(await db.prepare("SELECT * FROM real_subscription").first(),null)
  await advance(7*24*60*60*1000);await tick();assert.equal((await rows()).length,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM probes").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_notifications").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_reaction_receipts").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_album_groups").first()).n,0)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM real_album_members").first()).n,0)
})
