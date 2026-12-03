import test from "node:test";
import assert from "node:assert/strict";
import { createVpnService, getActiveService, getActiveVpnConfigs, setVpnServiceAccess, validateRawConfigs } from "../src/features/vpn-service.js";
import { createWorkerVlessConfigs, revokeVlessCredentials, TUNNEL_BUFFER_LIMIT as VLESS_BUFFER_LIMIT, WEBSOCKET_DRAIN_HIGH_WATER as VLESS_DRAIN_HIGH_WATER, shouldPauseWebSocketSend as vlessShouldPause } from "../src/features/vless-engine.js";
import { sha224Hex, createWorkerTrojanConfigs, revokeTrojanCredentials, TUNNEL_BUFFER_LIMIT as TROJAN_BUFFER_LIMIT, WEBSOCKET_DRAIN_HIGH_WATER as TROJAN_DRAIN_HIGH_WATER, shouldPauseWebSocketSend as trojanShouldPause } from "../src/features/trojan-engine.js";
import { createAdminVlessService } from "../src/features/vpn-service.js";
import { handleSubscriptionRequest } from "../src/features/nova-subscription.js";

const USER_ID = "123456789";
const PANEL_ID = "550e8400-e29b-41d4-a716-446655440000";
const SUB_URL = "https://panel.example/sub/0123456789abcdef01234567";
const VLESS_CONFIGS = Array.from({ length: 2 }, (_, i) =>
  `vless://550e8400-e29b-41d4-a716-446655440000@edge.example.com:${443 + i}?security=tls#node-${i+1}`
).join("\n");

function response(data, status = 200, text = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => text ?? JSON.stringify(data)
  };
}
function makeDb(existing = null, validityHours = null) {
  const state = { service: existing, validityHours, panelPayload: null, writes: [] };
  const DB = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (sql.includes("SELECT telegram_id,panel_user_id,expires_at,status")) return state.service;
          if (sql.includes("SELECT validity_hours FROM zerynx_config")) return state.validityHours===null?null:{validity_hours:state.validityHours};
          if (sql.includes("SELECT enabled,max_per_hour,paused_until")) return { enabled: 1, max_per_hour: 30, paused_until: 0 };
          return null;
        },
        async run() {
          state.writes.push({ sql, args });
          if (sql.includes("INSERT INTO zerynx_vpn_services")) {
            state.service = { telegram_id: args[0], panel_user_id: null, expires_at: 0, status: "provisioning", request_key: args[1] };
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE zerynx_vpn_services SET panel_user_id=?,expires_at=?,status='active'")) {
            state.service = { telegram_id: args[3], panel_user_id: args[0], expires_at: args[1], status: "active", request_key: args[4] };
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE zerynx_vpn_services SET panel_user_id=?,expires_at=?,status=?")) {
            state.service = { ...state.service, panel_user_id: args[0], expires_at: args[1], status: args[2] };
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE zerynx_vpn_services SET status=?,expires_at=0")) {
            state.service = { ...state.service, status: args[0], expires_at: 0 };
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  return { DB, state };
}
function makeEnv(DB) {
  const kv = new Map();
  return {
    DB,
    PANEL_API_URL: "https://panel.example",
    PANEL_ADMIN_USERNAME: "bot-admin",
    PANEL_ADMIN_PASSWORD: "not-default",
    BOT_STATE: {
      async get(k) { return kv.get(k) ?? null; },
      async put(k, v) { kv.set(k, v); },
      async delete(k) { kv.delete(k); }
    }
  };
}
function mockFetch(t, handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => { globalThis.fetch = original; });
}

function mixedConfigs() {
  const vmess = "vmess://" + btoa(JSON.stringify({v:"2",ps:"node-vmess",add:"vmess.example.com",port:"443",id:"550e8400-e29b-41d4-a716-446655440000",aid:"0"}));
  return [
    ...VLESS_CONFIGS.split("\n"),
    vmess,
    "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@ss1.example.com:8388#ss1",
    "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@ss2.example.com:8389#ss2",
    "trojan://secret@trojan.example.com:443?sni=trojan.example.com#trojan"
  ].join("\n");
}
test("VLESS and Trojan tunnels apply symmetric 4 MiB backpressure including the next frame", () => {
  assert.equal(VLESS_BUFFER_LIMIT, 4 * 1024 * 1024);
  assert.equal(TROJAN_BUFFER_LIMIT, VLESS_BUFFER_LIMIT);
  assert.equal(VLESS_DRAIN_HIGH_WATER, 512 * 1024);
  assert.equal(TROJAN_DRAIN_HIGH_WATER, VLESS_DRAIN_HIGH_WATER);
  assert.equal(vlessShouldPause(512 * 1024), false);
  assert.equal(trojanShouldPause(512 * 1024 + 1), true);
  assert.equal(vlessShouldPause(0), false);
});

test("recovers the exact four-protocol mix and native VLESS-only service records", async () => {
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const key = "ZERYNX_VPN_CONFIGS:" + USER_ID + ":" + expiry;
  const valid = await getActiveVpnConfigs({
    BOT_STATE: { get: async requested => requested === key ? { configs: mixedConfigs().split("\n") } : null }
  }, USER_ID, expiry);
  assert.equal(valid?.length, 6);
  const invalid = await getActiveVpnConfigs({
    BOT_STATE: { get: async requested => requested === key ? { configs: [...VLESS_CONFIGS.split("\\n"), ...VLESS_CONFIGS.split("\\n"), ...VLESS_CONFIGS.split("\\n")] } : null }
  }, USER_ID, expiry);
  assert.equal(invalid, null);
});
test("creates a native mixed VLESS/Trojan service without an external panel", async () => {
  const { DB } = makeDb();
  const base = makeEnv(DB);
  delete base.PANEL_API_URL;
  delete base.PANEL_ADMIN_USERNAME;
  delete base.PANEL_ADMIN_PASSWORD;
  base.VLESS_SECRET = "test-secret-with-at-least-thirty-two-characters";
  base.VLESS_HOST = "zerynx.example.workers.dev";
  const result = await createVpnService(base, USER_ID, "native");
  assert.equal(result.configs.length, 6);
  assert.equal(result.configs.filter(line=>line.startsWith("vless://")).length,3);
  assert.equal(result.configs.filter(line=>line.startsWith("trojan://")).length,3);
  assert.ok(result.configs.every(line=>line.includes("@zerynx.example.workers.dev:443")));
  assert.ok(result.expiresAt > Math.floor(Date.now()/1000));
  assert.equal(result.panelUserId, null);
});
test("accepts exactly 2 VLESS, 1 VMess, 2 Shadowsocks and 1 Trojan config", () => {
  const configs = validateRawConfigs(mixedConfigs());
  assert.equal(configs.length, 6);
  assert.deepEqual(configs.map(x => x.slice(0,x.indexOf("://"))).sort(), ["ss","ss","trojan","vless","vless","vmess"]);
});
test("rejects subscription payloads, malformed links, duplicates, wrong mix and incorrect counts", () => {
  assert.throws(() => validateRawConfigs("aGVsbG8="));
  assert.throws(() => validateRawConfigs("vless://only-one"));
  assert.throws(() => validateRawConfigs(Array(6).fill("vless://same").join("\n")));
  assert.throws(() => validateRawConfigs(VLESS_CONFIGS));
  assert.throws(() => validateRawConfigs(Array.from({length:5},(_,i)=>`ftp://bad-${i}`).join("\n")));
});
test("creates a 48-hour unlimited-traffic panel account and retrieves the exact six-protocol mix", async t => {
  const { DB, state } = makeDb();
  const env = makeEnv(DB);
  let createPayload = null;
  const calls = [];
  mockFetch(t, async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/api/login")) return response({ token: "token.pv.signature" });
    if (String(url).endsWith("/api/users") && options.method === "POST") {
      createPayload = JSON.parse(options.body);
      return response({ user: { id: PANEL_ID, sub_url: SUB_URL } }, 201);
    }
    if (String(url).includes("/sub/") && String(url).includes("format=raw")) return response(null, 200, mixedConfigs());
    throw new Error("Unexpected mocked request: " + url);
  });
  const before = Math.floor(Date.now() / 1000);
  const result = await createVpnService(env, USER_ID, "tester");
  assert.equal(result.configs.length, 6);
  assert.equal(result.panelUserId, PANEL_ID);
  assert.ok(result.expiresAt >= before + 172800 - 2);
  assert.ok(result.expiresAt <= before + 172800 + 2);
  assert.equal(createPayload.days, 2);
  assert.equal(createPayload.quotaGB, 0);
  assert.equal(createPayload.dailyGB, 0);
  assert.equal(createPayload.cfgCount, 6);
  assert.deepEqual(createPayload.protocolMix, { vless: 2, vmess: 1, shadowsocks: 2, trojan: 1 });
  assert.equal(createPayload.startOnUse, false);
  assert.equal(state.service.status, "active");
  assert.equal(calls.filter(x => x.url.includes("/api/users")).length, 1);
});
test("does not create a second account while a service is active", async t => {
  const active = { telegram_id: USER_ID, panel_user_id: PANEL_ID, expires_at: Math.floor(Date.now()/1000)+3600, status: "active" };
  const { DB } = makeDb(active);
  const env = makeEnv(DB);
  mockFetch(t, async () => { throw new Error("No network call expected"); });
  const result = await createVpnService(env, USER_ID, "tester");
  assert.equal(result.alreadyActive, true);
});
test("keeps uncertain remote creation in reconcile state to prevent duplicates", async t => {
  const { DB, state } = makeDb();
  const env = makeEnv(DB);
  mockFetch(t, async (url, options = {}) => {
    if (String(url).endsWith("/api/login")) return response({ token: "token.pv.signature" });
    if (String(url).endsWith("/api/users") && options.method === "POST") throw new Error("simulated network timeout");
    throw new Error("Unexpected mocked request: " + url);
  });
  await assert.rejects(() => createVpnService(env, USER_ID, "tester"));
  assert.equal(state.service.status, "reconcile");
});
test("disables a created panel account when raw config validation fails", async t => {
  const { DB, state } = makeDb();
  const env = makeEnv(DB);
  let disabled = false;
  mockFetch(t, async (url, options = {}) => {
    if (String(url).endsWith("/api/login")) return response({ token: "token.pv.signature" });
    if (String(url).endsWith("/api/users") && options.method === "POST") return response({ user: { id: PANEL_ID, sub_url: SUB_URL } }, 201);
    if (String(url).includes("/sub/")) return response(null, 200, "invalid");
    if (String(url).endsWith("/api/users/" + PANEL_ID) && options.method === "PATCH") { disabled = JSON.parse(options.body).enabled === false; return response({ ok: true }); }
    throw new Error("Unexpected mocked request: " + url);
  });
  await assert.rejects(() => createVpnService(env, USER_ID, "tester"));
  assert.equal(disabled, true);
  assert.equal(state.service.status, "failed");
  assert.equal(state.service.expires_at, 0);
});

test("uses only validated clean IP candidates while preserving Worker SNI and Host", async () => {
  const configs = await createWorkerVlessConfigs(
    { VLESS_SECRET:"test-secret-".repeat(4), CLEAN_IP_POOL:"192.0.2.10|ISP-A|45,198.51.100.20|ISP-B|80,999.1.1.1|bad|1" },
    "edge.example.com", Math.floor(Date.now()/1000)+3600, 3
  );
  assert.ok(configs[0].includes("@edge.example.com:443"));
  assert.ok(configs[1].includes("@edge.example.com:443"));
  assert.ok(configs[2].includes("@edge.example.com:443"));
  assert.match(configs[0], /sni=edge\.example\.com/);
  assert.match(configs[0], /host=edge\.example\.com/);
});


test("admin can issue a private unlimited mixed VLESS/Trojan service with zero meaning no expiry", async () => {
  const values = new Map();
  const writes = [];
  const DB = {
    prepare(sql) {
      let args=[];
      return {
        bind(...items){args=items;return this;},
        async first(){return null;},
        async run(){writes.push({sql,args});return {meta:{changes:1}};}
      };
    }
  };
  const BOT_STATE = {
    async put(key,value,options){values.set(key,value);writes.push({key,options});},
    async get(key,type){const value=values.get(key);return type==="json"&&typeof value==="string"?JSON.parse(value):value??null;},
    async delete(key){values.delete(key);}
  };
  const env={DB,BOT_STATE,VLESS_SECRET:"admin-test-secret-".repeat(4),VLESS_HOST:"edge.example.com"};
  const service=await createAdminVlessService(env,"123456789",0);
  assert.equal(service.expiresAt,0);
  assert.equal(service.days,0);
  assert.equal(service.configs.length,10);
  assert.match(service.configs[0],/^vless:\/\/00000000-/);
  assert.match(service.subscriptionUrl,/\/sub\/[0-9a-f]{64}$/);
  const stored=[...values.entries()].find(([key])=>key.startsWith("ZERYNX_SUBSCRIPTION:"));
  assert.ok(stored);
  const response=await handleSubscriptionRequest(new Request(service.subscriptionUrl),env);
  assert.equal(response.status,200);
  assert.equal((await response.text()).trim().split("\n").length,10);
  assert.ok(writes.some(item=>item.key?.startsWith("ZERYNX_SUBSCRIPTION:")&&item.options===undefined));
  const credentialList=JSON.parse(values.get("ZERYNX_VLESS_USER_CREDENTIALS:123456789"));
  const trojanList=JSON.parse(values.get("ZERYNX_TROJAN_USER_CREDENTIALS:123456789"));
  assert.equal(credentialList.length,5);
  assert.equal(trojanList.length,5);
  assert.equal(await revokeVlessCredentials(env,"123456789"),5);
  assert.equal(await revokeTrojanCredentials(env,"123456789"),5);
  const revoked=JSON.parse(values.get("ZERYNX_VLESS_CREDENTIAL:"+credentialList[0]));
  assert.equal(revoked.enabled,false);
  const revokedWrite=writes.find(item=>item.key==="ZERYNX_VLESS_CREDENTIAL:"+credentialList[0]);
  assert.equal(revokedWrite.options,undefined);
});


test("clean IP pool accepts Nova Radar IP:PORT#NAME exports and node templates", async () => {
  const configs=await createWorkerVlessConfigs(
    {VLESS_SECRET:"test-secret-".repeat(4),CLEAN_IP_POOL:"192.0.2.10:8443#ISP-A,198.51.100.20:2053#ISP-B",VPN_NODE_TEMPLATE:"{ISP}-{INDEX}"},
    "edge.example.com",Math.floor(Date.now()/1000)+3600,2
  );
  assert.ok(configs[0].includes("@edge.example.com:443"));
  assert.match(configs[0],/#ISP-A-1$/);
  assert.ok(configs[1].includes("@edge.example.com:443"));
  assert.match(configs[1],/#ISP-B-2$/);
});


test("Worker Trojan nodes default to the deployed hostname instead of arbitrary pingable IPs", async () => {
  const configs=await createWorkerTrojanConfigs(
    {CLEAN_IP_POOL:"192.0.2.10:8443#ISP-A,198.51.100.20:2053#ISP-B"},
    "edge.example.com",Math.floor(Date.now()/1000)+3600,2
  );
  assert.ok(configs[0].includes("@edge.example.com:443"));
  assert.ok(configs[1].includes("@edge.example.com:443"));
});

test("native configs spread SNI and Host across configured Worker fallback hostnames", async () => {
  const configs=await createWorkerVlessConfigs(
    {VLESS_SECRET:"test-secret-".repeat(4),VLESS_HOST_FALLBACKS:"edge2.example.com,edge3.example.com"},
    "edge1.example.com",Math.floor(Date.now()/1000)+3600,3
  );
  assert.ok(configs[0].includes("sni=edge1.example.com"));
  assert.ok(configs[1].includes("sni=edge2.example.com"));
  assert.ok(configs[2].includes("sni=edge3.example.com"));
});


test("Trojan SHA-224 matches the standard vector and Worker generator creates per-user mixed configs", async () => {
  assert.equal(sha224Hex("abc"),"23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7");
  const values=new Map();
  const env={
    VLESS_SECRET:"test-secret-".repeat(4),
    VLESS_HOST_FALLBACKS:"edge2.example.com",
    BOT_STATE:{
      async get(key,type){const value=values.get(key);return type==="json"&&typeof value==="string"?JSON.parse(value):value??null;},
      async put(key,value,options){values.set(key,value);},
      async delete(key){values.delete(key);}
    }
  };
  const configs=await createWorkerTrojanConfigs(env,"edge1.example.com",0,3,{ownerId:"123456789"});
  assert.equal(configs.length,3);
  assert.match(configs[0],/^trojan:\/\//);
  assert.ok(configs[0].includes("sni=edge1.example.com"));
  assert.ok(configs[1].includes("sni=edge2.example.com"));
  const hashes=JSON.parse(values.get("ZERYNX_TROJAN_USER_CREDENTIALS:123456789"));
  assert.equal(hashes.length,3);
  assert.equal(await revokeTrojanCredentials(env,"123456789"),3);
  assert.equal(JSON.parse(values.get("ZERYNX_TROJAN_CREDENTIAL:"+hashes[0])).enabled,false);
});

test("verified Worker-compatible clean IPs retain their tested endpoint ports", async () => {
  const env={VLESS_SECRET:"test-secret-".repeat(4),CLEAN_IP_POOL_WORKER_COMPATIBLE:"1",CLEAN_IP_POOL:"192.0.2.10:8443#ISP-A"};
  const vless=await createWorkerVlessConfigs(env,"edge.example.com",Math.floor(Date.now()/1000)+3600,1);
  const trojan=await createWorkerTrojanConfigs(env,"edge.example.com",Math.floor(Date.now()/1000)+3600,1);
  assert.ok(vless[0].includes("@192.0.2.10:8443"));
  assert.ok(trojan[0].includes("@192.0.2.10:8443"));
});

test("primary admin can disable and re-enable every native credential for one user", async () => {
  const expiry=Math.floor(Date.now()/1000)+3600;
  const {DB}=makeDb({telegram_id:USER_ID,panel_user_id:null,expires_at:expiry,status:"active"});
  const values=new Map([
    ["ZERYNX_VLESS_USER_CREDENTIALS:"+USER_ID,["vless-id"]],
    ["ZERYNX_TROJAN_USER_CREDENTIALS:"+USER_ID,["trojan-hash"]],
    ["ZERYNX_VLESS_CREDENTIAL:vless-id",{ownerId:USER_ID,expiresAt:expiry,enabled:true}],
    ["ZERYNX_TROJAN_CREDENTIAL:trojan-hash",{ownerId:USER_ID,expiresAt:expiry,enabled:true}]
  ]);
  const env={DB,BOT_STATE:{
    async get(key,type){const v=values.get(key);return type==="json"&&typeof v==="string"?JSON.parse(v):v??null;},
    async put(key,value){values.set(key,key.includes("_CREDENTIAL:")&&typeof value==="string"?JSON.parse(value):value);},
    async delete(key){values.delete(key);}
  }};
  await setVpnServiceAccess(env,USER_ID,false);
  assert.equal(values.get("ZERYNX_VPN_ACCESS:"+USER_ID),"0");
  assert.equal(values.get("ZERYNX_VLESS_CREDENTIAL:vless-id").enabled,false);
  assert.equal(values.get("ZERYNX_TROJAN_CREDENTIAL:trojan-hash").enabled,false);
  await setVpnServiceAccess(env,USER_ID,true);
  assert.equal(values.get("ZERYNX_VPN_ACCESS:"+USER_ID),"1");
  assert.equal(values.get("ZERYNX_VLESS_CREDENTIAL:vless-id").enabled,true);
  assert.equal(values.get("ZERYNX_TROJAN_CREDENTIAL:trojan-hash").enabled,true);
});

test("recognizes legacy manual config deliveries as active services with an hourly expiry", async () => {
  const expiry=Math.floor(Date.now()/1000)+3600;
  const DB={
    prepare(sql){
      return {
        bind(){return this;},
        async first(){
          if(sql.includes("FROM zerynx_vpn_services")) return null;
          if(sql.includes("FROM zerynx_config_deliveries")) return {
            telegram_id:USER_ID,panel_user_id:null,expires_at:expiry,status:"active",request_key:"config:"+USER_ID+":77"
          };
          return null;
        }
      };
    }
  };
  const service=await getActiveService(DB,USER_ID);
  assert.equal(service?.status,"active");
  assert.equal(service?.panel_user_id,null);
  assert.equal(service?.expires_at,expiry);
  assert.ok(service?.request_key.startsWith("config:"));
});

test("manual service access can be disabled without native credentials or a panel backend", async () => {
  const expiry=Math.floor(Date.now()/1000)+3600;
  const stored=new Map();
  const DB={
    prepare(sql){
      return {
        bind(){return this;},
        async first(){
          if(sql.includes("FROM zerynx_vpn_services")) return {
            telegram_id:USER_ID,panel_user_id:null,expires_at:expiry,status:"active",request_key:"config:"+USER_ID+":78"
          };
          return null;
        }
      };
    }
  };
  const env={DB,BOT_STATE:{
    async put(key,value){stored.set(key,value);},
    async get(key){return stored.get(key)||null;}
  }};
  assert.equal(await setVpnServiceAccess(env,USER_ID,false),true);
  assert.equal(stored.get("ZERYNX_VPN_ACCESS:"+USER_ID),"0");
});

test("automatic Worker-native service uses the validity hours configured by the admin", async () => {
  const validityHours=7;
  const { DB } = makeDb(null,validityHours);
  const env=makeEnv(DB);
  delete env.PANEL_API_URL;
  delete env.PANEL_ADMIN_USERNAME;
  delete env.PANEL_ADMIN_PASSWORD;
  env.VLESS_SECRET="test-secret-with-at-least-thirty-two-characters";
  env.VLESS_HOST="zerynx.example.workers.dev";
  const before=Math.floor(Date.now()/1000);
  const service=await createVpnService(env,USER_ID,"hourly-validity");
  assert.equal(service.validityHours,validityHours);
  assert.ok(service.expiresAt>=before+validityHours*3600-2);
  assert.ok(service.expiresAt<=before+validityHours*3600+2);
});
