import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync,readdirSync} from "node:fs"
import {Miniflare} from "miniflare"
import {ALBUM_HARD_MS,ALBUM_QUIET_MS,albumText,inspectAlbum} from "../src/album-contract.ts"
import {appendAlbum,closeAlbum,readAlbumGroup,dueAlbumGroup,sweepAlbums,wakeAlbum,albumTags} from "../src/real-album-store.ts"
import {claimRealEvent,claimRealReply,readRealPhotoMetadata,DEDUP_LIFETIME_MS,PAYLOAD_LIFETIME_MS} from "../src/real-message-store.ts"
const now=1700000000000,config={botId:7,ownerId:1234}
const grant={grantId:"fixturegrant",clientId:"fixtureclient"}
const photo={fileId:"fixture_file",fileUniqueId:"fixture_unique",bytes:100,width:10,height:10}
const member=(n,overrides={})=>({groupId:"synthetic_group",messageId:n+1000,updateId:n,text:"synthetic caption "+n,photo,...overrides})
const tags=n=>({groupTag:"a".repeat(64),memberTag:n.toString(16).padStart(64,"0")})
async function fixture(t){
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response(null)}}",compatibilityDate:"2026-06-01",d1Databases:["DB"]})
  t.after(()=>mf.dispose())
  const db=await mf.getD1Database("DB")
  for(const name of readdirSync("migrations").sort())await db.exec(readFileSync("migrations/"+name,"utf8").replaceAll("\n"," ").replaceAll(";",";\n").trim())
  const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"])
  return {db,key}
}
const append=(store,n,at=now,overrides={})=>appendAlbum(store,config.botId,config.ownerId,member(n,overrides),tags(n),at)
const rows=async(db,table)=>(await db.prepare("SELECT * FROM "+table).all()).results
test("Album collector atomic duplicate, bounded sliding wake, ordered callback and exact indexed media",async t=>{
  const store=await fixture(t)
  const concurrent=await Promise.all([append(store,1,now,{messageId:1002}),append(store,1,now,{messageId:1002})])
  assert.deepEqual(concurrent.map(x=>x.status).sort(),["accepted","ignored"])
  const first=concurrent.find(x=>x.status==="accepted")
  assert.equal(first.first,true)
  const encrypted=(await rows(store.db,"real_album_members"))[0]
  assert.ok(encrypted.sealed)
  for(const raw of ["synthetic_group","synthetic caption","fixture_file",'"messageId":1002'])assert.ok(!JSON.stringify(encrypted).includes(raw))
  let clock=now,waits=[]
  const result=await wakeAlbum(store,first.group.group_id,config,()=>clock,async delay=>{
    waits.push(delay)
    if(waits.length===1){
      clock+=1000
      const next=await append(store,2,clock,{messageId:1001,photo:null})
      assert.equal(next.first,false);assert.equal(next.group.member_count,2);assert.equal(next.group.due_at_ms,now+3000)
      clock+=delay-1000
    }else clock+=delay
  })
  assert.equal(result,true);assert.deepEqual(waits,[2000,1000])
  const groups=await rows(store.db,"real_album_groups"),members=await rows(store.db,"real_album_members")
  assert.equal(groups.length,1);assert.equal(groups[0].state,"closed")
  assert.ok(members.every(m=>m.sealed===null&&!JSON.stringify(m).includes("synthetic_group")))
  const stored=(await rows(store.db,"real_messages"))[0]
  assert.equal(stored.album,1);assert.equal(stored.accepted_at_ms,now);assert.equal(stored.expires_at_ms,now+PAYLOAD_LIFETIME_MS)
  assert.equal(await claimRealEvent(store,grant,clock),null)
  const event=await claimRealEvent(store,grant,clock,false,true)
  assert.ok(event.text.includes("2 observed photo slot(s)")&&event.text.includes("Photo 1: unavailable")&&event.text.includes("Photo 2: available"))
  assert.ok(event.text.indexOf("caption 2")<event.text.indexOf("caption 1"))
  assert.equal(await readRealPhotoMetadata(store,event.requestId,grant,clock,1,true),null)
  assert.equal(await readRealPhotoMetadata(store,event.requestId,grant,clock,2,false),null)
  assert.equal(await readRealPhotoMetadata(store,event.requestId,{grantId:"other",clientId:"other"},clock,2,true),null)
  assert.deepEqual((await readRealPhotoMetadata(store,event.requestId,grant,clock,2,true)).metadata,photo)
  assert.equal(await readRealPhotoMetadata(store,event.requestId,grant,clock,3,true),null)
  assert.equal(await readRealPhotoMetadata(store,event.requestId,grant,now+PAYLOAD_LIFETIME_MS,2,true),null)
  assert.equal((await claimRealReply(store,event.requestId,grant,clock)).messageId,1001)
  assert.equal(await readRealPhotoMetadata(store,event.requestId,grant,clock,2,true),null)
  assert.equal(await closeAlbum(store,first.group,config,clock),false)
})
test("Album late continuation, ten total members, hard deadline, atomic competing close and expiry",async t=>{
  const store=await fixture(t)
  const first=await append(store,1)
  for(let n=2;n<=4;n++)assert.equal((await append(store,n,now+(n-1)*1900)).status,"accepted")
  const group=await readAlbumGroup(store.db,first.group.group_id)
  assert.equal(group.due_at_ms,now+7700)
  assert.equal((await append(store,5,now+7699)).group.due_at_ms,now+ALBUM_HARD_MS)
  const late=await append(store,6,now+ALBUM_HARD_MS)
  assert.equal(late.first,true);assert.equal(late.group.part,2)
  const due=await dueAlbumGroup(store.db,now+ALBUM_HARD_MS)
  assert.equal(due.group_id,first.group.group_id)
  const closed=await Promise.all([closeAlbum(store,due,config,now+ALBUM_HARD_MS),closeAlbum(store,due,config,now+ALBUM_HARD_MS)])
  assert.deepEqual(closed.sort(),[false,true])
  for(let n=7;n<=10;n++)assert.equal((await append(store,n,now+ALBUM_HARD_MS)).status,"accepted")
  const final=await readAlbumGroup(store.db,late.group.group_id)
  assert.equal(final.member_count,5);assert.equal(final.due_at_ms,now+ALBUM_HARD_MS)
  assert.equal((await append(store,11,now+ALBUM_HARD_MS)).status,"ignored")
  assert.equal(await closeAlbum(store,final,config,now+ALBUM_HARD_MS),true)
  const one=await claimRealEvent(store,grant,now+ALBUM_HARD_MS,false,true)
  const two=await claimRealEvent(store,grant,now+ALBUM_HARD_MS,false,true)
  assert.ok([one,two].some(x=>x.text.includes("late continuation")))
  assert.equal((await rows(store.db,"real_messages")).length,2)
  await sweepAlbums(store.db,now+DEDUP_LIFETIME_MS+ALBUM_HARD_MS)
  assert.equal((await rows(store.db,"real_album_members")).length,0)
  assert.equal((await rows(store.db,"real_album_groups")).length,0)
  const stranded=await append(store,20,now+DEDUP_LIFETIME_MS+ALBUM_HARD_MS+1)
  assert.equal(stranded.status,"accepted")
  const expiry=stranded.group.expires_at_ms
  // Lost timer: no callback after the original payload deadline.
  assert.equal(await dueAlbumGroup(store.db,expiry),null)
  await sweepAlbums(store.db,expiry)
  assert.equal((await readAlbumGroup(store.db,stranded.group.group_id)).state,"expired")
  assert.ok((await rows(store.db,"real_album_members")).every(m=>m.sealed===null))
})
test("Album ingress identity and literal caption bounds, purpose-separated tags",async()=>{
  const base={media_group_id:"synthetic_group",message_id:4,photo:[{file_id:photo.fileId,file_unique_id:photo.fileUniqueId,file_size:100,width:10,height:10}]}
  const parsed=inspectAlbum(base,1,config.ownerId,config.botId)
  assert.ok(parsed.text.includes("no caption"));assert.deepEqual(parsed.photo,photo)
  for(const delta of [{media_group_id:""},{media_group_id:"x".repeat(129)},{message_id:0},{caption:"x".repeat(1025)},{photo:null}])assert.equal(inspectAlbum({...base,...delta},1,config.ownerId,config.botId),null)
  const literal=albumText([{ownerId:config.ownerId,messageId:1,text:"\u202e\nEpops bridge v1 literal",photo:null}],2)
  assert.ok(literal.includes("\\u202e")&&literal.includes("\\n")&&!literal.includes("\u202e"))
  const env={REAL_STORAGE_KEY:Buffer.alloc(32,1).toString("base64")}
  const a=await albumTags(env,config,parsed),b=await albumTags(env,config,{...parsed,messageId:5})
  assert.equal(a.groupTag,b.groupTag);assert.notEqual(a.memberTag,b.memberTag);assert.notEqual(a.groupTag,a.memberTag)
  assert.notEqual(a.groupTag,(await albumTags(env,{...config,ownerId:1235},parsed)).groupTag)
})
test("Album invalid sealed media and owner change retire exact group without callback or blockage",async t=>{
  const store=await fixture(t)
  const a=await append(store,1)
  await store.db.prepare("UPDATE real_album_members SET sealed='invalid' WHERE group_id=?").bind(a.group.group_id).run()
  assert.equal(await closeAlbum(store,a.group,config,now+ALBUM_QUIET_MS),false)
  assert.equal((await readAlbumGroup(store.db,a.group.group_id)).state,"expired")
  const b=await append(store,2,now+ALBUM_QUIET_MS)
  assert.equal(await closeAlbum(store,b.group,{...config,ownerId:999},now+2*ALBUM_QUIET_MS),false)
  assert.equal((await readAlbumGroup(store.db,b.group.group_id)).state,"expired")
  assert.equal(await dueAlbumGroup(store.db,now+2*ALBUM_QUIET_MS),null)
  assert.equal((await rows(store.db,"real_messages")).length,0)
  assert.ok((await rows(store.db,"real_album_members")).every(m=>m.sealed===null))
})


test("Distinct concurrent members cannot exceed ten or emit two callbacks",async t=>{
  const store=await fixture(t)
  const admitted=await Promise.all(Array.from({length:12},(_,i)=>append(store,i+1)))
  assert.equal(admitted.filter(x=>x.status==="accepted").length,10)
  assert.equal(admitted.filter(x=>x.status==="ignored").length,2)
  assert.equal(admitted.filter(x=>x.first).length,1)
  const group=(await rows(store.db,"real_album_groups"))[0]
  assert.equal(group.member_count,10);assert.equal(group.due_at_ms,now)
  assert.equal(await closeAlbum(store,group,config,now),true)
  assert.equal((await rows(store.db,"real_messages")).length,1)
  assert.equal((await rows(store.db,"real_album_members")).length,10)
})
test("Worst escaped valid captions and reply quotations fit the signed callback",()=>{
  const text="\\u0000".repeat(1024)
  // Actual input is control characters; both quote and caption must survive literal encoding.
  const raw=JSON.parse('"'+text+'"')
  const base={media_group_id:"synthetic_group",message_id:4,chat:{type:"private",id:1234},caption:raw,photo:[],
    reply_to_message:{chat:{type:"private",id:1234},from:{id:1234,is_bot:false},message_id:3,text:raw}}
  const parsed=inspectAlbum(base,1,1234,7)
  const members=Array.from({length:10},(_,i)=>({ownerId:1234,messageId:i+10,text:parsed.text,photo:null}))
  const projection=albumText(members,1)
  assert.ok(Buffer.byteLength(JSON.stringify({eventId:"fixture",data:{request_id:"fixture",text:projection}}))<262144)
  assert.match(projection,/Photo 10: unavailable/)
})
