import test from "node:test";
import assert from "node:assert/strict";
import { handleSubscriptionRequest } from "../src/features/nova-subscription.js";

const token = "a".repeat(64);
const configs = [
  "vless://11111111-1111-4111-8111-111111111111@edge.example.com:443?security=tls&type=ws&host=edge.example.com&path=%2Fvless&sni=edge.example.com#VLESS",
  "trojan://secret-pass@edge.example.com:443?security=tls&type=ws&host=edge.example.com&path=%2Ftrojan&sni=edge.example.com#Trojan",
  "ss://aes-128-gcm:secret-pass@edge.example.com:443#Shadowsocks",
  "vmess://" + btoa(JSON.stringify({add:"edge.example.com",port:"443",id:"11111111-1111-4111-8111-111111111111",aid:"0",scy:"auto",net:"ws",path:"/vless",host:"edge.example.com",tls:"tls"})) + "#VMess"
];
function request(format="raw") {
  return new Request("https://edge.example.com/sub/"+token+(format ? "?format="+format : ""));
}
function env(saved) {
  return { BOT_STATE:{ async get(key,type) { assert.equal(key,"ZERYNX_SUBSCRIPTION:"+token); return saved; } } };
}

test("subscription raw and base64 formats only expose the stored user's configs", async () => {
  const saved={configs,expiresAt:Math.floor(Date.now()/1000)+3600};
  const raw=await handleSubscriptionRequest(request("raw"),env(saved));
  assert.equal(raw.status,200);
  assert.match(await raw.text(),/^vless:\/\//);
  const base64=await handleSubscriptionRequest(request("base64"),env(saved));
  assert.equal(base64.status,200);
  assert.match(atob(await base64.text()),/^vless:\/\//);
});

test("subscription exports valid Clash and sing-box client formats", async () => {
  const saved={configs,expiresAt:Math.floor(Date.now()/1000)+3600};
  const clash=await handleSubscriptionRequest(request("clash"),env(saved));
  assert.equal(clash.status,200);
  assert.match(await clash.text(),/proxy-groups:/);
  const sing=await handleSubscriptionRequest(request("sing-box"),env(saved));
  assert.equal(sing.status,200);
  const parsed=await sing.json();
  assert.equal(parsed.outbounds.length,configs.length+3);
   assert.ok(parsed.outbounds.some(x=>x.type==="urltest"&&x.tag==="ZERYNX-AUTO"));
   assert.ok(parsed.outbounds.some(x=>x.type==="direct"));
   assert.ok(parsed.outbounds.some(x=>x.type==="block"));
  assert.equal(parsed.outbounds[0].type,"vless");
});

test("subscription links expire and reject malformed credentials or formats", async () => {
  const expired=await handleSubscriptionRequest(request("raw"),env({configs,expiresAt:1}));
  assert.equal(expired.status,410);
  const missing=await handleSubscriptionRequest(request("raw"),env(null));
  assert.equal(missing.status,410);
  const unsupported=await handleSubscriptionRequest(request("invalid"),env({configs,expiresAt:Math.floor(Date.now()/1000)+3600}));
  assert.equal(unsupported.status,400);
});
