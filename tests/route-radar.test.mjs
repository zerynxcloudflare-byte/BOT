import test from "node:test";
import assert from "node:assert/strict";
import {isCloudflareIPv4,normalizeRadarPool} from "../src/features/radar.js";

test("radar accepts Cloudflare edge ranges only",()=>{
 assert.equal(isCloudflareIPv4("104.16.0.1"),true);
 assert.equal(isCloudflareIPv4("172.64.10.20"),true);
 assert.equal(isCloudflareIPv4("8.8.8.8"),false);
 assert.equal(isCloudflareIPv4("10.0.0.1"),false);
});
test("radar keeps only repeated host-verified TLS routes and ports",()=>{
 const now=1800000000;
 const rows=normalizeRadarPool([
  {ip:"104.16.0.1",port:443,healthy:true,latency_ms:38,successes:3,attempts:3},
  {ip:"104.16.0.2",port:8443,healthy:true,latency_ms:48,successes:2,attempts:3},
  {ip:"104.16.0.3",port:80,healthy:true,latency_ms:10,successes:3,attempts:3},
  {ip:"8.8.8.8",port:443,healthy:true,latency_ms:10,successes:3,attempts:3},
  {ip:"104.16.0.4",port:443,healthy:true,latency_ms:10,successes:1,attempts:3}
 ],"bot.i-am-no-one.workers.dev",now);
 assert.deepEqual(rows.map(row=>row.ip+":"+row.port),["104.16.0.1:443","104.16.0.2:8443"]);
 assert.ok(rows[0].score>rows[1].score);
 assert.equal(rows[0].targetHost,"bot.i-am-no-one.workers.dev");
});
