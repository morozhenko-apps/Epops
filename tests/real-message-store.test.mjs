import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {Miniflare} from "miniflare"
import {claimNotification,finishNotification} from "../src/real-notification-store.ts"
import {sweepReactionReceipts} from "../src/real-reaction-receipt.ts"
import {ownerReaction} from "../src/reaction-contract.ts"
import {dispatchRealEvents} from "../src/real-runtime.ts"
import {sweepRealSubscription} from "../src/real-subscription.ts"
import {inspectTelegram} from "../src/ingress.ts"
import {readRealPhotoMetadata,stillRealPhotoReadable,enqueueRealMessage,enqueueRealReaction,hasDueRealEvent,claimRealEvent,finishRealEvent,claimRealReply,finishRealReply,sweepRealMessages,
  PAYLOAD_LIFETIME_MS,DEDUP_LIFETIME_MS,CLAIM_LEASE_MS,MAX_EVENT_ATTEMPTS} from "../src/real-message-store.ts"

const now=1700000000000
const grant={grantId:"fixturegrant",clientId:"fixtureclient"}
const input=(updateId=1,botId=7)=>({botId,ownerId:1234,message:{updateId,messageId:11,text:"Synthetic text"}});
async function fixture(t){
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response(null)}}",compatibilityDate:"2026-06-01",d1Databases:["DB"]});
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  for(const name of ["0001_probe.sql","0002_real_messages.sql","0004_real_message_grant.sql","0005_real_photo.sql","0006_real_notifications.sql","0007_real_reactions.sql","0008_real_albums.sql"])await db.exec(readFileSync("migrations/"+name,"utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"])
  return {db,key}
}
const row=(db,id)=>db.prepare("SELECT * FROM real_messages WHERE request_id=?").bind(id).first()
const count=async(db,table)=>(await db.prepare("SELECT count(*) AS n FROM "+table).first()).n
const enqueue=async(store,data=input(),at=now)=>{
  const result=await enqueueRealMessage(store,data,at);assert.equal(result.status,"accepted");return result
}

test("Additive migration preserves existing synthetic subscription and probe",async t=>{
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response(null)}}",compatibilityDate:"2026-06-01",d1Databases:["DB"]})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  const apply=name=>db.exec(readFileSync("migrations/"+name,"utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  await apply("0001_probe.sql")
  await db.prepare("INSERT INTO subscriptions VALUES(?,?,?)").bind("synthetic-sub","synthetic-ciphertext",now+1000).run()
  await db.prepare("INSERT INTO probes(id,marker,expires,received,replied,sub) VALUES(?,?,?,?,?,?)")
    .bind("synthetic-id","synthetic-marker",now+1000,1,1,"synthetic-sub").run()
  const before=await db.prepare("SELECT * FROM probes").all()
  const sub=await db.prepare("SELECT * FROM subscriptions").all()
  await apply("0002_real_messages.sql")
  await apply("0004_real_message_grant.sql")
  await db.prepare(`INSERT INTO real_messages(request_id,event_id,bot_id,update_id,accepted_at_ms,expires_at_ms,purge_at_ms,state,event_attempts)
    VALUES(?,?,?,?,?,?,?,'replied',1)`).bind(crypto.randomUUID(),crypto.randomUUID(),7,2,now,now+PAYLOAD_LIFETIME_MS,now+DEDUP_LIFETIME_MS).run()
  const realBefore=await db.prepare("SELECT * FROM real_messages").first()
  await apply("0005_real_photo.sql")
  const realAfter=await db.prepare("SELECT * FROM real_messages").first()
  assert.deepEqual(realAfter,{...realBefore,sealed_media:null})
  await apply("0006_real_notifications.sql")
  const note=crypto.randomUUID()
  await db.prepare("INSERT INTO real_notifications VALUES(?,?,?,?,'sent',NULL,NULL)").bind(note,"a".repeat(64),now,now+DEDUP_LIFETIME_MS).run()
  const noteBefore=await db.prepare("SELECT * FROM real_notifications").all()
  await apply("0007_real_reactions.sql")
  assert.deepEqual(await db.prepare("SELECT * FROM real_messages").first(),{...realAfter,kind:"message"})
  assert.deepEqual((await db.prepare("SELECT * FROM real_notifications").all()).results,noteBefore.results)
  const reactionReceipt=await db.prepare("INSERT INTO real_reaction_receipts(target_tag,intent_id,intent_kind,grant_id,client_id,accepted_at_ms,purge_at_ms) VALUES(?,?,?,?,?,?,?)")
    .bind("b".repeat(64),note,"notification",grant.grantId,grant.clientId,now,now+DEDUP_LIFETIME_MS).run()
  assert.equal(reactionReceipt.meta.changes,1)
  const receiptBefore=(await db.prepare("SELECT * FROM real_reaction_receipts").all()).results
  const queueBefore=await db.prepare("SELECT * FROM real_messages").first()
  await apply("0008_real_albums.sql")
  assert.deepEqual(await db.prepare("SELECT * FROM real_messages").first(),{...queueBefore,album:0})
  assert.deepEqual((await db.prepare("SELECT * FROM real_reaction_receipts").all()).results,receiptBefore)
  assert.deepEqual((await db.prepare("SELECT * FROM real_notifications").all()).results,noteBefore.results)
  assert.deepEqual((await db.prepare("SELECT * FROM probes").all()).results,before.results)
  assert.deepEqual((await db.prepare("SELECT * FROM subscriptions").all()).results,sub.results)
  assert.equal(await count(db,"real_messages"),1)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM pragma_foreign_key_check").first()).n,0)
})

test("Authenticated ingress candidate atomic enqueue, concurrent duplicate and per-bot identity",async t=>{
  const store=await fixture(t),secret="s".repeat(32)
  const request=new Request("https://fixture.invalid/telegram",{method:"POST",headers:{"X-Telegram-Bot-Api-Secret-Token":secret},
    body:JSON.stringify({update_id:1,message:{chat:{type:"private",id:1234},from:{id:1234,is_bot:false},message_id:11,text:"Synthetic text"}})})
  const result=await inspectTelegram(request,1234,secret)
  const data={botId:7,ownerId:1234,message:result.message}
  const pair=await Promise.all([enqueueRealMessage(store,data,now),enqueueRealMessage(store,data,now)])
  assert.deepEqual(pair.map(x=>x.status).sort(),["accepted","duplicate"])
  const accepted=pair.find(x=>x.status==="accepted")
  assert.equal(await count(store.db,"real_messages"),1)
  const saved=await row(store.db,accepted.requestId)
  assert.equal(saved.event_id,accepted.eventId);assert.notEqual(saved.event_id,saved.request_id)
  assert.equal(saved.expires_at_ms-now,PAYLOAD_LIFETIME_MS);assert.equal(saved.purge_at_ms-now,DEDUP_LIFETIME_MS)
  assert.ok(saved.sealed_text&&!saved.sealed_text.includes(data.message.text))
  assert.ok(saved.sealed_route&&!saved.sealed_route.includes(JSON.stringify({ownerId:1234,messageId:11})))
  assert.equal((await enqueueRealMessage(store,{...data,message:{...data.message,text:"different payload"}},now+100)).status,"duplicate")
  assert.deepEqual(await row(store.db,accepted.requestId),saved)
  await enqueue(store,input(1,8));assert.equal(await count(store.db,"real_messages"),2)
  assert.equal(await count(store.db,"subscriptions"),0);assert.equal(await count(store.db,"probes"),0)
  for(const invalid of [{...data,botId:0},{...data,ownerId:0},{...data,message:{...data.message,text:" "}},
    {...data,message:{...data.message,updateId:-1}},{...data,message:{...data.message,messageId:0}}])
    assert.equal((await enqueueRealMessage(store,invalid,now)).status,"unconfirmed")
  assert.equal(await count(store.db,"real_messages"),2)
  assert.equal((await enqueueRealMessage(store,input(3),0)).status,"unconfirmed")
  const wrongKey=await crypto.subtle.generateKey({name:"AES-GCM",length:128},false,["encrypt","decrypt"])
  assert.equal((await enqueueRealMessage({...store,key:wrongKey},input(3),now)).status,"unconfirmed")
  await assert.rejects(claimRealEvent({...store,key:wrongKey},grant,now),/store/)
})

test("Event claim CAS, retries stable ID, expiry recovery, stale completion cannot win",async t=>{
  const store=await fixture(t),accepted=await enqueue(store)
  const claims=await Promise.all([claimRealEvent(store,grant,now),claimRealEvent(store,grant,now)])
  const first=claims.find(Boolean);assert.equal(claims.filter(Boolean).length,1)
  assert.equal(first.requestId,accepted.requestId);assert.equal(first.eventId,accepted.eventId);assert.equal(first.text,input().message.text)
  assert.equal(first.attempt,1);assert.equal(first.ownerId,1234);assert.equal(first.botId,7)
  assert.equal(await claimRealEvent(store,grant,now+CLAIM_LEASE_MS-1),null)
  assert.equal(await claimRealEvent(store,{grantId:"other",clientId:"other"},now+CLAIM_LEASE_MS),null)
  const second=await claimRealEvent(store,grant,now+CLAIM_LEASE_MS)
  assert.equal(second.eventId,first.eventId);assert.notEqual(second.token,first.token);assert.equal(second.attempt,2)
  assert.equal(await finishRealEvent(store.db,first.requestId,first.token,"success",now+CLAIM_LEASE_MS),false)
  assert.equal(await finishRealEvent(store.db,second.requestId,second.token,"retryable",now+CLAIM_LEASE_MS),true)
  const due=now+3*CLAIM_LEASE_MS
  assert.equal(await claimRealEvent(store,grant,due-1),null)
  const third=await claimRealEvent(store,grant,due)
  assert.equal(third.attempt,3);assert.equal(third.eventId,first.eventId)
  assert.equal(await finishRealEvent(store.db,third.requestId,third.token,"success",due+1),true)
  assert.equal((await row(store.db,accepted.requestId)).event_confirmed,1)
  assert.equal(await claimRealEvent(store,grant,due+2),null)
})

test("Late reply wins over event receipt, only one Telegram claim and terminal erasure",async t=>{
  const store=await fixture(t),a=await enqueue(store)
  assert.equal(await claimRealReply(store,a.requestId,grant,now),null)
  const event=await claimRealEvent(store,grant,now)
  assert.equal(await claimRealReply(store,a.requestId,{grantId:"other",clientId:"other"},now+1),null)
  const claims=await Promise.all([claimRealReply(store,a.requestId,grant,now+1),claimRealReply(store,a.requestId,grant,now+1)])
  assert.equal(claims.filter(Boolean).length,1)
  const reply=claims.find(Boolean)
  assert.deepEqual({owner:reply.ownerId,message:reply.messageId},{owner:1234,message:11})
  assert.equal((await row(store.db,a.requestId)).sealed_text,null)
  assert.equal(await finishRealEvent(store.db,event.requestId,event.token,"success",now+2),false)
  assert.equal(await claimRealReply(store,a.requestId,grant,now+2),null)
  assert.equal(await finishRealReply(store.db,a.requestId,crypto.randomUUID(),"replied",now+2),false)
  assert.equal(await finishRealReply(store.db,a.requestId,reply.token,"replied",now+2),true)
  const result=await row(store.db,a.requestId)
  assert.equal(result.state,"replied");assert.equal(result.sealed_text,null);assert.equal(result.sealed_route,null)
  assert.equal(await finishRealReply(store.db,a.requestId,reply.token,"replied",now+2),false)
  assert.equal(await claimRealReply(store,a.requestId,grant,now+2),null)
})

test("Abandoned Telegram send becomes unknown, explicit failed and unknown outcomes erase",async t=>{
  const store=await fixture(t)
  for(const [id,outcome] of [[1,"unknown"],[2,"failed"],[3,"abandoned"]]){
    const a=await enqueue(store,input(id),now+id),e=await claimRealEvent(store,grant,now+id)
    assert.equal(e.requestId,a.requestId)
    await finishRealEvent(store.db,e.requestId,e.token,"success",now+id)
    const claim=await claimRealReply(store,a.requestId,grant,now+id)
    if(outcome==="abandoned"){
      assert.equal(await claimRealReply(store,a.requestId,grant,now+id+CLAIM_LEASE_MS),null)
      assert.equal((await sweepRealMessages(store.db,now+id+CLAIM_LEASE_MS)).erased,1)
      assert.equal(await finishRealReply(store.db,a.requestId,claim.token,"replied",now+id+CLAIM_LEASE_MS),false)
    }else assert.equal(await finishRealReply(store.db,a.requestId,claim.token,outcome,now+id),true)
    const r=await row(store.db,a.requestId)
    assert.equal(r.state,outcome==="abandoned"?"unknown":outcome);assert.equal(r.sealed_text,null);assert.equal(r.sealed_route,null)
    assert.equal(await claimRealReply(store,a.requestId,grant,now+id+CLAIM_LEASE_MS),null)
  }
})

test("Exhausted event attempts remain available only for bounded late reply, explicit failure wipes",async t=>{
  const store=await fixture(t),a=await enqueue(store)
  let current=now
  for(let i=1;i<=MAX_EVENT_ATTEMPTS;i++){
    const c=await claimRealEvent(store,grant,current);assert.equal(c.attempt,i);assert.equal(c.eventId,a.eventId)
    current+=CLAIM_LEASE_MS
  }
  assert.equal(await claimRealEvent(store,grant,current),null)
  assert.equal((await sweepRealMessages(store.db,current)).exhausted,1)
  assert.equal((await row(store.db,a.requestId)).state,"awaiting_reply")
  assert.ok(await claimRealReply(store,a.requestId,grant,current))
  const b=await enqueue(store,input(2),current)
  const c=await claimRealEvent(store,grant,current)
  for(let i=1;i<=MAX_EVENT_ATTEMPTS;i++){
    const next=i===1?c:await claimRealEvent(store,grant,current)
    assert.equal(next.attempt,i);assert.equal(await finishRealEvent(store.db,next.requestId,next.token,"retryable",current),true)
    current+=CLAIM_LEASE_MS*2**(i-1)
  }
  assert.equal(await claimRealEvent(store,grant,current),null);assert.equal((await row(store.db,b.requestId)).state,"awaiting_reply")
  const d=await enqueue(store,input(3),current),event=await claimRealEvent(store,grant,current)
  assert.equal(await finishRealEvent(store.db,d.requestId,event.token,"failed",current),true)
  const r=await row(store.db,d.requestId);assert.equal(r.state,"failed");assert.equal(r.sealed_text,null);assert.equal(r.sealed_route,null)
})

test("Hard logical deadline, bounded wipe and seven-day dedup purge",async t=>{
  const store=await fixture(t),a=await enqueue(store),b=await enqueue(store,input(2))
  const e=await claimRealEvent(store,grant,now);assert.ok(e)
  const expired=now+PAYLOAD_LIFETIME_MS
  assert.equal(await claimRealEvent(store,grant,expired),null);assert.equal(await claimRealReply(store,e.requestId,grant,expired),null)
  assert.equal((await sweepRealMessages(store.db,expired,1)).erased,1)
  assert.equal((await sweepRealMessages(store.db,expired,1)).erased,1)
  for(const id of [a.requestId,b.requestId]){
    const r=await row(store.db,id);assert.equal(r.state,"expired");assert.equal(r.sealed_route,null);assert.equal(r.sealed_text,null)
  }
  assert.equal((await enqueueRealMessage(store,input(),now+DEDUP_LIFETIME_MS-1)).status,"duplicate")
  assert.equal((await sweepRealMessages(store.db,now+DEDUP_LIFETIME_MS-1)).purged,0)
  assert.equal((await sweepRealMessages(store.db,now+DEDUP_LIFETIME_MS,1)).purged,1)
  assert.equal((await sweepRealMessages(store.db,now+DEDUP_LIFETIME_MS,1)).purged,1)
  assert.equal(await count(store.db,"real_messages"),0)
  assert.ok(await enqueue(store,input(),now+DEDUP_LIFETIME_MS))
})

test("Ciphertext tamper and cross-request/purpose swapping fail closed",async t=>{
  const store=await fixture(t),a=await enqueue(store),b=await enqueue(store,input(2),now+1)
  const other=await row(store.db,b.requestId)
  await store.db.prepare("UPDATE real_messages SET sealed_text=? WHERE request_id=?").bind(other.sealed_text,a.requestId).run()
  await assert.rejects(claimRealEvent(store,grant,now),/sealed/)
  assert.equal((await row(store.db,a.requestId)).state,"failed")
  const e=await claimRealEvent(store,grant,now+1);assert.equal(e.requestId,b.requestId)
  await store.db.prepare("UPDATE real_messages SET sealed_route=sealed_text WHERE request_id=?").bind(b.requestId).run()
  await assert.rejects(claimRealReply(store,b.requestId,grant,now+1),/sealed/)
  const r=await row(store.db,b.requestId);assert.equal(r.state,"failed");assert.equal(r.sealed_route,null);assert.equal(r.sealed_text,null)
})

test("Encrypted photo metadata belongs only to exact dispatched grant and is erased at claim",async t=>{
  const store=await fixture(t),photo={fileId:"fixture_file",fileUniqueId:"fixture_unique",bytes:50,width:1,height:1}
  const a=await enqueue(store,{...input(),message:{...input().message,photo}})
  const saved=await row(store.db,a.requestId);assert.ok(saved.sealed_media&&!saved.sealed_media.includes(photo.fileId))
  assert.equal(await readRealPhotoMetadata(store,a.requestId,grant,now),null)
  const event=await claimRealEvent(store,grant,now);assert.equal(event.requestId,a.requestId)
  assert.equal(await readRealPhotoMetadata(store,a.requestId,{grantId:"foreign",clientId:"foreign"},now),null)
  assert.equal(await readRealPhotoMetadata(store,a.requestId,grant,now+PAYLOAD_LIFETIME_MS),null)
  const snapshot=await readRealPhotoMetadata(store,a.requestId,grant,now)
  assert.deepEqual(snapshot.metadata,photo);assert.equal(await stillRealPhotoReadable(store.db,snapshot,grant,now),true)
  const reply=await claimRealReply(store,a.requestId,grant,now);assert.ok(reply)
  assert.equal((await row(store.db,a.requestId)).sealed_media,null)
  assert.equal(await readRealPhotoMetadata(store,a.requestId,grant,now),null)
  assert.equal(await stillRealPhotoReadable(store.db,snapshot,grant,now),false)
})

test("An idle dispatch does not use OAuth grant listing",async t=>{
  const store=await fixture(t)
  await store.db.exec(readFileSync("migrations/0003_real_subscription.sql","utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  await store.db.prepare("INSERT INTO real_subscription VALUES(1,?,?,?,'active',?,?,NULL,NULL)").bind("a".repeat(64),grant.grantId,grant.clientId,"fixture-sealed",now+60000).run()
  let lists=0
  const env={DB:store.db,OAUTH_PROVIDER:{async listUserGrants(){lists++;return {items:[]}}},ORIGIN:"https://fixture.invalid",
    REAL_MESSAGE_ENABLED:"true",REAL_TRANSPORT_ENABLED:"true",REAL_STORAGE_KEY:Buffer.alloc(32,7).toString("base64"),CALLBACK_ORIGIN:"https://fixture.openai.com",
    TELEGRAM_BOT_TOKEN:"12345:"+"x".repeat(32),TELEGRAM_OWNER_ID:"1234",TELEGRAM_WEBHOOK_SECRET:"x".repeat(32)}
  await dispatchRealEvents(env,()=>now)
  assert.equal(lists,0)
  const a=await enqueue(store,input(1),now)
  assert.equal(await hasDueRealEvent(store.db,now-1),false)
  assert.equal(await hasDueRealEvent(store.db,now),true)
  await dispatchRealEvents(env,()=>now)
  assert.equal(lists,1);assert.equal((await row(store.db,a.requestId)).event_attempts,0)
  const claimed=await claimRealEvent(store,grant,now)
  assert.equal(await hasDueRealEvent(store.db,now+1),false)
  assert.equal(await hasDueRealEvent(store.db,now+CLAIM_LEASE_MS),false)
  await store.db.prepare("UPDATE real_subscription SET expires_at_ms=?").bind(now+2*CLAIM_LEASE_MS).run()
  assert.equal(await hasDueRealEvent(store.db,now+CLAIM_LEASE_MS),true)
  await store.db.prepare("UPDATE real_subscription SET grant_id='different'").run()
  assert.equal(await hasDueRealEvent(store.db,now+CLAIM_LEASE_MS),false)
  await store.db.prepare("UPDATE real_subscription SET grant_id=?").bind(grant.grantId).run()
  await finishRealEvent(store.db,a.requestId,claimed.token,"failed",now+1)
  assert.equal(await hasDueRealEvent(store.db,now+2),false)
  await dispatchRealEvents(env,()=>now+2);assert.equal(lists,1)
})

test("An expiring subscription retains only a live renewal reservation",async t=>{
  const store=await fixture(t)
  await store.db.exec(readFileSync("migrations/0003_real_subscription.sql","utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const id="a".repeat(64),token=crypto.randomUUID()
  await store.db.prepare("INSERT INTO real_subscription VALUES(1,?,?,?,'active',?,?,?,?)").bind(id,grant.grantId,grant.clientId,"fixture-sealed",now,token,now+1).run()
  await sweepRealSubscription({DB:store.db},now)
  const pending=await store.db.prepare("SELECT * FROM real_subscription").first()
  assert.equal(pending?.state,"pending");assert.equal(pending?.sealed,null);assert.equal(pending?.expires_at_ms,0);assert.equal(pending?.claim_token,token)
  await sweepRealSubscription({DB:store.db},now+1)
  assert.equal(await store.db.prepare("SELECT * FROM real_subscription").first(),null)
})

test("An expired Telegram send receipt is terminal unknown even before maintenance",async t=>{
  const store=await fixture(t)
  const accepted=await enqueue(store)
  const event=await claimRealEvent(store,grant,now)
  const reply=await claimRealReply(store,accepted.requestId,grant,now)
  assert.ok(event&&reply)
  assert.equal(await finishRealReply(store.db,accepted.requestId,reply.token,"replied",now+CLAIM_LEASE_MS),false)
  const terminal=await row(store.db,accepted.requestId)
  assert.equal(terminal.state,"unknown");assert.equal(terminal.sealed_route,null);assert.equal(terminal.lease_token,null)
  assert.equal(await claimRealReply(store,accepted.requestId,grant,now+CLAIM_LEASE_MS),null)
  const second=await enqueue(store,input(2),now),later=now+PAYLOAD_LIFETIME_MS-1
  assert.ok(await claimRealEvent(store,grant,later))
  const due=await claimRealReply(store,second.requestId,grant,later)
  assert.ok(due)
  assert.equal(await finishRealReply(store.db,second.requestId,due.token,"replied",later+1),false)
  assert.equal((await row(store.db,second.requestId)).state,"unknown")
})


test("Reaction queue has immutable positive receipt, bound owner grant, monotone admission and no reply or photo",async t=>{
  const store=await fixture(t),a=await enqueue(store),tag="a".repeat(64)
  await claimRealEvent(store,grant,now)
  const reply=await claimRealReply(store,a.requestId,grant,now)
  assert.equal(await finishRealReply(store.db,a.requestId,reply.token,"replied",now,{tag,grant}),true)
  assert.equal(await count(store.db,"real_reaction_receipts"),1)
  const target={botId:7,ownerId:1234,tag,grant,reaction:{updateId:2,targetId:999,date:now/1000,oldEmoji:[],newEmoji:["👍"]}}
  const outcomes=await Promise.all([enqueueRealReaction(store,target,now),enqueueRealReaction(store,target,now)])
  assert.deepEqual(outcomes.map(x=>x.status).sort(),["accepted","duplicate"])
  const accepted=outcomes.find(x=>x.status==="accepted")
  assert.equal((await row(store.db,accepted.requestId)).kind,"reaction")
  assert.equal(await claimRealEvent(store,grant,now),null) // OFF
  assert.equal(await claimRealEvent(store,{grantId:"other",clientId:"other"},now,true),null)
  const claim=await claimRealEvent(store,grant,now,true)
  assert.equal(claim.requestId,accepted.requestId)
  assert.match(claim.text,/informational owner reaction. Do not reply/)
  assert.match(claim.text,new RegExp(a.requestId))
  assert.ok(!claim.text.includes("999"))
  assert.equal(await claimRealReply(store,claim.requestId,grant,now),null)
  assert.equal(await readRealPhotoMetadata(store,claim.requestId,grant,now),null)
  assert.equal(await finishRealEvent(store.db,claim.requestId,claim.token,"success",now),true)
  const done=await row(store.db,claim.requestId)
  assert.equal(done.event_confirmed,1);assert.equal(done.sealed_text,null);assert.equal(done.sealed_route,null)
  assert.equal(await claimRealReply(store,claim.requestId,grant,now),null)
  assert.equal((await enqueueRealReaction(store,{...target,reaction:{...target.reaction,updateId:1}},now)).status,"duplicate")
  assert.equal((await enqueueRealReaction(store,{...target,tag:"b".repeat(64),reaction:{...target.reaction,updateId:3}},now)).status,"duplicate")
  const removal={...target,reaction:{...target.reaction,updateId:3,oldEmoji:["👍"],newEmoji:[]}}
  const removed=await enqueueRealReaction(store,removal,now)
  assert.equal(removed.status,"accepted")
  const c=await claimRealEvent(store,grant,now,true)
  assert.match(c.text,/New emoji \(JSON\): \[\]/)
  await finishRealEvent(store.db,c.requestId,c.token,"failed",now)
  assert.equal((await row(store.db,c.requestId)).sealed_text,null)
})
test("Owner reaction parser accepts ordinary emoji changes only",()=>{
  const base={update_id:5,message_reaction:{chat:{type:"private",id:1234},user:{id:1234,is_bot:false},message_id:7,date:1700000000,old_reaction:[],new_reaction:[{type:"emoji",emoji:"👍"}]}}
  assert.deepEqual(ownerReaction(base,1234),{updateId:5,targetId:7,date:1700000000,oldEmoji:[],newEmoji:["👍"]})
  for(const delta of [{chat:{type:"group",id:1234}},{user:{id:1,is_bot:false}},{user:{id:1234,is_bot:true}},{actor_chat:{}},{message_id:0},{date:0},
    {new_reaction:[{type:"custom_emoji",custom_emoji_id:"1"}]},{new_reaction:[{type:"paid"}]},{new_reaction:[{type:"emoji",emoji:"Epops bridge v1"}]},
    {new_reaction:[{type:"emoji",emoji:"👍"},{type:"emoji",emoji:"👍"}]},{new_reaction:[]},{old_reaction:null}]){
    assert.equal(ownerReaction({...base,message_reaction:{...base.message_reaction,...delta}},1234),null)
  }
  assert.equal(ownerReaction({...base,message:{}},1234),null)
})


test("Reaction receipts are atomically coupled to confirmed sends, not stale or ambiguous claims",async t=>{
  const store=await fixture(t),db=store.db,tag="b".repeat(64),id=crypto.randomUUID()
  const notification=await claimNotification(db,id,"c".repeat(64),now)
  assert.equal(await finishNotification(db,id,notification.token,"sent",now,{tag,grant}),true)
  const saved=await db.prepare("SELECT * FROM real_reaction_receipts").first()
  assert.equal(saved.intent_id,id);assert.equal(saved.intent_kind,"notification")
  const second=crypto.randomUUID(),claim=await claimNotification(db,second,"d".repeat(64),now)
  // Conflict cannot partially update the sending claim.
  await assert.rejects(finishNotification(db,second,claim.token,"sent",now,{tag,grant}))
  assert.equal((await db.prepare("SELECT state FROM real_notifications WHERE notification_id=?").bind(second).first()).state,"sending")
  assert.equal(await finishNotification(db,second,claim.token,"unknown",now),true)
  assert.deepEqual(await db.prepare("SELECT * FROM real_reaction_receipts").first(),saved)
  const a=await enqueue(store)
  await claimRealEvent(store,grant,now)
  const reply=await claimRealReply(store,a.requestId,grant,now)
  assert.equal(await finishRealReply(db,a.requestId,reply.token,"replied",now,{tag:"e".repeat(64),grant:{grantId:"other",clientId:"other"}}),false)
  assert.equal((await row(db,a.requestId)).state,"telegram_sending")
  assert.equal(await finishRealReply(db,a.requestId,reply.token,"replied",now+CLAIM_LEASE_MS,{tag:"e".repeat(64),grant}),false)
  assert.equal((await row(db,a.requestId)).state,"unknown")
  assert.equal(await count(db,"real_reaction_receipts"),1)
  await sweepReactionReceipts(db,now+DEDUP_LIFETIME_MS-1);assert.equal(await count(db,"real_reaction_receipts"),1)
  await sweepReactionReceipts(db,now+DEDUP_LIFETIME_MS);assert.equal(await count(db,"real_reaction_receipts"),0)
})
