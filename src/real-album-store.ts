import {ALBUM_HARD_MS,ALBUM_LIMIT,ALBUM_QUIET_MS,albumText,validAlbumMember,type AlbumMember,type SealedAlbumMember} from "./album-contract.ts"
import {DEDUP_LIFETIME_MS,PAYLOAD_LIFETIME_MS,seal,open} from "./real-message-store.ts"
import {realStorageKey,type RealSubscriptionSettings} from "./real-subscription.ts"
import type {TelegramConfig} from "./real-telegram.ts"

type Store={db:D1Database,key:CryptoKey}
type Group={group_id:string,event_id:string,group_tag:string,bot_id:number,part:number,accepted_at_ms:number,due_at_ms:number,expires_at_ms:number,purge_at_ms:number,member_count:number,state:"collecting"|"closed"|"expired"}
type Tags={groupTag:string,memberTag:string}
type Accepted={status:"accepted",group:Group,first:boolean}|{status:"ignored"|"unconfirmed"}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const tag=/^[a-f0-9]{64}$/
const bytes=(s:string)=>new TextEncoder().encode(s)
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0
const validTime=(v:unknown):v is number=>positive(v)&&v<=Number.MAX_SAFE_INTEGER-DEDUP_LIFETIME_MS-ALBUM_HARD_MS
const count=(r:D1Result<unknown>,limit=1)=>{
  if(r?.success!==true||!Number.isInteger(r.meta.changes)||r.meta.changes<0||r.meta.changes>limit)throw Error("store")
  return r.meta.changes
}
export async function albumTags(env:RealSubscriptionSettings,config:TelegramConfig,member:AlbumMember):Promise<Tags>{
  await realStorageKey(env)
  const material=await crypto.subtle.importKey("raw",Uint8Array.from(atob(env.REAL_STORAGE_KEY!),c=>c.charCodeAt(0)),"HKDF",false,["deriveKey"])
  const derive=async(purpose:string,value:unknown[])=>{
    const key=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:bytes("epops:private-album:v1"),info:bytes(purpose)},
      material,{name:"HMAC",hash:"SHA-256"},false,["sign"])
    return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,bytes(JSON.stringify(value)))),b=>b.toString(16).padStart(2,"0")).join("")
  }
  return {groupTag:await derive("group",[config.botId,config.ownerId,member.groupId]),
    memberTag:await derive("member",[config.botId,config.ownerId,member.messageId])}
}

/** D1 serializes the whole batch. A duplicate cannot create another part or
 * extend its collection window. The count is also bounded across parts. */
export async function appendAlbum(store:Store,botId:number,ownerId:number,member:AlbumMember,tags:Tags,now:number):Promise<Accepted>{
  try{
    const payload={ownerId,messageId:member.messageId,text:member.text,photo:member.photo}
    if(!validTime(now)||!positive(botId)||!Number.isSafeInteger(member.updateId)||member.updateId<0||
      !tag.test(tags.groupTag)||!tag.test(tags.memberTag)||!validAlbumMember(payload))return {status:"unconfirmed"}
    const groupId=crypto.randomUUID(),eventId=crypto.randomUUID(),memberId=crypto.randomUUID()
    const sealed=await seal(store.key,memberId,"album-member",JSON.stringify(payload))
    const eligible=`NOT EXISTS(SELECT 1 FROM real_album_members WHERE (bot_id=? AND update_id=?) OR member_tag=?)
      AND NOT EXISTS(SELECT 1 FROM real_messages WHERE bot_id=? AND update_id=?)
      AND (SELECT count(*) FROM real_album_members WHERE group_tag=?)<${ALBUM_LIMIT}`
    const admission=[botId,member.updateId,tags.memberTag,botId,member.updateId,tags.groupTag]
    const openPart=`group_tag=? AND bot_id=? AND state='collecting' AND member_count<${ALBUM_LIMIT} AND due_at_ms>? AND expires_at_ms>?`
    const part=[tags.groupTag,botId,now,now]
    const [create,insert,advance]=await store.db.batch<Group>([
      store.db.prepare(`INSERT INTO real_album_groups(group_id,event_id,group_tag,bot_id,part,accepted_at_ms,due_at_ms,expires_at_ms,purge_at_ms)
        SELECT ?,?,?,?,COALESCE((SELECT max(part)+1 FROM real_album_groups WHERE group_tag=?),1),?,?,?,?
        WHERE ${eligible} AND NOT EXISTS(SELECT 1 FROM real_album_groups WHERE ${openPart})`)
        .bind(groupId,eventId,tags.groupTag,botId,tags.groupTag,now,now+ALBUM_QUIET_MS,now+PAYLOAD_LIFETIME_MS,now+DEDUP_LIFETIME_MS,...admission,...part),
      store.db.prepare(`INSERT INTO real_album_members(member_id,group_id,group_tag,bot_id,update_id,member_tag,sealed)
        SELECT ?,group_id,group_tag,bot_id,?,?,? FROM real_album_groups WHERE ${openPart} AND ${eligible}
        ORDER BY part DESC LIMIT 1`).bind(memberId,member.updateId,tags.memberTag,sealed,...part,...admission),
      store.db.prepare(`UPDATE real_album_groups SET member_count=member_count+1,
        due_at_ms=CASE WHEN member_count+1>=${ALBUM_LIMIT} OR (SELECT count(*) FROM real_album_members WHERE group_tag=real_album_groups.group_tag)>=${ALBUM_LIMIT} THEN MIN(due_at_ms,?) ELSE MIN(accepted_at_ms+${ALBUM_HARD_MS},MAX(due_at_ms,?)) END,
        purge_at_ms=MAX(purge_at_ms,?) WHERE group_id=(SELECT group_id FROM real_album_members WHERE member_id=?)
        RETURNING *`).bind(now,now+ALBUM_QUIET_MS,now+DEDUP_LIFETIME_MS,memberId)
    ])
    const a=count(create),b=count(insert),c=count(advance)
    if(b!==c||a>b)return {status:"unconfirmed"}
    if(!b)return {status:"ignored"}
    const group=advance.results[0]
    if(!group||!uuid.test(group.group_id)||group.group_tag!==tags.groupTag||group.bot_id!==botId||group.member_count<1||group.member_count>ALBUM_LIMIT)return {status:"unconfirmed"}
    return {status:"accepted",group,first:a===1}
  }catch{return {status:"unconfirmed"}}
}
export async function readAlbumGroup(db:D1Database,groupId:string):Promise<Group|null>{
  return uuid.test(groupId)?db.prepare("SELECT * FROM real_album_groups WHERE group_id=?").bind(groupId).first<Group>():null
}
export async function dueAlbumGroup(db:D1Database,now:number):Promise<Group|null>{
  return db.prepare(`SELECT * FROM real_album_groups WHERE state='collecting' AND due_at_ms<=? AND expires_at_ms>? AND member_count>0
    ORDER BY due_at_ms,group_id LIMIT 1`).bind(now,now).first<Group>()
}

async function discardAlbum(db:D1Database,group:Group){
  await db.batch([
    db.prepare(`UPDATE real_album_groups SET state='expired' WHERE group_id=? AND state='collecting' AND member_count=? AND due_at_ms=?`)
      .bind(group.group_id,group.member_count,group.due_at_ms),
    db.prepare(`UPDATE real_album_members SET sealed=NULL WHERE group_id=? AND sealed IS NOT NULL AND EXISTS
      (SELECT 1 FROM real_album_groups WHERE group_id=? AND state='expired')`).bind(group.group_id,group.group_id)
  ])
}
/** Exactly one immutable request for each observed part. The original
 * first-accept expiry and same queue's unique update identity are preserved. */
export async function closeAlbum(store:Store,group:Group,config:TelegramConfig,now:number):Promise<boolean>{
  if(!validTime(now)||!uuid.test(group.group_id)||!uuid.test(group.event_id)||
    group.state!=="collecting"||group.due_at_ms>now||group.expires_at_ms<=now||group.member_count<1||group.member_count>ALBUM_LIMIT)return false
  if(group.bot_id!==config.botId){await discardAlbum(store.db,group);return false}
  const rows=await store.db.prepare("SELECT member_id,update_id,sealed FROM real_album_members WHERE group_id=? LIMIT 11")
    .bind(group.group_id).all<{member_id:string,update_id:number,sealed:string|null}>()
  if(!rows.success||rows.results.length!==group.member_count)return false
  const members:({updateId:number}&SealedAlbumMember)[]=[]
  for(const row of rows.results){
    try{
      if(!uuid.test(row.member_id)||!row.sealed||!Number.isSafeInteger(row.update_id)||row.update_id<0)throw Error("sealed")
      const item=JSON.parse(await open(store.key,row.member_id,"album-member",row.sealed))
      if(!validAlbumMember(item)||item.ownerId!==config.ownerId||members.some(m=>m.messageId===item.messageId))throw Error("sealed")
      members.push({...item,updateId:row.update_id})
    }catch{await discardAlbum(store.db,group);return false}
  }
  members.sort((a,b)=>a.messageId-b.messageId)
  let projection:string
  try{projection=albumText(members,group.part)}catch{await discardAlbum(store.db,group);return false}
  const anchor=members[0],text=await seal(store.key,group.group_id,"text",projection),
    route=await seal(store.key,group.group_id,"route",JSON.stringify({ownerId:config.ownerId,messageId:anchor.messageId})),
    media=await seal(store.key,group.group_id,"media",JSON.stringify(members.map(m=>m.photo)))
  const [insert,complete,wipe]=await store.db.batch([
    store.db.prepare(`INSERT INTO real_messages(request_id,event_id,bot_id,update_id,accepted_at_ms,expires_at_ms,purge_at_ms,state,next_attempt_at_ms,sealed_text,sealed_route,sealed_media,album)
      SELECT group_id,event_id,bot_id,?,accepted_at_ms,expires_at_ms,accepted_at_ms+?, 'queued',?,?,?,?,1 FROM real_album_groups
      WHERE group_id=? AND state='collecting' AND member_count=? AND due_at_ms=? AND due_at_ms<=? AND expires_at_ms>?
      ON CONFLICT(bot_id,update_id) DO NOTHING`)
      .bind(anchor.updateId,DEDUP_LIFETIME_MS,now,text,route,media,group.group_id,group.member_count,group.due_at_ms,now,now),
    store.db.prepare(`UPDATE real_album_groups SET state='closed' WHERE group_id=? AND state='collecting' AND member_count=? AND due_at_ms=?
      AND EXISTS(SELECT 1 FROM real_messages WHERE request_id=? AND event_id=? AND album=1)`)
      .bind(group.group_id,group.member_count,group.due_at_ms,group.group_id,group.event_id),
    store.db.prepare(`UPDATE real_album_members SET sealed=NULL WHERE group_id=? AND sealed IS NOT NULL
      AND EXISTS(SELECT 1 FROM real_album_groups WHERE group_id=? AND state='closed')`).bind(group.group_id,group.group_id)
  ])
  const a=count(insert),b=count(complete),c=count(wipe,ALBUM_LIMIT)
  if(a!==b||a===1&&c!==group.member_count)throw Error("store")
  return a===1
}
export async function sweepAlbums(db:D1Database,now:number){
  await db.batch([
    db.prepare(`UPDATE real_album_groups SET state='expired' WHERE group_id IN
      (SELECT group_id FROM real_album_groups WHERE state='collecting' AND expires_at_ms<=? ORDER BY expires_at_ms LIMIT 25)`).bind(now),
    db.prepare(`UPDATE real_album_members SET sealed=NULL WHERE group_id IN
      (SELECT g.group_id FROM real_album_groups g WHERE g.state='expired' AND EXISTS
       (SELECT 1 FROM real_album_members m WHERE m.group_id=g.group_id AND m.sealed IS NOT NULL)
       ORDER BY g.expires_at_ms LIMIT 25)`).bind(),
    db.prepare(`DELETE FROM real_album_groups WHERE group_id IN
      (SELECT group_id FROM real_album_groups WHERE purge_at_ms<=? ORDER BY purge_at_ms LIMIT 25)`).bind(now)
  ])
}
/** Condition-based bounded wake; the persistent deadline is authoritative.
 * Only the first accepted member owns a timer. Cron recovers a lost wake. */
export async function wakeAlbum(store:Store,groupId:string,config:TelegramConfig,now:()=>number,wait:(ms:number)=>Promise<void>):Promise<boolean>{
  for(let i=0;i<=ALBUM_LIMIT;i++){
    const group=await readAlbumGroup(store.db,groupId)
    if(!group||group.state!=="collecting")return false
    const at=now()
    if(group.expires_at_ms<=at)return false
    if(group.due_at_ms<=at){
      if(await closeAlbum(store,group,config,at))return true
      // An append racing the close can advance the deadline; re-read only
      // after a demonstrable revision change, not a spin on the same row.
      const current=await readAlbumGroup(store.db,groupId)
      if(!current||current.state!=="collecting"||current.member_count===group.member_count)return false
    }else{
      const delay=group.due_at_ms-at
      if(delay>ALBUM_HARD_MS)return false
      await wait(delay)
      if(now()<=at)return false
    }
  }
  return false
}
