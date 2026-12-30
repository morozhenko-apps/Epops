import test from "node:test"
import assert from "node:assert/strict"
import {renderTelegramText} from "../src/telegram-markdown.ts"
import {sendTelegramReplyReceipt,sendTelegramNotificationReceipt} from "../src/real-telegram.ts"
const config={token:"12345:"+"x".repeat(32),botId:12345,ownerId:67890,webhookSecret:"z".repeat(32)},route={botId:12345,ownerId:67890,messageId:8}
test("Plain unchanged; supported Markdown renders exact UTF-16 entities",()=>{
 assert.deepEqual(renderTelegramText("**bold**"),{text:"**bold**"});assert.deepEqual(renderTelegramText("**bold**","plain"),{text:"**bold**"})
 assert.deepEqual(renderTelegramText("🦆 **bold** _it_ ~~old~~ `a*b`\n```js\nx()\n```","markdown"),{text:"🦆 bold it old a*b\nx()\n",entities:[{type:"bold",offset:3,length:4},{type:"italic",offset:8,length:2},{type:"strikethrough",offset:11,length:3},{type:"code",offset:15,length:3},{type:"pre",offset:19,length:4,language:"js"}]})
 for(const v of ["[link](https://example.invalid)","<b>unsafe</b>","**unclosed","```unknown","* item", "\\*literal\\*"])assert.deepEqual(renderTelegramText(v,"markdown"),{text:v})
 for(const v of [null,"", " ","x".repeat(4097),"x".repeat(8193)])assert.equal(renderTelegramText(v,"markdown"),null)
 assert.ok(renderTelegramText("**"+"x".repeat(4096)+"**","markdown"));assert.equal(renderTelegramText("**"+"x".repeat(4097)+"**","markdown"),null)
 assert.equal(renderTelegramText("text","html"),null);assert.deepEqual(renderTelegramText("**a** ".repeat(101),"markdown"),{text:"**a** ".repeat(101)})
})
test("Exact formatted native Telegram payload, one send, and no retry on failed/ambiguous delivery",async()=>{
 let calls=0;const send=async(url,init)=>{calls++;assert.ok(url.endsWith('/sendMessage'));assert.equal(init.redirect,"manual");assert.deepEqual(JSON.parse(init.body),{chat_id:67890,text:"bold",entities:[{type:"bold",offset:0,length:4}],reply_parameters:{message_id:8,allow_sending_without_reply:false}});return Response.json({ok:false,error_code:400},{status:400})}
 assert.deepEqual(await sendTelegramReplyReceipt(config,route,"**bold**",send,"markdown"),{outcome:"failed"});assert.equal(calls,1)
 assert.deepEqual(await sendTelegramReplyReceipt(config,route,"x".repeat(4097),send,"markdown"),{outcome:"failed"});assert.equal(calls,1)
 assert.deepEqual(await sendTelegramNotificationReceipt(config,"`code`",async(url,init)=>{calls++;assert.deepEqual(JSON.parse(init.body),{chat_id:67890,text:"code",entities:[{type:"code",offset:0,length:4}]});throw Error("timeout")},"markdown"),{outcome:"unknown"});assert.equal(calls,2)
})
