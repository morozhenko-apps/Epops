import {DOCUMENT_TOOL,DOCUMENT_TEXT_MAX_BYTES} from "./document-contract.ts"
import {fetchPrivateDocument,documentResponse,type DocumentAdmission} from "./real-document.ts"
import {renderTelegramText} from "./telegram-markdown.ts"
import {realFeatureEnabled} from "./real-features.ts"
import {albumTags,appendAlbum,closeAlbum,dueAlbumGroup,sweepAlbums,wakeAlbum} from "./real-album-store.ts"
import {reactionTargetTag,sweepReactionReceipts,type ReceiptInput} from "./real-reaction-receipt.ts"
import {inspectTelegram} from "./ingress.ts"
import {validIncomingText} from "./reply-context.ts"
import {fetchPrivatePhoto} from "./real-photo.ts"
import {NOTIFY_TOOL,notificationId} from "./notification-contract.ts"
import {activeNotification,claimNotification,finishNotification,notificationTag,sweepNotifications,type NotificationOutcome} from "./real-notification-store.ts"
import {PHOTO_TOOL} from "./photo-contract.ts"
import {readRealPhotoMetadata,stillRealPhotoReadable,readRealDocumentMetadata,stillRealDocumentReadable,activeRealClaim,hasDueRealEvent,claimRealEvent,claimRealReply,enqueueRealMessage,enqueueRealReaction,finishRealEvent,finishRealReply,sweepRealMessages} from "./real-message-store.ts"
import {readAuthorizedRealSubscription,realStorageKey,stillAuthorizedRealSubscription,stillAuthorizedOwnerSubscription,sweepRealSubscription,type RealSubscriptionSettings,type AuthorizedRealSubscription} from "./real-subscription.ts"
import {telegramConfig,sendTelegramReplyReceipt,sendTelegramNotificationReceipt,type TelegramConfig} from "./real-telegram.ts"
import {eventName,replyName,signingKey,signedDelivery} from "./events.ts"
import {assertPublicCallbackDns} from "./public-callback-dns.ts"
import type {MessageGrant} from "./message-scope.ts"
import {providerOrigin} from "./callback-origin.ts"

export type RealRuntimeSettings=RealSubscriptionSettings&{TELEGRAM_BOT_TOKEN?:string,TELEGRAM_OWNER_ID?:string,TELEGRAM_WEBHOOK_SECRET?:string}
const albumsEnabled=(env:RealRuntimeSettings)=>realFeatureEnabled(env,"photo")&&realFeatureEnabled(env,"album")
const waitDue=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))
const fail=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"no-store"}})
const sameGrant=(a:MessageGrant,b:MessageGrant)=>a.grantId===b.grantId&&a.clientId===b.clientId
function configured(env:RealRuntimeSettings):TelegramConfig|null{
  if(!realFeatureEnabled(env,"message")||!realFeatureEnabled(env,"transport")||
    !env.CALLBACK_ORIGIN||providerOrigin(env.CALLBACK_ORIGIN)!==env.CALLBACK_ORIGIN||
    (env.CALLBACK_CAPTURE_ENABLED!==undefined&&env.CALLBACK_CAPTURE_ENABLED!=="false"))return null
  return telegramConfig(env)
}
export async function telegramIngress(req:Request,env:RealRuntimeSettings,ctx:ExecutionContext,now=Date.now,wait=waitDue):Promise<Response>{
  const config=configured(env)
  if(!config)return fail(503)
  const result=await inspectTelegram(req,config.ownerId,config.webhookSecret,realFeatureEnabled(env,"photo"),config.botId,realFeatureEnabled(env,"reaction"),albumsEnabled(env),realFeatureEnabled(env,"document"))
  if("status" in result)return fail(result.status)
  if("reaction" in result){
    try{
      const sub=await readAuthorizedRealSubscription(env,now())
      if(!sub||!await stillAuthorizedOwnerSubscription(env,sub,now()))return fail(204)
      const key=await realStorageKey(env),tag=await reactionTargetTag(env,config,result.reaction.targetId)
      const accepted=await enqueueRealReaction({db:env.DB,key},{botId:config.botId,ownerId:config.ownerId,reaction:result.reaction,tag,grant:sub.grant},now())
      if(accepted.status==="unconfirmed")return fail(503)
      if(accepted.status==="accepted")ctx.waitUntil(dispatchRealEvents(env,now))
      return fail(204)
    }catch{return fail(503)}
  }
  if("album" in result){
    try{
      const store={db:env.DB,key:await realStorageKey(env)},tags=await albumTags(env,config,result.album)
      const accepted=await appendAlbum(store,config.botId,config.ownerId,result.album,tags,now())
      if(accepted.status==="unconfirmed")return fail(503)
      if(accepted.status==="accepted"&&(accepted.first||accepted.group.due_at_ms<=now())){
        ctx.waitUntil((async()=>{
          try{
            if(await wakeAlbum(store,accepted.group.group_id,config,now,wait))await dispatchRealEvents(env,now)
          }catch{console.warn("epops.album_close_unconfirmed")}
        })())
      }
      return fail(204)
    }catch{console.warn("epops.album_store_unconfirmed");return fail(503)}
  }
  if(!validIncomingText(result.message.text))return fail(400)
  try{
    const key=await realStorageKey(env)
    const accepted=await enqueueRealMessage({db:env.DB,key},{botId:config.botId,ownerId:config.ownerId,message:result.message},now())
    if(accepted.status==="unconfirmed"){console.warn("epops.ingress_store_unconfirmed");return fail(503)}
    if(accepted.status==="accepted")ctx.waitUntil(dispatchRealEvents(env,now))
    return fail(204)
  }catch{console.warn("epops.ingress_store_unconfirmed");return fail(503)}
}

async function eventPacket(sub:AuthorizedRealSubscription,claim:{requestId:string,eventId:string,acceptedAt:number,text:string},at:number){
  const event={eventId:claim.eventId,name:eventName,timestamp:new Date(claim.acceptedAt).toISOString(),
    data:{request_id:claim.requestId,text:claim.text},cursor:null}
  const packet=await signedDelivery(await signingKey(sub.target.secret),sub.id,claim.eventId,event,at)
  if(sub.target.previous&&at<(sub.target.rotateUntil??0)){
    const old=await signedDelivery(await signingKey(sub.target.previous),sub.id,claim.eventId,event,at)
    packet.headers["webhook-signature"]+=" "+old.headers["webhook-signature"]
  }
  return packet
}

/** One bounded dispatch tick. No grant/subscription means no attempt is consumed.
 * The same stable event ID is used for every retry. A reply may win the lease
 * while callback delivery is in flight; its state is never overwritten. */
export async function dispatchRealEvents(env:RealRuntimeSettings,now=Date.now):Promise<void>{
  try{
    const config=configured(env)
    if(!config||!await hasDueRealEvent(env.DB,now(),realFeatureEnabled(env,"reaction"),albumsEnabled(env)))return
    const key=await realStorageKey(env)
    const sub=await readAuthorizedRealSubscription(env,now())
    if(!sub)return
    const claim=await claimRealEvent({db:env.DB,key},sub.grant,now(),realFeatureEnabled(env,"reaction"),albumsEnabled(env))
    if(!claim)return
    let outcome:"success"|"retryable"|"failed"="retryable"
    try{
      if(claim.botId!==config.botId||claim.ownerId!==config.ownerId)outcome="failed"
      else{
        const packet=await eventPacket(sub,claim,now())
        if(await stillAuthorizedRealSubscription(env,sub,now())&&
          await activeRealClaim(env.DB,claim.requestId,claim.token,sub.grant,"event_sending",now())){
          await assertPublicCallbackDns(env.CALLBACK_ORIGIN!)
          // Recheck local deadline and durable claim after asynchronous DNS.
          if(now()<claim.expiresAt&&await stillAuthorizedRealSubscription(env,sub,now())&&
            await activeRealClaim(env.DB,claim.requestId,claim.token,sub.grant,"event_sending",now())){
            const response=await fetch(sub.target.url,{method:"POST",...packet,redirect:"manual",signal:AbortSignal.timeout(8000)})
            await response.body?.cancel()
            outcome=response.ok?"success":response.status===429||response.status>=500?"retryable":"failed"
            if(response.status===410)await env.DB.prepare("DELETE FROM real_subscription WHERE slot=1 AND id=? AND grant_id=? AND client_id=? AND sealed=?")
              .bind(sub.id,sub.grant.grantId,sub.grant.clientId,sub.sealed).run()
          }
        }
      }
    }catch{/* No raw provider error or payload; same-ID retry is bounded. */}
    await finishRealEvent(env.DB,claim.requestId,claim.token,outcome,now())
  }catch{console.warn("epops.real_dispatch_unconfirmed")}
}
const toolResult=(accepted:boolean,text:string)=>({isError:!accepted,content:[{type:"text",text}]})

/** The trusted caller already verified the real OAuth grant. The exact active
 * subscription and bound request must still match before one Telegram call. */
function validOutgoingArgs(env:RealRuntimeSettings,args:any,id:string):boolean{
  if(!args||typeof args!=="object"||Array.isArray(args))return false
  const hasFormat=Object.prototype.hasOwnProperty.call(args,"format")
  return Object.keys(args).length===(hasFormat?3:2)&&Object.prototype.hasOwnProperty.call(args,id)&&Object.prototype.hasOwnProperty.call(args,"text")&&
    (!hasFormat||(realFeatureEnabled(env,"markdown")&&(args.format==="plain"||args.format==="markdown")))&&!!renderTelegramText(args.text,args.format)
}
export async function replyRealMessage(env:RealRuntimeSettings,grant:MessageGrant,p:any,now=Date.now){
  const config=configured(env),args=p?.arguments
  if(!config)return toolResult(false,"Real message reply transport is not enabled.")
  if(p.name!==replyName||!args||!validOutgoingArgs(env,args,"request_id")||typeof args.request_id!=="string")return toolResult(false,"Request rejected")
  try{
    const sub=await readAuthorizedRealSubscription(env,now())
    if(!sub||!sameGrant(grant,sub.grant))return toolResult(false,"Request rejected")
    const key=await realStorageKey(env)
    const claim=await claimRealReply({db:env.DB,key},args.request_id,grant,now())
    if(!claim)return toolResult(false,"Unknown, already claimed or expired request")
    let outcome:"replied"|"failed"|"unknown"="failed",receipt:ReceiptInput|undefined
    try{
      if(await stillAuthorizedOwnerSubscription(env,sub,now())&&
        await activeRealClaim(env.DB,claim.requestId,claim.token,grant,"telegram_sending",now())&&now()<claim.expiresAt)
      {
        const response=await sendTelegramReplyReceipt(config,claim,args.text,undefined,args.format)
        outcome=response.outcome==="sent"?"replied":response.outcome
        if(response.outcome==="sent"&&realFeatureEnabled(env,"reaction"))
          receipt={tag:await reactionTargetTag(env,config,response.messageId),grant}
      }
    }catch{outcome="unknown"}
    const saved=await finishRealReply(env.DB,claim.requestId,claim.token,outcome,now(),receipt)
    if(!saved||outcome==="unknown"){console.warn("epops.reply_receipt_unconfirmed");return toolResult(false,"Delivery outcome unknown; not retried")}
    return outcome==="replied"?toolResult(true,"accepted"):toolResult(false,"Reply not sent")
  }catch{return toolResult(false,"Delivery not confirmed; not retried")}
}

/** Even when transport is disabled, an invoked maintenance trigger may wipe
 * expired payloads. Missing migration fails closed; no production Cron here. */
export async function maintainRealMessages(env:RealRuntimeSettings,now=Date.now):Promise<void>{
  try{
    await sweepAlbums(env.DB,now())
    const config=configured(env)
    if(config&&albumsEnabled(env)){
      const due=await dueAlbumGroup(env.DB,now())
      if(due)await closeAlbum({db:env.DB,key:await realStorageKey(env)},due,config,now())
    }
  }catch{console.warn("epops.album_maintenance_unconfirmed")}
  try{await sweepRealMessages(env.DB,now());await sweepRealSubscription(env,now());await dispatchRealEvents(env,now)}catch{console.warn("epops.real_maintenance_unconfirmed")}
  // Optional additive capability; its maintenance must not interfere with text.
  try{
    if(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='real_notifications'").first())await sweepNotifications(env.DB,now())
    if(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='real_reaction_receipts'").first())await sweepReactionReceipts(env.DB,now())
  }catch{console.warn("epops.notification_maintenance_unconfirmed")}
}

/** Return one transient MCP image, never a URL or persistent media bytes. */
export async function readPrivatePhoto(env:RealRuntimeSettings,grant:MessageGrant,p:any,now=Date.now){
  const config=configured(env),args=p?.arguments
  if(!config||!realFeatureEnabled(env,"photo")||p?.name!==PHOTO_TOOL||!args||typeof args.request_id!=="string"||
    !(Object.keys(args).length===1||albumsEnabled(env)&&Object.keys(args).length===2&&Number.isInteger(args.photo_index)&&args.photo_index>=1&&args.photo_index<=10))
    return toolResult(false,"Photo unavailable. Use the caption if present.")
  try{
    const sub=await readAuthorizedRealSubscription(env,now())
    if(!sub||!sameGrant(grant,sub.grant))return toolResult(false,"Photo unavailable. Use the caption if present.")
    const snapshot=await readRealPhotoMetadata({db:env.DB,key:await realStorageKey(env)},args.request_id,grant,now(),args.photo_index??1,albumsEnabled(env))
    if(!snapshot||snapshot.ownerId!==config.ownerId||snapshot.botId!==config.botId)return toolResult(false,"Photo unavailable. Use the caption if present.")
    const authorized=async()=>await stillAuthorizedOwnerSubscription(env,sub,now())&&
      await stillRealPhotoReadable(env.DB,snapshot,grant,now())
    const image=await fetchPrivatePhoto(config,snapshot.metadata,authorized)
    return image?{isError:false,content:[image]}:toolResult(false,"Photo unavailable. Use the caption if present.")
  }catch{return toolResult(false,"Photo unavailable. Use the caption if present.")}
}

/** Private document data uses the same opaque request controls as photos. */
export async function readPrivateDocument(env:RealRuntimeSettings,grant:MessageGrant,p:any,base:{id:unknown,jsonrpc:string},admission:DocumentAdmission,now=Date.now){
  const config=configured(env),args=p?.arguments,rejected=(text="Document unavailable. Use the caption if present.")=>Response.json({...base,result:toolResult(false,text)},{headers:{"Cache-Control":"no-store"}})
  if(!config||!realFeatureEnabled(env,"document")||p?.name!==DOCUMENT_TOOL||!args||Object.keys(args).length!==1||typeof args.request_id!=="string")return rejected()
  let release=()=>{},transferred=false
  try{
    const sub=await readAuthorizedRealSubscription(env,now())
    if(!sub||!sameGrant(grant,sub.grant))return rejected()
    const snapshot=await readRealDocumentMetadata({db:env.DB,key:await realStorageKey(env)},args.request_id,grant,now())
    if(!snapshot||snapshot.ownerId!==config.ownerId||snapshot.botId!==config.botId)return rejected()
    if(snapshot.metadata.bytes>DOCUMENT_TEXT_MAX_BYTES){
      const reserved=admission.acquire();if(!reserved)return rejected("Another large document read is active. Try again after it completes.")
      release=reserved
    }
    const authorized=async()=>await stillAuthorizedOwnerSubscription(env,sub,now())&&await stillRealDocumentReadable(env.DB,snapshot,grant,now())
    const content=await fetchPrivateDocument(config,snapshot.metadata,snapshot.requestId,authorized)
    if(!content||now()>=snapshot.expiresAt)return rejected()
    const response=documentResponse(base,content,release,snapshot.expiresAt,now);transferred=true;return response
  }catch{return rejected()}finally{if(!transferred)release()}
}

/** A private one-shot send, independently gated and bound to the exact active
 * grant. An ambiguous admission or receipt is never retried automatically. */
export async function notifyRealOwner(env:RealRuntimeSettings,grant:MessageGrant,p:any,now=Date.now){
  const config=configured(env),args=p?.arguments
  if(!config||!realFeatureEnabled(env,"notification")||p?.name!==NOTIFY_TOOL||!args||!validOutgoingArgs(env,args,"notification_id")||
    !notificationId(args.notification_id))return toolResult(false,"Notification rejected")
  try{
    const sub=await readAuthorizedRealSubscription(env,now())
    if(!sub||!sameGrant(grant,sub.grant))return toolResult(false,"Notification rejected")
    const id=args.notification_id,tag=await notificationTag(env,id,args.text,grant,config,args.format)
    if(!await stillAuthorizedOwnerSubscription(env,sub,now()))return toolResult(false,"Notification rejected")
    const claim=await claimNotification(env.DB,id,tag,now())
    switch(claim.status){
      case "sent":return toolResult(true,"accepted (already sent)")
      case "failed":return toolResult(false,"Notification not sent; not retried")
      case "unknown":case "sending":return toolResult(false,"Delivery outcome unconfirmed; not retried")
      case "limited":return toolResult(false,"Notification rate limit reached")
      case "conflict":return toolResult(false,"Notification rejected")
      case "claimed":break
      default:return toolResult(false,"Notification rejected")
    }
    let outcome:NotificationOutcome="failed",receipt:ReceiptInput|undefined
    try{
      if(await stillAuthorizedOwnerSubscription(env,sub,now())&&await activeNotification(env.DB,id,claim.token,now()))
      {
        const response=await sendTelegramNotificationReceipt(config,args.text,undefined,args.format)
        outcome=response.outcome
        if(response.outcome==="sent"&&realFeatureEnabled(env,"reaction"))
          receipt={tag:await reactionTargetTag(env,config,response.messageId),grant}
      }
    }catch{outcome="unknown"}
    const saved=await finishNotification(env.DB,id,claim.token,outcome,now(),receipt)
    if(!saved||outcome==="unknown")return toolResult(false,"Delivery outcome unknown; not retried")
    return outcome==="sent"?toolResult(true,"accepted"):toolResult(false,"Notification not sent")
  }catch{return toolResult(false,"Delivery not confirmed; not retried")}
}
