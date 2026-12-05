const encoder = new TextEncoder();
const decoder = new TextDecoder();
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
const fromBase64 = value => {
  try {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
  } catch { return null; }
};
const decodeBase64Text = value => {
  const bytes = fromBase64(value);
  return bytes ? decoder.decode(bytes) : "";
};
const encodeBase64Text = value => {
  const bytes = encoder.encode(String(value));
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
};
const subscriptionKey = token => "ZERYNX_SUBSCRIPTION:" + token;
const userSubscriptionKey = id => "ZERYNX_SUBSCRIPTION_USER:" + String(id);

function parseVmess(line) {
  const payload = line.slice(8).split("#", 1)[0];
  const value = JSON.parse(decodeBase64Text(payload));
  return { type:"vmess", name:decodeURIComponent(line.split("#")[1] || "ZERYNX VMess"), server:value.add || value.server, port:Number(value.port), uuid:value.id, alterId:Number(value.aid || 0), cipher:value.scy || "auto", tls:value.tls === "tls", network:value.net || "tcp", path:value.path || "/", host:value.host || value.add || value.server };
}
function parseConfig(line, index) {
  const scheme = line.slice(0, line.indexOf("://")).toLowerCase();
  if (scheme === "vmess") return parseVmess(line);
  const url = new URL(line);
  const name = decodeURIComponent(url.hash.slice(1) || ("ZERYNX " + scheme.toUpperCase() + " " + (index + 1)));
  const params = url.searchParams;
  if (scheme === "vless" || scheme === "trojan") return {
    type:scheme, name, server:url.hostname, port:Number(url.port || 443),
    uuid:scheme === "vless" ? decodeURIComponent(url.username) : undefined,
    password:scheme === "trojan" ? decodeURIComponent(url.password || url.username) : undefined,
    tls:params.get("security") !== "none", servername:params.get("sni") || url.hostname,
    network:params.get("type") || "tcp", path:params.get("path") || "/",
    host:params.get("host") || params.get("sni") || url.hostname
  };
  if (scheme === "ss") {
    const raw = url.password ? url.username + ":" + url.password : decodeBase64Text(url.username);
    const split = raw.indexOf(":");
    if (split < 1) throw new Error("Invalid Shadowsocks credentials");
    return { type:"ss", name, server:url.hostname, port:Number(url.port), cipher:raw.slice(0,split), password:raw.slice(split+1) };
  }
  throw new Error("Unsupported subscription protocol");
}
function clashYaml(configs) {
  const rows = configs.map(c => {
    const q = value => JSON.stringify(String(value ?? ""));
    if (c.type === "ss") return [
      "  - name: " + q(c.name), "    type: ss", "    server: " + q(c.server),
      "    port: " + c.port, "    cipher: " + q(c.cipher), "    password: " + q(c.password)
    ].join("\n");
    const rows = [
      "  - name: " + q(c.name), "    type: " + c.type, "    server: " + q(c.server),
      "    port: " + c.port, "    tls: " + (c.tls ? "true" : "false"),
      "    servername: " + q(c.servername), "    network: " + q(c.network)
    ];
    if (c.type === "vless") rows.push("    uuid: " + q(c.uuid), "    encryption: none");
    if (c.type === "trojan") rows.push("    password: " + q(c.password));
    if (c.type === "vmess") rows.push("    uuid: " + q(c.uuid), "    alterId: " + c.alterId, "    cipher: " + q(c.cipher));
    if (c.network === "ws") rows.push("    ws-opts:", "      path: " + q(c.path), "      headers: {Host: " + q(c.host) + "}");
    return rows.join("\n");
  });
  return "mixed-port: 7890\nallow-lan: false\nmode: rule\nlog-level: warning\nproxies:\n" + rows.join("\n") +
    "\nproxy-groups:\n  - name: ZERYNX-AUTO\n    type: url-test\n    url: https://www.gstatic.com/generate_204\n    interval: 180\n    tolerance: 50\n    proxies:\n" +
    configs.map(c => "      - " + JSON.stringify(c.name)).join("\n") + "\nrules:\n  - MATCH,ZERYNX-AUTO\n";
}
function singBoxJson(configs) {
  const outbounds = configs.map(c => {
    if (c.type === "ss") return { type:"shadowsocks", tag:c.name, server:c.server, server_port:c.port, method:c.cipher, password:c.password };
    const out = { type:c.type, tag:c.name, server:c.server, server_port:c.port };
    if (c.type === "vless") out.uuid = c.uuid;
    if (c.type === "trojan") out.password = c.password;
    if (c.type === "vmess") Object.assign(out,{uuid:c.uuid,alter_id:c.alterId,security:c.cipher});
    if (c.tls) out.tls = { enabled:true, server_name:c.servername };
    if (c.network === "ws") out.transport = { type:"ws", path:c.path, headers:{Host:c.host} };
    return out;
  });
  const proxyTags=outbounds.map(outbound=>outbound.tag);
  outbounds.push({type:"urltest",tag:"ZERYNX-AUTO",outbounds:proxyTags,url:"https://www.gstatic.com/generate_204",interval:"3m",tolerance:50},{type:"direct",tag:"direct"},{type:"block",tag:"block"});
  return JSON.stringify({ log:{level:"warn"}, outbounds, route:{final:"ZERYNX-AUTO"} }, null, 2);
}
export async function createSubscription(env, telegramId, expiresAt, configs) {
  if (!env.BOT_STATE?.put) throw new Error("Subscription storage is unavailable");
  const host = String(env.SUBSCRIPTION_HOST || env.VLESS_HOST || "").trim().toLowerCase();
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return null;
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const ttl = Number(expiresAt)>0 ? Math.max(60, Number(expiresAt) - Math.floor(Date.now()/1000)) : 0;
  const payload = { telegramId:String(telegramId), expiresAt:Number(expiresAt), configs, createdAt:Math.floor(Date.now()/1000) };
  const options=ttl>0?{expirationTtl:ttl}:undefined;
  await env.BOT_STATE.put(subscriptionKey(token), JSON.stringify(payload), options);
  await env.BOT_STATE.put(userSubscriptionKey(telegramId), token, options);
  return "https://" + host + "/sub/" + token;
}
export async function getSubscriptionUrl(env, telegramId) {
  const token = await env.BOT_STATE?.get(userSubscriptionKey(telegramId)).catch(() => null);
  const host = String(env.SUBSCRIPTION_HOST || env.VLESS_HOST || "").trim().toLowerCase();
  if(token && /^[0-9a-f]{64}$/.test(token) && /^[a-z0-9.-]{1,253}$/.test(host)) return "https://" + host + "/sub/" + token;
  return await env.BOT_STATE?.get("ZERYNX_EXTERNAL_SUBSCRIPTION:"+String(telegramId)).catch(()=>null) || null;
}
export async function revokeSubscription(env, telegramId) {
  const state = env.BOT_STATE;
  if (!state?.get || !state?.delete) return;
  const token = await state.get(userSubscriptionKey(telegramId)).catch(() => null);
  if (token) await state.delete(subscriptionKey(token)).catch(() => {});
  await state.delete(userSubscriptionKey(telegramId)).catch(() => {});
  await state.delete("ZERYNX_EXTERNAL_SUBSCRIPTION:"+String(telegramId)).catch(() => {});
}
export async function handleSubscriptionRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/sub/")) return null;
  if (request.method !== "GET") return new Response("Method Not Allowed", {status:405,headers:{allow:"GET"}});
  const token = url.pathname.slice(5);
  if (!/^[0-9a-f]{64}$/.test(token) || !env.BOT_STATE?.get) return new Response("Subscription not found", {status:404});
  const saved = await env.BOT_STATE.get(subscriptionKey(token), "json").catch(() => null);
  if (!saved || !Array.isArray(saved.configs) || (Number(saved.expiresAt)>0 && Number(saved.expiresAt) <= Math.floor(Date.now()/1000))) {
    return new Response("Subscription expired or unavailable", {status:410,headers:{"cache-control":"no-store"}});
  }
  const lines = saved.configs.filter(line => typeof line === "string" && /^(vless|vmess|trojan|ss):\/\//i.test(line));
  if (!lines.length || lines.length !== saved.configs.length) return new Response("Invalid subscription payload", {status:422});
  const format = String(url.searchParams.get("format") || "raw").toLowerCase();
  let body, contentType;
  try {
    if (["raw","xray","auto"].includes(format)) { body=lines.join("\n")+"\n"; contentType="text/plain; charset=utf-8"; }
    else if (format === "base64") { body=encodeBase64Text(lines.join("\n")); contentType="text/plain; charset=utf-8"; }
    else if (["clash","mihomo"].includes(format)) { body=clashYaml(lines.map(parseConfig)); contentType="text/yaml; charset=utf-8"; }
    else if (["sing-box","singbox"].includes(format)) { body=singBoxJson(lines.map(parseConfig)); contentType="application/json; charset=utf-8"; }
    else return new Response("Unsupported format. Use raw, base64, clash or sing-box.", {status:400});
  } catch {
    return new Response("Could not convert subscription format", {status:422});
  }
  return new Response(body,{status:200,headers:{"content-type":contentType,"cache-control":"private, no-store","profile-title":"ZERYNX VPN","subscription-userinfo":"upload=0; download=0; total=0; expire="+Number(saved.expiresAt)}});
}
