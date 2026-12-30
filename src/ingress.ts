import {inspectAlbum,type AlbumMember} from "./album-contract.ts"
import {ownerReaction,type OwnerReaction} from "./reaction-contract.ts"
import {renderIncomingText,validIncomingText} from "./reply-context.ts"
import {photoText,selectPhoto,type OwnerPhoto} from "./photo-contract.ts"
import {documentText,selectDocument,type OwnerDocument} from "./document-contract.ts"
export type OwnerMessage = { updateId: number, messageId: number, text: string, photo?:OwnerPhoto, document?:OwnerDocument }
type Result = { status: 400 | 403 | 405 | 413 | 503 | 204 } | { message: OwnerMessage } | { reaction: OwnerReaction } | { album: AlbumMember }
export const MAX_BYTES = 1024 * 1024

// A message is a candidate for durable enqueue. Only the caller may acknowledge it.
export async function inspectTelegram(
  request: Request, owner: number, secret: string, photoEnabled=false, botId?:number,reactionEnabled=false,albumEnabled=false,documentEnabled=false
): Promise<Result> {
  if (request.method !== "POST") return { status: 405 }
  if (!Number.isSafeInteger(owner) || owner <= 0 ||
      typeof secret !== "string" || !/^[a-zA-Z0-9_-]{32,256}$/.test(secret))
    return { status: 503 }
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
    return { status: 403 }
  const reader = request.body?.getReader()
  if (!reader) return { status: 400 }
  try {
    let bytes = 0
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
    let raw = ""
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_BYTES) {
        await reader.cancel().catch(() => {})
        return { status: 413 }
      }
      raw += decoder.decode(value, { stream: true })
    }
    const update = JSON.parse(raw + decoder.decode())
    const m = update?.message
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0)
      return { status: 400 }
    if(update?.message_reaction!==undefined){
      const reaction=reactionEnabled?ownerReaction(update,owner):null
      return reaction?{reaction}:{status:204}
    }
    if (m?.chat?.type !== "private" || m.chat.id !== owner ||
        m.from?.id !== owner || m.from.is_bot !== false || m.sender_chat ||
        m.forward_origin || m.via_bot || m.business_connection_id || m.is_topic_message || m.message_thread_id!==undefined || m.ephemeral_message_id!==undefined || m.receiver_user!==undefined) return { status: 204 }
    if(photoEnabled&&m.photo!==undefined){
      if(!Array.isArray(m.photo)||m.caption!==undefined&&(typeof m.caption!=="string"||[...m.caption].length>1024))return {status:400}
      if(albumEnabled&&m.media_group_id!==undefined){
        const album=inspectAlbum(m,update.update_id,owner,botId)
        return album?{album}:{status:400}
      }
      const caption=m.caption??""
      if(m.media_group_id!==undefined&&!caption.trim())return {status:204}
      if(!Number.isSafeInteger(m.message_id)||m.message_id<=0)return {status:400}
      const photo=m.media_group_id===undefined?selectPhoto(m.photo):null
      const text=renderIncomingText(photoText(caption,photo?"attached":m.media_group_id!==undefined?"album":"unsupported"),m,owner,botId)
      if(text===null)return {status:400}
      return {message:{updateId:update.update_id,messageId:m.message_id,text,...(photo?{photo}:{})}}
    }
    if(documentEnabled&&m.document!==undefined){
      if(m.caption!==undefined&&(typeof m.caption!=="string"||[...m.caption].length>1024)||!Number.isSafeInteger(m.message_id)||m.message_id<=0)return {status:400}
      const document=m.media_group_id===undefined?selectDocument(m.document):null
      const context=renderIncomingText(m.caption?.trim()?m.caption:"No caption.",m,owner,botId)
      const text=context===null?null:documentText("",document)+"\nCaption/context (JSON string): "+JSON.stringify(context)
      return text===null||!validIncomingText(text)?{status:400}:{message:{updateId:update.update_id,messageId:m.message_id,text,...(document?{document}:{})}}
    }
    if(typeof m.text!=="string"||!m.text.trim())return {status:204}
    if (!Number.isSafeInteger(m.message_id) || m.message_id <= 0)
      return { status: 400 }
    const text=renderIncomingText(m.text,m,owner,botId)
    if(text===null)return {status:400}
    return { message: { updateId: update.update_id, messageId: m.message_id, text } }
  } catch {
    return { status: 400 }
  } finally {
    reader.releaseLock()
  }
}
