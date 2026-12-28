import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider"
import { CHATGPT_REDIRECT } from "./oauth-contract.ts"

export type OwnerScope="probe"|"message"
export const PROBE_SUBJECT="owner"
export const MESSAGE_SUBJECT="owner-message"
export type MessageGrant={grantId:string,clientId:string}
const MAX_GRANT_RESULTS=4
const identifier=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(s)
export function exactOwnerScope(value:unknown,realEnabled:boolean):OwnerScope|null{
  if(!Array.isArray(value)||value.length!==1)return null
  return value[0]==="probe"?"probe":value[0]==="message"&&realEnabled?"message":null
}
const exactAudience=(value:unknown,resource:string)=>value===resource||
  (Array.isArray(value)&&value.length===1&&value[0]===resource)

/** Only documented provider APIs; no direct access to private grant KV keys.
 * A truncated, ambiguous or unavailable listing never establishes authority.
 * KV propagation is eventual; this is not instantaneous revocation. */
export async function activeMessageGrant(oauth:OAuthHelpers,grant:MessageGrant,origin:string,now=Date.now()):Promise<boolean>{
  try{
    if(!identifier(grant.grantId)||!identifier(grant.clientId)||!Number.isSafeInteger(now)||now<=0)return false
    const list=await oauth.listUserGrants(MESSAGE_SUBJECT,{limit:MAX_GRANT_RESULTS})
    if(list.cursor||!Array.isArray(list.items)||list.items.length>MAX_GRANT_RESULTS)return false
    const rows=list.items.filter(row=>row.id===grant.grantId)
    if(rows.length!==1)return false
    const row=rows[0]
    if(row.userId!==MESSAGE_SUBJECT||row.clientId!==grant.clientId||exactOwnerScope(row.scope,true)!=="message"||
      !exactAudience(row.resource,origin+"/api")||row.redirectUri!==CHATGPT_REDIRECT||
      (row.expiresAt!==undefined&&(!Number.isSafeInteger(row.expiresAt)||row.expiresAt<=Math.floor(now/1000))))return false
    const client=await oauth.lookupClient(grant.clientId)
    return !!client&&client.clientId===grant.clientId&&client.tokenEndpointAuthMethod==="none"&&
      Array.isArray(client.redirectUris)&&client.redirectUris.length===1&&client.redirectUris[0]===CHATGPT_REDIRECT
  }catch{return false}
}

/** ctx.auth has no grantId in the pinned provider. Its verified token is
 * unwrapped through the public helper, then corroborated against grant state. */
export async function verifiedMessageGrant(oauth:OAuthHelpers,auth:{token?:string,clientId?:string},origin:string):Promise<MessageGrant|null>{
  try{
    if(typeof auth.token!=="string"||!identifier(auth.clientId))return null
    const summary=await oauth.unwrapToken<{role:string,scope:string}>(auth.token)
    if(!summary||summary.userId!==MESSAGE_SUBJECT||summary.grant.clientId!==auth.clientId||
      !identifier(summary.grantId)||exactOwnerScope(summary.scope,true)!=="message"||
      exactOwnerScope(summary.grant.scope,true)!=="message"||!exactAudience(summary.audience,origin+"/api")||
      summary.grant.props?.role!=="owner"||summary.grant.props?.scope!=="message")return null
    const grant={grantId:summary.grantId,clientId:auth.clientId}
    return await activeMessageGrant(oauth,grant,origin)?grant:null
  }catch{return null}
}
