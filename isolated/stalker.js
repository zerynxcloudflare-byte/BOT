import { telegramApiRequest } from "../platform/retry.js";

const SEARCH_COST = 1_000_000;
const DETAILS_COST = 1_000_000;
const SESSION_TTL = 600;
const REPORT_TTL_DAYS = 7;
const MAX_RESULT_CHARS = 12000;
const SOURCE_TIMEOUT_MS = 5000;
const USER_COOLDOWN_SECONDS = 30;

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = value => Number(value || 0).toLocaleString("en-US");
const kb = rows => ({inline_keyboard:rows.map(row=>row.map(([text,callback_data,style="primary"])=>({text,callback_data,style})))});

async function tg(env, method, payload) {
  return telegramApiRequest(env.BOT_TOKEN, method, payload);
}
async function send(env, chatId, text, markup) {
  return tg(env,"sendMessage",{chat_id:chatId,text,parse_mode:"HTML",...(markup?{reply_markup:markup}:{})});
}
async function edit(env, q, text, markup) {
  return tg(env,"editMessageText",{chat_id:q.message.chat.id,message_id:q.message.message_id,text,parse_mode:"HTML",...(markup?{reply_markup:markup}:{})});
}
async function answer(env,q,text,alert=false) {
  try { await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text,show_alert:alert}); } catch {}
}
async function isRootAdmin(env,id) {
  const root=await env.BOT_STATE?.get("ADMIN_ID").catch(()=>null);
  return Boolean(root&&String(root)===String(id));
}
async function featureOn(env) {
  const row=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key='stalker'").first().catch(()=>null);
  return Number(row?.enabled ?? 1)===1;
}
function validHandle(value) {
  const v=String(value||"").trim().replace(/^@/,"");
  return /^[A-Za-z0-9-]{1,39}$/.test(v)?v:null;
}
async function charge(env,userId,amount,key,category,ref) {
  if(await isRootAdmin(env,userId)) return {ok:true,admin:true};
  const balance=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(String(userId)).first();
  if(!balance) return {ok:false,reason:"account"};
  if(Number(balance.zp_balance||0)<amount) return {ok:false,reason:"balance",balance:Number(balance.zp_balance||0)};
  const result=await env.DB.batch([
    env.DB.prepare("UPDATE users SET zp_balance=zp_balance-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND zp_balance>=?").bind(amount,String(userId),amount),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after,details) SELECT ?,'debit',?,?,?,?,'SYSTEM',zp_balance,? FROM users WHERE telegram_id=? AND changes()=1").bind(String(userId),amount,category,String(ref),key,category,String(userId))
  ]);
  return result[0]?.meta?.changes&&result[1]?.meta?.changes?{ok:true}:{ok:false,reason:"balance"};
}
async function refund(env,userId,amount,key,ref) {
  if(await isRootAdmin(env,userId)) return;
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO zerynx_stalker_refunds(refund_key,telegram_id,amount,reference_id) VALUES(?,?,?,?)").bind(key,String(userId),amount,String(ref)),
    env.DB.prepare("UPDATE users SET zp_balance=zp_balance+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND changes()=1").bind(amount,String(userId)),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after,details) SELECT ?,'credit',?,'stalker_refund',?,?,'SYSTEM',zp_balance,'automatic refund' FROM users WHERE telegram_id=? AND changes()=1").bind(String(userId),amount,String(ref),key,String(userId))
  ]);
}
async function beginInput(env,chatId,userId) {
  await env.BOT_STATE.put("STALKER_SESSION:"+userId,JSON.stringify({type:"handle",chat_id:String(chatId),created_at:Date.now()}),{expirationTtl:SESSION_TTL});
  const rootAdmin=await isRootAdmin(env,userId);
  const costs=rootAdmin?"هزینه ادمین اصلی: <b>رایگان</b>":"هزینه بررسی: <b>"+fmt(SEARCH_COST)+" ZP</b>\\nهزینه گزارش کامل: <b>"+fmt(DETAILS_COST)+" ZP</b>";
  await send(env,chatId,"🔎 <b>ZERYNX STALKER</b>\\n\\nیک نام کاربری عمومی GitHub را وارد کن. فقط یک درخواست به API رسمی GitHub ارسال می‌شود؛ هیچ اسکن شبکه، بررسی دامنه/IP، جست‌وجوی گوگل یا جمع‌آوری اطلاعات خصوصی انجام نمی‌شود.\\n\\n"+costs+"\\n\\nبرای لغو، /cancel را بفرست.");
}
async function lookupPublicGithubProfile(handle) {
  const response=await fetch("https://api.github.com/users/"+encodeURIComponent(handle),{
    method:"GET",
    headers:{
      "accept":"application/vnd.github+json",
      "user-agent":"ZERYNX-STALKER (https://github.com/ZerynxIT/zerynx-bot-platform)"
    },
    signal:AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    redirect:"error"
  });
  if(response.status===404) throw new Error("این نام کاربری در GitHub پیدا نشد.");
  if(response.status===403||response.status===429) throw new Error("GitHub موقتاً درخواست را محدود کرده است؛ کمی بعد دوباره تلاش کن.");
  if(!response.ok) throw new Error("GitHub API پاسخ موفق نداد (HTTP "+response.status+").");
  const user=await response.json();
  return {
    username:user.login,
    display_name:user.name||null,
    public_repositories:Number(user.public_repos||0),
    followers:Number(user.followers||0),
    following:Number(user.following||0),
    account_created:user.created_at||null,
    profile_url:user.html_url
  };
}
async function executeSearch(env,chatId,userId,handle) {
  const id=crypto.randomUUID();
  const cooldownKey="STALKER_COOLDOWN:"+userId;
  const previous=await env.BOT_STATE.get(cooldownKey).catch(()=>null);
  if(previous){await send(env,chatId,"⏳ برای کاهش فشار روی سرویس عمومی، بین بررسی‌ها حداقل ۳۰ ثانیه فاصله لازم است.");return;}
  await env.BOT_STATE.put(cooldownKey,"1",{expirationTtl:USER_COOLDOWN_SECONDS});
  const paid=await charge(env,userId,SEARCH_COST,"stalker:search:"+id,"stalker_search",id);
  if(!paid.ok){await send(env,chatId,paid.reason==="account"?"حساب کاربری پیدا نشد. ابتدا /start را بزن.":"💎 موجودی کافی نیست.\\nموجودی فعلی: "+fmt(paid.balance)+" ZP");return;}
  const rootAdmin=await isRootAdmin(env,userId);
  let progressMessage=null;
  const started=Date.now();
  try {
    const progressText="🕵️ <b>ZERYNX STALKER</b>\\n\\n⏳ در حال دریافت یک پروفایل عمومی از API رسمی GitHub...";
    progressMessage=await send(env,chatId,progressText);
    const profile=await lookupPublicGithubProfile(handle);
    const summary={sources_total:1,sources_ok:1,sources_failed:0,results:[{source:"GitHub Official Public Users API",status:"ok",checked_at:new Date().toISOString(),data:profile}]};
    let details=JSON.stringify(summary);
    if(details.length>MAX_RESULT_CHARS) details=details.slice(0,MAX_RESULT_CHARS);
    await env.DB.prepare("INSERT INTO zerynx_stalker_reports(report_id,telegram_id,search_type,query,status,summary_json,details_json,expires_at) VALUES(?,?,? ,?,'completed',?,?,?)")
      .bind(id,String(userId),"handle",handle,JSON.stringify({sources_total:1,sources_ok:1,sources_failed:0}),details,Math.floor(Date.now()/1000)+REPORT_TTL_DAYS*86400).run();
    const elapsed=Math.max(1,Math.round((Date.now()-started)/1000));
    const text="✅ <b>بررسی پروفایل عمومی تکمیل شد</b>\\n\\nنام کاربری: <b>"+esc(profile.username)+"</b>\\nنام نمایشی: <b>"+esc(profile.display_name||"ثبت نشده")+"</b>\\nمخازن عمومی: <b>"+fmt(profile.public_repositories)+"</b>\\nدنبال‌کنندگان: <b>"+fmt(profile.followers)+"</b>\\nدنبال‌شوندگان: <b>"+fmt(profile.following)+"</b>\\nتاریخ ایجاد حساب: <code>"+esc(profile.account_created||"نامشخص")+"</code>\\n<a href=\""+esc(profile.profile_url)+"\">مشاهده پروفایل عمومی در GitHub</a>\\n\\nزمان پاسخ: "+elapsed+" ثانیه\\n"+(rootAdmin?"هزینه ادمین اصلی: رایگان":"هزینه بررسی: "+fmt(SEARCH_COST)+" ZP")+"\\nشناسه گزارش: <code>"+id+"</code>\\n\\nاین گزارش فقط شامل داده‌های عمومی بازگردانده‌شده توسط API رسمی GitHub است.";
    const detailText=rootAdmin?"📂 مشاهده گزارش کامل · رایگان":"📂 مشاهده گزارش کامل · "+fmt(DETAILS_COST)+" ZP";
    const markup=kb([[[detailText,"stalker:details:"+id,"success"]],[["🔎 بررسی نام کاربری دیگر","stalker:start:handle"],["🏠 منوی اصلی","menu:home"]]]);
    if(progressMessage?.message_id) await tg(env,"editMessageText",{chat_id:chatId,message_id:progressMessage.message_id,text,parse_mode:"HTML",reply_markup:markup});
    else await send(env,chatId,text,markup);
  } catch(error) {
    await refund(env,userId,SEARCH_COST,"stalker:refund:"+id,id);
    console.error("ZERYNX_STALKER_PUBLIC_PROFILE_FAILURE",JSON.stringify({report_id:id,error:String(error?.message||error).slice(0,180)}));
    const failure="❌ دریافت پروفایل انجام نشد و هزینه به کیف پول برگشت.\\nعلت: "+esc(String(error?.message||error).slice(0,180))+"\\nکد پیگیری: <code>"+id+"</code>";
    if(progressMessage?.message_id) await tg(env,"editMessageText",{chat_id:chatId,message_id:progressMessage.message_id,text:failure,parse_mode:"HTML"});
    else await send(env,chatId,failure);
  }
}
function safeHtmlChunks(value,max=2600) {
  const chunks=[];let current="";
  for(const char of String(value??"")){
    const safe=esc(char);
    if(current.length+safe.length>max){chunks.push(current);current="";}
    current+=safe;
  }
  if(current)chunks.push(current);
  return chunks;
}
async function showDetails(env,q,id) {
  const userId=String(q.from.id);
  const row=await env.DB.prepare("SELECT search_type,query,details_json,expires_at FROM zerynx_stalker_reports WHERE report_id=? AND telegram_id=? AND status='completed'").bind(id,userId).first();
  if(!row||row.search_type!=="handle"||Number(row.expires_at)<Math.floor(Date.now()/1000)){await answer(env,q,"گزارش پیدا نشد یا منقضی شده است.",true);return;}
  const rootAdmin=await isRootAdmin(env,userId);
  const paid=await charge(env,userId,DETAILS_COST,"stalker:details:"+id,"stalker_details",id);
  if(!paid.ok){await answer(env,q,"موجودی ZP برای مشاهده جزئیات کافی نیست.",true);return;}
  let data;try{data=JSON.parse(row.details_json);}catch{data={results:[]};}
  const chatId=q.message.chat.id;
  const header="📂 <b>گزارش کامل STALKER</b>\\nنام کاربری: <code>"+esc(row.query)+"</code>\\nهزینه: "+(rootAdmin?"رایگان برای ادمین اصلی":fmt(DETAILS_COST)+" ZP");
  try {
    await send(env,chatId,header);
    for(const item of data.results||[]){
      await send(env,chatId,"<b>"+esc(item.source)+"</b> · 🟢 موفق");
      for(const chunk of safeHtmlChunks(JSON.stringify(item.data,null,2),2400)) await send(env,chatId,"<pre>"+chunk+"</pre>");
    }
    await send(env,chatId,"✅ پایان گزارش",kb([[["🔎 بررسی نام کاربری دیگر","menu:stalker"],["🏠 منوی اصلی","menu:home"]]]));
  } catch(error) {
    await refund(env,userId,DETAILS_COST,"stalker:details-refund:"+id,id);
    console.error("ZERYNX_STALKER_DETAILS_DELIVERY_FAILURE",JSON.stringify({report_id:id,error:String(error?.message||error).slice(0,180)}));
    await answer(env,q,"ارسال گزارش ناموفق بود؛ هزینه به کیف پول برگشت.",true);
  }
}
export async function handleStalkerUpdate(update,env) {
  if(!await featureOn(env)) return false;
  const q=update?.callback_query;
  if(q?.message?.chat?.type==="private"&&String(q.data||"")==="menu:stalker"){
    await answer(env,q,"منوی STALKER");
    await edit(env,q,"🕵️ <b>ZERYNX STALKER</b>\\n\\nابزار سبک دریافت اطلاعات عمومی پروفایل از API رسمی GitHub.\\n\\nهیچ اسکن شبکه یا دامنه، Google Dorking، خزش وب‌سایت یا جمع‌آوری داده خصوصی انجام نمی‌شود.",kb([[["👤 بررسی پروفایل عمومی GitHub","stalker:start:handle","success"]],[["🏠 منوی اصلی","menu:home"]]]));
    return true;
  }
  if(q?.message?.chat?.type==="private"&&String(q.data||"").startsWith("stalker:")){
    const parts=String(q.data).split(":");
    if(parts[1]==="start"&&parts[2]==="handle"){await answer(env,q);await beginInput(env,q.message.chat.id,q.from.id);return true;}
    if(parts[1]==="details"&&parts[2]){await answer(env,q,"در حال بازکردن گزارش...");await showDetails(env,q,parts[2]);return true;}
    if(parts[1]==="home"){await answer(env,q,"لغو شد.");await edit(env,q,"جست‌وجو لغو شد.",kb([[["بازگشت به STALKER","menu:stalker"]],[["منوی اصلی","menu:home"]]]));return true;}
  }
  const message=update?.message;
  if(message?.chat?.type==="private"&&message.from?.id&&typeof message.text==="string"){
    const uid=String(message.from.id),raw=await env.BOT_STATE.get("STALKER_SESSION:"+uid).catch(()=>null);
    if(raw){
      if(message.text.trim()==="/cancel"){await env.BOT_STATE.delete("STALKER_SESSION:"+uid);await send(env,message.chat.id,"جست‌وجو لغو شد.");return true;}
      let session;try{session=JSON.parse(raw);}catch{session=null;}
      await env.BOT_STATE.delete("STALKER_SESSION:"+uid);
      if(session?.type==="handle"){
        const handle=validHandle(message.text);
        if(!handle){await send(env,message.chat.id,"❌ نام کاربری معتبر GitHub وارد کن.");return true;}
        await executeSearch(env,message.chat.id,uid,handle);
        return true;
      }
    }
  }
  return false;
}
