import {receiptInsert,type ReceiptInput} from "./real-reaction-receipt.ts"
import {notificationId} from "./notification-contract.ts"
import type {MessageGrant} from "./message-scope.ts"
import {realStorageKey,type RealSubscriptionSettings} from "./real-subscription.ts"
import type {TelegramConfig} from "./real-telegram.ts"

export type NotificationOutcome="sent"|"failed"|"unknown"
type Receipt={state:"sending"|NotificationOutcome,content_tag:string}
const bytes=(s:string)=>new TextEncoder().encode(s)
const leaseMs=60000,retentionMs=7*24*60*60*1000
export async function notificationTag(env:RealSubscriptionSettings,id:string,text:string,grant:MessageGrant,config:TelegramConfig,format:unknown=undefined){
  // Validate exactly the existing distinct canonical storage secret, but never
  // reuse its AES key as a MAC key. Derive a separate nonextractable key.
  await realStorageKey(env)
  const raw=Uint8Array.from(atob(env.REAL_STORAGE_KEY!),c=>c.charCodeAt(0))
  const material=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"])
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:bytes("epops:private-notification:v1"),info:bytes("notification-content-tag")},material,{name:"HMAC",hash:"SHA-256"},false,["sign"])
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,bytes(JSON.stringify([id,text,grant.grantId,grant.clientId,config.botId,config.ownerId,...(format==="markdown"?["markdown"]:[])])))),b=>b.toString(16).padStart(2,"0")).join("")
}
function checked(result:D1Result<unknown>){if(result.success!==true||![0,1].includes(result.meta.changes))throw Error("store");return result.meta.changes===1}
export async function claimNotification(db:D1Database,id:string,tag:string,now:number){
  if(!notificationId(id)||!/^[a-f0-9]{64}$/.test(tag)||!Number.isSafeInteger(now)||now<leaseMs)throw Error("invalid")
  const token=crypto.randomUUID()
  // Admission and unique claim occur in a single SQLite write. No read-before-
  // write rate race; exact existing claims remain queryable even at the limit.
  const inserted=await db.prepare(`INSERT INTO real_notifications(notification_id,content_tag,accepted_at_ms,purge_at_ms,state,claim_token,claim_until_ms)
    SELECT ?,?,?,?,'sending',?,? WHERE (SELECT count(*) FROM real_notifications WHERE accepted_at_ms>?)<6
    ON CONFLICT(notification_id) DO NOTHING`).bind(id,tag,now,now+retentionMs,token,now+leaseMs,now-leaseMs).run()
  if(checked(inserted))return {status:"claimed" as const,token}
  const previous=await db.prepare("SELECT state,content_tag FROM real_notifications WHERE notification_id=?").bind(id).first<Receipt>()
  if(!previous)return {status:"limited" as const}
  if(!/^[a-f0-9]{64}$/.test(previous.content_tag)||!crypto.subtle.timingSafeEqual(bytes(previous.content_tag),bytes(tag)))return {status:"conflict" as const}
  return {status:previous.state}
}
export async function activeNotification(db:D1Database,id:string,token:string,now:number){
  return !!await db.prepare("SELECT 1 FROM real_notifications WHERE notification_id=? AND state='sending' AND claim_token=? AND claim_until_ms>?").bind(id,token,now).first()
}
export async function finishNotification(db:D1Database,id:string,token:string,state:NotificationOutcome,now:number,receipt?:ReceiptInput){
  const statement=db.prepare("UPDATE real_notifications SET state=?,claim_token=NULL,claim_until_ms=NULL WHERE notification_id=? AND state='sending' AND claim_token=? AND claim_until_ms>?").bind(state,id,token,now)
  if(receipt&&state==="sent"){
    const [insert,finish]=await db.batch([receiptInsert(db,"notification",id,token,receipt,now),statement])
    return checked(insert)&&checked(finish)
  }
  return checked(await statement.run())
}
export async function sweepNotifications(db:D1Database,now:number){
  await db.batch([
    db.prepare(`UPDATE real_notifications SET state='unknown',claim_token=NULL,claim_until_ms=NULL
      WHERE notification_id IN (SELECT notification_id FROM real_notifications WHERE state='sending' AND claim_until_ms<=? ORDER BY claim_until_ms LIMIT 32)`).bind(now),
    db.prepare(`DELETE FROM real_notifications WHERE notification_id IN (SELECT notification_id FROM real_notifications WHERE purge_at_ms<=? ORDER BY purge_at_ms LIMIT 32)`).bind(now)
  ])
}
