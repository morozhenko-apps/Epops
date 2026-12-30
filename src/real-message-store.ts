import {validOwnerDocument,type OwnerDocument} from "./document-contract.ts"
import {validAlbumPhotos} from "./album-contract.ts"
import type { OwnerMessage } from "./ingress.ts"
import {validOwnerPhoto,type OwnerPhoto} from "./photo-contract.ts"
import {reactionText,type OwnerReaction} from "./reaction-contract.ts"
import {receiptInsert,type ReceiptInput} from "./real-reaction-receipt.ts"
import type { MessageGrant } from "./message-scope.ts"

export const PAYLOAD_LIFETIME_MS=24*60*60*1000
export const DEDUP_LIFETIME_MS=7*PAYLOAD_LIFETIME_MS
export const CLAIM_LEASE_MS=60*1000
export const MAX_EVENT_ATTEMPTS=5
export const SWEEP_LIMIT=50
type Store={db:D1Database,key:CryptoKey}
type Incoming={botId:number,ownerId:number,message:OwnerMessage}
type EventClaim={requestId:string,eventId:string,token:string,attempt:number,text:string,acceptedAt:number,expiresAt:number,botId:number,ownerId:number}
type ReplyClaim={requestId:string,token:string,ownerId:number,messageId:number,botId:number,expiresAt:number}
type EnqueueResult={status:"accepted",requestId:string,eventId:string}|{status:"duplicate"}|{status:"unconfirmed"}
type ClaimRow={kind:"message"|"reaction",request_id:string,event_id:string,event_attempts:number,lease_token:string,sealed_text:string,sealed_route:string,accepted_at_ms:number,expires_at_ms:number,bot_id:number}
type ReplyRow={request_id:string,lease_token:string,sealed_route:string,expires_at_ms:number,bot_id:number}
type Outcome="success"|"retryable"|"failed"
type ReplyOutcome="replied"|"failed"|"unknown"
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const textEncoder=new TextEncoder()
const safeId=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0
const positiveId=(n:unknown):n is number=>safeId(n)&&n>0
const validTime=(n:unknown):n is number=>positiveId(n)&&n<=Number.MAX_SAFE_INTEGER-DEDUP_LIFETIME_MS
const validGrant=(g:MessageGrant)=>typeof g?.grantId==="string"&&typeof g.clientId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(g.grantId)&&/^[A-Za-z0-9_-]{1,128}$/.test(g.clientId)
const validUuid=(s:unknown):s is string=>typeof s==="string"&&uuid.test(s)
const validText=(s:unknown):s is string=>typeof s==="string"&&!!s.trim()&&textEncoder.encode(s).length<=1024*1024
const validKey=(key:CryptoKey)=>key?.type==="secret"&&key.algorithm.name==="AES-GCM"&&("length" in key.algorithm)&&key.algorithm.length===256&&key.usages.includes("encrypt")&&key.usages.includes("decrypt")
const b64=(buffer:ArrayBuffer|Uint8Array)=>{
  const a=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer)
  let result=""
  for(let i=0;i<a.length;i+=8192)result+=String.fromCharCode(...a.subarray(i,i+8192))
  return btoa(result)
}
const fromB64=(s:string)=>Uint8Array.from(atob(s),x=>x.charCodeAt(0))
function aad(requestId:string,purpose:"text"|"route"|"media"|"album-member"|"document"){return textEncoder.encode("epops:real:v1:"+requestId+":"+purpose)}
export async function seal(key:CryptoKey,requestId:string,purpose:"text"|"route"|"media"|"album-member"|"document",value:string){
  const iv=crypto.getRandomValues(new Uint8Array(12))
  return b64(iv)+"."+b64(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(requestId,purpose)},key,textEncoder.encode(value)))
}
export async function open(key:CryptoKey,requestId:string,purpose:"text"|"route"|"media"|"album-member"|"document",value:string){
  const parts=value.split(".")
  if(parts.length!==2)throw Error("sealed")
  const iv=fromB64(parts[0]),cipher=fromB64(parts[1])
  if(iv.length!==12||cipher.length<16||cipher.length>1024*1024+64)throw Error("sealed")
  return new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad(requestId,purpose)},key,cipher))
}
function changes(result:D1Result<unknown>,limit=1){
  const count=result?.meta?.changes
  if(result?.success!==true||!Number.isSafeInteger(count)||count<0||count>limit)throw Error("store")
  return count
}

/** One atomic insert; a retry cannot overwrite the original payload or IDs.
 * An unconfirmed write is never treated as accepted by the HTTP caller. */
export async function enqueueRealMessage(store:Store,input:Incoming,now:number):Promise<EnqueueResult>{
  try{
    if(!validTime(now)||!validKey(store.key)||!positiveId(input.botId)||!positiveId(input.ownerId)||
      !safeId(input.message.updateId)||!positiveId(input.message.messageId)||!validText(input.message.text)||
      (input.message.photo!==undefined&&!validOwnerPhoto(input.message.photo))||
      (input.message.document!==undefined&&!validOwnerDocument(input.message.document))||(input.message.photo!==undefined&&input.message.document!==undefined))return {status:"unconfirmed"}
    const requestId=crypto.randomUUID(),eventId=crypto.randomUUID()
    const text=await seal(store.key,requestId,"text",input.message.text)
    const route=await seal(store.key,requestId,"route",JSON.stringify({ownerId:input.ownerId,messageId:input.message.messageId}))
    const media=input.message.photo?await seal(store.key,requestId,"media",JSON.stringify(input.message.photo)):input.message.document?await seal(store.key,requestId,"document",JSON.stringify(input.message.document)):null
    const result=await store.db.prepare(`INSERT INTO real_messages
      (request_id,event_id,bot_id,update_id,accepted_at_ms,expires_at_ms,purge_at_ms,state,next_attempt_at_ms,sealed_text,sealed_route,sealed_media)
      VALUES (?,?,?,?,?,?,?,'queued',?,?,?,?) ON CONFLICT(bot_id,update_id) DO NOTHING`)
      .bind(requestId,eventId,input.botId,input.message.updateId,now,now+PAYLOAD_LIFETIME_MS,now+DEDUP_LIFETIME_MS,now,text,route,media).run()
    return changes(result)===1?{status:"accepted",requestId,eventId}:{status:"duplicate"}
  }catch{return {status:"unconfirmed"}}
}

/** Correlation is a historical receipt, not permission to reply. Atomic queue
 * admission and monotone receipt advance share the same write transaction. */
export async function enqueueRealReaction(store:Store,input:{botId:number,ownerId:number,reaction:OwnerReaction,tag:string,grant:MessageGrant},now:number):Promise<EnqueueResult>{
  try{
    const {reaction:r,tag,grant}=input
    if(!validTime(now)||!validKey(store.key)||!positiveId(input.botId)||!positiveId(input.ownerId)||!validGrant(grant)||
      !/^[a-f0-9]{64}$/.test(tag)||!safeId(r.updateId)||!positiveId(r.date)||r.date>Math.floor(now/1000))return {status:"unconfirmed"}
    const previous=await store.db.prepare(`SELECT intent_id,intent_kind FROM real_reaction_receipts WHERE target_tag=?
      AND grant_id=? AND client_id=? AND purge_at_ms>? AND accepted_at_ms<?`).bind(tag,grant.grantId,grant.clientId,now,(r.date+1)*1000)
      .first<{intent_id:string,intent_kind:"reply"|"notification"}>()
    if(!previous)return {status:"duplicate"}
    if(!validUuid(previous.intent_id)||!["reply","notification"].includes(previous.intent_kind))return {status:"unconfirmed"}
    const requestId=crypto.randomUUID(),eventId=crypto.randomUUID()
    const text=await seal(store.key,requestId,"text",reactionText(r,previous.intent_kind,previous.intent_id))
    const route=await seal(store.key,requestId,"route",JSON.stringify({ownerId:input.ownerId}))
    const [insert,update]=await store.db.batch([
      store.db.prepare(`INSERT INTO real_messages
        (request_id,event_id,bot_id,update_id,accepted_at_ms,expires_at_ms,purge_at_ms,state,next_attempt_at_ms,sealed_text,sealed_route,dispatch_grant_id,dispatch_client_id,kind)
        SELECT ?,?,?,?,?,?,?,'queued',?,?,?,?,?,'reaction' FROM real_reaction_receipts
        WHERE target_tag=? AND grant_id=? AND client_id=? AND intent_id=? AND intent_kind=? AND purge_at_ms>? AND accepted_at_ms<?
        AND (last_date<? OR (last_date=? AND last_update_id<?)) ON CONFLICT(bot_id,update_id) DO NOTHING`)
        .bind(requestId,eventId,input.botId,r.updateId,now,now+PAYLOAD_LIFETIME_MS,now+DEDUP_LIFETIME_MS,now,text,route,grant.grantId,grant.clientId,
          tag,grant.grantId,grant.clientId,previous.intent_id,previous.intent_kind,now,(r.date+1)*1000,r.date,r.date,r.updateId),
      store.db.prepare(`UPDATE real_reaction_receipts SET last_date=?,last_update_id=? WHERE target_tag=?
        AND EXISTS(SELECT 1 FROM real_messages WHERE request_id=? AND kind='reaction')`).bind(r.date,r.updateId,tag,requestId)
    ])
    const a=changes(insert),b=changes(update)
    if(a!==b)return {status:"unconfirmed"}
    return a===1?{status:"accepted",requestId,eventId}:{status:"duplicate"}
  }catch{return {status:"unconfirmed"}}
}

const dueEventTiming="expires_at_ms>? AND accepted_at_ms<=? AND event_attempts<?"
const dueEventState="((state='queued' AND next_attempt_at_ms<=?) OR (state='event_sending' AND lease_until_ms<=?))"
const dueEventGrant=(grantId:string,clientId:string)=>`((event_attempts=0 AND dispatch_grant_id IS NULL AND dispatch_client_id IS NULL) OR (dispatch_grant_id=${grantId} AND dispatch_client_id=${clientId}))`
/** Cheap eligibility only; the actual claim and provider authorization remain
 * authoritative. The active slot must match any existing dispatch binding. */
export async function hasDueRealEvent(db:D1Database,now:number,reactions=false,albums=false):Promise<boolean>{
  if(!validTime(now))return false
  return !!await db.prepare(`SELECT 1 FROM real_messages WHERE (kind='message' OR ?=1) AND (album=0 OR ?=1) AND ${dueEventTiming}
    AND ${dueEventState} AND EXISTS (SELECT 1 FROM real_subscription s WHERE s.slot=1 AND s.state='active' AND s.expires_at_ms>?
    AND ${dueEventGrant("s.grant_id","s.client_id")}) LIMIT 1`).bind(Number(reactions),Number(albums),now,now,MAX_EVENT_ATTEMPTS,now,now,now).first()
}

/** Atomic selection and lease acquisition. A stale event lease is recoverable
 * up to the attempt cap. Every claim returns the original request/event IDs. */
export async function claimRealEvent(store:Store,grant:MessageGrant,now:number,reactions=false,albums=false):Promise<EventClaim|null>{
  if(!validTime(now)||!validKey(store.key)||!validGrant(grant))throw Error("store")
  const token=crypto.randomUUID()
  const row=await store.db.prepare(`UPDATE real_messages SET state='event_sending',event_attempts=event_attempts+1,
    next_attempt_at_ms=NULL,lease_token=?,lease_until_ms=?,dispatch_grant_id=?,dispatch_client_id=?
    WHERE request_id=(SELECT request_id FROM real_messages WHERE (kind='message' OR ?=1) AND (album=0 OR ?=1) AND ${dueEventTiming}
    AND ${dueEventGrant("?","?")} AND ${dueEventState}
    ORDER BY COALESCE(next_attempt_at_ms,lease_until_ms),accepted_at_ms,request_id LIMIT 1)
    RETURNING kind,request_id,event_id,event_attempts,lease_token,sealed_text,sealed_route,accepted_at_ms,expires_at_ms,bot_id`)
    .bind(token,now+CLAIM_LEASE_MS,grant.grantId,grant.clientId,Number(reactions),Number(albums),now,now,MAX_EVENT_ATTEMPTS,grant.grantId,grant.clientId,now,now).first<ClaimRow>()
  if(!row)return null
  if(row.lease_token!==token||!validUuid(row.request_id)||!validUuid(row.event_id)||!positiveId(row.event_attempts)||row.event_attempts>MAX_EVENT_ATTEMPTS)throw Error("store")
  try{
    const text=await open(store.key,row.request_id,"text",row.sealed_text)
    const route=JSON.parse(await open(store.key,row.request_id,"route",row.sealed_route))
    if(!validText(text)||!route||!positiveId(route.ownerId)||
      !(row.kind==="message"&&Object.keys(route).length===2&&positiveId(route.messageId)||row.kind==="reaction"&&Object.keys(route).length===1))throw Error("sealed")
    return {requestId:row.request_id,eventId:row.event_id,token,attempt:row.event_attempts,text,acceptedAt:row.accepted_at_ms,expiresAt:row.expires_at_ms,botId:row.bot_id,ownerId:route.ownerId}
  }catch{
    await finishRealEvent(store.db,row.request_id,token,"failed",now)
    throw Error("sealed")
  }
}

/** A late event response cannot overwrite a reply claim or a superseding lease. */
export async function finishRealEvent(db:D1Database,requestId:string,token:string,outcome:Outcome,now:number):Promise<boolean>{
  if(!validTime(now)||!validUuid(requestId)||!validUuid(token)||!["success","retryable","failed"].includes(outcome))throw Error("store")
  let result:D1Result<unknown>
  if(outcome==="success")result=await db.prepare(`UPDATE real_messages SET state=CASE WHEN kind='reaction' THEN 'replied' ELSE 'awaiting_reply' END,event_confirmed=1,lease_token=NULL,lease_until_ms=NULL,
    sealed_text=CASE WHEN kind='reaction' THEN NULL ELSE sealed_text END,sealed_route=CASE WHEN kind='reaction' THEN NULL ELSE sealed_route END,
    dispatch_grant_id=CASE WHEN kind='reaction' THEN NULL ELSE dispatch_grant_id END,dispatch_client_id=CASE WHEN kind='reaction' THEN NULL ELSE dispatch_client_id END
    WHERE request_id=? AND state='event_sending' AND lease_token=? AND expires_at_ms>?`).bind(requestId,token,now).run()
  else if(outcome==="failed")result=await db.prepare(`UPDATE real_messages SET state='failed',lease_token=NULL,lease_until_ms=NULL,sealed_text=NULL,sealed_route=NULL,sealed_media=NULL,dispatch_grant_id=NULL,dispatch_client_id=NULL
    WHERE request_id=? AND state='event_sending' AND lease_token=?`).bind(requestId,token).run()
  else result=await db.prepare(`UPDATE real_messages SET
    state=CASE WHEN event_attempts>=? THEN CASE WHEN kind='reaction' THEN 'failed' ELSE 'awaiting_reply' END ELSE 'queued' END,
    sealed_text=CASE WHEN kind='reaction' AND event_attempts>=5 THEN NULL ELSE sealed_text END,
    sealed_route=CASE WHEN kind='reaction' AND event_attempts>=5 THEN NULL ELSE sealed_route END,
    dispatch_grant_id=CASE WHEN kind='reaction' AND event_attempts>=5 THEN NULL ELSE dispatch_grant_id END,
    dispatch_client_id=CASE WHEN kind='reaction' AND event_attempts>=5 THEN NULL ELSE dispatch_client_id END,
    next_attempt_at_ms=CASE WHEN event_attempts>=? THEN NULL ELSE MIN(expires_at_ms,? + (? << (event_attempts-1))) END,
    lease_token=NULL,lease_until_ms=NULL WHERE request_id=? AND state='event_sending' AND lease_token=? AND expires_at_ms>?`)
    .bind(MAX_EVENT_ATTEMPTS,MAX_EVENT_ATTEMPTS,now,CLAIM_LEASE_MS,requestId,token,now).run()
  return changes(result)===1
}

/** This private storage primitive is not an authorization boundary. A future
 * runtime must authenticate the dedicated real-message grant before invoking
 * it. Telegram routing is decrypted only after an exact one-time CAS claim. */
export async function claimRealReply(store:Store,requestId:string,grant:MessageGrant,now:number):Promise<ReplyClaim|null>{
  if(!validTime(now)||!validUuid(requestId)||!validKey(store.key)||!validGrant(grant))throw Error("store")
  const token=crypto.randomUUID()
  const row=await store.db.prepare(`UPDATE real_messages SET state='telegram_sending',next_attempt_at_ms=NULL,
    lease_token=?,lease_until_ms=?,sealed_text=NULL,sealed_media=NULL
    WHERE request_id=? AND kind='message' AND expires_at_ms>? AND accepted_at_ms<=? AND event_attempts>0 AND dispatch_grant_id=? AND dispatch_client_id=? AND state IN ('queued','event_sending','awaiting_reply')
    RETURNING request_id,lease_token,sealed_route,expires_at_ms,bot_id`).bind(token,now+CLAIM_LEASE_MS,requestId,now,now,grant.grantId,grant.clientId).first<ReplyRow>()
  if(!row)return null
  if(row.request_id!==requestId||row.lease_token!==token)throw Error("store")
  try{
    const route=JSON.parse(await open(store.key,requestId,"route",row.sealed_route))
    if(!route||Object.keys(route).length!==2||!positiveId(route.ownerId)||!positiveId(route.messageId))throw Error("sealed")
    return {requestId,token,ownerId:route.ownerId,messageId:route.messageId,botId:row.bot_id,expiresAt:row.expires_at_ms}
  }catch{
    await finishRealReply(store.db,requestId,token,"failed",now)
    throw Error("sealed")
  }
}

/** Never reclaim a Telegram send. A matching receipt after either deadline
 * is terminal unknown independent of sweep order; no payload is retained. */
export async function finishRealReply(db:D1Database,requestId:string,token:string,outcome:ReplyOutcome,now:number,receipt?:ReceiptInput):Promise<boolean>{
  if(!validTime(now)||!validUuid(requestId)||!validUuid(token)||!["replied","failed","unknown"].includes(outcome))throw Error("store")
  const guarded=receipt&&outcome==="replied"
  const finishGuard=guarded?` AND (lease_until_ms<=? OR expires_at_ms<=? OR EXISTS(SELECT 1 FROM real_reaction_receipts
    WHERE target_tag=? AND intent_id=real_messages.request_id AND intent_kind='reply' AND grant_id=real_messages.dispatch_grant_id
    AND client_id=real_messages.dispatch_client_id AND accepted_at_ms=?))`:""
  const statement=db.prepare(`UPDATE real_messages SET state=CASE WHEN lease_until_ms>? AND expires_at_ms>? THEN ? ELSE 'unknown' END,
    lease_token=NULL,lease_until_ms=NULL,sealed_text=NULL,sealed_route=NULL,sealed_media=NULL,dispatch_grant_id=NULL,dispatch_client_id=NULL
    WHERE request_id=? AND state='telegram_sending' AND lease_token=?${finishGuard} RETURNING state`).bind(now,now,outcome,requestId,token,...(guarded?[now,now,receipt.tag,now]:[]))
  if(receipt&&outcome==="replied"){
    const [insert,finish]=await db.batch<{state:string}>([receiptInsert(db,"reply",requestId,token,receipt,now),statement])
    return changes(insert)===1&&changes(finish)===1&&finish.results[0]?.state===outcome
  }
  return (await statement.first<{state:string}>())?.state===outcome
}

/** Bounded maintenance. Logical claim deadlines apply even if this sweep is delayed. */
export async function sweepRealMessages(db:D1Database,now:number,limit=SWEEP_LIMIT){
  if(!validTime(now)||!positiveId(limit)||limit>SWEEP_LIMIT)throw Error("store")
  const result=await db.batch([
    db.prepare(`UPDATE real_messages SET state=CASE WHEN state='telegram_sending' THEN 'unknown' ELSE 'expired' END,
      next_attempt_at_ms=NULL,lease_token=NULL,lease_until_ms=NULL,sealed_text=NULL,sealed_route=NULL,sealed_media=NULL,dispatch_grant_id=NULL,dispatch_client_id=NULL
      WHERE request_id IN (SELECT request_id FROM real_messages WHERE state IN ('queued','event_sending','awaiting_reply','telegram_sending')
      AND (expires_at_ms<=? OR (state='telegram_sending' AND lease_until_ms<=?)) ORDER BY expires_at_ms LIMIT ?)`).bind(now,now,limit),
    db.prepare(`UPDATE real_messages SET state=CASE WHEN kind='reaction' THEN 'failed' ELSE 'awaiting_reply' END,lease_token=NULL,lease_until_ms=NULL,
      sealed_text=CASE WHEN kind='reaction' THEN NULL ELSE sealed_text END,sealed_route=CASE WHEN kind='reaction' THEN NULL ELSE sealed_route END,
      dispatch_grant_id=CASE WHEN kind='reaction' THEN NULL ELSE dispatch_grant_id END,dispatch_client_id=CASE WHEN kind='reaction' THEN NULL ELSE dispatch_client_id END WHERE request_id IN
      (SELECT request_id FROM real_messages WHERE state='event_sending' AND event_attempts>=? AND lease_until_ms<=? AND expires_at_ms>?
      ORDER BY lease_until_ms LIMIT ?)`).bind(MAX_EVENT_ATTEMPTS,now,now,limit),
    db.prepare(`DELETE FROM real_messages WHERE request_id IN
      (SELECT request_id FROM real_messages WHERE purge_at_ms<=? ORDER BY purge_at_ms LIMIT ?)`).bind(now,limit)
  ])
  return {erased:changes(result[0],limit),exhausted:changes(result[1],limit),purged:changes(result[2],limit)}
}

/** Recheck the exact durable lease and payload deadline immediately before
 * transport. This does not claim to make a remote request atomic with D1. */
export async function activeRealClaim(db:D1Database,requestId:string,token:string,grant:MessageGrant,kind:"event_sending"|"telegram_sending",now:number):Promise<boolean>{
  if(!validUuid(requestId)||!validUuid(token)||!validGrant(grant)||!validTime(now))return false
  const row=await db.prepare(`SELECT request_id FROM real_messages WHERE request_id=? AND lease_token=? AND dispatch_grant_id=? AND dispatch_client_id=?
    AND state=? AND lease_until_ms>? AND expires_at_ms>?`).bind(requestId,token,grant.grantId,grant.clientId,kind,now,now).first<{request_id:string}>()
  return row?.request_id===requestId
}

export type RealPhotoSnapshot={requestId:string,metadata:OwnerPhoto,sealedMedia:string,ownerId:number,botId:number,expiresAt:number}
const pendingPhoto="kind='message' AND state IN ('queued','event_sending','awaiting_reply') AND event_attempts>0 AND sealed_media IS NOT NULL AND expires_at_ms>? AND accepted_at_ms<=?"
/** Exact pending request and dispatched grant only. Bytes are never stored. */
export async function readRealPhotoMetadata(store:Store,requestId:string,grant:MessageGrant,now:number,index=1,albums=false):Promise<RealPhotoSnapshot|null>{
  if(!validUuid(requestId)||!validGrant(grant)||!validTime(now)||!validKey(store.key)||!Number.isInteger(index)||index<1||index>10)return null
  const row=await store.db.prepare(`SELECT bot_id,album,expires_at_ms,sealed_media,sealed_route FROM real_messages WHERE request_id=? AND dispatch_grant_id=? AND dispatch_client_id=? AND ${pendingPhoto}`)
    .bind(requestId,grant.grantId,grant.clientId,now,now).first<{bot_id:number,album:number,expires_at_ms:number,sealed_media:string,sealed_route:string}>()
  if(!row)return null
  const value=JSON.parse(await open(store.key,requestId,"media",row.sealed_media)),route=JSON.parse(await open(store.key,requestId,"route",row.sealed_route))
  const metadata=row.album===1&&albums&&validAlbumPhotos(value)?value[index-1]:row.album===0&&index===1?value:null
  if(metadata===null||metadata===undefined)return null
  if(!validOwnerPhoto(metadata)||!route||Object.keys(route).length!==2||!positiveId(route.ownerId)||!positiveId(route.messageId)||!positiveId(row.bot_id))throw Error("sealed")
  return {requestId,metadata,sealedMedia:row.sealed_media,ownerId:route.ownerId,botId:row.bot_id,expiresAt:row.expires_at_ms}
}
export async function stillRealPhotoReadable(db:D1Database,snapshot:RealPhotoSnapshot,grant:MessageGrant,now:number):Promise<boolean>{
  if(!validUuid(snapshot.requestId)||!validGrant(grant)||!validTime(now)||snapshot.expiresAt<=now)return false
  const row=await db.prepare(`SELECT request_id FROM real_messages WHERE request_id=? AND dispatch_grant_id=? AND dispatch_client_id=? AND sealed_media=? AND ${pendingPhoto}`)
    .bind(snapshot.requestId,grant.grantId,grant.clientId,snapshot.sealedMedia,now,now).first<{request_id:string}>()
  return row?.request_id===snapshot.requestId
}

export type RealDocumentSnapshot={requestId:string,metadata:OwnerDocument,sealedMedia:string,ownerId:number,botId:number,expiresAt:number}
/** Same pending-media lifetime, but a separate encryption purpose and no album access. */
export async function readRealDocumentMetadata(store:Store,requestId:string,grant:MessageGrant,now:number):Promise<RealDocumentSnapshot|null>{
  if(!validUuid(requestId)||!validGrant(grant)||!validTime(now)||!validKey(store.key))return null
  const row=await store.db.prepare(`SELECT bot_id,expires_at_ms,sealed_media,sealed_route FROM real_messages WHERE request_id=? AND dispatch_grant_id=? AND dispatch_client_id=? AND album=0 AND ${pendingPhoto}`)
    .bind(requestId,grant.grantId,grant.clientId,now,now).first<{bot_id:number,expires_at_ms:number,sealed_media:string,sealed_route:string}>()
  if(!row)return null
  const metadata=JSON.parse(await open(store.key,requestId,"document",row.sealed_media)),route=JSON.parse(await open(store.key,requestId,"route",row.sealed_route))
  if(!validOwnerDocument(metadata)||!route||Object.keys(route).length!==2||!positiveId(route.ownerId)||!positiveId(route.messageId)||!positiveId(row.bot_id))throw Error("sealed")
  return {requestId,metadata,sealedMedia:row.sealed_media,ownerId:route.ownerId,botId:row.bot_id,expiresAt:row.expires_at_ms}
}
export async function stillRealDocumentReadable(db:D1Database,snapshot:RealDocumentSnapshot,grant:MessageGrant,now:number):Promise<boolean>{
  if(!validUuid(snapshot.requestId)||!validGrant(grant)||!validTime(now)||snapshot.expiresAt<=now)return false
  const row=await db.prepare(`SELECT request_id FROM real_messages WHERE request_id=? AND dispatch_grant_id=? AND dispatch_client_id=? AND sealed_media=? AND album=0 AND ${pendingPhoto}`)
    .bind(snapshot.requestId,grant.grantId,grant.clientId,snapshot.sealedMedia,now,now).first<{request_id:string}>()
  return row?.request_id===snapshot.requestId
}
