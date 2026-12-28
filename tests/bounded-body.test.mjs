import test from "node:test"
import assert from "node:assert/strict"
import {boundedBody,BodyLimitError,boundedRequest,REQUEST_LIMIT} from "../src/bounded-body.ts"

test("Given lying size and fragmented exact limit, actual bounded bytes survive",async()=>{
  const request=new Request("https://example.invalid",{method:"POST",duplex:"half",headers:{"Content-Length":"1"},
    body:new ReadableStream({start(c){c.enqueue(new Uint8Array(REQUEST_LIMIT-1));c.enqueue(new Uint8Array([19]));c.close()}})})
  const result=await boundedRequest(request)
  assert.equal(result.headers.has("Content-Length"),false)
  const bytes=new Uint8Array(await result.arrayBuffer())
  assert.equal(bytes.length,REQUEST_LIMIT)
  assert.equal(bytes.at(-1),19)
})
test("Given fragmented overflow, cancels remaining body",async()=>{
  let cancelled=false
  const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(4096));c.enqueue(new Uint8Array([1]))},cancel(){cancelled=true}}))
  await assert.rejects(boundedBody(response,4096),BodyLimitError)
  assert.equal(cancelled,true)
})
