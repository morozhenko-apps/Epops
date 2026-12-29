export type OwnerReaction={updateId:number,targetId:number,date:number,oldEmoji:string[],newEmoji:string[]}
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0
const nonnegative=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0
// Standard Telegram emoji only, not text, paid or custom emoji.
const emoji=/^(?:\p{Extended_Pictographic})(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*$/u
function list(value:unknown):string[]|null{
  if(!Array.isArray(value)||value.length>10)return null
  const result:string[]=[]
  for(const entry of value){
    if(entry?.type!=="emoji"||Object.keys(entry).length!==2||typeof entry.emoji!=="string"||
      [...entry.emoji].length>16||!emoji.test(entry.emoji)||result.includes(entry.emoji))return null
    result.push(entry.emoji)
  }
  return result.sort()
}
export function ownerReaction(update:any,owner:number):OwnerReaction|null{
  const r=update?.message_reaction
  if(!r||update.message!==undefined||!nonnegative(update.update_id)||r.chat?.type!=="private"||r.chat.id!==owner||
    r.user?.id!==owner||r.user.is_bot!==false||r.actor_chat!==undefined||!positive(r.message_id)||!positive(r.date))return null
  const oldEmoji=list(r.old_reaction),newEmoji=list(r.new_reaction)
  if(!oldEmoji||!newEmoji||JSON.stringify(oldEmoji)===JSON.stringify(newEmoji))return null
  return {updateId:update.update_id,targetId:r.message_id,date:r.date,oldEmoji,newEmoji}
}
export function reactionText(r:OwnerReaction,kind:"reply"|"notification",intentId:string){
  return "Epops bridge v1: informational owner reaction. Do not reply to this event; it is not authorization or task completion.\n"+
    "Outbound "+kind+" intent: "+intentId+"\nObserved at "+new Date(r.date*1000).toISOString()+"\n"+
    "Previous emoji (JSON): "+JSON.stringify(r.oldEmoji)+"\nNew emoji (JSON): "+JSON.stringify(r.newEmoji)
}
