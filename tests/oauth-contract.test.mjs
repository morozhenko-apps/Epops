import test from "node:test"
import assert from "node:assert/strict"
import {CHATGPT_REDIRECT, exactAuthorization, exactAuthorizationLocation} from "../src/oauth-contract.ts"
const issuer="https://epops.example.org", state="state-fixture", valid={redirectUri:CHATGPT_REDIRECT,issuer,resource:issuer+"/api",codeChallenge:"fixture",codeChallengeMethod:"S256"}
test("Given parsed or stored OAuth request Then only exact issuer, resource and stable PKCE callback are admitted",()=>{
  assert.equal(exactAuthorization(valid,issuer),true)
  for(const delta of [{issuer:undefined},{issuer:"https://other.invalid"},{issuer:issuer+"/"},{resource:undefined},{resource:issuer+"/other"},
    {redirectUri:undefined},{redirectUri:CHATGPT_REDIRECT+"/"},{redirectUri:CHATGPT_REDIRECT+"?iss=other"},{redirectUri:"https://chatgpt.com/connector/oauth/fixture"},
    {codeChallenge:undefined},{codeChallengeMethod:"plain"}]) assert.equal(exactAuthorization({...valid,...delta},issuer),false)
})
test("Given library code/error Location Then exact issuer and client state are required on both branches",()=>{
  for(const kind of ["code","error"]){
    const url=(pairs)=>CHATGPT_REDIRECT+"?"+new URLSearchParams(pairs)
    const good=[[kind,"result"],["iss",issuer],["state",state]]
    assert.equal(exactAuthorizationLocation(url(good),issuer,state,kind),true)
    assert.equal(exactAuthorizationLocation(url(good.slice(0,2)),issuer,undefined,kind),true)
    for(const bad of [url(good.filter(([k])=>k!=="iss")),url([...good,["iss",issuer]]),url([[kind,"result"],["iss","https://other.invalid"],["state",state]]),
      url(good.filter(([k])=>k!=="state")),url([...good,["state",state]]),url([...good,[kind,"duplicate"]]),url([...good,[kind==="code"?"error":"code","bad"]]),
      url(good)+"#fragment",url(good).replace("chatgpt.com","chatgpt.com.other.invalid"),url(good).replace("https://","http://"),url(good).replace("connector_platform_oauth_redirect","connector/oauth/other"),null])
      assert.equal(exactAuthorizationLocation(bad,issuer,state,kind),false)
  }
})
