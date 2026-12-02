import test from "node:test";
import assert from "node:assert/strict";
import { retryTransient, telegramApiRequest } from "../src/platform/retry.js";

test("retryTransient retries transient failures with a bounded attempt count",async()=>{
  let attempts=0;
  const result=await retryTransient(async()=>{
    attempts++;
    if(attempts===1)throw new Error("temporary network timeout");
    return "ok";
  },{attempts:2,baseDelay:50});
  assert.equal(result,"ok");
  assert.equal(attempts,2);
});

test("retryTransient does not retry non-transient failures",async()=>{
  let attempts=0;
  await assert.rejects(()=>retryTransient(async()=>{attempts++;throw new Error("invalid input");},{attempts:3,baseDelay:50}));
  assert.equal(attempts,1);
});

test("Telegram safe reads retry server errors, while sends are not retried on ambiguous 5xx",async t=>{
  const original=globalThis.fetch;
  let reads=0,sends=0;
  globalThis.fetch=async url=>{
    if(String(url).endsWith("/getMe")){
      reads++;
      return reads===1?new Response(JSON.stringify({ok:false,description:"server error"}),{status:503}):new Response(JSON.stringify({ok:true,result:{id:7}}),{status:200});
    }
    sends++;
    return new Response(JSON.stringify({ok:false,description:"server error"}),{status:503});
  };
  t.after(()=>{globalThis.fetch=original;});
  const me=await telegramApiRequest("123:token","getMe",{});
  assert.equal(me.id,7);
  assert.equal(reads,2);
  await assert.rejects(()=>telegramApiRequest("123:token","sendMessage",{chat_id:1,text:"x"}));
  assert.equal(sends,1);
});
