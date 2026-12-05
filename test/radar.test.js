import test from "node:test";
import assert from "node:assert/strict";
import {normalizeRadarPool,isCloudflareIPv4} from "../src/features/radar.js";
import {cleanIpCandidates} from "../src/features/vless-engine.js";
const host="bot.i-am-no-one.workers.dev",now=Math.floor(Date.now()/1000);
const row=(ip,port,latency,successes=3)=>({ip,port,healthy:true,latency_ms:latency,successes,attempts:3});
test("Cloudflare address validator excludes arbitrary public and private IPs",()=>{
 assert.equal(isCloudflareIPv4("104.16.0.1"),true);
 assert.equal(isCloudflareIPv4("1.1.1.1"),false);
 assert.equal(isCloudflareIPv4("10.0.0.1"),false);
});
test("radar pool accepts only Cloudflare routes that pass repeated tests",()=>{
 const pool=normalizeRadarPool([row("104.16.0.1",443,25),row("104.16.0.1",2053,18),row("1.1.1.1",443,5),row("104.16.0.2",80,2),row("104.16.0.3",443,2,1)],host,now);
 assert.deepEqual(pool.map(x=>x.ip+":"+x.port),["104.16.0.1:2053","104.16.0.1:443"]);
 assert.ok(pool.every(x=>x.verified&&x.targetHost===host&&x.expiresAt===now+14400));
});
test("worker config engine reads only host-scoped, verified and unexpired radar routes",async()=>{
 const rows=[
  {ip:"104.16.0.1",port:2053,verified:true,targetHost:host,expiresAt:now+500,latencyMs:20,successes:3,attempts:3,score:900},
  {ip:"104.16.0.2",port:443,verified:true,targetHost:"other.example.workers.dev",expiresAt:now+500,latencyMs:10,successes:3,attempts:3,score:950},
  {ip:"104.16.0.3",port:443,verified:true,targetHost:host,expiresAt:now-1,latencyMs:5,successes:3,attempts:3,score:990},
  {ip:"104.16.0.4",port:80,verified:true,targetHost:host,expiresAt:now+500,latencyMs:5,successes:3,attempts:3,score:990}
 ];
 const env={BOT_STATE:{get:async key=>key==="ZERYNX_CLEAN_IP_POOL:"+host?rows:null}};
 const result=await cleanIpCandidates(env,host);
 assert.deepEqual(result.map(x=>x.ip+":"+x.port),["104.16.0.1:2053"]);
});
