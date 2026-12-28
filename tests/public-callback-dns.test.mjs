import test from "node:test"
import assert from "node:assert/strict"
import {addressCount,assertPublicCallbackDns,publicAddress} from "../src/public-callback-dns.ts"

const host="fixture.openai.com", origin="https://"+host
const record=(name,type,data)=>({name:name+".",type,TTL:60,data})
const reply=(type,answers=[])=>({Status:0,TC:false,Question:[{name:host+".",type}],Answer:answers})
const v4=record(host,1,"8.8.8.8")
const v6=record(host,28,"2606:4700::1111")

test("Public address admission rejects malformed and all reserved address classes",()=>{
  for(const ip of ["8.8.8.8","1.1.1.1","100.63.255.255","100.128.0.0","223.255.255.254"])assert.equal(publicAddress(ip,1),true,ip)
  for(const ip of ["0.0.0.0","0.1.2.3","10.0.0.1","100.64.0.0","100.127.255.255","127.0.0.1","169.254.169.254","172.16.0.0","172.31.255.255","192.0.0.9","192.0.2.1","192.31.196.1","192.52.193.1","192.88.99.1","192.168.1.1","192.175.48.1","198.18.0.0","198.19.255.255","198.51.100.1","203.0.113.1","224.0.0.1","240.0.0.1","255.255.255.255","1.2.3","01.2.3.4","256.2.3.4","1.2.3.4 ","0x7f000001",null])assert.equal(publicAddress(ip,1),false,String(ip))
  for(const ip of ["2606:4700::1111","2001:4860:4860:0:0:0:0:8888","2001:4860::8888","2A00:1450::1"])assert.equal(publicAddress(ip,28),true,ip)
  for(const ip of ["::","::1","::ffff:127.0.0.1","::ffff:7f00:1","64:ff9b::a00:1","100::","2001::1","2001:db8::1","2002::1","2620:4f:8000::1","3fff::1","fc00::1","fe80::1","ff00::1","4000::1","2606:::1","2606::1::2","2606:1:2:3:4:5:6:7:8","2606:1:2:3:4:5:6","2606::1%lo","2606::1 ",null])assert.equal(publicAddress(ip,28),false,String(ip))
})

test("Exact question, only a bounded connected CNAME chain, all addresses public",()=>{
  assert.equal(addressCount(reply(1,[v4]),host,1),1)
  assert.equal(addressCount(reply(28,[v6]),host,28),1)
  assert.equal(addressCount(reply(1,[record(host,5,"alias.example."),record("alias.example",1,"8.8.8.8")]),host,1),1)
  assert.equal(addressCount(reply(28,[record(host,5,"alias.example.")]),host,28),0)
  assert.equal(addressCount(reply(28),host,28),0)
  for(const bad of [
    {...reply(1,[v4]),Status:3},{...reply(1,[v4]),Status:2},{...reply(1,[v4]),TC:true},
    {...reply(1,[v4]),Question:[]},{...reply(1,[v4]),Question:[{name:"other.example",type:1}]},
    {...reply(1,[v4]),Question:[{name:host,type:28}]},{...reply(1,[v4]),Answer:null},
    reply(1,[v4,record(host,1,"10.0.0.1")]),reply(1,[v4,record("unrelated.example",1,"8.8.4.4")]),
    reply(1,[record(host,5,"alias.example."),record("alias.example",5,host+".")]),
    reply(1,[record(host,5,"alias.example."),record(host,5,"alias2.example.")]),
    reply(1,[v4,record(host,5,"alias.example.")]),
    reply(1,[v4,record(host,28,"2606:4700::1111")]),
    reply(1,[{...v4,TTL:-1}]),reply(1,Array(33).fill(v4))
  ])assert.throws(()=>addressCount(bad,host,1),/callback_dns/)
})

test("Both fixed resolver requests required, success and all denial branches",async()=>{
  let calls=[]
  const resolve=(a,b)=>async(url,init)=>{
    const u=new URL(url)
    assert.equal(u.origin+u.pathname,"https://cloudflare-dns.com/dns-query")
    assert.equal(u.searchParams.get("name"),host);assert.equal(init.method,"GET")
    assert.equal(init.redirect,"manual");assert.deepEqual(init.cf,{cacheTtl:0});assert.equal(init.headers["Cache-Control"],"no-cache, no-store")
    assert.equal(init.headers.Accept,"application/dns-json");assert.ok(init.signal)
    const type=Number(u.searchParams.get("type")); calls.push(type)
    const value=type===1?a:b
    if(value instanceof Error)throw value
    return value instanceof Response?value:Response.json(value,{headers:{"content-type":"application/dns-json"}})
  }
  for(const [a,b] of [[reply(1,[v4]),reply(28,[v6])],[reply(1,[v4]),reply(28)],[reply(1),reply(28,[v6])]]){
    calls=[];await assertPublicCallbackDns(origin,resolve(a,b));assert.deepEqual(calls.sort(),[1,28])
  }
  for(const [a,b] of [
    [reply(1),reply(28)],
    [reply(1,[v4]),reply(28,[record(host,28,"fc00::1")])],
    [reply(1,[record(host,1,"127.0.0.1")]),reply(28,[v6])],
    [new Error("timeout"),reply(28,[v6])],
    [new Response("",{status:302,headers:{location:"https://other.invalid"}}),reply(28,[v6])],
    [new Response(JSON.stringify(reply(1,[v4]))),reply(28,[v6])],
    [new Response("x".repeat(16385),{headers:{"content-type":"application/dns-json"}}),reply(28,[v6])],
    [new Response("{",{headers:{"content-type":"application/dns-json"}}),reply(28,[v6])]
  ]){calls=[];await assert.rejects(assertPublicCallbackDns(origin,resolve(a,b)));assert.deepEqual(calls.sort(),[1,28])}
  calls=[];await assert.rejects(assertPublicCallbackDns(origin+"/path",resolve(reply(1,[v4]),reply(28))));assert.equal(calls.length,0)
})
