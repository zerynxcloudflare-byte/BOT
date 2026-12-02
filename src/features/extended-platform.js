import { retryTransient, telegramApiRequest } from "../platform/retry.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const HELP = {
  main: "📘 <b>راهنمای ZERYNX AI</b>\n/start منوی اصلی\n/help راهنمای کامل\n/help_ai راهنمای Cyber AI\n/help_wallet راهنمای کیف پول و ZP\n/help_config راهنمای دریافت کانفیگ\n/help_shop راهنمای فروشگاه و تخفیف\n/help_proxy راهنمای پروکسی‌های رایگان\n/help_articles راهنمای مقاله‌ها\n/help_challenges راهنمای چالش‌ها\n/help_referral راهنمای دعوت دوستان\n/help_qr راهنمای QR\n/help_speed راهنمای تست سرعت\n/help_support راهنمای پشتیبانی\n/missions مأموریت‌های روزانه\n/profile کارت پروفایل\n/top_week رتبه‌بندی هفتگی\n/id شناسه تلگرام\n/cancel لغو عملیات جاری",
  ai: "🤖 <b>راهنمای Cyber AI</b>\nاز منوی اصلی Cyber AI را باز کن و سؤال فنی‌ات را بفرست. سهمیه روزانه برای هر کاربر محدود است و از نیمه‌شب UTC بازنشانی می‌شود. فقط استفاده قانونی و دفاعی پشتیبانی می‌شود. برای خروج /start را بزن.",
  wallet: "💎 <b>کیف پول ZP</b>\nاز دکمه موجودی برای مشاهده موجودی، جایزه روزانه برای دریافت پاداش، و انتقال ZP برای ارسال امتیاز به کاربر ثبت‌شده استفاده کن. در گروه، روی پیام مقصد ریپلای و «انتقال 1000» را ارسال کن.",
  config: "📡 <b>دریافت کانفیگ</b>\nدر حالت دستی، متن آخرین کانفیگ ثبت‌شده توسط ادمین ارسال می‌شود؛ در حالت خودکار، ۵ کانفیگ VLESS از موتور پنل تحویل می‌شود. هزینه فقط پس از ثبت موفق تحویل ۱۰٬۰۰۰ ZP است. لینک Subscription ارسال نمی‌شود.",
  shop: "🛍️ <b>فروشگاه و کد تخفیف</b>\nمحصول را باز کن؛ برای واردکردن کد، گزینه «خرید با کد تخفیف» را بزن. تخفیف ثابت یا درصدی، تاریخ انقضا و سقف استفاده هنگام پرداخت بررسی می‌شوند.",
  proxy: "🌐 <b>پروکسی‌های رایگان</b>\nپروکسی‌های منتشرشده رایگان‌اند. محصول را انتخاب و دریافت رایگان را بزن. سهمیه موجودی هر محصول ممکن است محدود باشد.",
  articles: "📰 <b>مقاله‌ها</b>\nمقاله‌های آموزشی و دفاعی را باز کن. دو مقاله تولیدشده با هوش مصنوعی هر روز جایگزین مقاله‌های تولیدشدهٔ روز قبل می‌شوند؛ مقاله‌های دستی حفظ می‌شوند.",
  challenges: "🧩 <b>چالش‌های امنیتی</b>\nچالش روز را باز کن، قوانین و لاگ‌های سناریو را بخوان و پاسخ تحلیلی خود را ارسال کن. پاسخ‌ها برای بررسی ادمین ثبت می‌شوند.",
  referral: "🔗 <b>دعوت دوستان</b>\nاز بخش دعوت، لینک اختصاصی خودت را بگیر. پس از Start کاربر جدید و تأیید عضویت او در کانال‌های اجباری، ۵٬۰۰۰٬۰۰۰ ZP فقط یک‌بار به دعوت‌کننده تعلق می‌گیرد.",
  qr: "🔳 <b>ساخت QR</b>\nدکمه QR را بزن و آدرس کامل HTTP یا HTTPS را ارسال کن. برای لغو /cancel.",
  speed: "🚀 <b>تست سرعت</b>\nاین تست تأخیر و سرعت اتصال تا سرور تست ZERYNX را اندازه می‌گیرد؛ معیار قطعی سرعت کل اینترنت نیست. حجم تست محدود است.",
  admin: "🛡️ <b>راهنمای مدیر سیستم</b>\n/admin_extended نمایش مرکز کنترل\n/ai_limit N سقف روزانه AI هر کاربر\n/ai_global_limit N سقف روزانه AI کل سیستم\n/daily_request_limit N سقف روزانه کل درخواست‌ها (۱٬۰۰۰ تا ۱۰٬۰۰۰)\n/system_limits USER GLOBAL سقف درخواست در دقیقه\n/pressure_config PERCENT DB_MS آستانه فشار\n/pressure_on فعال‌سازی مجدد کنترل فشار؛ خاموش‌کردن در Free مجاز نیست\n/feature_toggle NAME on|off کنترل قابلیت‌ها\n/feature_status وضعیت قابلیت‌ها\n/system_pause توقف AI و تولید محتوا\n/system_resume ادامه AI و تولید محتوا\n/system_status وضعیت و خطاها\n/discount_help راهنمای تخفیف\n/discount_create ساخت کد تخفیف\n/discount_disable CODE غیرفعال‌سازی کد\n/discount_list فهرست کدها\n/notice_create ساخت اعلان\n/notice_publish ID ارسال اعلان\n/sync_commands انتشار دستورات تلگرام\n/sync_profile تنظیم نام و توضیحات ربات\n/content_generate تولید فوری محتوای روزانه",
  system: "⚙️ <b>راهنمای محدودیت‌های سیستم</b>\n/ai_limit N سهمیه روزانه هر کاربر\n/ai_global_limit N سهمیه روزانه کل سیستم\n/daily_request_limit N سقف روزانه کل درخواست‌ها\n/system_limits USER GLOBAL سقف درخواست در دقیقه\n/pressure_config PERCENT DB_MS آستانه فشار\n/system_pause توقف AI و تولید خودکار\n/system_resume ادامه فعالیت\n/system_status مشاهده وضعیت سیستم",
  support: "🎫 <b>پشتیبانی و سفارش سایت</b>\nبخش مربوط را از منوی اصلی انتخاب و درخواستت را در یک پیام بنویس. شماره تیکت برای پیگیری نمایش داده می‌شود."
};
const escapeHtml = value => String(value ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
async function tg(env,method,payload={}) {
  if(payload.reply_markup?.inline_keyboard){
    payload={...payload,reply_markup:{...payload.reply_markup,inline_keyboard:payload.reply_markup.inline_keyboard.map(row=>row.map(button=>({...button,style:button.style||(/disable|remove|cancel|reject|ban/i.test(String(button.callback_data||''))?'danger':/buy|confirm|enable|approve|success|daily/i.test(String(button.callback_data||''))?'success':'primary')})))}};
  }
  if(!env.BOT_TOKEN) throw new Error("BOT_TOKEN missing");
  return telegramApiRequest(env.BOT_TOKEN,method,payload);
}
const send=(env,chatId,text,extra={})=>tg(env,"sendMessage",{chat_id:chatId,text,...extra});
async function isAdmin(env,id) {
  const root=await env.BOT_STATE?.get("ADMIN_ID");
  if(root&&String(root)===String(id)) return true;
  const row=await env.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1").bind(String(id)).first().catch(()=>null);
  return ["superadmin","admin"].includes(row?.role);
}
async function setting(env,key,fallback) {
  const cacheKey="EXT_SETTING:"+key;
  const cached=await env.BOT_STATE?.get(cacheKey).catch(()=>null);
  if(cached!==null&&cached!==undefined)return String(cached);
  const row=await env.DB.prepare("SELECT value FROM z36_settings WHERE key=?").bind(key).first();
  const value=String(row?.value ?? fallback);
  await env.BOT_STATE?.put(cacheKey,value,{expirationTtl:30}).catch(()=>{});
  return value;
}
async function setSetting(env,key,value) {
  await retryTransient(()=>env.DB.prepare("INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,String(value)).run(),{attempts:2});
  await env.BOT_STATE?.put("EXT_SETTING:"+key,String(value),{expirationTtl:30}).catch(()=>{});
}
async function audit(env,actor,action,target="",details="") {
  await env.DB.prepare("INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)").bind(String(actor),action,String(target),String(details).slice(0,2000)).run().catch(()=>{});
}
async function helpMessage(env,chatId,section="main") {
  await send(env,chatId,HELP[section]||HELP.main,{parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"🏠 منوی اصلی",callback_data:"menu:home",style:"primary"}]]}});
}
function parseParts(text){return String(text||"").split("|").map(x=>x.trim());}
export function calculateDiscount(type,value,price) {
  if(type==="percent") return Math.min(price-1,Math.floor(price*Math.min(100,value)/100));
  return Math.min(price-1,value);
}
async function startCoupon(env,m,productId) {
  await env.BOT_STATE.put("MODE:"+m.from.id,"shop_coupon:"+String(productId),{expirationTtl:300});
  await send(env,m.chat.id,"🎟️ کد تخفیف را بفرست. برای خرید بدون کد /skip و برای لغو /cancel را بزن.");
}
async function buyShopWithCoupon(env,m,productId,code) {
  const uid=String(m.from.id),chatId=m.chat.id;
  const product=await env.DB.prepare("SELECT * FROM shop_products_v34 WHERE id=? AND is_active=1").bind(String(productId)).first();
  if(!product){await send(env,chatId,"این محصول دیگر فعال نیست.");return;}
  const admin=await isAdmin(env,uid);
  let rule=null,discount=0;
  if(code){
    rule=await env.DB.prepare("SELECT * FROM zerynx_discount_rules WHERE code=? COLLATE NOCASE AND status='active' AND (expires_at IS NULL OR expires_at>?) AND (max_uses=0 OR used_count<max_uses) AND (product_id IS NULL OR product_id=?) AND (per_user_limit=0 OR (SELECT COUNT(*) FROM zerynx_discount_uses WHERE rule_id=zerynx_discount_rules.id AND telegram_id=?)<per_user_limit)").bind(code,Math.floor(Date.now()/1000),String(productId),uid).first();
    if(!rule){await send(env,chatId,"❌ کد تخفیف معتبر نیست، منقضی شده یا سقف استفاده‌اش تکمیل شده است.");return;}
    discount=calculateDiscount(rule.discount_type,Number(rule.discount_value),Number(product.price));
  }
  const finalPrice=Math.max(1,Number(product.price)-discount);
  if(!admin){
    const requestKey="shop-discount:"+uid+":"+productId+":"+m.message_id;
    const results=await env.DB.batch([
      env.DB.prepare("UPDATE users SET zp_balance=zp_balance-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND zp_balance>=? AND EXISTS(SELECT 1 FROM shop_products_v34 WHERE id=? AND is_active=1) AND (? IS NULL OR EXISTS(SELECT 1 FROM zerynx_discount_rules d WHERE d.id=? AND d.status='active' AND (d.expires_at IS NULL OR d.expires_at>?) AND (d.max_uses=0 OR d.used_count<d.max_uses) AND (d.product_id IS NULL OR d.product_id=?) AND (d.per_user_limit=0 OR (SELECT COUNT(*) FROM zerynx_discount_uses u WHERE u.rule_id=d.id AND u.telegram_id=?)<d.per_user_limit)) AND NOT EXISTS(SELECT 1 FROM shop_purchases_v34 WHERE request_key=?)")
        .bind(finalPrice,uid,finalPrice,String(productId),rule?.id??null,rule?.id??null,Math.floor(Date.now()/1000),String(productId),uid,requestKey),
      ...(rule?[env.DB.prepare("UPDATE zerynx_discount_rules SET used_count=used_count+1 WHERE id=? AND status='active' AND (max_uses=0 OR used_count<max_uses) AND changes()=1").bind(rule.id)]:[]),
      ...(rule?[env.DB.prepare("INSERT INTO zerynx_discount_uses(rule_id,telegram_id,purchase_key,discount_amount) SELECT ?,?,?,? WHERE changes()=1").bind(rule.id,uid,requestKey,discount)]:[]),
      env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT ?,'SYSTEM',?,'shop_purchase',? WHERE changes()=1").bind(uid,finalPrice,String(productId)),
      env.DB.prepare("INSERT INTO shop_purchases_v34(telegram_id,product_id,product_name,amount,status,request_key) SELECT ?,?,?,?,'paid',? WHERE changes()=1").bind(uid,String(productId),product.name,finalPrice,requestKey)
    ]);
    if(!results[0]?.meta?.changes||!results.at(-1)?.meta?.changes){await send(env,chatId,"❌ خرید انجام نشد؛ موجودی، کد تخفیف یا وضعیت محصول را بررسی کن. مبلغی کسر نشده است.");return;}
    const purchaseId=results.at(-1).meta.last_row_id;
    const receipt="🎉 خرید موفق\nمحصول: "+escapeHtml(product.name)+"\nقیمت اصلی: "+Number(product.price).toLocaleString("en-US")+" ZP\nتخفیف: "+discount.toLocaleString("en-US")+" ZP\nپرداخت: "+finalPrice.toLocaleString("en-US")+" ZP\nشماره سفارش: "+purchaseId+"\n\n"+escapeHtml(product.delivery_text||"محصول ثبت شد.");
    let sent=null;
    try{sent=await send(env,chatId,receipt,{parse_mode:"HTML"});}catch{}
    if(!sent){
      const refundKey="shop-coupon-refund:"+purchaseId;
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET zp_balance=zp_balance+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND NOT EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)").bind(finalPrice,uid,refundKey),
        env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?,'credit',?,'shop_refund',?,?, 'SYSTEM',zp_balance FROM users WHERE telegram_id=? AND changes()=1").bind(uid,finalPrice,String(purchaseId),refundKey,uid),
        env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM',?,?,'shop_refund',? WHERE changes()=1").bind(uid,finalPrice,refundKey),
        ...(rule?[env.DB.prepare("UPDATE zerynx_discount_rules SET used_count=MAX(0,used_count-1) WHERE id=? AND EXISTS(SELECT 1 FROM zerynx_discount_uses WHERE purchase_key=?) AND EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)").bind(rule.id,"shop-discount:"+uid+":"+productId+":"+m.message_id,refundKey),env.DB.prepare("DELETE FROM zerynx_discount_uses WHERE purchase_key=? AND EXISTS(SELECT 1 FROM z36_ledger WHERE idempotency_key=?)").bind("shop-discount:"+uid+":"+productId+":"+m.message_id,refundKey)]:[]),
        env.DB.prepare("UPDATE shop_purchases_v34 SET status='delivery_issue',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(purchaseId)
      ]);
      await audit(env,uid,"shop_purchase_refund",purchaseId,"telegram delivery failed");
      await send(env,chatId,"❌ ارسال رسید ناموفق بود؛ مبلغ پرداختی به کیف پولت برگشت داده شد.").catch(()=>{});
      return;
    }
    let mediaOk=true;
    if(product.delivery_file_id){
      const kind=product.delivery_file_type==="photo"?"photo":"document";
      try{await tg(env,kind==="photo"?"sendPhoto":"sendDocument",{chat_id:chatId,[kind]:product.delivery_file_id,caption:String(product.name).slice(0,900)});}catch{mediaOk=false;}
    }
    await env.DB.prepare("UPDATE shop_purchases_v34 SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(mediaOk?"delivered":"delivery_issue",purchaseId).run();
    await audit(env,uid,"shop_purchase_discount",purchaseId,code||"no coupon");
  } else {
    await send(env,chatId,"خرید ادمین بدون کسر موجودی ثبت نشد؛ از مسیر خرید عادی استفاده کن.");
  }
}
async function freeProxyList(env,chatId) {
  const rows=await env.DB.prepare("SELECT id,name,description,stock FROM z36_proxy_products WHERE status='active' AND (stock=-1 OR stock>0) ORDER BY created_at DESC LIMIT 30").all();
  const items=rows.results||[];
  const buttons=items.map(p=>[{text:"🆓 "+String(p.name).slice(0,45),callback_data:"zerynx:proxy:"+p.id,style:"success"}]);
  buttons.push([{text:"🏠 منوی اصلی",callback_data:"menu:home",style:"primary"}]);
  await send(env,chatId,"🌐 <b>پروکسی‌های رایگان ZERYNX</b>\n\n"+(items.map(p=>"• "+escapeHtml(p.name)+" — "+(p.stock<0?"نامحدود":p.stock+" عدد")).join("\n")||"فعلاً موردی منتشر نشده است.")+"\n\nهمه موارد این بخش رایگان‌اند.",{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}
async function freeProxyDeliver(env,chatId,userId,productId) {
  const p=await env.DB.prepare("SELECT * FROM z36_proxy_products WHERE id=? AND status='active'").bind(String(productId)).first();
  if(!p){await send(env,chatId,"این مورد دیگر فعال نیست.");return;}
  const now=Math.floor(Date.now()/1000);
  const reserve=await env.DB.prepare("UPDATE z36_proxy_products SET stock=CASE WHEN stock>0 THEN stock-1 ELSE stock END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='active' AND (stock=-1 OR stock>0) AND NOT EXISTS(SELECT 1 FROM zerynx_free_proxy_deliveries WHERE telegram_id=? AND product_id=?)").bind(String(productId),String(userId),String(productId)).run();
  if(!reserve.meta?.changes){await send(env,chatId,"این مورد قبلاً برایت تحویل شده یا موجودی آن تمام شده است.");return;}
  await env.DB.prepare("INSERT INTO zerynx_free_proxy_deliveries(telegram_id,product_id) VALUES(?,?)").bind(String(userId),String(productId)).run();
  const body="🆓 <b>"+escapeHtml(p.name)+"</b>\n\n"+escapeHtml(p.delivery_text||p.description||"محتوای تحویل برای این مورد ثبت نشده است.");
  const sent=await send(env,chatId,body,{parse_mode:"HTML"});
  if(!sent){
    await env.DB.batch([
      env.DB.prepare("DELETE FROM zerynx_free_proxy_deliveries WHERE telegram_id=? AND product_id=?").bind(String(userId),String(productId)),
      env.DB.prepare("UPDATE z36_proxy_products SET stock=CASE WHEN stock>=0 THEN stock+1 ELSE stock END WHERE id=?").bind(String(productId))
    ]);
    await send(env,chatId,"تحویل ناموفق بود؛ سهمیه آزاد شد و می‌توانی دوباره تلاش کنی.");
    return;
  }
  if(p.delivery_file_id){
    const kind=p.delivery_file_type==="photo"?"photo":p.delivery_file_type==="video"?"video":"document";
    try{await tg(env,kind==="photo"?"sendPhoto":kind==="video"?"sendVideo":"sendDocument",{chat_id:chatId,[kind]:p.delivery_file_id,caption:String(p.name).slice(0,900)});}
    catch{await send(env,chatId,"⚠️ متن پروکسی ارسال شد، اما فایل ضمیمه موقتاً ارسال نشد؛ با پشتیبانی تماس بگیر.");}
  }
  await audit(env,userId,"free_proxy_delivery",productId,p.name);
}
async function adminPanel(env,chatId) {
  const ai=await setting(env,"ai_daily_limit",20);
  const aiGlobal=await setting(env,"ai_global_daily_limit",5000);
  const user=await setting(env,"runtime_user_per_minute",20);
  const global=await setting(env,"runtime_global_per_minute",300);
  const paused=await setting(env,"runtime_paused",0);
  const today=new Date().toISOString().slice(0,10),minute=Math.floor(Date.now()/60000)*60;
  const usage=await env.DB.prepare("SELECT COALESCE(SUM(request_count),0) total FROM z36_ai_usage WHERE usage_date=?").bind(today).first();
  const globalAiUsage=await env.DB.prepare("SELECT request_count FROM zerynx_ai_global_usage WHERE usage_date=?").bind(today).first();
  const minuteKv=await env.BOT_STATE?.get("RUNTIME:global:"+minute).catch(()=>null);
  const globalMinute=minuteKv!==null&&minuteKv!==undefined?{request_count:Number(minuteKv)||0}:await env.DB.prepare("SELECT request_count FROM zerynx_runtime_buckets WHERE bucket_key='global' AND bucket_start=?").bind(minute).first();
  const users=await env.DB.prepare("SELECT COUNT(*) n FROM users").first();
  const dailyLimit=Number(await setting(env,"daily_request_limit",100000));
  const dailyUsage=await env.DB.prepare("SELECT request_count FROM zerynx_daily_request_usage WHERE usage_date=?").bind(today).first();
  const vpnControl=await env.DB.prepare("SELECT auto_paused_until FROM zerynx_vpn_control WHERE id=1").first();
  const failed=await env.DB.prepare("SELECT COUNT(*) n FROM zerynx_telegram_updates WHERE status='failed' AND updated_at>=datetime('now','-1 day')").first();
  const errors=await env.DB.prepare("SELECT COUNT(*) n FROM z36_error_logs WHERE created_at>=datetime('now','-1 day')").first();
  const pressureRaw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
  let pressureLabel="عادی";try{if(pressureRaw)pressureLabel="بالا · "+escapeHtml(JSON.parse(pressureRaw).reason||"فعال");}catch{pressureLabel="نامشخص";}
  await send(env,chatId,"🛡️ <b>مرکز کنترل ZERYNX</b>\n\nکاربران: "+Number(users?.n||0)+"\nدرخواست روزانه: "+Number(dailyUsage?.request_count||0)+" / "+(dailyLimit===0?"بدون سقف":dailyLimit)+"\nمصرف AI امروز: "+Number(usage?.total||0)+"\nمصرف کل AI: "+Number(globalAiUsage?.request_count||0)+" / "+(Number(aiGlobal)===0?"بدون سقف":aiGlobal)+"\nسقف AI هر کاربر: "+ai+"\nدرخواست این دقیقه: "+Number(globalMinute?.request_count||0)+" / "+global+"\nسقف هر کاربر/دقیقه: "+user+"\nAI: "+(paused==="1"?"متوقف":"فعال")+"\nفشار سیستم: "+pressureLabel+"\nمکث خودکار VPN تا: "+(Number(vpnControl?.auto_paused_until||0)>Math.floor(Date.now()/1000)?new Date(Number(vpnControl.auto_paused_until)*1000).toLocaleString("fa-IR"):"ندارد")+"\nآپدیت ناموفق ۲۴ ساعت: "+Number(failed?.n||0)+"\nخطاهای ۲۴ ساعت: "+Number(errors?.n||0)+"\n\n/daily_request_limit N | /pressure_config PERCENT DB_MS | /pressure_on | /pressure_off | /feature_toggle NAME on|off | /feature_status",
    {parse_mode:"HTML",reply_markup:{inline_keyboard:[
      [{text:"📊 وضعیت سیستم",callback_data:"zerynx:status",style:"primary"}],
      [{text:"📘 راهنمای دستورات",callback_data:"zerynx:helpadmin",style:"success"}],
      [{text:"👮 مدیریت ادمین‌ها",callback_data:"zerynx:admins",style:"primary"}],
      [{text:"⚙️ مدیریت قابلیت‌ها",callback_data:"feature:panel",style:"success"}],
      [{text:"📰 تولید محتوای روزانه",callback_data:"content:generate",style:"success"}],
      [{text:"⬅️ پنل قبلی",callback_data:"admin:home",style:"primary"}]
    ]}});
}
async function adminCommands(env,m,text) {
  const id=String(m.from.id),chat=m.chat.id;
  let match;
  if(text==="/admin_extended"||text==="/admin_help"){await adminPanel(env,chat);return true;}
  if((match=text.match(/^\/ai_limit\s+(\d+)$/))){
    const n=Number(match[1]);if(!Number.isSafeInteger(n)||n<0||n>500){await send(env,chat,"محدوده مجاز سهمیه روزانه AI: صفر تا ۵۰۰.");return true;}
    await setSetting(env,"ai_daily_limit",n);await audit(env,id,"ai_daily_limit","",n);await send(env,chat,"سقف روزانه AI برای هر کاربر روی "+n+" تنظیم شد. صفر یعنی خاموش.");return true;
  }
  if((match=text.match(/^\/ai_global_limit\s+(\d+)$/))){
    const n=Number(match[1]);if(!Number.isSafeInteger(n)||n<0||n>100000){await send(env,chat,"محدوده مجاز سقف روزانه کل AI: صفر تا ۱۰۰٬۰۰۰.");return true;}
    await setSetting(env,"ai_global_daily_limit",n);await audit(env,id,"ai_global_daily_limit","",n);await send(env,chat,"سقف کل درخواست‌های Cyber AI در روز روی "+n+" تنظیم شد. صفر یعنی سقف کلی برداشته شد و سهمیه فردی همچنان فعال است.");return true;
  }
  if((match=text.match(/^\/daily_request_limit\s+(\d+)$/))){
    const n=Number(match[1]);if(!Number.isSafeInteger(n)||n<1000||n>10000){await send(env,chat,"در پلن Free سقف روزانه باید بین ۱٬۰۰۰ تا ۱۰٬۰۰۰ باشد؛ خاموش‌کردن سقف مجاز نیست.");return true;}
    await setSetting(env,"daily_request_limit",n);await audit(env,id,"daily_request_limit","",n);await send(env,chat,"سقف روزانه درخواست‌های ربات روی "+(n===0?"بدون سقف":n.toLocaleString("en-US"))+" تنظیم شد.");return true;
  }
  if((match=text.match(/^\/pressure_config\s+(\d+)\s+(\d+)$/))){
    const pct=Number(match[1]),latency=Number(match[2]);if(pct<50||pct>80||latency<200||latency>1000){await send(env,chat,"قالب: /pressure_config PERCENT DB_LATENCY_MS\nدرصد فشار: ۵۰ تا ۸۰؛ تأخیر D1: ۲۰۰ تا ۱۰۰۰ میلی‌ثانیه.");return true;}
    await setSetting(env,"pressure_minute_percent",pct);await setSetting(env,"pressure_db_latency_ms",latency);await setSetting(env,"pressure_control_enabled",1);await audit(env,id,"pressure_config","",pct+","+latency);await send(env,chat,"کنترل فشار خودکار فعال شد: آستانه "+pct+"٪ ترافیک دقیقه و "+latency+"ms تأخیر D1.");return true;
  }
  if(text==="/pressure_off"){
    await audit(env,id,"pressure_off_blocked","", "Free-tier safety guard");
    await send(env,chat,"🛡️ کنترل فشار در پلن Free همیشه فعال می‌ماند و قابل خاموش‌کردن نیست؛ این محافظ برای حفظ پایداری کل ربات ضروری است.");
    return true;
  }
  if(text==="/pressure_on"){
    await setSetting(env,"pressure_control_enabled",1);
    await audit(env,id,"pressure_toggle","","/pressure_on");
    await send(env,chat,"کنترل فشار خودکار فعال است.");
    return true;
  }
  if((match=text.match(/^\/system_limits\s+(\d+)\s+(\d+)$/))){
    const user=Number(match[1]),global=Number(match[2]);
    if(user<1||user>5||global<5||global>10){await send(env,chat,"در پلن Free: کاربر ۱ تا ۵ و کل سیستم ۵ تا ۱۰ درخواست در دقیقه.");return true;}
    await setSetting(env,"runtime_user_per_minute",user);await setSetting(env,"runtime_global_per_minute",global);await audit(env,id,"runtime_limits","",user+","+global);await send(env,chat,"محدودیت درخواست‌ها به‌روزرسانی شد.");return true;
  }
  if(text==="/system_pause"||text==="/system_resume"){
    await setSetting(env,"runtime_paused",text==="/system_pause"?1:0);await audit(env,id,"runtime_pause","",text);await send(env,chat,text==="/system_pause"?"⏸️ پردازش‌های AI و تولید محتوای زمان‌بندی‌شده متوقف شدند؛ سایر بخش‌های بات فعال‌اند.":"▶️ پردازش‌های AI و تولید محتوا فعال شدند.");return true;
  }
  if(text==="/system_status"){
    await adminPanel(env,chat);return true;
  }
  if(text==="/discount_help"){
    await send(env,chat,"🎟️ <b>راهنمای کد تخفیف</b>\n/discount_create CODE percent|fixed VALUE MAX_USES EXPIRES_HOURS PRODUCT|-\nمثال درصدی: /discount_create WELCOME20 percent 20 100 72 -\nمثال مبلغی: /discount_create ZP5000 fixed 5000 50 24 config6m\n/discount_disable CODE\n/discount_list\nدرصد بین ۱ تا ۱۰۰؛ مبلغ ثابت عدد صحیح مثبت؛ MAX_USES=0 نامحدود؛ EXPIRES_HOURS=0 بدون انقضا؛ PRODUCT=- برای همه محصولات.",{parse_mode:"HTML"});return true;
  }
  if((match=text.match(/^\/discount_create\s+(\S+)\s+(percent|fixed)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/i))){
    const code=match[1].toUpperCase(),type=match[2].toLowerCase(),value=Number(match[3]),max=Number(match[4]),hours=Number(match[5]),product=match[6]==="-"?null:match[6];
    if(!/^[A-Z0-9_-]{3,32}$/.test(code)||value<1||(type==="percent"&&value>100)||max<0||hours<0||max>1000000||hours>87600){await send(env,chat,"پارامتر نامعتبر است؛ /discount_help را ببین.");return true;}
    if(product){const productRow=await env.DB.prepare("SELECT id FROM shop_products_v34 WHERE id=? AND is_active=1").bind(product).first();if(!productRow){await send(env,chat,"شناسه محصول معتبر نیست یا محصول فعال نیست.");return true;}}
    const expiry=hours?Math.floor(Date.now()/1000)+hours*3600:null;
    try{await env.DB.prepare("INSERT INTO zerynx_discount_rules(code,discount_type,discount_value,product_id,max_uses,per_user_limit,expires_at,created_by) VALUES(?,?,?,?,?,?,?,?)").bind(code,type,value,product,max,1,expiry,id).run();await audit(env,id,"discount_create",code,type+":"+value);await send(env,chat,"✅ کد تخفیف "+code+" ساخته شد.");}
    catch{await send(env,chat,"ساخت کد انجام نشد؛ احتمالاً کد تکراری است.");}
    return true;
  }
  if((match=text.match(/^\/discount_disable\s+(\S+)$/i))){
    const r=await env.DB.prepare("UPDATE zerynx_discount_rules SET status='disabled' WHERE code=? COLLATE NOCASE").bind(match[1]).run();await audit(env,id,"discount_disable",match[1]);await send(env,chat,r.meta?.changes?"کد غیرفعال شد.":"کد پیدا نشد.");return true;
  }
  if(text==="/discount_list"){
    const r=await env.DB.prepare("SELECT code,discount_type,discount_value,max_uses,used_count,expires_at,status FROM zerynx_discount_rules ORDER BY id DESC LIMIT 30").all();
    await send(env,chat,(r.results||[]).map(x=>x.code+" | "+x.discount_type+":"+x.discount_value+" | "+x.used_count+"/"+(x.max_uses||"∞")+" | "+x.status).join("\n")||"کدی ثبت نشده است.");return true;
  }
  if((match=text.match(/^\/notice_create\s+([^|]+)\|\s*([^|]+)\|\s*([\s\S]+)$/))){
    const r=await env.DB.prepare("INSERT INTO zerynx_update_notices(version,title,body,status,created_by) VALUES(?,?,?,'draft',?)").bind(match[1].trim(),match[2].trim(),match[3].trim(),id).run();await send(env,chat,"اعلان پیش‌نویس ساخته شد. شناسه: "+r.meta.last_row_id);return true;
  }
  if((match=text.match(/^\/notice_publish\s+(\d+)$/))){
    const row=await env.DB.prepare("SELECT * FROM zerynx_update_notices WHERE id=? AND status='draft'").bind(Number(match[1])).first();
    if(!row){await send(env,chat,"اعلان پیش‌نویس پیدا نشد.");return true;}
    await env.DB.prepare("UPDATE zerynx_update_notices SET status='published' WHERE id=?").bind(row.id).run();    const ids=await env.DB.prepare("SELECT telegram_id FROM users ORDER BY telegram_id").all();let ok=0,failed=0;
    await send(env,chat,"ارسال اعلان برای "+(ids.results||[]).length+" کاربر آغاز شد.");
    for(const u of ids.results||[]){
      const pref=await env.DB.prepare("SELECT updates_enabled FROM zerynx_user_notice_prefs WHERE telegram_id=?").bind(u.telegram_id).first().catch(()=>null);
      if(pref?.updates_enabled===0)continue;
      try{await send(env,u.telegram_id,"📢 <b>"+escapeHtml(row.title)+"</b>\nنسخه: "+escapeHtml(row.version)+"\n\n"+escapeHtml(row.body),{parse_mode:"HTML"});ok++;}
      catch{failed++;}
      if((ok+failed)%20===0)await new Promise(r=>setTimeout(r,1000));
    }
    await audit(env,id,"notice_publish",row.id,"ok="+ok+" failed="+failed);
    await send(env,chat,"اعلان ارسال شد. موفق: "+ok+" | ناموفق: "+failed);return true;
  }
  if(text==="/updates_off"||text==="/updates_on"){
    await env.DB.prepare("INSERT INTO zerynx_user_notice_prefs(telegram_id,updates_enabled) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET updates_enabled=excluded.updates_enabled").bind(id,text==="/updates_on"?1:0).run();await send(env,chat,text==="/updates_on"?"اعلان‌ها فعال شدند.":"اعلان‌ها غیرفعال شدند.");return true;
  }
  if(text==="/sync_commands"){
    await tg(env,"setMyCommands",{commands:[
      {command:"start",description:"شروع و منوی اصلی"},{command:"help",description:"راهنمای ربات"},{command:"missions",description:"مأموریت‌های روزانه"},{command:"profile",description:"کارت پروفایل"},{command:"top_week",description:"رتبه‌بندی هفتگی"},{command:"wallet",description:"موجودی ZP"},{command:"daily",description:"جایزه روزانه"},{command:"shop",description:"فروشگاه"},{command:"top",description:"رتبه‌بندی"},{command:"score",description:"امتیاز بازی"},{command:"referral",description:"لینک دعوت"},{command:"id",description:"شناسه تلگرام"},{command:"help_config",description:"راهنمای کانفیگ"},{command:"help_ai",description:"راهنمای Cyber AI"},{command:"help_wallet",description:"راهنمای کیف پول"},{command:"help_shop",description:"راهنمای فروشگاه"},{command:"help_proxy",description:"راهنمای پروکسی رایگان"},{command:"help_articles",description:"راهنمای مقاله‌ها"},{command:"help_challenges",description:"راهنمای چالش‌ها"},{command:"help_referral",description:"راهنمای دعوت"},{command:"help_qr",description:"راهنمای QR"},{command:"help_speed",description:"راهنمای تست سرعت"},{command:"help_support",description:"راهنمای پشتیبانی"},{command:"help_admin",description:"راهنمای ادمین"},{command:"help_system",description:"راهنمای محدودیت سیستم"},{command:"updates_on",description:"فعال‌سازی اعلان‌ها"},{command:"updates_off",description:"غیرفعال‌سازی اعلان‌ها"},{command:"cancel",description:"لغو عملیات"}
    ]});await send(env,chat,"فهرست دستورات تلگرام به‌روزرسانی شد.");return true;
  }
  if(text==="/sync_profile"){
    await tg(env,"setMyName",{name:"کانفیگ رایگان | ZERYNX AI"});
    await tg(env,"setMyDescription",{description:"ZERYNX AI؛ دستیار فنی، آموزش امنیت سایبری دفاعی، مقاله‌های رایگان، چالش‌های امنیتی و ابزارهای کاربردی."});
    await tg(env,"setMyShortDescription",{short_description:"ZERYNX AI | آموزش، امنیت دفاعی و ابزارهای رایگان"});
    await send(env,chat,"نام و توضیحات عمومی ربات به‌روزرسانی شدند.");return true;
  }
  if(text==="/content_generate"){
    const result=await generateDailyContent(env,new Date().toISOString().slice(0,10),true);
    await send(env,chat,result.ok?"محتوای روزانه تولید شد.":"تولید محتوا ناموفق بود: "+escapeHtml(result.error),{parse_mode:"HTML"});return true;
  }
  return false;
}
async function handleMessage(env,m) {
  const text=String(m.text||"").trim(),uid=String(m.from?.id||""),chat=m.chat?.id;
  if(!uid||!chat||m.chat.type!=="private")return false;
  const admin=await isAdmin(env,uid);
  if(text.startsWith("/help")||text==="/start_help"){
    const section=text==="/help"? "main":text.slice(6).replace(/^_/,"");
    await helpMessage(env,chat,section);return true;
  }
  if(text==="/admin_extended"||text==="/admin_help"||text==="/system_status"||text==="/system_pause"||text==="/system_resume"||text==="/pressure_on"||text==="/pressure_off"||text==="/discount_help"||text==="/discount_list"||text==="/sync_commands"||text==="/sync_profile"||text==="/content_generate"||text==="/updates_on"||text==="/updates_off"||/^\/(ai_limit|ai_global_limit|daily_request_limit|pressure_config|system_limits|discount_create|discount_disable|notice_create|notice_publish)\b/.test(text)){
    if(!admin && !/^\/(updates_on|updates_off)$/.test(text))return false;
    if(admin)return adminCommands(env,m,text);
    if(text==="/updates_on"||text==="/updates_off")return adminCommands(env,m,text);
  }
  if(text==="/admin_extended"&&admin){await adminPanel(env,chat);return true;}
  if(text==="/skip") { const pending=await env.BOT_STATE.get("MODE:"+uid); if(pending?.startsWith("shop_coupon:")) { await env.BOT_STATE.delete("MODE:"+uid); await buyShopWithCoupon(env,m,pending.split(":")[1],""); return true; } }
  if(text==="/rps"||text==="✊ سنگ‌کاغذقیچی"){await send(env,chat,"بازی RPS از نسخه فعلی ربات حذف شده است.");return true;}
  if(text.startsWith("/"))return false;
  const mode=await env.BOT_STATE.get("MODE:"+uid);
  const autoAiPauseUntil=Number(await env.BOT_STATE?.get("AUTO_AI_PAUSE_UNTIL").catch(()=>0)||0);
  if(mode==="ai" && autoAiPauseUntil>Math.floor(Date.now()/1000)){
    await send(env,chat,"⏸️ Cyber AI به‌صورت خودکار به‌دلیل فشار سیستم متوقف شده است و پس از کاهش فشار به‌طور خودکار فعال می‌شود؛ سایر بخش‌های بات فعال‌اند.");return true;
  }
  if(autoAiPauseUntil>0 && autoAiPauseUntil<=Math.floor(Date.now()/1000)) await env.BOT_STATE?.delete("AUTO_AI_PAUSE_UNTIL").catch(()=>{});
  if(mode==="ai" && await setting(env,"runtime_paused",0)==="1"){
    await send(env,chat,"⏸️ Cyber AI موقتاً به‌دلیل محدودیت منابع متوقف است؛ سایر بخش‌های ربات فعال‌اند.");return true;
  }
  if(mode==="ai" && !env.Cyber_AI){
    await send(env,chat,"⚠️ اتصال Workers AI با نام Cyber_AI تنظیم نشده است؛ سهمیه شما کسر نشد.");return true;
  }
  if(mode==="ai" && !admin){
    const dailyLimit=Math.max(0,Number(await setting(env,"ai_global_daily_limit",5000))||0);
    if(dailyLimit>0){
      const day=new Date().toISOString().slice(0,10);
      const globalUsage=await env.DB.prepare("INSERT INTO zerynx_ai_global_usage(usage_date,request_count) VALUES(?,1) ON CONFLICT(usage_date) DO UPDATE SET request_count=request_count+1 WHERE request_count<? RETURNING request_count").bind(day,dailyLimit).first();
      if(!globalUsage){await send(env,chat,"⛔ سهمیه روزانه کل Cyber AI تکمیل شده است؛ فردا دوباره تلاش کن.");return true;}
    }
  }
  if(mode?.startsWith("shop_coupon:")){
    await env.BOT_STATE.delete("MODE:"+uid);
    const productId=mode.split(":")[1];
    await buyShopWithCoupon(env,m,productId,text==="/skip"?"":text.toUpperCase());return true;
  }
  return false;
}
async function handleCallback(env,q) {
  const data=String(q.data||""),chat=q.message?.chat?.id,uid=String(q.from?.id||"");
  if(!chat)return false;
  if(data==="menu:rps"||data.startsWith("rps:")){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"بازی RPS از ربات حذف شده است.",show_alert:true});return true;}
  if(data==="menu:blackpass"||data.startsWith("z36:passbuy")||data==="z36admin:pass"||data==="z36admin:pass_new"||data==="z36admin:confirm_pass"){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"Black Pass حذف شده است.",show_alert:true});return true;
  }
  if(data==="admin:extended"){
    if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await adminPanel(env,chat);return true;
  }
  if(data==="content:generate"){
    if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"درخواست تولید ثبت شد."});
    await send(env,chat,"⏳ تولید دو مقاله و چالش روزانه آغاز شد؛ ممکن است کمی زمان ببرد.");
    const result=await generateDailyContent(env,new Date().toISOString().slice(0,10),true);
    const message=result.ok
      ?(result.skipped?"⏳ تولید محتوای امروز در حال اجراست؛ درخواست تکراری نادیده گرفته شد.":"✅ محتوای روزانه با موفقیت تولید و ذخیره شد.")
      :"❌ تولید محتوا ناموفق بود: "+escapeHtml(result.error||"خطای نامشخص");
    await send(env,chat,message,{parse_mode:"HTML"});
    return true;
  }
  if(data.startsWith("buycoupon:")){
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await startCoupon(env,{from:q.from,chat},data.slice(10));return true;
  }
  if(data.startsWith("z36:proxycoupon:")){ await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"پروکسی‌های این بخش رایگان‌اند؛ از فهرست پروکسی رایگان دریافت کن."}); return true; }
  if(data.startsWith("z36:proxybuy:")){
    if(!(await isAdmin(env,uid))){
      const channels=await env.DB.prepare("SELECT chat_id FROM zerynx_channels WHERE is_active=1 ORDER BY sort_order,id").all();
      for(const channel of channels.results||[]){
        try{const member=await tg(env,"getChatMember",{chat_id:channel.chat_id,user_id:uid});if(!["creator","administrator","member"].includes(member.status))throw new Error("membership");}
        catch{await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ابتدا عضویت کانال‌های فعال را تکمیل کن.",show_alert:true});return true;}
      }
    }
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await freeProxyDeliver(env,chat,uid,data.slice("z36:proxybuy:".length));return true;
  }
  if(data.startsWith("z36:proxyitem:")){
    const p=await env.DB.prepare("SELECT id,name,description,stock FROM z36_proxy_products WHERE id=? AND status='active'").bind(data.slice("z36:proxyitem:".length)).first();
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    if(!p) await send(env,chat,"این مورد دیگر فعال نیست.");
    else await send(env,chat,"🌐 <b>"+escapeHtml(p.name)+"</b>\n\n"+escapeHtml(p.description||"پروکسی رایگان"),{parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"🆓 دریافت رایگان",callback_data:"zerynx:proxy:"+p.id,style:"success"}]]}});
    return true;
  }
  if(data.startsWith("zerynx:proxy:")){
    if(!(await isAdmin(env,uid))){const rows=await env.DB.prepare("SELECT chat_id FROM zerynx_channels WHERE is_active=1").all();for(const c of rows.results||[]){try{const x=await tg(env,"getChatMember",{chat_id:c.chat_id,user_id:uid});if(!["creator","administrator","member"].includes(x.status))throw new Error("join");}catch{await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ابتدا عضویت کانال‌ها را کامل کن.",show_alert:true});return true;}}}
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await freeProxyDeliver(env,chat,uid,data.slice("zerynx:proxy:".length));return true;
  }
  if(data==="zerynx:admins"){
    if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    const roles=await env.DB.prepare("SELECT telegram_id,role,is_active FROM zerynx_admin_roles ORDER BY role,telegram_id LIMIT 30").all();
    await send(env,chat,"👮 <b>مدیریت دسترسی‌ها</b>\n/admin_add ID admin|support|content — افزودن نقش\n/admin_remove ID — حذف دسترسی\n/admin_list — فهرست ادمین‌ها\n/users — فهرست کاربران برای نقش پشتیبانی\n/tickets و /reply ID | متن — پشتیبانی\n\n"+(roles.results||[]).map(x=>x.telegram_id+" · "+x.role+" · "+(x.is_active?"فعال":"غیرفعال")).join("\n"),{parse_mode:"HTML"});return true;
  }
  if(data==="zerynx:status"||data==="zerynx:helpadmin"){
    if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    if(data==="zerynx:status")await adminPanel(env,chat);else await send(env,chat,"📘 <b>راهنمای مدیر سیستم</b>\n/ai_limit N — سقف روزانه AI برای هر کاربر\n/system_limits USER GLOBAL — سقف درخواست در دقیقه\n/system_pause — توقف AI و تولید محتوای زمان‌بندی‌شده\n/system_resume — ادامه AI و تولید محتوا\n/system_status — وضعیت و خطاها\n/discount_help — راهنمای کد تخفیف\n/notice_create VERSION | TITLE | BODY — ساخت اعلان\n/notice_publish ID — ارسال اعلان به کاربران\n/sync_commands — انتشار دستورات ربات\n/sync_profile — تنظیم نام و توضیحات عمومی\n/content_generate — تولید فوری محتوای روزانه",{parse_mode:"HTML"});
    return true;
  }
  if(data==="menu:proxy"||data.startsWith("z36:proxylist")){
    if(!(await isAdmin(env,uid))){
      const channels=await env.DB.prepare("SELECT chat_id,title,invite_url FROM zerynx_channels WHERE is_active=1 ORDER BY sort_order,id").all();
      for(const channel of channels.results||[]){
        try{
          const member=await tg(env,"getChatMember",{chat_id:channel.chat_id,user_id:uid});
          if(!["creator","administrator","member"].includes(member.status))throw new Error("membership");
        }catch{
          await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"ابتدا عضویت کانال‌های فعال را تکمیل کن.",show_alert:true});
          const rows=(channels.results||[]).filter(ch=>/^https:\/\//i.test(String(ch.invite_url||""))).map(ch=>[{text:"عضویت در "+String(ch.title||ch.chat_id).slice(0,35),url:ch.invite_url}]);
          rows.push([{text:"بررسی عضویت",callback_data:"check_membership",style:"success"}]);
          await send(env,chat,"🔐 برای استفاده از پروکسی رایگان، ابتدا عضو کانال‌های فعال شو.",{reply_markup:{inline_keyboard:rows}});
          return true;
        }
      }
    }
    await tg(env,"answerCallbackQuery",{callback_query_id:q.id});
    await freeProxyList(env,chat);return true;
  }
  return false;
}
export async function handleExtendedUpdate(update,env) {
  if(update?.message)return handleMessage(env,update.message);
  if(update?.callback_query)return handleCallback(env,update.callback_query);
  return false;
}
export function parseAIJson(text) {
  const raw = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!raw) throw new Error("Workers AI returned an empty response");

  const candidates = [];
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*\x60{3}(?:json)?\s*/i, "")
    .replace(/\s*\x60{3}\s*$/i, "")
    .trim();
  if (cleaned) candidates.push(cleaned);

  const fenced = raw.matchAll(/\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}/gi);
  for (const match of fenced) if (match[1]?.trim()) candidates.push(match[1].trim());

  // Extract complete JSON objects while respecting quoted strings and escaped quotes.
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== "{") continue;
    let depth = 0, inString = false, escaped = false;
    for (let j = i; j < cleaned.length; j++) {
      const ch = cleaned[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        candidates.push(cleaned.slice(i, j + 1));
        i = j;
        break;
      }
    }
  }

  for (const candidate of candidates) {
    try {
      let parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, "$1"));
      if (typeof parsed === "string") parsed = JSON.parse(parsed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  throw new Error("AI response is not valid JSON (response may be truncated or malformed)");
}

function getAIResponseText(result) {
  const candidates = [
    result?.response,
    result?.result?.response,
    result?.choices?.[0]?.message?.content,
    result?.result?.choices?.[0]?.message?.content,
    result?.output_text,
    result?.content?.[0]?.text
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value)) {
      const joined = value.map(part => typeof part === "string" ? part : part?.text || "").join("\n");
      if (joined.trim()) return joined;
    }
    if (value && typeof value === "object" && typeof value.text === "string") return value.text;
  }
  return typeof result === "string" ? result : "";
}

async function aiJson(env,prompt,maxTokens=2600) {
  if(!env.Cyber_AI)throw new Error("Workers AI binding Cyber_AI is missing");
  const result=await retryTransient(()=>env.Cyber_AI.run(MODEL,{messages:[
    {role:"system",content:"You are ZERYNX defensive cybersecurity educator. Return exactly one valid JSON object. Use double quotes for every key and string. Escape all line breaks inside strings as \\n. Do not use Markdown fences, comments, trailing commas, or any text before or after the JSON. Create original, accurate, safe, defensive educational content. Never include exploit instructions, malware code, credential theft, persistence, evasion, or attack playbooks."},
    {role:"user",content:prompt + "\nReturn one complete JSON object only. Keep every required field concise enough to finish before the output token limit."}
  ],max_tokens:maxTokens}),{attempts:2,baseDelay:250});
  return parseAIJson(getAIResponseText(result));
}
export async function generateDailyContent(env,day=new Date().toISOString().slice(0,10),force=false) {
  const paused=await setting(env,"runtime_paused",0);
  if(paused==="1")return {ok:false,error:"runtime paused"};
  const existing=await env.DB.prepare("SELECT status FROM zerynx_daily_content_runs WHERE run_date=?").bind(day).first();
  if(existing?.status==="done"&&!force)return {ok:true,skipped:true};
  const claim=await env.DB.prepare("INSERT INTO zerynx_daily_content_runs(run_date,status) VALUES(?,'running') ON CONFLICT(run_date) DO UPDATE SET status='running',last_error='',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status!='running' RETURNING run_date").bind(day).first();
  if(!claim)return {ok:true,skipped:true,reason:"already running"};
  try {
    const article1=await aiJson(env,"Write one Persian defensive cybersecurity article for today ("+day+"). Topic must be practical and safe. JSON schema: {title:string,body:string}. 450-650 Persian words. Explain prevention, detection and response. Avoid operational offensive instructions.",2600);
    const article2=await aiJson(env,"Write a second distinct Persian defensive cybersecurity article for today ("+day+"). Choose a different topic from common defensive domains. JSON schema: {title:string,body:string}. 450-650 Persian words. Accurate, safe and actionable for defenders.",2600);
    for(const a of [article1,article2]){
      if(typeof a.title!=="string"||typeof a.body!=="string"||a.title.length<5||a.body.length<300)throw new Error("Generated article validation failed");
    }
    if(article1.title.trim().toLowerCase()===article2.title.trim().toLowerCase())throw new Error("Daily article topics were not distinct");
    const challenge=await aiJson(env,"Create one Persian defensive SOC/security-analysis challenge for "+day+". Include a realistic but synthetic log excerpt in description with at least 5 separate timestamped lines, each containing INFO, WARN, ERROR or ALERT; rules, hints, and evaluation criteria. No real credentials or exploit instructions. JSON schema: {title,subject,description,rules,hints,evaluation_criteria}.",1800);
    for(const k of ["title","subject","description","rules","hints","evaluation_criteria"])if(typeof challenge[k]!=="string"||challenge[k].length<10)throw new Error("Generated challenge validation failed: "+k);
    const logLines=challenge.description.split(/\r?\n/).filter(line=>/\b(INFO|WARN|ERROR|ALERT)\b/i.test(line));
    if(logLines.length<5)throw new Error("Generated challenge must include at least five synthetic log lines");
    const committed=await env.DB.batch([
      env.DB.prepare("DELETE FROM z36_articles WHERE created_by='ZERYNX_AI_DAILY'"),
      env.DB.prepare("INSERT INTO z36_articles(title,body,status,created_by) VALUES(?,?,'published','ZERYNX_AI_DAILY')").bind(article1.title.slice(0,200),article1.body.slice(0,12000)),
      env.DB.prepare("INSERT INTO z36_articles(title,body,status,created_by) VALUES(?,?,'published','ZERYNX_AI_DAILY')").bind(article2.title.slice(0,200),article2.body.slice(0,12000)),
      env.DB.prepare("UPDATE z36_challenges SET status='archived',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE created_by='ZERYNX_AI_DAILY' AND status='published'"),
      env.DB.prepare("INSERT INTO z36_challenges(title,subject,description,rules,hints,evaluation_criteria,deadline_at,status,created_by) VALUES(?,?,?,?,?,?,?,'published','ZERYNX_AI_DAILY')").bind(challenge.title.slice(0,200),challenge.subject.slice(0,200),challenge.description.slice(0,9000),challenge.rules.slice(0,3000),challenge.hints.slice(0,3000),challenge.evaluation_criteria.slice(0,3000),Math.floor(Date.now()/1000)+86400)
    ]);
    const a1=committed[1],a2=committed[2],createdChallenge=committed[4];
    await env.DB.prepare("UPDATE zerynx_daily_content_runs SET status='done',articles_created=2,challenge_id=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE run_date=?").bind(createdChallenge.meta?.last_row_id||null,day).run();
    return {ok:true,articles:[a1.meta?.last_row_id,a2.meta?.last_row_id],challengeId:createdChallenge.meta?.last_row_id};
  }catch(error){
    await env.DB.prepare("UPDATE zerynx_daily_content_runs SET status='failed',last_error=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE run_date=?").bind(String(error?.message||error).slice(0,500),day).run().catch(()=>{});
    await env.DB.prepare("INSERT INTO z36_error_logs(source,error_message,details) VALUES('daily_content',?,?)").bind(String(error?.message||error).slice(0,1000),day).run().catch(()=>{});
    return {ok:false,error:String(error?.message||error)};
  }
}
export async function runScheduledContent(env,controller) {
  const day=new Date(controller?.scheduledTime||Date.now()).toISOString().slice(0,10);
  const result=await generateDailyContent(env,day,false);
  console.log("ZERYNX_DAILY_CONTENT",JSON.stringify({day,...result}));
  return result;
}