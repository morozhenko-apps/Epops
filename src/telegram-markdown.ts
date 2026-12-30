export type TelegramFormat="plain"|"markdown"
type Entity={type:"bold"|"italic"|"strikethrough"|"code"|"pre",offset:number,length:number,language?:string}
export type TelegramText={text:string,entities?:Entity[]}
export const formatField={type:"string",enum:["plain","markdown"],description:"Optional safe Markdown subset (bold, italic, strike, inline code, fenced code). Default plain; one message only."}
export const validPlainText=(value:unknown):value is string=>typeof value==="string"&&!!value.trim()&&[...value].length<=4096
/** Render the intentionally small, non-nested subset before any durable claim.
 * Unknown or unmatched syntax stays literal; offsets use Telegram UTF-16 units. */
export function renderTelegramText(value:unknown,format:unknown=undefined):TelegramText|null{
  if(format===undefined||format==="plain")return validPlainText(value)?{text:value}:null
  if(format!=="markdown"||typeof value!=="string"||!value.trim()||[...value].length>8192)return null
  let text="",i=0;const entities:Entity[]=[]
  while(i<value.length){
    const offset=text.length
    if(value.startsWith("```",i)){
      const newline=value.indexOf("\n",i+3),end=newline<0?-1:value.indexOf("```",newline+1)
      const language=newline<0?"":value.slice(i+3,newline)
      if(end>newline+1&&/^[A-Za-z0-9_+-]{0,40}$/.test(language)){
        const body=value.slice(newline+1,end);text+=body;entities.push({type:"pre",offset,length:body.length,...(language?{language}:{})});i=end+3;continue
      }
      // Do not reinterpret malformed fences as inline code.
      text+=value.slice(i);break
    }
    const marker=([['**','bold'],['~~','strikethrough'],['`','code'],['_','italic'],['*','italic']] as const).find(([m])=>value.startsWith(m,i))
    if(marker){
      const [m,type]=marker,end=value.indexOf(m,i+m.length)
      const body=end<0?"":value.slice(i+m.length,end)
      if(body.length&&body.trim()===body&&!body.includes("\n")&&(type==="code"||!/[`*_~]/.test(body))){
        text+=body;entities.push({type,offset,length:body.length});i=end+m.length;continue
      }
      text+=m;i+=m.length;continue
    }
    // Escaped punctuation stays literal, including the escape marker.
    if(value[i]==="\\"&&i+1<value.length){text+=value.slice(i,i+2);i+=2;continue}
    text+=value[i++];
  }
  if(!validPlainText(text))return null
  // Bound entity count as well as payload size. Keep literal source rather
  // than risk an unsupported provider entity list.
  if(entities.length>100)return validPlainText(value)?{text:value}:null
  return entities.length?{text,entities}:{text}
}
