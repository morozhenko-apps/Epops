import test from "node:test"
import assert from "node:assert/strict"
import {callbackMode,providerOrigin,captureProviderOrigin,CAPTURE_SLOT,CAPTURE_TTL_SECONDS} from "../src/callback-origin.ts"

test("Provider origin syntax is exact and never retains path, query or credentials",()=>{
  for(const [url,origin] of [["https://chatgpt.com/callback?a=fixture","https://chatgpt.com"],["https://events.openai.com/callback","https://events.openai.com"],["https://openai.com","https://openai.com"]])assert.equal(providerOrigin(url),origin)
  for(const value of [undefined,null,123,"","https://127.0.0.1","https://[::1]","http://openai.com","https://openai.com.invalid/path","https://openai.com@other.invalid","https://user@openai.com","https://openai.com:444","https://openai.com/#fragment","https://openai.com./"," https://openai.com","https://openai.com\\@other.invalid","https://bad_label.openai.com","https://openai.com/"+"a".repeat(4096)])assert.equal(providerOrigin(value),null)
})
test("Capture and delivery modes default closed and may not coexist",()=>{
  const origin="https://events.openai.com",storage="synthetic"
  assert.equal(callbackMode({}),"disabled")
  assert.equal(callbackMode({CALLBACK_CAPTURE_ENABLED:"true"}),"capture")
  assert.equal(callbackMode({CALLBACK_DELIVERY_ENABLED:"true",CALLBACK_ORIGIN:origin,STORAGE_KEY:storage}),"delivery")
  for(const env of [{CALLBACK_CAPTURE_ENABLED:"true",CALLBACK_DELIVERY_ENABLED:"true"},{CALLBACK_CAPTURE_ENABLED:"true",CALLBACK_ORIGIN:origin},{CALLBACK_CAPTURE_ENABLED:"true",STORAGE_KEY:storage},{CALLBACK_DELIVERY_ENABLED:"true",CALLBACK_ORIGIN:origin},{CALLBACK_CAPTURE_ENABLED:"invalid",CALLBACK_DELIVERY_ENABLED:"true",CALLBACK_ORIGIN:origin,STORAGE_KEY:storage},{CALLBACK_ORIGIN:origin,STORAGE_KEY:storage}])assert.equal(callbackMode(env),"disabled")
})
test("Capture sends only canonical origin with exact TTL and never rewrites visible slot",async()=>{
  let value=null,writes=0
  const kv={async get(key){assert.equal(key,CAPTURE_SLOT);return value},async put(key,origin,opts){assert.equal(key,CAPTURE_SLOT);assert.deepEqual(opts,{expirationTtl:CAPTURE_TTL_SECONDS});writes++;value=origin}}
  await assert.rejects(captureProviderOrigin(kv,"https://openai.com/private?secret=x"));assert.equal(writes,0)
  await captureProviderOrigin(kv,"https://openai.com");assert.equal(value,"https://openai.com");assert.equal(writes,1)
  await captureProviderOrigin(kv,"https://chatgpt.com");assert.equal(value,"https://openai.com");assert.equal(writes,1)
})
