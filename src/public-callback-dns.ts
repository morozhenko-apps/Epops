import { boundedBody } from "./bounded-body.ts"
import { providerOrigin } from "./callback-origin.ts"

const RESOLVER = "https://cloudflare-dns.com/dns-query"
const DNS_BODY_LIMIT = 16384
const DNS_TIMEOUT_MS = 4000
const MAX_ANSWERS = 32
const MAX_ALIASES = 8

// Conservative rejection of special-purpose space, including anycast
// exceptions inside reserved ranges. See IANA IPv4/IPv6 special registries.
const v4Blocked: [string,number][] = [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],
  ["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],
  ["192.31.196.0",24],["192.52.193.0",24],["192.88.99.0",24],["192.168.0.0",16],
  ["192.175.48.0",24],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],
  ["224.0.0.0",3]
]
function ipv4(value:string):bigint|null {
  const parts=value.split(".")
  if(parts.length!==4||!parts.every(p=>/^(?:0|[1-9][0-9]{0,2})$/.test(p)&&Number(p)<=255))return null
  return parts.reduce((n,p)=>(n<<8n)+BigInt(p),0n)
}
function ipv6(value:string):bigint|null {
  if(!/^[a-fA-F0-9:]{2,39}$/.test(value))return null
  const sides=value.split("::")
  if(sides.length>2)return null
  const groups=(part:string)=>part===""?[]:part.split(":")
  const left=groups(sides[0]),right=sides.length===2?groups(sides[1]):[]
  const count=left.length+right.length
  if(sides.length===1?count!==8:count>=8)return null
  if(![...left,...right].every(p=>/^[a-fA-F0-9]{1,4}$/.test(p)))return null
  return [...left,...Array(8-count).fill("0"),...right].reduce((n,p)=>(n<<16n)+BigInt("0x"+p),0n)
}
function inPrefix(value:bigint,base:bigint,bits:number,width:number):boolean {
  const shift=BigInt(width-bits)
  return value>>shift===base>>shift
}
const v6Blocked:[string,number][]=[
  ["2001::",23],["2001:db8::",32],["2002::",16],["2620:4f:8000::",48],["3fff::",20]
]
export function publicAddress(value:unknown,type:1|28):boolean {
  if(typeof value!=="string")return false
  if(type===1){
    const ip=ipv4(value)
    return ip!==null&&!v4Blocked.some(([base,bits])=>inPrefix(ip,ipv4(base)!,bits,32))
  }
  const ip=ipv6(value)
  return ip!==null&&inPrefix(ip,ipv6("2000::")!,3,128)&&!v6Blocked.some(([base,bits])=>inPrefix(ip,ipv6(base)!,bits,128))
}

function dnsName(value:unknown):string|null {
  if(typeof value!=="string")return null
  const name=value.toLowerCase().replace(/\.$/,"")
  return name.length<=253&&name.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))?name:null
}
function object(value:unknown):value is Record<string,unknown> {
  return typeof value==="object"&&value!==null&&!Array.isArray(value)
}
function deny():never {throw Error("callback_dns")}
export function addressCount(response:unknown,host:string,type:1|28):number {
  if(!object(response)||response.Status!==0||response.TC!==false||!Array.isArray(response.Question)||
    response.Question.length!==1||!object(response.Question[0])||dnsName(response.Question[0].name)!==host||
    response.Question[0].type!==type)deny()
  const answers=response.Answer===undefined?[]:response.Answer
  if(!Array.isArray(answers)||answers.length>MAX_ANSWERS)deny()
  const aliases=new Map<string,string>(),addresses=new Map<string,number>()
  for(const record of answers){
    if(!object(record))deny()
    const name=dnsName(record.name)
    if(!name||!Number.isSafeInteger(record.TTL)||Number(record.TTL)<0||Number(record.TTL)>2147483647)deny()
    if(record.type===5){
      const target=dnsName(record.data)
      if(!target||aliases.has(name))deny()
      aliases.set(name,target)
    }else if(record.type===type){
      if(!publicAddress(record.data,type))deny()
      addresses.set(name,(addresses.get(name)??0)+1)
    }else deny()
  }
  let terminal=host
  const visited=new Set<string>()
  while(aliases.has(terminal)){
    if(visited.size>=MAX_ALIASES||visited.has(terminal)||addresses.has(terminal))deny()
    visited.add(terminal);terminal=aliases.get(terminal)!
  }
  if(visited.size!==aliases.size||addresses.size>(addresses.has(terminal)?1:0))deny()
  return addresses.get(terminal)??0
}

export async function assertPublicCallbackDns(origin:string,resolve:typeof fetch=fetch):Promise<void> {
  if(providerOrigin(origin)!==origin)deny()
  const hostname=new URL(origin).hostname
  const query=async(type:1|28)=>{
    const endpoint=new URL(RESOLVER)
    endpoint.searchParams.set("name",hostname)
    endpoint.searchParams.set("type",String(type))
    const response=await resolve(endpoint.toString(),{
      method:"GET",headers:{Accept:"application/dns-json","Cache-Control":"no-cache, no-store"},redirect:"manual",
      signal:AbortSignal.timeout(DNS_TIMEOUT_MS),cf:{cacheTtl:0}
    })
    if(response.status!==200||response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/dns-json"){
      await response.body?.cancel()
      deny()
    }
    const value=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(await boundedBody(response,DNS_BODY_LIMIT)))
    return addressCount(value,hostname,type)
  }
  const results=await Promise.allSettled([query(1),query(28)])
  if(results.some(r=>r.status==="rejected"))deny()
  if(results.reduce((sum,r)=>sum+(r.status==="fulfilled"?r.value:0),0)===0)deny()
}
