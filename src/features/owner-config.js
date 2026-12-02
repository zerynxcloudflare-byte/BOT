import { createAdminVlessService } from "./vpn-service.js";
import { reserveDailyConfig, releaseDailyConfig, DEFAULT_DAILY_CONFIG_LIMIT } from "../platform/config-capacity.js";
import { telegramApiRequest } from "../platform/retry.js";

const PREFIX="OWNER_CONFIG_WIZARD:";
const now=()=>Math.floor(Date.now()/1000);
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
async function isOwner(env,id){const owner=await env.BOT_STATE?.get("ADMIN_ID").catch(()=>null);return Boolean(owner&&String(owner)===String(id));}
async function tg(env,method,payload){if(!env.BOT_TOKEN)throw new Error("BOT_TOKEN missing");return telegramApiRequest(env.BOT_TOKEN,method,payload);}
async function answer(env,q,text,alert=false){try{await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text,show_alert:alert});}catch{}}
async function send(env,chatId,text,extra={}){return tg(env,"sendMessage",{chat_id:chatId,text,...extra});}
async function edit(env,chatId,messageId,text){if(!messageId)return;try{await tg(env,"editMessageText",{chat_id:chatId,message_id:messageId,text});}catch{}}
async function state(env,id){const raw=await env.BOT_STATE?.get(PREFIX+id).catch(()=>null);if(!raw)return null;try{return JSON.parse(raw);}catch{return null;}}
async function save(env,id,value){await env.BOT_STATE.put(PREFIX+id,JSON.stringify(value),{expirationTtl:900});}
async function clear(env,id){await env.BOT_STATE?.delete(PREFIX+id).catch(()=>{});}
async function paused(env){
  const [enabled,control,raw]=await Promise.all([
    env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='vpn_enabled'").first(),
    env.DB.prepare("SELECT enabled,paused_until,auto_paused_until FROM zerynx_vpn_control WHERE id=1").first(),
    env.BOT_STATE?.get("SYSTEM_PRESSURE")
  ]);
  let pressure=null;try{pressure=JSON.parse(raw||"null");}catch{}
  return enabled?.value==="0"||Number(control?.enabled??1)!==1||Number(control?.paused_until||0)>now()||(pressure&&pressure.level==="critical"&&Number(pressure.until||0)>now());
}
async function begin(env,q,chatId,id){
  if(!await isOwner(env,id)){await answer(env,q,"فقط مدیر اصلی مجاز است.",true);return true;}
  if(q.message?.chat?.type!=="private"){await answer(env,q,"این فرم فقط در گفت‌وگوی خصوصی است.",true);return true;}
  await save(env,id,{step:"name",days:2,quotaGB:0});
  await answer(env,q,"فرم خصوصی مدیر اصلی باز شد.");
  await send(env,chatId,"🔐 <b>ساخت مجموعه خصوصی مدیر اصلی</b>\n\nنام دلخواه را بفرست؛ پیشوند <b>ZERYNX </b> خودکار اضافه می‌شود.\nاین مجموعه فقط برای حساب خود مدیر اصلی ساخته می‌شود.\nلغو: /cancel",{parse_mode:"HTML"});
  return true;
}
async function showDays(env,chatId,id,s){
  s.step="days";await save(env,id,s);
  await send(env,chatId,"⏱ <b>مدت اعتبار را انتخاب کن</b>",{parse_mode:"HTML",reply_markup:{inline_keyboard:[
    [{text:"۴۸ ساعت · پیش‌فرض",callback_data:"ownerconfig:days:2",style:"success"}],
    [{text:"۱ روز",callback_data:"ownerconfig:days:1",style:"primary"},{text:"۷ روز",callback_data:"ownerconfig:days:7",style:"primary"}],
    [{text:"۳۰ روز",callback_data:"ownerconfig:days:30",style:"primary"},{text:"بدون انقضا",callback_data:"ownerconfig:days:0",style:"primary"}],
    [{text:"لغو",callback_data:"ownerconfig:cancel",style:"danger"}]
  ]}});
}
async function showQuota(env,chatId,id,s){
  s.step="quota";await save(env,id,s);
  const panel=Boolean(env.PANEL_API_URL&&env.PANEL_ADMIN_USERNAME&&env.PANEL_ADMIN_PASSWORD);
  await send(env,chatId,panel?"🌐 <b>حجم مجموعه را انتخاب کن</b>":"🌐 <b>حجم مجموعه</b>\n\nWorker-native بایت مصرفی را اندازه‌گیری نمی‌کند؛ انتخاب قابل اعمال فقط بدون سهمیه حجمی است.",{parse_mode:"HTML",reply_markup:{inline_keyboard:panel?[
    [{text:"بدون سهمیه حجمی",callback_data:"ownerconfig:quota:0",style:"success"}],
    [{text:"۱۰ GB",callback_data:"ownerconfig:quota:10"},{text:"۵۰ GB",callback_data:"ownerconfig:quota:50"}],
    [{text:"۱۰۰ GB",callback_data:"ownerconfig:quota:100"}],
    [{text:"لغو",callback_data:"ownerconfig:cancel",style:"danger"}]
  ]:[
    [{text:"بدون سهمیه حجمی",callback_data:"ownerconfig:quota:0",style:"success"}],
    [{text:"لغو",callback_data:"ownerconfig:cancel",style:"danger"}]
  ]}});
}
async function confirm(env,chatId,id,s){
  s.step="confirm";await save(env,id,s);
  const expiry=s.days===0?"بدون انقضا":s.days+" روز";
  await send(env,chatId,"🧾 <b>تأیید مجموعه خصوصی</b>\n\nنام: <b>"+esc(s.name)+"</b>\nتعداد: <b>۱۰ کانفیگ</b>\nWorker-native: ۵ VLESS + ۵ Trojan؛ در صورت خرابی یک موتور، ۱۰ کانفیگ از موتور سالم ساخته می‌شود.\nاعتبار: <b>"+expiry+"</b>\nحجم: <b>"+(s.quotaGB? s.quotaGB+" GB":"بدون سهمیه حجمی")+"</b>\n\nاین مجموعه فقط برای مدیر اصلی ساخته می‌شود و لینک اشتراک ۱۰ کانفیگی دارد.",{parse_mode:"HTML",reply_markup:{inline_keyboard:[
    [{text:"✅ تأیید و ساخت",callback_data:"ownerconfig:confirm",style:"success"}],
    [{text:"تغییر مدت",callback_data:"ownerconfig:back:days"},{text:"تغییر حجم",callback_data:"ownerconfig:back:quota"}],
    [{text:"لغو",callback_data:"ownerconfig:cancel",style:"danger"}]
  ]}});
}
async function create(env,q,chatId,id,s){
  if(!await isOwner(env,id)){await clear(env,id);await answer(env,q,"فقط مدیر اصلی مجاز است.",true);return true;}
  if(s.step!=="confirm"){await answer(env,q,"فرم ناقص یا منقضی است.",true);return true;}
  if(await paused(env)){await answer(env,q,"توزیع به‌دلیل توقف مدیر یا محافظت Worker متوقف است.",true);return true;}
  const existing=await env.DB.prepare("SELECT status,expires_at FROM zerynx_vpn_services WHERE telegram_id=?").bind(id).first();
  if(existing?.status==="active"&&(Number(existing.expires_at)===0||Number(existing.expires_at)>now())){
    await answer(env,q,"مجموعه فعال قبلی هنوز منقضی نشده است.",true);
    await send(env,chatId,"⚠️ تا پایان اعتبار مجموعه فعلی، مجموعه جدید ساخته نمی‌شود.");return true;
  }
  const capRow=await env.DB.prepare("SELECT daily_limit FROM zerynx_config_capacity WHERE id=1").first();
  const day=new Date().toISOString().slice(0,10),key="owner:"+id+":"+q.id;
  let reservation;
  try{reservation=await reserveDailyConfig(env.DB,day,key,Number(capRow?.daily_limit||DEFAULT_DAILY_CONFIG_LIMIT));}
  catch(error){console.error("ZERYNX_OWNER_CONFIG_CAPACITY",String(error?.message||error).slice(0,160));await answer(env,q,"محافظ ظرفیت در دسترس نیست؛ ساخت انجام نشد.",true);return true;}
  if(!reservation.allowed){
    const reset=Math.floor(Date.now()/86400000+1)*86400;
    await env.DB.prepare("UPDATE zerynx_vpn_control SET auto_paused_until=MAX(auto_paused_until,?),updated_at=? WHERE id=1").bind(reset,now()).run().catch(()=>{});
    await env.BOT_STATE?.put("SYSTEM_PRESSURE",JSON.stringify({level:"high",reason:"config_daily_cap",until:reset,at:now()}),{expirationTtl:Math.max(60,reset-now())}).catch(()=>{});
    await answer(env,q,"سقف روزانه تکمیل شد؛ تا ریست UTC متوقف شد.",true);return true;
  }
  const progress=await send(env,chatId,"⏳ مرحله ۱/۳ · رزرو ظرفیت و آماده‌سازی موتور...");
  let service=null;
  try{
    await answer(env,q,"در حال ساخت مجموعه ۱۰ کانفیگی...");
    await edit(env,chatId,progress?.message_id,"⏳ مرحله ۲/۳ · تولید و ثبت ۱۰ کانفیگ...");
    service=await createAdminVlessService(env,id,s.days,s.quotaGB,0,{configCount:10,name:s.name});
    if(!Array.isArray(service.configs)||service.configs.length!==10||!service.subscriptionUrl)throw new Error("Ten configs or private subscription URL missing");
    const a=service.configs.slice(0,5).map((x,i)=>"<b>"+(i+1)+".</b> <code>"+esc(x)+"</code>").join("\n\n");
    const b=service.configs.slice(5).map((x,i)=>"<b>"+(i+6)+".</b> <code>"+esc(x)+"</code>").join("\n\n");
    await send(env,chatId,"🔐 <b>"+esc(s.name)+" · کانفیگ‌های ۱ تا ۵</b>\n\n"+a,{parse_mode:"HTML"});
    await send(env,chatId,"🔐 <b>"+esc(s.name)+" · کانفیگ‌های ۶ تا ۱۰</b>\n\n"+b,{parse_mode:"HTML"});
    await send(env,chatId,"🔗 <b>لینک اشتراک خصوصی ۱۰ کانفیگی</b>\n<code>"+esc(service.subscriptionUrl)+"</code>\n\n⏱ اعتبار: "+(s.days===0?"بدون انقضا":s.days+" روز")+"\n🌐 حجم: "+(s.quotaGB?s.quotaGB+" GB":"بدون سهمیه حجمی") ,{parse_mode:"HTML",disable_web_page_preview:true});
    await env.DB.prepare("INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)").bind(id,"owner_private_config_created",id,JSON.stringify({name:s.name,count:10,days:s.days,quotaGB:s.quotaGB})).run().catch(()=>{});
    await edit(env,chatId,progress?.message_id,"✅ مرحله ۳/۳ · هر ۱۰ کانفیگ و لینک خصوصی ارسال شد.");
    await clear(env,id);return true;
  }catch(error){
    if(service&&!service.alreadyActive)await (await import("./vpn-service.js")).disableVpnService(env,id).catch(()=>false);
    await releaseDailyConfig(env.DB,key).catch(()=>{});
    await clear(env,id);
    await edit(env,chatId,progress?.message_id,"❌ ساخت کامل نشد؛ سرویس نیمه‌کاره غیرفعال و سهمیه آزاد شد.");
    console.error("ZERYNX_OWNER_CONFIG_FAILED",String(error?.message||error).slice(0,220));
    await send(env,chatId,"❌ ساخت مجموعه کامل نشد. VLESS_HOST، BOT_STATE و در حالت VLESS مقدار VLESS_SECRET را بررسی کن.");
    return true;
  }
}
export async function handleOwnerConfigUpdate(update,env){
  const q=update?.callback_query;
  if(q&&(q.data==="zadmin:worker_status"||q.data==="zadmin:worker_emergency"||q.data==="zadmin:worker_recover")){
    const id=String(q.from?.id||""),chatId=q.message?.chat?.id;
    if(!await isOwner(env,id)){await answer(env,q,"فقط مدیر اصلی مجاز است.",true);return true;}
    const currentRaw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
    let current=null;try{current=JSON.parse(currentRaw||"null");}catch{}
    if(q.data==="zadmin:worker_status"){
      await answer(env,q,"وضعیت Worker");
      await send(env,chatId,"🛡 <b>وضعیت محافظ Worker</b>\n\nحالت: <b>"+esc(current?.level||"normal")+"</b>\nعلت: "+esc(current?.reason||"بدون هشدار")+"\nاعتبار هشدار تا: "+(current?.until?new Date(current.until*1000).toLocaleString("fa-IR"):"—")+"\n\nحالت اضطراری فقط اتصال‌های جدید را می‌بندد؛ اتصال‌های برقرارشده را به‌صورت اجباری قطع نمی‌کند.",{parse_mode:"HTML"});
      return true;
    }
    if(q.data==="zadmin:worker_emergency"){
      const until=now()+300,at=now();
      await env.BOT_STATE?.put("SYSTEM_PRESSURE",JSON.stringify({level:"critical",reason:"owner_manual_worker_death",until,at,details:{actor:id}}),{expirationTtl:Math.max(60,until-at)});
      await env.BOT_STATE?.put("AUTO_AI_PAUSE_UNTIL",String(until),{expirationTtl:Math.max(60,until-at)}).catch(()=>{});
      await env.DB.prepare("UPDATE zerynx_vpn_control SET auto_paused_until=MAX(auto_paused_until,?),updated_at=? WHERE id=1").bind(until,at).run();
      await answer(env,q,"حالت محافظت اضطراری فعال شد.");
      await send(env,chatId,"🔴 <b>حالت WORKER DEATH فعال شد.</b>\n\nساخت و توزیع کانفیگ جدید و شروع اتصال‌های پروکسی جدید متوقف شد. اتصال‌های فعال را به‌زور قطع نمی‌کنیم. برای بازگشت، دکمه بازیابی را بزن.",{parse_mode:"HTML"});
      return true;
    }
    await env.BOT_STATE?.delete("SYSTEM_PRESSURE").catch(()=>{});
    await env.BOT_STATE?.delete("AUTO_AI_PAUSE_UNTIL").catch(()=>{});
    await env.DB.prepare("UPDATE zerynx_vpn_control SET auto_paused_until=0,updated_at=? WHERE id=1").bind(now()).run();
    await answer(env,q,"حالت اضطراری آزاد شد.");
    await send(env,chatId,"🟢 حالت اضطراری آزاد شد. توقف دستی مدیر و سقف روزانه همچنان جداگانه اعمال می‌شوند.");
    return true;
  }
  if(q){
    const data=String(q.data||""),id=String(q.from?.id||""),chatId=q.message?.chat?.id;
    if(data==="zadmin:ownerconfig")return begin(env,q,chatId,id);
    if(data.startsWith("ownerconfig:")){
      if(q.message?.chat?.type!=="private"){await answer(env,q,"فقط در گفت‌وگوی خصوصی.",true);return true;}
      if(!await isOwner(env,id)){await answer(env,q,"فقط مدیر اصلی مجاز است.",true);return true;}
      const s=await state(env,id);if(!s){await answer(env,q,"فرم منقضی شده؛ دوباره شروع کن.",true);return true;}
      if(data==="ownerconfig:cancel"){await clear(env,id);await answer(env,q,"لغو شد.");return true;}
      if(data.startsWith("ownerconfig:days:")){
        if(s.step!=="days"){await answer(env,q,"مرحله نامعتبر است.",true);return true;}
        const n=Number(data.split(":")[2]);if(![0,1,2,7,30].includes(n)){await answer(env,q,"مدت نامعتبر است.",true);return true;}
        await showQuota(env,chatId,id,{...s,days:n});await answer(env,q,"مدت ثبت شد.");return true;
      }
      if(data.startsWith("ownerconfig:quota:")){
        if(s.step!=="quota"){await answer(env,q,"مرحله نامعتبر است.",true);return true;}
        const n=Number(data.split(":")[2]);if(![0,10,50,100].includes(n)||(!(env.PANEL_API_URL&&env.PANEL_ADMIN_USERNAME&&env.PANEL_ADMIN_PASSWORD)&&n!==0)){await answer(env,q,"این حجم در حالت Worker-native پشتیبانی نمی‌شود.",true);return true;}
        await confirm(env,chatId,id,{...s,quotaGB:n});await answer(env,q,"حجم ثبت شد.");return true;
      }
      if(data==="ownerconfig:back:days"){await showDays(env,chatId,id,s);await answer(env,q,"مدت اعتبار");return true;}
      if(data==="ownerconfig:back:quota"){await showQuota(env,chatId,id,s);await answer(env,q,"حجم");return true;}
      if(data==="ownerconfig:confirm")return create(env,q,chatId,id,s);
      await answer(env,q,"عملیات نامعتبر است.",true);return true;
    }
  }
  const m=update?.message;if(!m||m.chat?.type!=="private")return false;
  const id=String(m.from?.id||""),chatId=m.chat.id,s=await state(env,id);if(!s)return false;
  if(!await isOwner(env,id)){await clear(env,id);return true;}
  const value=String(m.text||"").trim();
  if(value==="/cancel"){await clear(env,id);await send(env,chatId,"فرم ساخت مجموعه لغو شد.");return true;}
  if(s.step!=="name")return false;
  const clean=value.replace(/^ZERYNX\s+/i,"").replace(/[\r\n{}]/g," ").trim().slice(0,50);
  if(clean.length<2){await send(env,chatId,"نام باید دست‌کم ۲ نویسه باشد؛ دوباره بفرست یا /cancel.");return true;}
  await showDays(env,chatId,id,{...s,name:"ZERYNX "+clean});return true;
}
