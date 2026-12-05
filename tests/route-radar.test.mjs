import test from "node:test";
import assert from "node:assert/strict";
import {isCloudflareIPv4,normalizeRadarCandidates} from "../src/platform/route-radar.js";

test("radar accepts Cloudflare edge ranges only",()=>{
 assert.equal(isCloudflareIPv4("104.16.0.1"),true);
 assert.equal(isCloudflareIPv4("172.64.10.20"),true);
 assert.equal(isCloudflareIPv4("8.8.8.8"),false);
 assert.equal(isCloudflareIPv4("10.0.0.1"),false);
});
test("radar keeps only repeated, healthy, scored edge candidates",()=>{
 const now=1800000000;
 const rows=normalizeRadarCandidates([
  {ip:"104.16.0.1",healthy:true,latency_ms:38,score:940,success_rate:1,probe_count:3},
  {ip:"104.16.0.2",healthy:true,latency_ms:48,score:650,success_rate:2/3,probe_count:3},
  {ip:"8.8.8.8",healthy:true,latency_ms:10,score:999,success_rate:1,probe_count:3},
  {ip:"104.16.0.3",healthy:true,latency_ms:10,score:999,success_rate:1,probe_count:1},
  {ip:"104.16.0.4",healthy:false,latency_ms:10,score:999,success_rate:1,probe_count:3}
 ],now);
 assert.deepEqual(rows.map(row=>row.ip),["104.16.0.1","104.16.0.2"]);
 assert.equal(rows[0].latencyMs,38);
});
