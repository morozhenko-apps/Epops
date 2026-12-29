import test from "node:test"
import assert from "node:assert/strict"
import {selectPhoto,PHOTO_MAX_BYTES} from "../src/photo-contract.ts"
import {inspectTelegram} from "../src/ingress.ts"
import {fetchPrivatePhoto} from "../src/real-photo.ts"
import {telegramConfig} from "../src/real-telegram.ts"

const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC","base64")
const jpeg=Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z","base64")
const photo={fileId:"fixture_file",fileUniqueId:"fixture_unique",bytes:png.length,width:1,height:1}
const item={file_id:photo.fileId,file_unique_id:photo.fileUniqueId,file_size:photo.bytes,width:1,height:1}
const config=telegramConfig({TELEGRAM_BOT_TOKEN:"12345:"+"x".repeat(32),TELEGRAM_OWNER_ID:"42",TELEGRAM_WEBHOOK_SECRET:"s".repeat(32)})
test("Photo selection is bounded and default-off; ordinary text and caption fallback",async()=>{
  assert.deepEqual(selectPhoto([item,{...item,file_size:PHOTO_MAX_BYTES+1,width:2048,height:2048}]),photo)
  assert.equal(selectPhoto([{...item,file_size:undefined}]),null)
  assert.equal(selectPhoto([{...item,width:2049}]),null)
  assert.equal(selectPhoto([{...item,file_id:"https://other.invalid"}]),null)
  assert.equal(selectPhoto(Array(11).fill(item)),null)
  const base={chat:{type:"private",id:42},from:{id:42,is_bot:false},message_id:7,photo:[item],caption:"synthetic caption"}
  const inspect=(message,enabled=true)=>inspectTelegram(new Request("https://fixture.invalid",{method:"POST",
    headers:{"X-Telegram-Bot-Api-Secret-Token":"s".repeat(32)},body:JSON.stringify({update_id:9,message})}),42,"s".repeat(32),enabled)
  assert.equal((await inspect(base,false)).status,204)
  const accepted=(await inspect(base)).message
  assert.deepEqual(accepted.photo,photo);assert.ok(accepted.text.includes("synthetic caption"));assert.ok(accepted.text.includes("epops_read_photo"));assert.ok(!accepted.text.includes(photo.fileId))
  assert.ok((await inspect({...base,caption:undefined})).message.photo)
  for(const delta of [{photo:[{...item,file_size:PHOTO_MAX_BYTES+1}]},{media_group_id:"fixture-album"}]){
    const fallback=(await inspect({...base,...delta})).message
    assert.equal(fallback.photo,undefined);assert.ok(fallback.text.includes("synthetic caption"))
  }
  assert.equal((await inspect({...base,media_group_id:"fixture-album",caption:undefined})).status,204)
  assert.equal((await inspect({...base,caption:"x".repeat(1025)})).status,400)
  assert.equal((await inspect({...base,chat:{type:"private",id:43}})).status,204)
  assert.deepEqual((await inspect({...base,photo:undefined,caption:undefined,text:"ordinary text"})).message,{updateId:9,messageId:7,text:"ordinary text"})
})

test("Only exact authorized fixed Telegram retrieval returns a bounded MCP image",async()=>{
  let calls=[]
  const metadata=(overrides={})=>Response.json({ok:true,result:{file_id:"fixture_alias",file_unique_id:photo.fileUniqueId,file_path:"photos/fixture.png",file_size:photo.bytes,...overrides}})
  const image=(data=png,headers={"content-type":"image/png","content-length":String(data.length)})=>new Response(data,{headers})
  const send=(a,b)=>async(url,init)=>{
    calls.push(url)
    assert.equal(init.redirect,"manual");assert.ok(init.signal)
    if(calls.length===1){
      assert.equal(url,"https://api.telegram.org/bot"+config.token+"/getFile")
      assert.equal(init.method,"POST");assert.deepEqual(JSON.parse(init.body),{file_id:photo.fileId})
      return a
    }
    assert.equal(url,"https://api.telegram.org/file/bot"+config.token+"/photos/fixture.png");assert.equal(init.method,"GET")
    return b
  }
  assert.deepEqual(await fetchPrivatePhoto(config,photo,async()=>true,send(metadata(),image())),{type:"image",mimeType:"image/png",data:png.toString("base64")})
  assert.equal(calls.length,2)
  calls=[]
  assert.deepEqual(await fetchPrivatePhoto(config,{...photo,bytes:jpeg.length},async()=>true,
    send(metadata({file_size:jpeg.length}),image(jpeg,{"content-type":"image/jpeg","content-length":String(jpeg.length)}))),
    {type:"image",mimeType:"image/jpeg",data:jpeg.toString("base64")})
  assert.equal(calls.length,2)
  calls=[];assert.equal(await fetchPrivatePhoto(config,photo,async()=>false,send(metadata(),image())),null);assert.equal(calls.length,0)
  for(const invalid of [{file_unique_id:"foreign"},{file_path:"https://other.invalid/file"},{file_path:"photos/../file.png"},
    {file_path:"/photos/file.png"},{file_path:"photos/%2e%2e/file.png"},{file_path:"photos/file.png?x=1"},{file_size:photo.bytes+1}]){
    calls=[];assert.equal(await fetchPrivatePhoto(config,photo,async()=>true,send(metadata(invalid),image())),null)
    assert.equal(calls.length,1)
  }
  for(const bad of [
    new Response(null,{status:302,headers:{location:"https://other.invalid"}}),
    image(png,{"content-type":"image/jpeg","content-length":String(png.length)}),
    image(png,{"content-type":"image/png","content-length":String(png.length+1)}),
    image(Buffer.alloc(png.length),{"content-type":"image/png","content-length":String(png.length)}),
    image(Buffer.alloc(PHOTO_MAX_BYTES+1),{"content-type":"application/octet-stream"}),
    image(png.subarray(0,png.length-1),{"content-type":"image/png"}),
    image(Buffer.concat([png.subarray(0,16),Buffer.from([0,0,0,2]),png.subarray(20)]))
  ]){
    calls=[];assert.equal(await fetchPrivatePhoto(config,photo,async()=>true,send(metadata(),bad)),null);assert.equal(calls.length,2)
  }
  for(const deniedAt of [2,3]){
    calls=[];let checks=0
    assert.equal(await fetchPrivatePhoto(config,photo,async()=>++checks!==deniedAt,send(metadata(),image())),null)
    assert.equal(calls.length,deniedAt-1)
  }
})
