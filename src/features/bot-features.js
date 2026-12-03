import { createVpnService, createAdminVlessService, disableVpnService, getActiveService, getActiveVpnConfigs } from "./vpn-service.js";
import { telegramApiRequest } from "../platform/retry.js";
import { reserveDailyConfig, releaseDailyConfig, DEFAULT_DAILY_CONFIG_LIMIT } from "../platform/config-capacity.js";
const CONFIG_PRICE = 20000;
const FALLBACK_CHANNELS = ["@ZerynxITComputer", "@ZerynxITGap", "@archiveCourseZerynx"];

async function tg(env, method, payload = {}) {
  if(payload.reply_markup?.inline_keyboard){
    payload={...payload,reply_markup:{...payload.reply_markup,inline_keyboard:payload.reply_markup.inline_keyboard.map(row=>row.map(button=>({...button,style:button.style||(/disable|remove|cancel|reject|ban/i.test(String(button.callback_data||''))?'danger':/buy|confirm|enable|approve|success|daily/i.test(String(button.callback_data||''))?'success':'primary')})))}};
  }
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN is missing");
  return telegramApiRequest(env.BOT_TOKEN,method,payload);
}
const send = (env, chatId, text, extra = {}) => tg(env, "sendMessage", { chat_id: chatId, text, ...extra });
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
const fmt = n => Number(n || 0).toLocaleString("en-US");

async function rootAdmin(env,id) {
  const root=await env.BOT_STATE?.get("ADMIN_ID");
  return Boolean(root && String(root)===String(id));
}
async function isAdmin(env, id) {
  if (await rootAdmin(env,id)) return true;
  const role = await env.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1").bind(String(id)).first().catch(() => null);
  return Boolean(role && ["superadmin", "admin"].includes(role.role));
}
async function hasRole(env,id,roles) {
  if (await isAdmin(env,id)) return true;
  const row=await env.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1").bind(String(id)).first().catch(()=>null);
  return Boolean(row && roles.includes(row.role));
}
async function audit(env,actor,action,target="",details="") {
  try { await env.DB.prepare("INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)")
    .bind(String(actor),action,String(target),String(details).slice(0,2000)).run(); } catch {}
}
async function isBanned(env,id) {
  const row=await env.DB.prepare("SELECT is_active FROM zerynx_bans WHERE telegram_id=?").bind(String(id)).first().catch(()=>null);
  return Number(row?.is_active||0)===1;
}

async function channelRows(env) {
  const result = await env.DB.prepare("SELECT chat_id,title,invite_url FROM zerynx_channels WHERE is_active=1 ORDER BY sort_order,id").all();
  return result.results || [];
}
async function membershipOk(env, id) {
  let channels;
  try { channels = await channelRows(env); }
  catch { channels = FALLBACK_CHANNELS.map(chat_id => ({ chat_id })); }
  for (const channel of channels) {
    try {
      const r = await tg(env, "getChatMember", { chat_id: channel.chat_id, user_id: id });
      if (!["creator", "administrator", "member"].includes(r.status)) return false;
    } catch { return false; }
  }
  return true;
}
async function membershipPrompt(env, chatId) {
  let channels;
  try { channels = await channelRows(env); }
  catch { channels = FALLBACK_CHANNELS.map((chat_id,i)=>({chat_id,title:`کانال ${i+1}`,invite_url:`https://t.me/${chat_id.replace(/^@/,"")}`})); }
  const rows = channels.filter(c => /^https:\/\//i.test(String(c.invite_url || "")))
    .map(c => [{ text: `عضویت در ${String(c.title || c.chat_id).slice(0,40)}`, url: c.invite_url }]);
  if (!rows.length) return send(env, chatId, "در حال حاضر کانال اجباری فعالی تعریف نشده است.");
  rows.push([{ text: "✅ بررسی عضویت", callback_data: "check_membership" }]);
  return send(env, chatId, "🔐 ابتدا در کانال‌های فعال عضو شو و سپس عضویت را بررسی کن.", { reply_markup: { inline_keyboard: rows } });
}

async function registerReferral(env, message) {
  const match = String(message.text || "").match(/^\/start\s+ref_(\d{3,25})$/);
  if (!match || !message.from?.id || message.from.is_bot) return;
  const inviter = String(match[1]), invitee = String(message.from.id);
  if (inviter === invitee) return;
  const [newUser, inviterRow] = await Promise.all([
    env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?").bind(invitee).first(),
    env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?").bind(inviter).first()
  ]);
  if (newUser || !inviterRow) return;
  await env.DB.prepare("INSERT OR IGNORE INTO zerynx_referrals(invitee_id,inviter_id,status) VALUES(?,?,'pending')")
    .bind(invitee, inviter).run();
}
async function qualifyReferral(env, userId) {
  const invitee = String(userId);
  const ref = await env.DB.prepare("SELECT inviter_id FROM zerynx_referrals WHERE invitee_id=? AND status='pending'").bind(invitee).first();
  if (!ref) return;
  const setting = await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='referral_reward'").first();
  const reward = Number(setting?.value || 0);
  if (!Number.isSafeInteger(reward) || reward <= 0) return;
  if (!(await membershipOk(env, invitee))) return;
  const inviter = await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?").bind(ref.inviter_id).first();
  if (!inviter) {
    await env.DB.prepare("UPDATE zerynx_referrals SET status='rejected' WHERE invitee_id=? AND status='pending'").bind(invitee).run();
    return;
  }
  const now = new Date().toISOString(), key = `referral:${invitee}`;
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE zerynx_referrals SET status='rewarded',reward_amount=?,qualified_at=?,rewarded_at=? WHERE invitee_id=? AND status='pending'")
      .bind(reward, now, now, invitee),
    env.DB.prepare("UPDATE users SET zp_balance=zp_balance+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND changes()=1")
      .bind(reward, ref.inviter_id),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?, 'credit', ?, 'referral_reward', ?, ?, 'SYSTEM', zp_balance FROM users WHERE telegram_id=? AND changes()=1")
      .bind(ref.inviter_id, reward, invitee, key, ref.inviter_id),
    env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM', ?, ?, 'referral_reward', ? WHERE changes()=1")
      .bind(ref.inviter_id, reward, invitee),
    env.DB.prepare("INSERT INTO zerynx_mission_progress(telegram_id,mission_date,mission_key,progress) SELECT ?,date('now'),'invite_1',1 WHERE changes()=1 ON CONFLICT(telegram_id,mission_date,mission_key) DO UPDATE SET progress=MIN(1,progress+1),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE claimed_at IS NULL")
      .bind(ref.inviter_id)
  ]);
  if (result[0]?.meta?.changes && result[1]?.meta?.changes) {
    try { await send(env, ref.inviter_id, `🎉 دعوت موفق ثبت شد؛ ${fmt(reward)} ZP به کیف پولت اضافه شد.`); } catch {}
  }
}
async function referralInfo(env, chatId, userId) {
  let username = env.BOT_USERNAME || "";
  if (!username) username = (await tg(env, "getMe")).username || "";
  if (!username) throw new Error("Bot username is unavailable");
  const stats = await env.DB.prepare("SELECT COUNT(*) total,SUM(CASE WHEN status='rewarded' THEN 1 ELSE 0 END) rewarded FROM zerynx_referrals WHERE inviter_id=?")
    .bind(String(userId)).first();
  const link = `https://t.me/${username}?start=ref_${userId}`;
  await send(env, chatId, `🔗 <b>لینک دعوت اختصاصی</b>\n\n<code>${esc(link)}</code>\n\nدعوت‌های ثبت‌شده: <b>${Number(stats?.total || 0)}</b>\nدعوت‌های پاداش‌گرفته: <b>${Number(stats?.rewarded || 0)}</b>`, { parse_mode: "HTML" });
}

async function reserveConfigSlot(env, userId, q, kind) {
  if(await rootAdmin(env,userId)) return true;
  try {
    const setting = await env.DB.prepare("SELECT daily_limit FROM zerynx_config_capacity WHERE id=1").first();
    const configured = Number(setting?.daily_limit || DEFAULT_DAILY_CONFIG_LIMIT);
    const day = new Date().toISOString().slice(0,10);
    const reservation = await reserveDailyConfig(env.DB, day, kind + ":" + String(userId) + ":" + String(q.id), configured);
    if (!reservation.allowed) {
      const now=Math.floor(Date.now()/1000),reset=Math.floor(Date.now()/86400000+1)*86400;
      await env.DB.prepare("UPDATE zerynx_vpn_control SET auto_paused_until=MAX(auto_paused_until,?),updated_at=? WHERE id=1").bind(reset,now).run().catch(()=>{});
      await env.BOT_STATE?.put("SYSTEM_PRESSURE",JSON.stringify({level:"high",reason:"config_daily_cap",until:reset,at:now,details:{used:reservation.used,limit:reservation.limit}}),{expirationTtl:Math.max(60,reset-now)}).catch(()=>{});
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سقف ایمن روزانه تکمیل شد؛ توزیع تا ریست UTC متوقف شد.",show_alert:true}).catch(()=>{});
      await send(env,q.message?.chat?.id,"⛔ سقف ایمن روزانه کانفیگ تکمیل شده است. برای محافظت از Worker، دریافت کانفیگ جدید تا ریست روزانه UTC متوقف شد؛ سرویس‌های فعال قطع نمی‌شوند.").catch(()=>{});
      return false;
    }
    return true;
  } catch (error) {
    console.error("ZERYNX_CONFIG_CAPACITY_GUARD_FAILED",String(error?.message||error).slice(0,160));
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سامانه دریافت کانفیگ در حال آماده‌سازی است؛ کمی بعد دوباره تلاش کن.",show_alert:true}).catch(()=>{});
    await send(env,q.message?.chat?.id,"⚠️ سامانه سهمیه‌بندی کانفیگ در حال آماده‌سازی است. برای جلوگیری از تحویل خارج از سهمیه، فعلاً درخواست جدید پذیرفته نمی‌شود.").catch(()=>{});
    return false;
  }
}

async function configPressure(env) {
  const raw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
  if(!raw)return null;
  try{const state=JSON.parse(raw);return state.level==="critical"&&Number(state.until||0)>Math.floor(Date.now()/1000)?state:null;}catch{return null;}
}
async function showConfig(env, chatId) {
  const pressure=await configPressure(env);
  if(pressure)return send(env,chatId,"⏸️ تحویل کانفیگ به‌طور موقت برای محافظت از پایداری سرویس متوقف شده است. پس از رفع فشار خودکار فعال می‌شود.");
  const modeRow = await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_mode'").first();
  const enabledRow = await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
  const vpnFeature = await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key='vpn'").first().catch(()=>null);
  if(Number(vpnFeature?.enabled??1)===0) return send(env,chatId,"⏸️ دریافت کانفیگ فعلاً توسط مدیر غیرفعال شده است.");
  if(enabledRow?.value==="0") return send(env,chatId,"⏸️ دریافت کانفیگ جدید فعلاً متوقف است؛ سرویس‌های فعال قطع نمی‌شوند.");
  const hasPanelBackend = Boolean(env.PANEL_API_URL && env.PANEL_ADMIN_USERNAME && env.PANEL_ADMIN_PASSWORD);
  const nativeWorkerReady = Boolean(env.VLESS_HOST && env.BOT_STATE?.get && env.BOT_STATE?.put);
  const vlessReady = typeof env.VLESS_SECRET === "string" && env.VLESS_SECRET.length >= 32;
  const autoReady = hasPanelBackend || nativeWorkerReady;
  const mode = modeRow?.value || (autoReady ? "auto" : "manual");
  if (mode === "auto" && !autoReady) return send(env,chatId,"⏸️ موتور خودکار هنوز پیکربندی نشده است؛ VLESS_HOST و اتصال BOT_STATE را بررسی کن. برای موتور VLESS مقدار VLESS_SECRET با حداقل ۳۲ کاراکتر لازم است.");
  if (mode === "auto") {
    const protocolDescription = hasPanelBackend
      ? "۶ کانفیگ در چهار پروتکل (۲ VLESS، ۱ VMess، ۲ Shadowsocks، ۱ Trojan)"
      : vlessReady ? "۶ کانفیگ Worker-native (۳ VLESS و ۳ Trojan)"
      : "۶ کانفیگ Worker-native از نوع Trojan";
    const backendNote = hasPanelBackend
      ? "موتور پنل خارجی فعال است."
      : "موتور داخلی Cloudflare Worker فعال است؛ VMess و Shadowsocks بدون پنل خارجی ارائه نمی‌شوند.";
    return send(env, chatId, "📡 <b>ZERYNX VPN</b>\n\n"+protocolDescription+"\n"+backendNote+"\nاعتبار: طبق مدت تنظیم‌شده توسط مدیر\nمحدودیت: هر کاربر یک سرویس فعال\nهزینه تحویل موفق: <b>20,000 ZP</b>\n\nکانفیگ‌ها به‌صورت خصوصی در همین بات ارسال می‌شوند.",
      { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "📥 دریافت ۶ کانفیگ · 20,000 ZP", callback_data: "config:buy" }]] } });
  }
  const row = await env.DB.prepare("SELECT version,updated_at,display_name,validity_hours FROM zerynx_config WHERE id=1 AND is_active=1").first();
  if (!row) return send(env, chatId, "📡 فعلاً کانفیگ دستی فعالی ثبت نشده است.");
  return send(env, chatId, "📡 <b>"+esc(row.display_name||"ZERYNX CONFIG")+"</b>\n\nترافیک: مطابق تنظیمات کانفیگ\nاعتبار: "+Number(row.validity_hours||48)+" ساعت\nهزینه تحویل موفق: <b>20,000 ZP</b>\nنسخه: <b>"+Number(row.version)+"</b>\nآخرین به‌روزرسانی: <code>"+esc(row.updated_at)+"</code>\n\nمبلغ در صورت عدم تحویل به کیف پول برمی‌گردد.",
    { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "📥 دریافت کانفیگ · 20,000 ZP", callback_data: "config:buy",style:"success" }]] } });
}
async function editProgress(env, chatId, messageId, text) {
  if (!messageId) return;
  try { await tg(env, "editMessageText", { chat_id: chatId, message_id: messageId, text }); } catch {}
}
async function buyConfig(env, q) {
  const chatId=q.message?.chat?.id, userId=String(q.from?.id||"");
  const pressure=await configPressure(env);
  if(pressure){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"تحویل کانفیگ موقتاً به‌دلیل فشار سیستم متوقف است.",show_alert:true});return;}
  if(!chatId||q.message?.chat?.type!=="private"||!userId) return;
  const vpnFeature=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key='vpn'").first().catch(()=>null);
  const vpnEnabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
  if(Number(vpnFeature?.enabled??1)===0||vpnEnabled?.value==="0"){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دریافت کانفیگ فعلاً توسط مدیر متوقف شده است.",show_alert:true});return;
  }
  if(!(await isAdmin(env,userId))&&!(await membershipOk(env,userId))){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ابتدا عضویت کانال‌های فعال را تکمیل کن.",show_alert:true});
    await membershipPrompt(env,chatId); return;
  }
  const key=`config:${userId}:${q.id}`;
  const now=Math.floor(Date.now()/1000);
  const existingService=await getActiveService(env.DB,userId);
  const serviceActive=existingService?.status==="active"&&(Number(existingService.expires_at)===0||Number(existingService.expires_at)>now);
  if(serviceActive){
    const access=await env.BOT_STATE?.get("ZERYNX_VPN_ACCESS:"+userId).catch(()=>null);
    if(access==="0"){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی سرویس توسط مدیر قطع شده است.",show_alert:true});
      return;
    }
    const expiry=Number(existingService.expires_at)===0?"بدون انقضا":new Date(Number(existingService.expires_at)*1000).toLocaleString("fa-IR",{timeZone:"Asia/Tehran"});
    if(String(existingService.request_key||"").startsWith("config:")){
      const prior=await env.DB.prepare("SELECT config_snapshot,config_version FROM zerynx_config_deliveries WHERE request_key=? AND status='delivered'").bind(existingService.request_key).first();
      if(prior?.config_snapshot){
        await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"کانفیگ فعال قبلی پیدا شد؛ هزینه‌ای دوباره کسر نمی‌شود."}).catch(()=>{});
        await send(env,chatId,"🔐 کانفیگ قبلی هنوز فعال است.\n\n"+String(prior.config_snapshot)+"\n\n⏱ انقضا: "+expiry);
      }else{
        await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سرویس قبلی هنوز فعال است؛ کانفیگ جدید ساخته نشد.",show_alert:true});
      }
    }else{
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سرویس قبلی هنوز فعال است؛ هزینه‌ای دوباره کسر نمی‌شود.",show_alert:true});
      await send(env,chatId,"⚠️ یک سرویس VPN فعال داری.\n⏱ انقضا: "+expiry+"\nتا پایان اعتبار، امکان دریافت سرویس جدید وجود ندارد.");
    }
    return;
  }
  if(existingService&&["provisioning","reconcile"].includes(existingService.status)&&existingService.request_key!==key){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"درخواست قبلی هنوز در حال پردازش یا بررسی است.",show_alert:true});
    return;
  }
  const config=await env.DB.prepare("SELECT config_text,version,display_name,validity_hours FROM zerynx_config WHERE id=1 AND is_active=1").first();
  if(!config?.config_text){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"کانفیگ فعالی وجود ندارد.",show_alert:true}); return;
  }
  let delivery=await env.DB.prepare("SELECT status,config_version,config_snapshot FROM zerynx_config_deliveries WHERE request_key=?").bind(key).first();
  if(delivery?.status==="delivered"){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"این درخواست قبلاً تحویل شده است.",show_alert:true}); return;
  }
  if(delivery && ["failed","refunded"].includes(delivery.status)){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"این درخواست قبلاً ناموفق/مسترد شده؛ دوباره دکمه دریافت را بزن.",show_alert:true}); return;
  }
  const adminBuyer=await rootAdmin(env,userId);
  const priorLedger=await env.DB.prepare("SELECT id FROM z36_ledger WHERE idempotency_key=?").bind(key).first();
  if(!adminBuyer&&!priorLedger){
    const account=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(userId).first();
    if(Number(account?.zp_balance||0)<CONFIG_PRICE){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"موجودی ZP کافی نیست.",show_alert:true});
      await send(env,chatId,"هزینه دریافت کانفیگ: "+fmt(CONFIG_PRICE)+" ZP\\nموجودی فعلی: "+fmt(account?.zp_balance)+" ZP");
      return;
    }
  }
  await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"در حال پردازش..." }).catch(()=>{});
  if(!(await reserveConfigSlot(env,userId,q,"manual"))) return;
  const resumeManualClaim=existingService?.status==="provisioning"&&existingService.request_key===key;
  if(!resumeManualClaim){
    const claim=await env.DB.prepare(
      "INSERT INTO zerynx_vpn_services(telegram_id,panel_user_id,expires_at,status,request_key,updated_at) VALUES(?,NULL,0,'provisioning',?,?) "+
      "ON CONFLICT(telegram_id) DO UPDATE SET panel_user_id=NULL,expires_at=0,status='provisioning',request_key=excluded.request_key,updated_at=excluded.updated_at "+
      "WHERE zerynx_vpn_services.status NOT IN ('provisioning','reconcile') AND (zerynx_vpn_services.status!='active' OR (zerynx_vpn_services.expires_at>0 AND zerynx_vpn_services.expires_at<=?))"
    ).bind(userId,key,now,now).run();
    if(!claim.meta?.changes){
      await releaseDailyConfig(env.DB,"manual:"+userId+":"+String(q.id)).catch(()=>{});
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"یک سرویس فعال یا درخواست در حال پردازش برای این کاربر وجود دارد.",show_alert:true});
      return;
    }
  }
  if(!delivery){
    const inserted=await env.DB.prepare(
      "INSERT OR IGNORE INTO zerynx_config_deliveries(telegram_id,config_version,config_snapshot,amount,request_key,status) VALUES(?,?,?,20000,?,'pending')"
    ).bind(userId,Number(config.version),String(config.config_text),key).run();
    delivery=await env.DB.prepare("SELECT status,config_version,config_snapshot FROM zerynx_config_deliveries WHERE request_key=?").bind(key).first();
    if(!inserted.meta?.changes&&!delivery) {
      await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'")
        .bind(Math.floor(Date.now()/1000),userId,key).run().catch(()=>{});
      throw new Error("Config delivery reservation failed");
    }
  }
  const snapshot=delivery.config_snapshot||config.config_text;
  const progress=await send(env,chatId,"⏳ لطفاً ۱۵ ثانیه برای آماده‌سازی کانفیگ صبر کنید.").catch(()=>null);

  if(delivery.status==="pending"){
    const ledger=priorLedger;
    if(adminBuyer||ledger){
      await env.DB.prepare("UPDATE zerynx_config_deliveries SET status='paid' WHERE request_key=? AND status='pending'").bind(key).run();
    } else {
      const debit=await env.DB.batch([
        env.DB.prepare(
          "UPDATE users SET zp_balance=zp_balance-20000,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
          "WHERE telegram_id=? AND zp_balance>=20000 AND NOT EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)"
        ).bind(userId,key),
        env.DB.prepare(
          "INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) " +
          "SELECT ?, 'debit', 20000, 'config_delivery', ?, ?, ?, zp_balance FROM users WHERE telegram_id=? AND changes()=1"
        ).bind(userId,key,key,userId,userId),
        env.DB.prepare(
          "INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) " +
          "SELECT ?, 'SYSTEM', 20000, 'config_delivery', ? WHERE changes()=1"
        ).bind(userId,key)
      ]);
      if(!debit[0]?.meta?.changes){
        const alreadyCharged=await env.DB.prepare("SELECT id FROM z36_ledger WHERE idempotency_key=?").bind(key).first();
        if(!alreadyCharged){
          await env.DB.prepare("UPDATE zerynx_config_deliveries SET status='failed' WHERE request_key=? AND status='pending'").bind(key).run();
          await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'").bind(Math.floor(Date.now()/1000),userId,key).run().catch(()=>{});
          await releaseDailyConfig(env.DB,"manual:"+userId+":"+String(q.id)).catch(()=>{});
          const account=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(userId).first();
          await editProgress(env,chatId,progress?.message_id,"❌ موجودی کافی نیست؛ هیچ مبلغی کسر نشد.");
          await send(env,chatId,`هزینه کانفیگ: 20,000 ZP\\nموجودی فعلی: ${fmt(account?.zp_balance)} ZP`);
          return;
        }
      }
      await env.DB.prepare("UPDATE zerynx_config_deliveries SET status='paid' WHERE request_key=? AND status='pending'").bind(key).run();
    }
  }

  const current=await env.DB.prepare("SELECT status FROM zerynx_config_deliveries WHERE request_key=?").bind(key).first();
  if(current?.status!=="paid"){
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'").bind(now,userId,key).run().catch(()=>{});
    return;
  }
  await editProgress(env,chatId,progress?.message_id,"⏳ مرحله ۲/۳ · کانفیگ ثبت‌شده آماده تحویل است.");
  let sent=null;
  const validityHours=Math.max(1,Math.min(720,Number(config.validity_hours)||48));
  const expiresAt=Math.floor(Date.now()/1000)+validityHours*3600;
  const expiryLabel=new Date(expiresAt*1000).toLocaleString("fa-IR",{timeZone:"Asia/Tehran"});
  try {
    const header="📡 "+String(config.display_name||"ZERYNX CONFIG")+" · v"+Number(delivery.config_version||config.version);
    const footer="\n\n🌐 ترافیک: مطابق تنظیمات کانفیگ\n⏱ اعتبار: "+validityHours+" ساعت\n🗓 انقضا: "+expiryLabel+"\n💎 هزینه: "+(adminBuyer?"رایگان ویژه ادمین":"20,000 ZP")+"\n✅ تحویل انجام شد.";
    // Keep configuration URIs as plain text. HTML escaping expands every query '&'
    // and can push otherwise valid configs over Telegram's 4096-character limit.
    sent=await send(env,chatId,header+"\n\n"+String(snapshot)+footer);
  } catch {}
  if(!sent){
    await releaseDailyConfig(env.DB,"manual:"+userId+":"+String(q.id)).catch(()=>{});
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'").bind(Math.floor(Date.now()/1000),userId,key).run().catch(()=>{});
    if(adminBuyer){
      await env.DB.prepare("UPDATE zerynx_config_deliveries SET status='refunded' WHERE request_key=? AND status='paid'").bind(key).run();
    } else {
      await env.DB.batch([
        env.DB.prepare("UPDATE zerynx_config_deliveries SET status='refunded' WHERE request_key=? AND status='paid'").bind(key),
        env.DB.prepare("UPDATE users SET zp_balance=zp_balance+20000,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND changes()=1").bind(userId),
        env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?, 'credit', 20000, 'config_refund', ?, ?, 'SYSTEM', zp_balance FROM users WHERE telegram_id=? AND changes()=1")
          .bind(userId,key,`config-refund:${key}`,userId),
        env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM', ?, 20000, 'config_refund', ? WHERE changes()=1").bind(userId,key)
      ]);
    }
    await editProgress(env,chatId,progress?.message_id,"⚠️ تحویل ناموفق بود؛ مبلغ مسترد شد.");
    await send(env,chatId,adminBuyer?"تحویل انجام نشد؛ برای ادمین هزینه‌ای کسر نشده است.":"تحویل انجام نشد و 20,000 ZP به کیف پولت برگشت داده شد.");
    return;
  }
  try {
    const persisted=await env.DB.batch([
      env.DB.prepare("UPDATE zerynx_config_deliveries SET status='delivered' WHERE request_key=? AND status='paid'").bind(key),
      env.DB.prepare("UPDATE zerynx_vpn_services SET expires_at=?,status='active',updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'")
        .bind(expiresAt,Math.floor(Date.now()/1000),userId,key)
    ]);
    if(!persisted?.[1]?.meta?.changes) {
      console.error("MANUAL_CONFIG_SERVICE_REGISTRY_MISSING",JSON.stringify({telegram_id:userId,request_key:key}));
    }
  } catch(error) {
    console.error("MANUAL_CONFIG_SERVICE_REGISTRY_FAILED",String(error?.message||error).slice(0,200));
  }
  await editProgress(env,chatId,progress?.message_id,"✅ تحویل کانفیگ کامل شد · اعتبار "+validityHours+" ساعت ثبت شد.");
}

async function buyVpnConfig(env, q) {
  const chatId=q.message?.chat?.id, userId=String(q.from?.id||"");
  if(!chatId || q.message?.chat?.type!=="private" || !userId) return;
  const active=await getActiveService(env.DB,userId);
  if(active?.status==="active" && (Number(active.expires_at)===0 || Number(active.expires_at)>Math.floor(Date.now()/1000))){
    const access=await env.BOT_STATE?.get("ZERYNX_VPN_ACCESS:"+userId).catch(()=>null);
    if(access==="0"){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی سرویس توسط مدیر قطع شده است.",show_alert:true});
      return;
    }
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سرویس فعال قبلی پیدا شد؛ کانفیگ‌ها دوباره ارسال می‌شوند."});
    let configs=null;
    try{configs=await getActiveVpnConfigs(env,userId,active.expires_at);}
    catch(error){console.error("VPN_ACTIVE_CONFIG_RECOVERY_FAILED",String(error?.message||error).slice(0,180));}
    if(configs?.length===6){
      const body=configs.map((line,i)=>`<b>${i+1}.</b> <code>${esc(line)}</code>`).join("\n\n");
      const expiry=Number(active.expires_at)===0?"بدون انقضا":new Date(Number(active.expires_at)*1000).toLocaleString("fa-IR");
      await send(env,chatId,`🔐 <b>ZERYNX VPN · کانفیگ‌های سرویس فعال</b>\n\n⚠️ سرویس قبلی هنوز منقضی نشده؛ هزینه‌ای دوباره کسر نمی‌شود.\n\n${body}\n\n⏱ اعتبار باقی‌مانده تا: ${esc(expiry)}\n\n⚠️ این کانفیگ‌ها خصوصی هستند؛ آن‌ها را در اختیار دیگران قرار نده.`,{parse_mode:"HTML",disable_web_page_preview:true});
    }else{
      await send(env,chatId,"⚠️ سرویس قبلی هنوز منقضی نشده است، اما بازیابی کانفیگ‌های آن از این روش ممکن نیست. هیچ هزینه‌ای کسر نشده است.");
    }
    return;
  }
  const pressure=await configPressure(env);
  if(pressure){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"تحویل کانفیگ جدید موقتاً به‌دلیل فشار سیستم متوقف است.",show_alert:true});return;}
  const vpnFeature=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key='vpn'").first().catch(()=>null);
  if(Number(vpnFeature?.enabled??1)===0){await send(env,chatId,"⏸️ دریافت خودکار VPN فعلاً غیرفعال است.");return;}
  const enabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
  if(enabled?.value==="0"){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دریافت سرویس جدید موقتاً غیرفعال است.",show_alert:true});return;}
  const adminBuyer=await rootAdmin(env,userId);
  const account=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(userId).first();
  if(!adminBuyer && Number(account?.zp_balance||0)<CONFIG_PRICE){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"موجودی ZP کافی نیست.",show_alert:true});
    await send(env,chatId,`هزینه سرویس: ${fmt(CONFIG_PRICE)} ZP\nموجودی فعلی: ${fmt(account?.zp_balance)} ZP`);
    return;
  }
  if(!(await reserveConfigSlot(env,userId,q,"vpn"))) return;
  await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"در حال ساخت سرویس..." }).catch(()=>{});
  const progress=await send(env,chatId,"⏳ لطفاً ۱۵ ثانیه برای ساخت کانفیگ صبر کنید.");
  let service=null, charged=false;
  try {
    await editProgress(env,chatId,progress?.message_id,"⏳ مرحله ۲/۴ · ساخت سرویس با مدت اعتبار تنظیم‌شده توسط مدیر و دریافت ۶ کانفیگ...");
    service=await createVpnService(env,userId,q.from?.username||q.from?.first_name||"user");
    if(service.alreadyActive){
      await releaseDailyConfig(env.DB,"vpn:"+userId+":"+String(q.id)).catch(()=>{});
      await editProgress(env,chatId,progress?.message_id,"⚠️ سرویس فعال قبلی شناسایی شد؛ سرویس جدید ساخته نشد.");
      return;
    }
    const validityHours=Math.max(1,Math.min(720,Number(service.validityHours)||48));
    if(!adminBuyer){
      const key=`vpn-config:${userId}:${q.id}`;
      const debit=await env.DB.batch([
      env.DB.prepare("UPDATE users SET zp_balance=zp_balance-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND zp_balance>=? AND NOT EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)")
        .bind(CONFIG_PRICE,userId,CONFIG_PRICE,key),
      env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?, 'debit', ?, 'vpn_service', ?, ?, ?, zp_balance FROM users WHERE telegram_id=? AND changes()=1")
        .bind(userId,CONFIG_PRICE,String(service.panelUserId),key,userId,userId),
      env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT ?, 'SYSTEM', ?, 'vpn_service', ? WHERE changes()=1")
        .bind(userId,CONFIG_PRICE,key)
    ]);
      charged=Boolean(debit[0]?.meta?.changes);
    } else {
      charged=false;
    }
    if(!adminBuyer && !charged){
      await disableVpnService(env,userId).catch(()=>{});
      await editProgress(env,chatId,progress?.message_id,"❌ موجودی هنگام ثبت پرداخت کافی نبود؛ سرویس غیرفعال شد و مبلغی کسر نشد.");
      return;
    }
    await editProgress(env,chatId,progress?.message_id,"⏳ مرحله ۳/۴ · اعتبارسنجی و آماده‌سازی پاسخ نهایی انجام شد.");
    const expiry=new Date(service.expiresAt*1000).toLocaleString("fa-IR");
    const groups=[];let group=[],size=0;
    for(let i=0;i<service.configs.length;i++){
      const line=`<b>${i+1}.</b> <code>${esc(service.configs[i])}</code>`;
      if(group.length&&size+line.length>3000){groups.push(group.join("\n\n"));group=[];size=0;}
      group.push(line);size+=line.length;
    }
    if(group.length)groups.push(group.join("\n\n"));
    for(let i=0;i<groups.length;i++){
      const header=`🔐 <b>ZERYNX VPN · تحویل سرویس (${i+1}/${groups.length})</b>\n\n`;
      const footer=i===groups.length-1?`\n\n🌐 ترافیک: TCP؛ UDP در موتور Worker پشتیبانی نمی‌شود\n⏱ اعتبار: ${validityHours} ساعت\n🗓 انقضا: ${esc(expiry)}\n💎 هزینه: ${adminBuyer?"رایگان ویژه ادمین":fmt(CONFIG_PRICE)+" ZP"}\n\n⚠️ این کانفیگ‌ها خصوصی هستند؛ آن‌ها را در اختیار دیگران قرار نده.`:"";
      await send(env,chatId,header+groups[i]+footer,{parse_mode:"HTML",disable_web_page_preview:true});
    }
    await editProgress(env,chatId,progress?.message_id,"✅ مرحله ۴/۴ · هر شش کانفیگ با موفقیت ارسال شد.");
  } catch(error) {
    await releaseDailyConfig(env.DB,"vpn:"+userId+":"+String(q.id)).catch(()=>{});
    if(service && !service.alreadyActive){
      let safelyDisabled=false;
      try { safelyDisabled=await disableVpnService(env,userId); } catch {}
      if(charged && safelyDisabled){
        const refundKey=`vpn-refund:${userId}:${q.id}`;
        await env.DB.batch([
          env.DB.prepare("UPDATE users SET zp_balance=zp_balance+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND NOT EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)")
            .bind(CONFIG_PRICE,userId,refundKey),
          env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?, 'credit', ?, 'vpn_refund', ?, ?, 'SYSTEM', zp_balance FROM users WHERE telegram_id=? AND changes()=1")
            .bind(userId,CONFIG_PRICE,String(service.panelUserId),refundKey,userId),
          env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM', ?, ?, 'vpn_refund', ? WHERE changes()=1")
            .bind(userId,CONFIG_PRICE,refundKey)
        ]);
      }
    }
    await editProgress(env,chatId,progress?.message_id,"❌ تحویل کامل نشد؛ در صورت ثبت پرداخت، بازگشت وجه انجام شد. لطفاً کمی بعد دوباره تلاش کن.");
    console.error("VPN_DELIVERY_FAILED",String(error?.message||error).slice(0,180));
  }
}

async function handleAdminMessage(env,m) {
  const text=String(m.text||"").trim(), uid=String(m.from?.id||""), chatId=m.chat?.id;
  if (!text || !uid || !chatId) return false;
  const ipImportMode=await env.BOT_STATE.get("VPN_IP_IMPORT_WIZARD:"+uid);
  if(ipImportMode){
    if(!(await isAdmin(env,uid))){await env.BOT_STATE.delete("VPN_IP_IMPORT_WIZARD:"+uid);return false;}
    if(text==="/cancel"){await env.BOT_STATE.delete("VPN_IP_IMPORT_WIZARD:"+uid);await send(env,chatId,"ورود IPها لغو شد.");return true;}
    if(text==="/clear"){
      await env.BOT_STATE.delete("ZERYNX_CLEAN_IP_POOL");
      await env.BOT_STATE.delete("VPN_IP_IMPORT_WIZARD:"+uid);
      await send(env,chatId,"فهرست IPهای دستی پاک شد؛ فهرست محیطی (اگر تنظیم شده باشد) و در غیر این صورت VLESS_HOST استفاده می‌شود.");
      return true;
    }
    if(text.length>10000||(!text.includes(".")&&!text.includes(":"))){await send(env,chatId,"فهرست معتبر به نظر نمی‌رسد؛ دوباره بفرست یا /cancel.");return true;}
    await env.BOT_STATE.put("ZERYNX_CLEAN_IP_POOL",text);
    await env.BOT_STATE.delete("VPN_IP_IMPORT_WIZARD:"+uid);
    await send(env,chatId,"✅ فهرست IP ذخیره شد. در سرویس‌های Worker-native، IPهای دارای latency کمتر در اولویت قرار می‌گیرند؛ نام ISP/شهر هم در نام نود استفاده می‌شود.");
    await audit(env,uid,"vpn_clean_ip_pool_import","worker","bytes="+text.length);
    return true;
  }
  const revokeMode=await env.BOT_STATE.get("VPN_REVOKE_WIZARD:"+uid);
  if(revokeMode){
    if(!(await isAdmin(env,uid))){await env.BOT_STATE.delete("VPN_REVOKE_WIZARD:"+uid);return false;}
    if(text==="/cancel"){await env.BOT_STATE.delete("VPN_REVOKE_WIZARD:"+uid);await send(env,chatId,"لغو سرویس کاربر لغو شد.");return true;}
    if(!/^\d{3,25}$/.test(text)){await send(env,chatId,"آیدی تلگرام معتبر نیست؛ دوباره بفرست یا /cancel.");return true;}
    try{
      const disabled=await disableVpnService(env,text);
      await send(env,chatId,disabled?"✅ سرویس کاربر غیرفعال شد و لینک اشتراک آن لغو شد.":"سرویس فعالی برای این کاربر پیدا نشد.");
      if(disabled) await audit(env,uid,"vpn_admin_service_revoke",text);
    }catch(error){await send(env,chatId,"❌ غیرفعال‌سازی تأیید نشد: "+String(error?.message||error).slice(0,200));}
    await env.BOT_STATE.delete("VPN_REVOKE_WIZARD:"+uid);
    return true;
  }
  const customRaw=await env.BOT_STATE.get("VPN_CUSTOM_WIZARD:"+uid);
  if(customRaw){
    if(!(await isAdmin(env,uid))){await env.BOT_STATE.delete("VPN_CUSTOM_WIZARD:"+uid);return false;}
    if(text==="/cancel"){await env.BOT_STATE.delete("VPN_CUSTOM_WIZARD:"+uid);await send(env,chatId,"ساخت سرویس اختصاصی لغو شد.");return true;}
    let state;try{state=JSON.parse(customRaw);}catch{state={step:"user"};}
    if(state.step==="user"){
      if(!/^\d{3,25}$/.test(text)){await send(env,chatId,"آیدی تلگرام باید یک عدد معتبر باشد؛ دوباره بفرست یا /cancel.");return true;}
      state={step:"days",telegramId:text};
      await env.BOT_STATE.put("VPN_CUSTOM_WIZARD:"+uid,JSON.stringify(state),{expirationTtl:900});
      await send(env,chatId,"مدت اعتبار را به روز بفرست. ۰ = بدون انقضا؛ ۱ تا ۳۶۵۰ = تعداد روز.");
      return true;
    }
    if(state.step==="days"){
      const days=Number(text);
      if(!Number.isInteger(days)||days<0||days>3650){await send(env,chatId,"عدد معتبر نیست؛ ۰ یا عددی بین ۱ تا ۳۶۵۰ بفرست.");return true;}
      state={...state,step:"quota",days};
      await env.BOT_STATE.put("VPN_CUSTOM_WIZARD:"+uid,JSON.stringify(state),{expirationTtl:900});
      await send(env,chatId,"سقف کل ترافیک را به GB بفرست. ۰ = نامحدود.");
      return true;
    }
    if(state.step==="quota"){
      const quotaGB=Number(text);
      if(!Number.isInteger(quotaGB)||quotaGB<0||quotaGB>100000){await send(env,chatId,"عدد معتبر نیست؛ ۰ یا عددی بین ۱ تا ۱۰۰۰۰۰ GB بفرست.");return true;}
      state={...state,step:"daily",quotaGB};
      await env.BOT_STATE.put("VPN_CUSTOM_WIZARD:"+uid,JSON.stringify(state),{expirationTtl:900});
      await send(env,chatId,"سقف روزانه را به GB بفرست. ۰ = نامحدود.");
      return true;
    }
    if(state.step==="daily"){
      const dailyGB=Number(text);
      if(!Number.isInteger(dailyGB)||dailyGB<0||dailyGB>100000){await send(env,chatId,"عدد معتبر نیست؛ ۰ یا عددی بین ۱ تا ۱۰۰۰۰۰ GB بفرست.");return true;}
      try{
        const service=await createAdminVlessService(env,state.telegramId,state.days,state.quotaGB,dailyGB);
        const quota=state.quotaGB===0?"نامحدود":state.quotaGB+" GB";
        const daily=dailyGB===0?"نامحدود":dailyGB+" GB";
        await send(env,chatId,"✅ <b>سرویس اختصاصی ساخته شد</b>\nکاربر: <code>"+esc(state.telegramId)+"</code>\nاعتبار: "+(state.days===0?"بدون انقضا":state.days+" روز")+"\nسقف کل: "+quota+"\nسقف روزانه: "+daily,{parse_mode:"HTML"});
        const batches=[];let batch=[],batchSize=0;
        for(let i=0;i<service.configs.length;i++){
          const item="<b>"+(i+1)+".</b> <code>"+esc(service.configs[i])+"</code>";
          if(batch.length&&batchSize+item.length>3000){batches.push(batch.join("\n\n"));batch=[];batchSize=0;}
          batch.push(item);batchSize+=item.length;
        }
        if(batch.length)batches.push(batch.join("\n\n"));
        for(let i=0;i<batches.length;i++)await send(env,chatId,"🔐 <b>کانفیگ‌های اختصاصی · "+(i+1)+"/"+batches.length+"</b>\n\n"+batches[i],{parse_mode:"HTML",disable_web_page_preview:true});
        await send(env,chatId,"🔗 <b>لینک اشتراک خصوصی</b>\n<code>"+esc(service.subscriptionUrl||"در دسترس نیست")+"</code>",{parse_mode:"HTML",disable_web_page_preview:true});
        await audit(env,uid,"vpn_admin_service_create",state.telegramId,"days="+state.days+",quotaGB="+state.quotaGB+",dailyGB="+dailyGB);
      }catch(error){await send(env,chatId,"❌ ساخت سرویس انجام نشد: "+String(error?.message||error).slice(0,220));}
      await env.BOT_STATE.delete("VPN_CUSTOM_WIZARD:"+uid);
      return true;
    }
  }
  const dailyLimitMode=await env.BOT_STATE.get("VPN_DAILY_LIMIT_MODE:"+uid);
  if(dailyLimitMode){
    if(!(await isAdmin(env,uid))){await env.BOT_STATE.delete("VPN_DAILY_LIMIT_MODE:"+uid);return false;}
    if(text==="/cancel"){await env.BOT_STATE.delete("VPN_DAILY_LIMIT_MODE:"+uid);await send(env,chatId,"تنظیم سقف روزانه لغو شد.");return true;}
    const limit=Number(text);
    if(!Number.isSafeInteger(limit)||limit<1||limit>1000){await send(env,chatId,"عدد معتبر نیست؛ یک عدد از ۱ تا ۱۰۰۰ بفرست. برای لغو /cancel");return true;}
    try{await env.DB.prepare("UPDATE zerynx_config_capacity SET daily_limit=?,updated_at=? WHERE id=1").bind(limit,Math.floor(Date.now()/1000)).run();}catch{await send(env,chatId,"⚠️ ابتدا مهاجرت دیتابیس را اجرا کن؛ تنظیم ذخیره نشد.");return true;}
    await env.BOT_STATE.delete("VPN_DAILY_LIMIT_MODE:"+uid);
    await audit(env,uid,"vpn_daily_config_limit",String(limit));
    await send(env,chatId,"✅ سقف روزانه تولید کانفیگ روی "+limit+" درخواست تنظیم شد.");
    return true;
  }
  if(text==="/vpn_admin"){
    if(!(await isAdmin(env,uid))) return false;
    const mode=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_mode'").first();
    const enabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
    const control=await env.DB.prepare("SELECT max_per_hour,paused_until,auto_paused_until FROM zerynx_vpn_control WHERE id=1").first();
    const capacity=await env.DB.prepare("SELECT daily_limit FROM zerynx_config_capacity WHERE id=1").first().catch(()=>null);
    const selected=mode?.value||(env.VLESS_SECRET||(env.PANEL_API_URL&&env.PANEL_ADMIN_USERNAME&&env.PANEL_ADMIN_PASSWORD)?"auto":"manual");
    await send(env,chatId,"🛠 <b>مدیریت ZERYNX VPN</b>\nحالت: "+selected+"\nدریافت: "+(enabled?.value==="0"?"متوقف":"فعال")+"\nسقف ساعتی: "+Number(control?.max_per_hour||30)+"\nسقف روزانه کانفیگ: "+Number(capacity?.daily_limit||DEFAULT_DAILY_CONFIG_LIMIT)+"\nمکث دستی تا: "+(Number(control?.paused_until||0)>Math.floor(Date.now()/1000)?new Date(Number(control.paused_until)*1000).toLocaleString("fa-IR"):"ندارد")+"\nمکث خودکار فشار تا: "+(Number(control?.auto_paused_until||0)>Math.floor(Date.now()/1000)?new Date(Number(control.auto_paused_until)*1000).toLocaleString("fa-IR"):"ندارد"),{parse_mode:"HTML",reply_markup:{inline_keyboard:[
      [{text:"⚙️ خودکار",callback_data:"vpnadmin:auto"},{text:"🧾 دستی",callback_data:"vpnadmin:manual"}],
      [{text:"▶️ فعال‌سازی",callback_data:"vpnadmin:enable"},{text:"⛔ توقف سفارش",callback_data:"vpnadmin:disable"}],
      [{text:"⏸ مکث ۶۰ دقیقه",callback_data:"vpnadmin:pause"},{text:"▶️ ادامه",callback_data:"vpnadmin:resume"}],
      [{text:"📊 وضعیت",callback_data:"vpnadmin:status"}],
      [{text:"🎚 تنظیم سقف روزانه کانفیگ",callback_data:"vpnadmin:daily"}],
      [{text:"🗑 لغو سرویس یک کاربر",callback_data:"vpnadmin:revoke"}],
      [{text:"🌐 وارد کردن IPهای تست‌شده",callback_data:"vpnadmin:ips"}]
    ]}});
    return true;
  }
  if (text === "/vpn_mode" || /^\/vpn_mode\s+(auto|manual)$/i.test(text)) {
    if (!(await rootAdmin(env,uid))) return false;
    const match=text.match(/^\/vpn_mode\s+(auto|manual)$/i);
    if(match){
      const mode=match[1].toLowerCase();
      await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('vpn_mode',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(mode).run();
      await audit(env,uid,"vpn_mode_change","",mode);
      await send(env,chatId,mode==="auto"?"✅ حالت خودکار VPN فعال شد.":"✅ حالت دستی کانفیگ فعال شد.");
    } else {
      const row=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_mode'").first();
      await send(env,chatId,"حالت فعلی: "+(row?.value||"manual")+"\nتغییر: /vpn_mode auto یا /vpn_mode manual");
    }
    return true;
  }
  if(text==="/vpn_reconcile"){
    if(!(await isAdmin(env,uid))) return false;
    const rows=await env.DB.prepare("SELECT telegram_id,panel_user_id,updated_at FROM zerynx_vpn_services WHERE status='reconcile' ORDER BY updated_at DESC LIMIT 25").all();
    await send(env,chatId,(rows.results||[]).map(x=>x.telegram_id+" · panel:"+String(x.panel_user_id||"unknown")+" · "+x.updated_at).join("\n")||"موردی برای تطبیق وجود ندارد.");
    return true;
  }
  const clearReconcile=text.match(/^\/vpn_reconcile_clear\s+(\d{3,25})(?:\s+(VERIFIED_ABSENT))?$/);
  if(clearReconcile){
    if(!(await isAdmin(env,uid))) return false;
    const row=await getActiveService(env.DB,clearReconcile[1]);
    if(row?.status!=="reconcile"){await send(env,chatId,"این کاربر در وضعیت reconcile نیست.");return true;}
    if(row.panel_user_id){
      const ok=await disableVpnService(env,clearReconcile[1]).catch(()=>false);
      await send(env,chatId,ok?"سرویس پنل غیرفعال و رکورد آزاد شد.":"غیرفعال‌سازی پنل تأیید نشد؛ رکورد قفل باقی ماند.");
      return true;
    }
    if(clearReconcile[2]!=="VERIFIED_ABSENT"){
      await send(env,chatId,"شناسه پنل ثبت نشده؛ ابتدا در پنل بررسی کن حسابی برای این کاربر ساخته نشده باشد، سپس دستور /vpn_reconcile_clear "+clearReconcile[1]+" VERIFIED_ABSENT را بزن.");
      return true;
    }
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND status='reconcile' AND panel_user_id IS NULL").bind(Math.floor(Date.now()/1000),clearReconcile[1]).run();
    await audit(env,uid,"vpn_reconcile_clear",clearReconcile[1],"verified absent in panel");
    await send(env,chatId,"رکورد تطبیق پس از تأیید نبود حساب در پنل آزاد شد.");
    return true;
  }
  const vpnLimit=text.match(/^\/vpn_limit\s+(\d+)$/);
  if(vpnLimit){
    if(!(await isAdmin(env,uid))) return false;
    const n=Number(vpnLimit[1]);
    if(!Number.isSafeInteger(n)||n<1||n>500){await send(env,chatId,"محدوده مجاز: ۱ تا ۵۰۰ درخواست در ساعت.");return true;}
    await env.DB.prepare("UPDATE zerynx_vpn_control SET max_per_hour=?,updated_at=? WHERE id=1").bind(n,Math.floor(Date.now()/1000)).run();
    await audit(env,uid,"vpn_hourly_limit","",String(n));
    await send(env,chatId,"سقف ایجاد سرویس روی "+n+" درخواست در ساعت تنظیم شد.");return true;
  }
  const vpnPause=text.match(/^\/vpn_pause(?:\s+(\d+))?$/);
  if(vpnPause){
    if(!(await isAdmin(env,uid))) return false;
    const minutes=Math.min(10080,Math.max(1,Number(vpnPause[1]||60)));
    await env.DB.prepare("UPDATE zerynx_vpn_control SET paused_until=?,updated_at=? WHERE id=1").bind(Math.floor(Date.now()/1000)+minutes*60,Math.floor(Date.now()/1000)).run();
    await audit(env,uid,"vpn_pause","",String(minutes));
    await send(env,chatId,"⏸️ پذیرش سرویس جدید برای "+minutes+" دقیقه متوقف شد؛ سرویس‌های فعال قطع نمی‌شوند.");return true;
  }
  if(text==="/vpn_resume"){
    if(!(await isAdmin(env,uid))) return false;
    await env.DB.prepare("UPDATE zerynx_vpn_control SET paused_until=0,auto_paused_until=0,enabled=1,updated_at=? WHERE id=1").bind(Math.floor(Date.now()/1000)).run();
    await audit(env,uid,"vpn_resume");
    await send(env,chatId,"▶️ پذیرش سرویس جدید از سر گرفته شد.");return true;
  }
  if (["/vpn_enable","/vpn_disable","/vpn_status"].includes(text)) {
    if (!(await isAdmin(env,uid))) return false;
    if(text==="/vpn_status"){
      const mode=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_mode'").first();
      const enabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
      const active=await env.DB.prepare("SELECT COUNT(*) n FROM zerynx_vpn_services WHERE status='active' AND (expires_at=0 OR expires_at>?)").bind(Math.floor(Date.now()/1000)).first();
      await send(env,chatId,`حالت: ${mode?.value||"manual"}\nدریافت: ${enabled?.value==="0"?"غیرفعال":"فعال"}\nسرویس‌های فعال: ${Number(active?.n||0)}`);
    } else {
      const value=text==="/vpn_enable"?"1":"0";
      await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('vpn_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(value).run();
      await audit(env,uid,"vpn_delivery_toggle","",value);
      await send(env,chatId,value==="1"?"✅ دریافت سرویس VPN فعال شد.":"⛔ دریافت سرویس VPN متوقف شد؛ سرویس‌های فعال دست‌نخورده می‌مانند.");
    }
    return true;
  }
  if(text==="/config_wizard"){
    if(!(await isAdmin(env,uid)))return false;
    await env.BOT_STATE.put("CONFIG_WIZARD:"+uid,JSON.stringify({step:"name"}),{expirationTtl:900});
    await send(env,chatId,"🧾 <b>تنظیم مرحله‌ای کانفیگ</b>\nمرحله ۱ از ۳: نام نمایشی کانفیگ را بفرست.",{parse_mode:"HTML"});return true;
  }
  const wizardRaw=await env.BOT_STATE.get("CONFIG_WIZARD:"+uid);
  if(wizardRaw){
    if(!(await isAdmin(env,uid))){await env.BOT_STATE.delete("CONFIG_WIZARD:"+uid);return false;}
    if(text==="/cancel"){await env.BOT_STATE.delete("CONFIG_WIZARD:"+uid);await send(env,chatId,"تنظیم کانفیگ لغو شد.");return true;}
    let wizard;try{wizard=JSON.parse(wizardRaw);}catch{wizard={step:"name"};}
    if(wizard.step==="name"){
      if(text.length<2||text.length>60){await send(env,chatId,"نام باید بین ۲ تا ۶۰ نویسه باشد.");return true;}
      wizard={step:"validity",name:text};
      await env.BOT_STATE.put("CONFIG_WIZARD:"+uid,JSON.stringify(wizard),{expirationTtl:900});
      await send(env,chatId,"مرحله ۲ از ۳: مدت اعتبار را به ساعت بفرست (۱ تا ۷۲۰).");return true;
    }
    if(wizard.step==="validity"){
      const hours=Number(text);
      if(!Number.isInteger(hours)||hours<1||hours>720){await send(env,chatId,"مدت اعتبار باید عددی بین ۱ تا ۷۲۰ ساعت باشد.");return true;}
      wizard={...wizard,step:"content",validityHours:hours};
      await env.BOT_STATE.put("CONFIG_WIZARD:"+uid,JSON.stringify(wizard),{expirationTtl:900});
      await send(env,chatId,"مرحله ۳ از ۳: متن کانفیگ را ارسال کن (۱۰ تا ۳۵۰۰ نویسه).");return true;
    }
    if(wizard.step==="content"){
      if(text.length<10||text.length>3500){await send(env,chatId,"متن کانفیگ باید بین ۱۰ تا ۳۵۰۰ نویسه باشد.");return true;}
      await env.DB.prepare("INSERT INTO zerynx_config(id,config_text,is_active,version,updated_by,display_name,validity_hours) VALUES(1,?,1,1,?,?,?) ON CONFLICT(id) DO UPDATE SET config_text=excluded.config_text,is_active=1,version=zerynx_config.version+1,updated_by=excluded.updated_by,display_name=excluded.display_name,validity_hours=excluded.validity_hours,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(text,uid,wizard.name,wizard.validityHours).run();
      await env.DB.prepare("UPDATE zerynx_config_deliveries SET config_snapshot='' WHERE status IN ('delivered','refunded','failed')").run();
      await env.BOT_STATE.delete("CONFIG_WIZARD:"+uid);
      await send(env,chatId,"✅ کانفیگ ذخیره و منتشر شد.\nنام: "+esc(wizard.name)+"\nاعتبار: "+wizard.validityHours+" ساعت\nترافیک: طبق متن کانفیگ ارسالی\nاکنون برای کاربران و ادمین‌ها قابل دریافت است.",{parse_mode:"HTML"});return true;
    }
  }
  if (text==="/config_set") {
    if (!(await isAdmin(env,uid))) return false;
    await env.BOT_STATE.put(`CONFIG_ADMIN_SET:${uid}`,"1",{expirationTtl:600});
    await send(env,chatId,"متن کانفیگ جدید را بفرست. لغو: /cancel"); return true;
  }
  const waiting=await env.BOT_STATE.get(`CONFIG_ADMIN_SET:${uid}`);
  if (waiting) {
    if (!(await isAdmin(env,uid))) { await env.BOT_STATE.delete(`CONFIG_ADMIN_SET:${uid}`); return false; }
    if (text==="/cancel") { await env.BOT_STATE.delete(`CONFIG_ADMIN_SET:${uid}`); await send(env,chatId,"ثبت کانفیگ لغو شد."); return true; }
    if (text.length<10 || text.length>3500) { await send(env,chatId,"طول کانفیگ باید بین 10 تا 3500 کاراکتر باشد."); return true; }
    await env.DB.prepare("INSERT INTO zerynx_config(id,config_text,is_active,version,updated_by) VALUES(1,?,1,1,?) ON CONFLICT(id) DO UPDATE SET config_text=excluded.config_text,is_active=1,version=zerynx_config.version+1,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .bind(text,uid).run();
    await env.DB.prepare("UPDATE zerynx_config_deliveries SET config_snapshot='' WHERE status IN ('delivered','refunded','failed')").run();
    await env.BOT_STATE.delete(`CONFIG_ADMIN_SET:${uid}`);
    await send(env,chatId,"✅ کانفیگ ذخیره و منتشر شد؛ دریافت آن برای کاربران و ادمین‌ها فعال است."); return true;
  }
  if (["/config_enable","/config_disable","/config_status"].includes(text)) {
    if (!(await isAdmin(env,uid))) return false;
    if (text==="/config_status") {
      const r=await env.DB.prepare("SELECT is_active,version,updated_at,length(config_text) size FROM zerynx_config WHERE id=1").first();
      await send(env,chatId,r?`وضعیت: ${r.is_active?"فعال":"غیرفعال"}\nنسخه: ${r.version}\nطول: ${r.size}\nآخرین تغییر: ${r.updated_at}`:"کانفیگی ثبت نشده است.");
      return true;
    }
    const active=text==="/config_enable"?1:0;
    const r=await env.DB.prepare("UPDATE zerynx_config SET is_active=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=1").bind(active).run();
    await send(env,chatId,r.meta?.changes?(active?"کانفیگ فعال شد.":"کانفیگ غیرفعال شد."):"ابتدا /config_set را اجرا کن."); return true;
  }
  if (text==="/referral") { await referralInfo(env,chatId,uid); return true; }
  const reward=text.match(/^\/referral_reward\s+(\d+)$/);
  if (reward) {
    if (!(await isAdmin(env,uid))) return false;
    const amount=Number(reward[1]);
    if (!Number.isSafeInteger(amount)||amount<0||amount>2000000000) { await send(env,chatId,"مقدار پاداش معتبر نیست."); return true; }
    await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('referral_reward',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .bind(String(amount)).run();
    await send(env,chatId,`پاداش دعوت روی ${fmt(amount)} ZP تنظیم شد.`); return true;
  }
  const addAdmin=text.match(/^\/admin_add\s+(\d{3,25})\s+(admin|support|content)$/);
  if(addAdmin) {
    if(!(await rootAdmin(env,uid))) return false;
    const permissions={admin:["*"],support:["tickets","reply","users"],content:["articles"]}[addAdmin[2]];
    await env.DB.prepare("INSERT INTO zerynx_admin_roles(telegram_id,role,permissions_json,is_active,created_by) VALUES(?,?,?,1,?) ON CONFLICT(telegram_id) DO UPDATE SET role=excluded.role,permissions_json=excluded.permissions_json,is_active=1,created_by=excluded.created_by")
      .bind(addAdmin[1],addAdmin[2],JSON.stringify(permissions),uid).run();
    await audit(env,uid,"admin_role_grant",addAdmin[1],addAdmin[2]);
    await send(env,chatId,"نقش مدیریتی ثبت شد."); return true;
  }
  const removeAdmin=text.match(/^\/admin_remove\s+(\d{3,25})$/);
  if(removeAdmin) {
    if(!(await rootAdmin(env,uid))) return false;
    await env.DB.prepare("DELETE FROM zerynx_admin_roles WHERE telegram_id=?").bind(removeAdmin[1]).run();
    await audit(env,uid,"admin_role_revoke",removeAdmin[1]);
    await send(env,chatId,"دسترسی مدیریتی لغو شد."); return true;
  }
  if(text==="/admin_list") {
    if(!(await rootAdmin(env,uid))) return false;
    const r=await env.DB.prepare("SELECT telegram_id,role,is_active FROM zerynx_admin_roles ORDER BY role,telegram_id").all();
    await send(env,chatId,(r.results||[]).map(x=>`${x.telegram_id} · ${x.role} · ${x.is_active?"فعال":"غیرفعال"}`).join("\n")||"ادمین دیگری ثبت نشده است.");
    return true;
  }
  const ban=text.match(/^\/ban\s+(\d{3,25})(?:\s*\|\s*(.*))?$/s);
  if(ban) {
    if(!(await isAdmin(env,uid))) return false;
    await env.DB.prepare("INSERT INTO zerynx_bans(telegram_id,reason,banned_by,is_active) VALUES(?,?,?,1) ON CONFLICT(telegram_id) DO UPDATE SET reason=excluded.reason,banned_by=excluded.banned_by,is_active=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .bind(ban[1],ban[2]||"",uid).run();
    await audit(env,uid,"user_ban",ban[1],ban[2]||"");
    await send(env,chatId,"کاربر مسدود شد."); return true;
  }
  const unban=text.match(/^\/unban\s+(\d{3,25})$/);
  if(unban) {
    if(!(await isAdmin(env,uid))) return false;
    await env.DB.prepare("UPDATE zerynx_bans SET is_active=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=?").bind(unban[1]).run();
    await audit(env,uid,"user_unban",unban[1]);
    await send(env,chatId,"مسدودیت کاربر برداشته شد."); return true;
  }
  if(text==="/users" && await hasRole(env,uid,["support"])) {
    const r=await env.DB.prepare("SELECT telegram_id,username,first_name,created_at FROM users ORDER BY created_at DESC LIMIT 25").all();
    await send(env,chatId,"👥 <b>آخرین کاربران ثبت‌شده</b>\n"+(r.results||[]).map(x=>(x.username?"@"+esc(x.username):esc(x.first_name||"کاربر"))+" · <code>"+esc(x.telegram_id)+"</code>").join("\n")||"کاربری ثبت نشده است.",{parse_mode:"HTML"});return true;
  }
  if(text==="/tickets" && await hasRole(env,uid,["support"])) {
    const r=await env.DB.prepare("SELECT id,telegram_id,category,status FROM tickets WHERE status!='closed' ORDER BY id DESC LIMIT 20").all();
    await send(env,chatId,(r.results||[]).map(x=>`#${x.id} · ${x.category} · ${x.status} · ${x.telegram_id}`).join("\n")||"تیکت بازی وجود ندارد."); return true;
  }
  const reply=text.match(/^\/reply\s+(\d+)\s*\|\s*([\s\S]+)$/);
  if(reply && await hasRole(env,uid,["support"])) {
    const ticket=await env.DB.prepare("SELECT * FROM tickets WHERE id=?").bind(Number(reply[1])).first();
    if(!ticket){await send(env,chatId,"تیکت پیدا نشد.");return true;}
    if(ticket.status==="closed"){await send(env,chatId,"این تیکت بسته شده است؛ ابتدا /ticket_reopen ID را اجرا کن.");return true;}
    await send(env,ticket.chat_id||ticket.telegram_id,"📩 پاسخ پشتیبانی · تیکت #"+ticket.id+"\n\n"+reply[2]);
    await env.DB.prepare("UPDATE tickets SET status='answered',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status!='closed'").bind(ticket.id).run();
    await audit(env,uid,"support_reply",ticket.id);
    await send(env,chatId,"پاسخ ارسال شد."); return true;
  }
  const ticketAction=text.match(/^\/ticket_(close|reopen|show)\s+(\d+)$/);
  if(ticketAction && await hasRole(env,uid,["support"])) {
    const id=Number(ticketAction[2]);
    const ticket=await env.DB.prepare("SELECT * FROM tickets WHERE id=?").bind(id).first();
    if(!ticket){await send(env,chatId,"تیکت پیدا نشد.");return true;}
    if(ticketAction[1]==="show"){
      await send(env,chatId,"🎫 <b>تیکت #"+ticket.id+"</b>\nکاربر: <code>"+esc(ticket.telegram_id)+"</code>\nبخش: "+esc(ticket.category)+"\nوضعیت: "+esc(ticket.status)+"\n\n"+esc(ticket.details),{parse_mode:"HTML"});
      return true;
    }
    const status=ticketAction[1]==="close"?"closed":"open";
    await env.DB.prepare("UPDATE tickets SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(status,id).run();
    await audit(env,uid,"support_"+ticketAction[1],id);
    await send(env,chatId,status==="closed"?"تیکت بسته شد.":"تیکت دوباره باز شد.");
    return true;
  }
  const article=text.match(/^\/article_create\s+([^|]+)\|([\s\S]+)$/);
  if(article && await hasRole(env,uid,["content"])) {
    const r=await env.DB.prepare("INSERT INTO z36_articles(title,body,status,created_by) VALUES(?,?,'draft',?)").bind(article[1].trim(),article[2].trim(),uid).run();
    await audit(env,uid,"article_create",r.meta?.last_row_id);
    await send(env,chatId,`مقاله به‌صورت پیش‌نویس ساخته شد. شناسه: ${r.meta?.last_row_id}`); return true;
  }
  const publish=text.match(/^\/article_publish\s+(\d+)$/);
  if(publish && await hasRole(env,uid,["content"])) {
    await env.DB.prepare("UPDATE z36_articles SET status='published',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status IN ('draft','published')").bind(Number(publish[1])).run();
    await audit(env,uid,"article_publish",publish[1]);
    await send(env,chatId,"مقاله منتشر شد."); return true;
  }
  const archive=text.match(/^\/article_archive\s+(\d+)$/);
  if(archive && await hasRole(env,uid,["content"])) {
    await env.DB.prepare("UPDATE z36_articles SET status='archived',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(Number(archive[1])).run();
    await audit(env,uid,"article_archive",archive[1]);
    await send(env,chatId,"مقاله آرشیو شد."); return true;
  }
  if (text==="/channel_list") {
    if (!(await isAdmin(env,uid))) return false;
    const r=await env.DB.prepare("SELECT id,chat_id,title,invite_url,is_active FROM zerynx_channels ORDER BY sort_order,id").all();
    await send(env,chatId,(r.results||[]).map(x=>`#${x.id} · ${x.is_active?"فعال":"غیرفعال"} · ${x.chat_id} · ${x.title} · ${x.invite_url}`).join("\n")||"کانالی ثبت نشده است.");
    return true;
  }
  const add=text.match(/^\/channel_add\s+([^|]+)\|([^|]+)\|([^|]+)$/);
  if (add) {
    if (!(await isAdmin(env,uid))) return false;
    const chat=add[1].trim(), title=add[2].trim().slice(0,100), link=add[3].trim();
    if (!/^(@[A-Za-z0-9_]{5,}|-100\d+)$/.test(chat)||!/^https:\/\//i.test(link)) {
      await send(env,chatId,"قالب: /channel_add @channel | عنوان | https://t.me/channel"); return true;
    }
    try {
      const me=await tg(env,"getMe"), member=await tg(env,"getChatMember",{chat_id:chat,user_id:me.id});
      if (!["creator","administrator"].includes(member.status)) { await send(env,chatId,"ربات باید در کانال مدیر باشد."); return true; }
    } catch { await send(env,chatId,"کانال پیدا نشد یا دسترسی مدیر ربات تأیید نشد."); return true; }
    await env.DB.prepare("INSERT INTO zerynx_channels(chat_id,title,invite_url,created_by) VALUES(?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,invite_url=excluded.invite_url,is_active=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')")
      .bind(chat,title,link,uid).run();
    await send(env,chatId,"کانال ثبت و فعال شد."); return true;
  }
  const change=text.match(/^\/channel_(remove|enable|disable)\s+(\d+)$/);
  if (change) {
    if (!(await isAdmin(env,uid))) return false;
    const id=Number(change[2]);
    if (change[1]==="remove") await env.DB.prepare("DELETE FROM zerynx_channels WHERE id=?").bind(id).run();
    else await env.DB.prepare("UPDATE zerynx_channels SET is_active=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(change[1]==="enable"?1:0,id).run();
    await send(env,chatId,"عملیات کانال انجام شد."); return true;
  }
  return false;
}

async function handleFeatureMessage(env,m) {
  if (await handleAdminMessage(env,m)) return true;
  const text=String(m.text||"").trim(), uid=String(m.from?.id||""), chatId=m.chat?.id;
  if (!text || !uid || !chatId) return false;
  if (text.startsWith("/start")) await registerReferral(env,m);
  if (text==="/qr") {
    await env.BOT_STATE.put(`MODE:${uid}`,"qr",{expirationTtl:300});
    await send(env,chatId,"لینک کامل HTTP یا HTTPS را بفرست تا QR ساخته شود. لغو: /cancel"); return true;
  }
  if (await env.BOT_STATE.get(`MODE:${uid}`)==="qr" && !text.startsWith("/")) {
    let parsed;
    try { parsed=new URL(text); if (!["http:","https:"].includes(parsed.protocol)||text.length>1500) throw new Error(); }
    catch { await send(env,chatId,"لینک معتبر نیست؛ فقط آدرس کامل HTTP یا HTTPS پذیرفته می‌شود. لینک دیگری بفرست."); return true; }
    if (await env.BOT_STATE.get(`QR_COOLDOWN:${uid}`)) {
      await send(env,chatId,"برای جلوگیری از درخواست‌های پیاپی، ۱۵ ثانیه صبر کن.");
      return true;
    }
    const imageUrl=`https://api.qrserver.com/v1/create-qr-code/?size=500x500&format=png&data=${encodeURIComponent(parsed.href)}`;
    await send(env,chatId,"در حال ساخت QR...");
    await tg(env,"sendPhoto",{chat_id:chatId,photo:imageUrl,caption:"QR اختصاصی لینک شما"});
    await env.BOT_STATE.delete(`MODE:${uid}`);
    await env.BOT_STATE.put(`QR_COOLDOWN:${uid}`,"1",{expirationTtl:15});
    return true;
  }
  if (text==="/referral") { await referralInfo(env,chatId,uid); return true; }
  return false;
}

async function handleFeatureCallback(env,q,requestUrl) {
  const data=String(q.data||""), chatId=q.message?.chat?.id, uid=String(q.from?.id||"");
  if (!chatId) return false;
  if(data==="menu:free_offer"){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id}).catch(()=>{});
    const cooldown=await env.BOT_STATE.get("FREE_OFFER_COOLDOWN:"+uid).catch(()=>null);
    if(cooldown){await send(env,chatId,"⏳ پیشنهاد رایگان شما همین اخیراً آماده شده؛ کمی بعد دوباره تلاش کن.");return true;}
    const rows=await env.DB.prepare("SELECT key,value FROM zerynx_app_settings WHERE key IN ('free_offer_text','free_offer_enabled')").all();
    const values=new Map((rows.results||[]).map(x=>[x.key,x.value]));
    const offer=String(values.get("free_offer_text")||"");
    if(values.get("free_offer_enabled")!=="1"||!offer){
      await send(env,chatId,"🎁 پیشنهاد رایگان در حال حاضر فعال نیست.");
      return true;
    }
    await env.BOT_STATE.put("FREE_OFFER_COOLDOWN:"+uid,"1",{expirationTtl:30});
    const progress=await send(env,chatId,"⏳ لطفاً ۱۵ ثانیه صبر کن تا پیشنهاد رایگان آماده شود.");
    for(let step=1;step<=5;step++){
      const bar="🟦".repeat(step)+"⬜".repeat(5-step);
      await editProgress(env,chatId,progress?.message_id,"⏳ در حال آماده‌سازی پیشنهاد رایگان\n["+bar+"] "+(step*20)+"%");
      await new Promise(resolve=>setTimeout(resolve,3000));
    }
    await editProgress(env,chatId,progress?.message_id,"✅ پیشنهاد رایگان آماده شد.");
    await send(env,chatId,offer);
    return true;
  }
  if(data.startsWith("vpnadmin:")){
    if(!(await rootAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"فقط ادمین اصلی اجازه مدیریت VPN را دارد.",show_alert:true});return true;}
    const action=data.slice(9), now=Math.floor(Date.now()/1000);
    if(action==="ips"){
      await env.BOT_STATE.put("VPN_IP_IMPORT_WIZARD:"+uid,"1",{expirationTtl:900});
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ورود IP pool"}).catch(()=>{});
      await send(env,chatId,"فهرست IPهای تست‌شده را بفرست؛ JSON، خروجی Nova Radar مثل IP:PORT#NAME، یا قالب IP|ISP|LATENCY|CITY|COUNTRY و جداشده با ویرگول/خط جدید. برای پاک‌کردن فهرست، /clear را بفرست. این بخش IP را اسکن نمی‌کند؛ نتیجه Nova Radar یا تست خودت را وارد کن.");
      return true;
    }else if(action==="revoke"){
      await env.BOT_STATE.put("VPN_REVOKE_WIZARD:"+uid,"1",{expirationTtl:600});
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"لغو سرویس کاربر"}).catch(()=>{});
      await send(env,chatId,"آیدی عددی کاربری که باید سرویسش غیرفعال شود را بفرست. برای لغو /cancel را بفرست.");
      return true;
    }else if(action==="custom"){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"این قابلیت فقط در پنل خصوصی مدیر اصلی در دسترس است.",show_alert:true}).catch(()=>{});
      return true;
    }else if(action==="daily"){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سقف روزانه را انتخاب کن."}).catch(()=>{});
      await send(env,chatId,"🎚 سقف روزانه را با دکمه انتخاب کن؛ سقف سخت Worker روی ۵۰ است.",{reply_markup:{inline_keyboard:[[{text:"۲۰ کانفیگ",callback_data:"vpnadmin:daily:20"},{text:"۴۰ کانفیگ",callback_data:"vpnadmin:daily:40"}],[{text:"۵۰ کانفیگ · حداکثر امن",callback_data:"vpnadmin:daily:50"}],[{text:"لغو",callback_data:"vpnadmin:daily:cancel"}]]}});
      return true;
    }else if(action.startsWith("daily:")){
      const limit=Number(action.split(":")[1]);
      if(![20,40,50].includes(limit)){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"عملیات لغو شد."}).catch(()=>{});return true;}
      await env.DB.prepare("UPDATE zerynx_config_capacity SET daily_limit=?,updated_at=? WHERE id=1").bind(limit,now).run();
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سقف روزانه روی "+limit+" تنظیم شد."}).catch(()=>{});
      await send(env,chatId,"✅ سقف روزانه ساخت/تحویل کانفیگ: "+limit+". ریست خودکار در نیمه‌شب UTC.");
      return true;
    }else if(action==="auto"||action==="manual"){
      await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('vpn_mode',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(action).run();
    }else if(action==="enable"||action==="disable"){
      await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('vpn_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(action==="enable"?"1":"0").run();
    }else if(action==="pause"){
      await env.DB.prepare("UPDATE zerynx_vpn_control SET paused_until=?,updated_at=? WHERE id=1").bind(now+3600,now).run();
    }else if(action==="resume"){
      await env.DB.prepare("UPDATE zerynx_vpn_control SET paused_until=0,auto_paused_until=0,enabled=1,updated_at=? WHERE id=1").bind(now).run();
      const pressureRaw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
      try{const state=JSON.parse(pressureRaw||"null");if(state?.level!=="critical")await env.BOT_STATE?.delete("SYSTEM_PRESSURE").catch(()=>{});}catch{await env.BOT_STATE?.delete("SYSTEM_PRESSURE").catch(()=>{});}
      await env.BOT_STATE?.delete("AUTO_AI_PAUSE_UNTIL").catch(()=>{});
    }else if(action==="status"){
      const active=await env.DB.prepare("SELECT COUNT(*) n FROM zerynx_vpn_services WHERE status='active' AND (expires_at=0 OR expires_at>?)").bind(now).first();
      const ctl=await env.DB.prepare("SELECT max_per_hour,paused_until FROM zerynx_vpn_control WHERE id=1").first();
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"سرویس فعال: "+Number(active?.n||0)+" | سقف ساعتی: "+Number(ctl?.max_per_hour||30),show_alert:true});
    }
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"تنظیم اعمال شد."}).catch(()=>{});
    await send(env,chatId,"برای مشاهده وضعیت به‌روز، /vpn_admin را بزن.");
    return true;
  }
  if (["menu:config","config:buy","menu:referral","menu:qr","menu:speed"].includes(data) &&
      !(await isAdmin(env,uid)) && !(await membershipOk(env,uid))) {
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ابتدا عضویت کانال‌های فعال را تکمیل کن.",show_alert:true});
    await membershipPrompt(env,chatId); return true;
  }
  if (data==="menu:config") {
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await showConfig(env,chatId); return true;
  }
  if (data==="config:buy") {
    const vpnFeature=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key='vpn'").first().catch(()=>null);
    const vpnEnabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
    if(Number(vpnFeature?.enabled??1)===0||vpnEnabled?.value==="0"){
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دریافت کانفیگ فعلاً توسط مدیر متوقف شده است.",show_alert:true}).catch(()=>{});
      return true;
    }
    const mode=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_mode'").first();
    const enabled=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first();
    const selectedMode=mode?.value || (env.VLESS_HOST || (env.PANEL_API_URL && env.PANEL_ADMIN_USERNAME && env.PANEL_ADMIN_PASSWORD) ? "auto" : "manual");
    if(selectedMode==="auto"){
      if(enabled?.value==="0"){
        await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دریافت خودکار موقتاً توسط مدیر متوقف شده است.",show_alert:true}).catch(()=>{});
        return true;
      }
      await buyVpnConfig(env,q);
    } else await buyConfig(env,q);
    return true;
  }
  if (data==="menu:referral") {
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await referralInfo(env,chatId,uid); return true;
  }
  if (data==="menu:qr") {
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await env.BOT_STATE.put(`MODE:${uid}`,"qr",{expirationTtl:300});
    await send(env,chatId,"لینک کامل HTTP یا HTTPS را بفرست تا QR ساخته شود. لغو: /cancel"); return true;
  }
  if (data==="menu:speed") {
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    const link=new URL("/speed-test",requestUrl).toString();
    await send(env,chatId,"🌐 <b>ZERYNX Speed Test</b>\n\nاین تست فقط کیفیت اتصال تا سرور تست ZERYNX را اندازه می‌گیرد، نه سرعت تضمینی کل اینترنت.",{
      parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"🚀 اجرای تست سرعت",url:link}]]}
    });
    return true;
  }
  return false;
}

export async function handleFeatureUpdate(update,env,requestUrl) {
  const actor=update?.message?.from?.id || update?.callback_query?.from?.id;
  if(actor && !(await isAdmin(env,actor)) && await isBanned(env,actor)) {
    if(update.message?.chat?.id) await send(env,update.message.chat.id,"⛔ دسترسی این حساب به ربات مسدود شده است.");
    if(update.callback_query?.id) await tg(env,"answerCallbackQuery",{callback_query_id:update.callback_query.id,text:"دسترسی مسدود شده است.",show_alert:true}).catch(()=>{});
    return true;
  }
  if (update?.message && await handleFeatureMessage(env,update.message)) return true;
  if (update?.callback_query && await handleFeatureCallback(env,update.callback_query,requestUrl)) return true;
  return false;
}
export async function afterLegacyDispatch(update,env) {
  const id=update?.message?.from?.id || update?.callback_query?.from?.id;
  if (!id) return;
  try { await qualifyReferral(env,id); }
  catch (e) { console.error("ZERYNX_REFERRAL_ERROR",String(e?.message||e).slice(0,400)); }
}
