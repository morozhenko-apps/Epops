import {renderTelegramText,validPlainText,type TelegramText} from "./telegram-markdown.ts"
import {boundedBody} from "./bounded-body.ts"
export type TelegramConfig={token:string,botId:number,ownerId:number,webhookSecret:string}
export type TelegramOutcome="replied"|"failed"|"unknown"
export type TelegramReceipt={outcome:"sent",messageId:number}|{outcome:"failed"|"unknown"}
type ConfigEnv={TELEGRAM_BOT_TOKEN?:string,TELEGRAM_OWNER_ID?:string,TELEGRAM_WEBHOOK_SECRET?:string}
type Route={botId:number,ownerId:number,messageId:number}
const safePositive=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>0
export function telegramConfig(env:ConfigEnv):TelegramConfig|null{
  const token=env.TELEGRAM_BOT_TOKEN,owner=env.TELEGRAM_OWNER_ID,secret=env.TELEGRAM_WEBHOOK_SECRET
  if(typeof token!=="string"||!/^([1-9][0-9]{0,15}):[A-Za-z0-9_-]{20,128}$/.test(token)||
    typeof owner!=="string"||!/^[1-9][0-9]{0,15}$/.test(owner)||typeof secret!=="string"||!/^[A-Za-z0-9_-]{32,256}$/.test(secret))return null
  const botId=Number(token.split(":")[0]),ownerId=Number(owner)
  return safePositive(botId)&&safePositive(ownerId)?{token,botId,ownerId,webhookSecret:secret}:null
}
export const validReplyText=validPlainText

/** The sole native Telegram sender. Caller owns durable claim and authorization.
 * Any ambiguous response is unknown, never automatically retried. */
export async function sendTelegramReply(config:TelegramConfig,route:Route,text:string,send:typeof fetch=fetch):Promise<TelegramOutcome>{
  const receipt=await sendTelegramReplyReceipt(config,route,text,send)
  return receipt.outcome==="sent"?"replied":receipt.outcome
}
export async function sendTelegramReplyReceipt(config:TelegramConfig,route:Route,text:string,send:typeof fetch=fetch,format:unknown=undefined):Promise<TelegramReceipt>{
  const rendered=renderTelegramText(text,format)
  if(route.botId!==config.botId||route.ownerId!==config.ownerId||!safePositive(route.messageId)||!rendered||
    telegramConfig({TELEGRAM_BOT_TOKEN:config.token,TELEGRAM_OWNER_ID:String(config.ownerId),TELEGRAM_WEBHOOK_SECRET:config.webhookSecret})?.botId!==config.botId)return {outcome:"failed"}
  return sendPrivateText(config,rendered,route.messageId,send)
}
export async function sendTelegramNotification(config:TelegramConfig,text:string,send:typeof fetch=fetch):Promise<"sent"|"failed"|"unknown">{
  return (await sendTelegramNotificationReceipt(config,text,send)).outcome
}
export async function sendTelegramNotificationReceipt(config:TelegramConfig,text:string,send:typeof fetch=fetch,format:unknown=undefined):Promise<TelegramReceipt>{
  const rendered=renderTelegramText(text,format)
  if(!rendered||telegramConfig({TELEGRAM_BOT_TOKEN:config.token,TELEGRAM_OWNER_ID:String(config.ownerId),TELEGRAM_WEBHOOK_SECRET:config.webhookSecret})?.botId!==config.botId)return {outcome:"failed"}
  return sendPrivateText(config,rendered,undefined,send)
}
async function sendPrivateText(config:TelegramConfig,rendered:TelegramText,messageId:number|undefined,send:typeof fetch):Promise<TelegramReceipt>{
  try{
    const response=await send("https://api.telegram.org/bot"+config.token+"/sendMessage",{
      method:"POST",headers:{"Content-Type":"application/json"},redirect:"manual",signal:AbortSignal.timeout(8000),
      body:JSON.stringify({chat_id:config.ownerId,...rendered,...(messageId===undefined?{}:{reply_parameters:{message_id:messageId,allow_sending_without_reply:false}})})
    })
    if(response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json"){
      await response.body?.cancel();return {outcome:"unknown"}
    }
    const value=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(await boundedBody(response,65536)))
    if(response.status===200&&value?.ok===true&&safePositive(value.result?.message_id)&&value.result?.chat?.type==="private"&&
      value.result.chat.id===config.ownerId&&(messageId===undefined||value.result?.reply_to_message?.message_id===messageId))return {outcome:"sent",messageId:value.result.message_id}
    if(response.status>=400&&response.status<500&&value?.ok===false&&value.error_code===response.status)return {outcome:"failed"}
    return {outcome:"unknown"}
  }catch{return {outcome:"unknown"}}
}
