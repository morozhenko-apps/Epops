import {realStorageKey,type RealSubscriptionSettings} from "./real-subscription.ts"
import type {TelegramConfig} from "./real-telegram.ts"
import type {MessageGrant} from "./message-scope.ts"
const DEDUP_LIFETIME_MS=7*24*60*60*1000

const bytes=(s:string)=>new TextEncoder().encode(s)
export async function reactionTargetTag(env:RealSubscriptionSettings,config:TelegramConfig,targetId:number){
  if(!Number.isSafeInteger(targetId)||targetId<=0)throw Error("invalid")
  await realStorageKey(env)
  const material=await crypto.subtle.importKey("raw",Uint8Array.from(atob(env.REAL_STORAGE_KEY!),c=>c.charCodeAt(0)),"HKDF",false,["deriveKey"])
  const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:bytes("epops:private-reaction:v1"),info:bytes("outbound-target-tag")},
    material,{name:"HMAC",hash:"SHA-256"},false,["sign"])
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,bytes(JSON.stringify([config.botId,config.ownerId,targetId])))),
    b=>b.toString(16).padStart(2,"0")).join("")
}
export type ReceiptInput={tag:string,grant:MessageGrant}
export function receiptInsert(db:D1Database,kind:"reply"|"notification",id:string,token:string,receipt:ReceiptInput,now:number){
  if(!/^[a-f0-9]{64}$/.test(receipt.tag)||!Number.isSafeInteger(now)||now<=0||now>Number.MAX_SAFE_INTEGER-DEDUP_LIFETIME_MS||
    !/^[A-Za-z0-9_-]{1,128}$/.test(receipt.grant.grantId)||!/^[A-Za-z0-9_-]{1,128}$/.test(receipt.grant.clientId))throw Error("invalid")
  const selection=kind==="reply"?
    "SELECT 1 FROM real_messages WHERE request_id=? AND kind='message' AND state='telegram_sending' AND lease_token=? AND lease_until_ms>? AND expires_at_ms>? AND dispatch_grant_id=? AND dispatch_client_id=?":
    "SELECT 1 FROM real_notifications WHERE notification_id=? AND state='sending' AND claim_token=? AND claim_until_ms>?"
  const claim=kind==="reply"?[id,token,now,now,receipt.grant.grantId,receipt.grant.clientId]:[id,token,now]
  return db.prepare(`INSERT INTO real_reaction_receipts(target_tag,intent_id,intent_kind,grant_id,client_id,accepted_at_ms,purge_at_ms)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS (${selection})`)
    .bind(receipt.tag,id,kind,receipt.grant.grantId,receipt.grant.clientId,now,now+DEDUP_LIFETIME_MS,...claim)
}
export async function sweepReactionReceipts(db:D1Database,now:number){
  await db.prepare(`DELETE FROM real_reaction_receipts WHERE target_tag IN
    (SELECT target_tag FROM real_reaction_receipts WHERE purge_at_ms<=? ORDER BY purge_at_ms LIMIT 50)`).bind(now).run()
}
