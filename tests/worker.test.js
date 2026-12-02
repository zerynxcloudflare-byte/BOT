import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health endpoint reports Worker bindings without loading socket runtime",async()=>{
  const response=await worker.fetch(new Request("https://worker.example/health"),{DB:{},Cyber_AI:{},BOT_STATE:{}},{});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.service,"zerynx-bot-platform");
  assert.equal(body.database,true);
  assert.equal(body.ai,true);
});

test("root endpoint returns a database-independent platform health response",async()=>{
  const response=await worker.fetch(new Request("https://worker.example/"),{},{});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.service,"zerynx-bot-platform");
  assert.equal(body.version,"4.0.0");
});

test("unknown paths and unsupported methods return correct HTTP status",async()=>{
  const unknown=await worker.fetch(new Request("https://worker.example/not-found",{method:"POST"}),{},{});
  assert.equal(unknown.status,404);
  const method=await worker.fetch(new Request("https://worker.example/telegram/webhook",{method:"PUT"}),{},{});
  assert.equal(method.status,405);
  assert.equal(method.headers.get("allow"),"GET, POST");
});

test("webhook secret is enforced before parsing or database access",async()=>{
  const request=new Request("https://worker.example/telegram/webhook",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  const response=await worker.fetch(request,{TELEGRAM_WEBHOOK_SECRET:"expected"},{});
  assert.equal(response.status,401);
});

test("webhook rejects non-JSON content and malformed JSON",async()=>{
  const nonJson=await worker.fetch(new Request("https://worker.example/telegram/webhook",{method:"POST",headers:{"content-type":"text/plain"},body:"{}"}),{DB:{}},{});
  assert.equal(nonJson.status,415);
  const malformed=await worker.fetch(new Request("https://worker.example/telegram/webhook",{method:"POST",headers:{"content-type":"application/json"},body:"{"}),{DB:{}},{});
  assert.equal(malformed.status,400);
});

test("webhook enforces the body limit while streaming when content-length is absent",async()=>{
  const oversized=" ".repeat(1024*1024+1);
  const request=new Request("https://worker.example/telegram/webhook",{
    method:"POST",
    headers:{"content-type":"application/json"},
    body:oversized
  });
  const response=await worker.fetch(request,{DB:{}},{});
  assert.equal(response.status,413);
  assert.match(await response.text(),/Request body too large/);
});
