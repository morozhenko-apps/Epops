import {boundedBody} from "./bounded-body.ts"
import {PHOTO_MAX_BYTES,PHOTO_MAX_SIDE,validOwnerPhoto,type OwnerPhoto} from "./photo-contract.ts"
import {telegramConfig,type TelegramConfig} from "./real-telegram.ts"

export type PhotoImage={type:"image",data:string,mimeType:"image/jpeg"|"image/png"}
function safeFilePath(value:unknown):value is string{
  return typeof value==="string"&&value.length<=512&&value.split("/").length<=8&&
    value.split("/").every(p=>p!=="."&&p!==".."&&/^[A-Za-z0-9._-]{1,128}$/.test(p))
}
function dimensions(data:Uint8Array):{mimeType:PhotoImage["mimeType"],width:number,height:number}|null{
  if(data.length>=33&&[137,80,78,71,13,10,26,10].every((v,i)=>data[i]===v)){
    const view=new DataView(data.buffer,data.byteOffset,data.byteLength)
    if(view.getUint32(8)!==13||String.fromCharCode(...data.subarray(12,16))!=="IHDR"||
      view.getUint32(data.length-12)!==0||String.fromCharCode(...data.subarray(data.length-8,data.length-4))!=="IEND")return null
    return {mimeType:"image/png",width:view.getUint32(16),height:view.getUint32(20)}
  }
  if(data.length<12||data[0]!==255||data[1]!==216||data[data.length-2]!==255||data[data.length-1]!==217)return null
  let pos=2
  while(pos+4<=data.length){
    if(data[pos++]!==255)return null
    while(data[pos]===255)pos++
    const marker=data[pos++]
    if(marker===0xda||marker===0xd9||pos+2>data.length)return null
    const length=(data[pos]<<8)|data[pos+1]
    if(length<2||pos+length>data.length)return null
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(length<8||data[pos+2]!==8)return null
      return {mimeType:"image/jpeg",height:(data[pos+3]<<8)|data[pos+4],width:(data[pos+5]<<8)|data[pos+6]}
    }
    pos+=length
  }
  return null
}
function base64(bytes:Uint8Array):string{
  const native=(bytes as Uint8Array&{toBase64?:()=>string}).toBase64
  if(typeof native==="function")return native.call(bytes)
  let binary=""
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(binary)
}
const contentType=(response:Response)=>response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
/** Both provider operations use the fixed native Telegram host, no redirects.
 * Recheck the caller's exact authorization between operations. No file path,
 * token, bytes or raw errors leave this function except the MCP image block. */
export async function fetchPrivatePhoto(config:TelegramConfig,photo:OwnerPhoto,authorized:()=>Promise<boolean>,send:typeof fetch=fetch):Promise<PhotoImage|null>{
  try{
    if(!validOwnerPhoto(photo)||telegramConfig({TELEGRAM_BOT_TOKEN:config.token,TELEGRAM_OWNER_ID:String(config.ownerId),TELEGRAM_WEBHOOK_SECRET:config.webhookSecret})?.botId!==config.botId||!await authorized())return null
    const metadata=await send("https://api.telegram.org/bot"+config.token+"/getFile",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({file_id:photo.fileId}),redirect:"manual",signal:AbortSignal.timeout(8000)})
    if(metadata.status!==200||contentType(metadata)!=="application/json"){await metadata.body?.cancel();return null}
    const result=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(await boundedBody(metadata,65536)))
    const file=result?.result
    if(result?.ok!==true||!validOwnerPhoto({...photo,fileId:file?.file_id})||file.file_unique_id!==photo.fileUniqueId||
      (file.file_size!==undefined&&file.file_size!==photo.bytes)||!safeFilePath(file.file_path)||!await authorized())return null
    const response=await send("https://api.telegram.org/file/bot"+config.token+"/"+file.file_path,{
      method:"GET",redirect:"manual",signal:AbortSignal.timeout(8000)})
    const advertised=response.headers.get("Content-Length")
    const mime=contentType(response)
    if(response.status!==200||!["image/jpeg","image/png","application/octet-stream"].includes(mime??"")||
      (advertised!==null&&(!/^[1-9][0-9]*$/.test(advertised)||Number(advertised)!==photo.bytes))){
      await response.body?.cancel();return null
    }
    const data=new Uint8Array(await boundedBody(response,PHOTO_MAX_BYTES))
    const info=dimensions(data)
    if(data.length!==photo.bytes||!info||info.width!==photo.width||info.height!==photo.height||
      info.width<1||info.height<1||info.width>PHOTO_MAX_SIDE||info.height>PHOTO_MAX_SIDE||
      (mime!=="application/octet-stream"&&mime!==info.mimeType)||!await authorized())return null
    return {type:"image",data:base64(data),mimeType:info.mimeType}
  }catch{return null}
}
