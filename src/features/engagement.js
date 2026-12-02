import { telegramApiRequest } from "../platform/retry.js";

const FEATURES = {
  ai:"Cyber AI",wallet:"کیف پول",daily_reward:"جایزه روزانه",shop:"فروشگاه",config:"کانفیگ",
  vpn:"موتور VPN",proxy:"پروکسی رایگان",mines:"بازی مین",ranking:"رتبه‌بندی",articles:"مقاله‌ها",
  challenges:"چالش‌ها",referral:"دعوت دوستان",qr:"QR",speed:"تست سرعت",support:"پشتیبانی",
  missions:"مأموریت‌ها",profile:"پروفایل"
};
const MISSIONS = [
  {key:"messages_3",title:"سه پیام در ربات بفرست",target:3,reward:5000},
  {key:"mines_1",title:"یک دور بازی مین را تمام کن",target:1,reward:10000},
  {key:"invite_1",title:"یک دوست را دعوت و عضو کانال‌ها کن",target:1,reward:25000}
];
const html = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function tg(env,method,payload={}) {
  if(!env.BOT_TOKEN) throw new Error("BOT_TOKEN missing");
  return telegramApiRequest(env.BOT_TOKEN,method,payload);
}
async function send(env,chatId,text,extra={}) {
  return tg(env,"sendMessage",{chat_id:chatId,text,...extra});
}
async function isAdmin(env,id) {
  const root=await env.BOT_STATE?.get("ADMIN_ID");
  if(root&&String(root)===String(id))return true;
  const row=await env.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1").bind(String(id)).first().catch(()=>null);
  return ["superadmin","admin"].includes(row?.role);
}
export async function featureEnabled(env,key) {
  if(key==="stalker") return false;
  const row=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key=?").bind(key).first().catch(()=>null);
  return row?Number(row.enabled)===1:true;
}
function messageFeature(text,mode) {
  if(mode==="ai")return "ai";
  const command=String(text||"").trim().split(/\s+/)[0].toLowerCase();
  return ({"/wallet":"wallet","/balance":"wallet","/daily":"daily_reward","/shop":"shop","/mines":"mines","/top":"ranking","/score":"ranking","/top_week":"ranking","/config":"config","/referral":"referral","/qr":"qr","/speed":"speed","/support":"support","/profile":"profile","/missions":"missions"})[command]||null;
}
function callbackFeature(data) {
  const d=String(data||"");
  const map=[["menu:ai","ai"],["menu:daily","daily_reward"],["menu:balance","wallet"],["menu:transfer","wallet"],["menu:leaderboard","ranking"],["menu:mines","mines"],["menu:score","ranking"],["menu:support","support"],["menu:website","support"],["menu:shop","shop"],["menu:proxy","proxy"],["menu:articles","articles"],["menu:challenges","challenges"],["menu:config","config"],["config:buy","config"],["menu:referral","referral"],["menu:qr","qr"],["menu:speed","speed"],["menu:missions","missions"],["menu:profile","profile"],["cmd:top_week","ranking"]];
  for(const [prefix,key] of map)if(d===prefix||d.startsWith(prefix+":"))return key;
  if(d.startsWith("mine:")||d==="mine:new")return "mines";
  if(d.startsWith("zerynx:proxy:")||d.startsWith("z36:proxy"))return "proxy";
  if(d.startsWith("mission:"))return "missions";
  return null;
}
async function showMissions(env,chatId,userId) {
  const day=new Date().toISOString().slice(0,10);
  const [result,activity]=await Promise.all([
    env.DB.prepare("SELECT mission_key,progress,claimed_at FROM zerynx_mission_progress WHERE telegram_id=? AND mission_date=?").bind(String(userId),day).all(),
    env.DB.prepare("SELECT messages FROM zerynx_user_activity WHERE telegram_id=? AND activity_date=?").bind(String(userId),day).first()
  ]);
  const progress=new Map((result.results||[]).map(row=>[row.mission_key,row]));
  const buttons=[];
  const body=MISSIONS.map(m=>{
    const p=progress.get(m.key),rawProgress=m.key==="messages_3"?Number(activity?.messages||0):Number(p?.progress||0),n=Math.min(m.target,rawProgress),claimed=Boolean(p?.claimed_at);
    if(n>=m.target&&!claimed)buttons.push([{text:"🎁 دریافت "+m.reward.toLocaleString("en-US")+" ZP · "+m.title,callback_data:"mission:claim:"+m.key,style:"success"}]);
    return (claimed?"✅":n>=m.target?"🎁":"▫️")+" "+html(m.title)+"\n   پیشرفت: "+n+"/"+m.target+" · پاداش: "+m.reward.toLocaleString("en-US")+" ZP";
  }).join("\n\n");
  buttons.push([{text:"🔄 به‌روزرسانی",callback_data:"menu:missions",style:"primary"},{text:"🏠 منوی اصلی",callback_data:"menu:home",style:"primary"}]);
  await send(env,chatId,"🎯 <b>مأموریت‌های روزانه</b>\n\n"+body+"\n\nپیشرفت هر روز بازنشانی می‌شود؛ پاداش هر مأموریت فقط یک‌بار قابل دریافت است.",{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}
async function claimMission(env,q,key) {
  const mission=MISSIONS.find(x=>x.key===key),uid=String(q.from.id),day=new Date().toISOString().slice(0,10);
  if(!mission){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"مأموریت نامعتبر است.",show_alert:true});return;}
  const ref="mission:"+day+":"+uid+":"+key;
  if(key==="messages_3"){
    const activity=await env.DB.prepare("SELECT messages FROM zerynx_user_activity WHERE telegram_id=? AND activity_date=?").bind(uid,day).first();
    await env.DB.prepare("INSERT INTO zerynx_mission_progress(telegram_id,mission_date,mission_key,progress) VALUES(?,?,?,?) ON CONFLICT(telegram_id,mission_date,mission_key) DO UPDATE SET progress=MAX(progress,excluded.progress),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(uid,day,key,Number(activity?.messages||0)).run();
  }
  const results=await env.DB.batch([
    env.DB.prepare("UPDATE zerynx_mission_progress SET claimed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND mission_date=? AND mission_key=? AND progress>=? AND claimed_at IS NULL").bind(uid,day,key,mission.target),
    env.DB.prepare("UPDATE users SET zp_balance=zp_balance+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND changes()=1").bind(mission.reward,uid),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after) SELECT ?,'credit',?,'daily_mission',?,?, 'SYSTEM',zp_balance FROM users WHERE telegram_id=? AND changes()=1").bind(uid,mission.reward,key,ref,uid),
    env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM',?,?,'mission_reward',? WHERE changes()=1").bind(uid,mission.reward,ref)
  ]);
  const ok=Boolean(results[0]?.meta?.changes&&results[1]?.meta?.changes);
  await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:ok?"پاداش به کیف پول اضافه شد!":"مأموریت کامل نشده یا پاداش قبلاً دریافت شده است.",show_alert:!ok});
  await showMissions(env,q.message.chat.id,uid);
}
async function showProfile(env,chatId,userId,user) {
  const [u,a,r,rank]=await Promise.all([
    env.DB.prepare("SELECT telegram_id,username,first_name,zp_balance,points,wins,losses,games_played,created_at FROM users WHERE telegram_id=?").bind(String(userId)).first(),
    env.DB.prepare("SELECT COALESCE(SUM(messages),0) messages,COALESCE(SUM(ai_requests),0) ai FROM zerynx_user_activity WHERE telegram_id=? AND activity_date>=date('now','-6 days')").bind(String(userId)).first(),
    env.DB.prepare("SELECT COUNT(*) total,SUM(CASE WHEN status='rewarded' THEN 1 ELSE 0 END) rewarded FROM zerynx_referrals WHERE inviter_id=?").bind(String(userId)).first(),
    env.DB.prepare("SELECT COUNT(*) rank FROM (SELECT telegram_id,SUM(messages+ai_requests+mines_games*3) score FROM zerynx_user_activity WHERE activity_date>=date('now','-6 days') GROUP BY telegram_id HAVING score>(SELECT COALESCE(SUM(messages+ai_requests+mines_games*3),0) FROM zerynx_user_activity WHERE telegram_id=? AND activity_date>=date('now','-6 days')))").bind(String(userId)).first()
  ]);
  if(!u){await send(env,chatId,"برای ساخت پروفایل ابتدا /start را بزن.");return;}
  await send(env,chatId,"👤 <b>کارت پروفایل ZERYNX</b>\n\nنام: "+html(u.first_name||user?.first_name||"کاربر")+"\nشناسه: <code>"+u.telegram_id+"</code>\n💎 موجودی: <b>"+Number(u.zp_balance||0).toLocaleString("en-US")+" ZP</b>\n🎮 امتیاز: "+Number(u.points||0)+" · برد: "+Number(u.wins||0)+" · بازی: "+Number(u.games_played||0)+"\n📅 فعالیت ۷ روز اخیر: "+Number(a?.messages||0)+" پیام · "+Number(a?.ai||0)+" درخواست AI\n🔗 دعوت‌ها: "+Number(r?.rewarded||0)+" پاداش‌گرفته از "+Number(r?.total||0)+"\n🏅 رتبه فعالیت هفتگی: "+(Number(rank?.rank||0)+1),{parse_mode:"HTML",reply_markup:{inline_keyboard:[[{text:"🎯 مأموریت‌های روزانه",callback_data:"menu:missions",style:"success"},{text:"🏆 رتبه‌بندی هفتگی",callback_data:"cmd:top_week",style:"primary"}]]}});
}
async function weeklyLeaderboard(env,chatId) {
  const [active,invites]=await Promise.all([
    env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,SUM(a.messages+a.ai_requests+a.mines_games*3) score FROM zerynx_user_activity a JOIN users u ON u.telegram_id=a.telegram_id WHERE a.activity_date>=date('now','-6 days') GROUP BY u.telegram_id ORDER BY score DESC LIMIT 10").all(),
    env.DB.prepare("SELECT u.telegram_id,u.username,u.first_name,COUNT(*) total FROM zerynx_referrals r JOIN users u ON u.telegram_id=r.inviter_id WHERE r.status='rewarded' AND r.rewarded_at>=datetime('now','-7 days') GROUP BY u.telegram_id ORDER BY total DESC LIMIT 10").all()
  ]);
  const medals=["🥇","🥈","🥉"];
  const format=(rows,key,suffix)=>rows.length?rows.map((u,i)=>(medals[i]||String(i+1)+".")+" "+html(u.username?"@"+u.username:u.first_name||"کاربر")+" · "+Number(u[key]||0)+suffix).join("\n"):"هنوز داده کافی ثبت نشده است.";
  await send(env,chatId,"📆 <b>رتبه‌بندی هفتگی ZERYNX</b>\n\n🔥 <b>فعال‌ترین کاربران</b>\n"+format(active.results||[],"score"," امتیاز فعالیت")+"\n\n🔗 <b>بیشترین دعوت موفق</b>\n"+format(invites.results||[],"total"," دعوت موفق"),{parse_mode:"HTML"});
}
async function showFeaturePanel(env,chatId){
  const rows=await env.DB.prepare("SELECT feature_key,enabled FROM zerynx_feature_flags ORDER BY feature_key").all();
  const buttons=(rows.results||[]).filter(x=>x.feature_key!=="stalker").map(x=>[{text:(x.enabled?"🟢 ":"🔴 ")+(FEATURES[x.feature_key]||x.feature_key)+(x.enabled?" · روشن":" · خاموش"),callback_data:"feature:toggle:"+x.feature_key,style:x.enabled?"success":"danger"}]);
  buttons.push([{text:"🔄 تازه‌سازی",callback_data:"feature:panel",style:"primary"},{text:"⬅️ مرکز کنترل",callback_data:"admin:extended",style:"primary"}]);
  await send(env,chatId,"⚙️ <b>کنترل قابلیت‌های ZERYNX</b>\nبرای تغییر وضعیت هر بخش روی دکمه آن بزن.",{parse_mode:"HTML",reply_markup:{inline_keyboard:buttons}});
}
export async function handleEngagementUpdate(update,env) {
  const m=update?.message||update?.edited_message;
  const q=update?.callback_query;
  if(m?.from?.id&&m.chat?.type==="private"){
    const uid=String(m.from.id),text=String(m.text||"").trim();
    const mode=await env.BOT_STATE?.get("MODE:"+uid).catch(()=>null);
    const feature=messageFeature(text,mode);
    if(feature&&!await featureEnabled(env,feature)&&!(await isAdmin(env,uid))){await send(env,m.chat.id,"⏸️ این قابلیت فعلاً توسط مدیر غیرفعال شده است.");return true;}
    if(text==="/missions"){await showMissions(env,m.chat.id,uid);return true;}
    if(text==="/profile"){await showProfile(env,m.chat.id,uid,m.from);return true;}
    if(text==="/top_week"){await weeklyLeaderboard(env,m.chat.id);return true;}
    if(text==="/feature_status"&&await isAdmin(env,uid)){await showFeaturePanel(env,m.chat.id);return true;}
    const toggle=text.match(/^\/feature_toggle\s+([a-z_]+)\s+(on|off)$/i);
    if(toggle&&await isAdmin(env,uid)){
      const key=toggle[1].toLowerCase(),enabled=toggle[2].toLowerCase()==="on"?1:0;
      if(!Object.hasOwn(FEATURES,key)){await send(env,m.chat.id,"نام قابلیت نامعتبر است. فهرست: "+Object.keys(FEATURES).join(", "));return true;}
      await env.DB.prepare("INSERT INTO zerynx_feature_flags(feature_key,enabled,updated_by) VALUES(?,?,?) ON CONFLICT(feature_key) DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,enabled,uid).run();
      await env.DB.prepare("INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)").bind(uid,"feature_toggle",key,String(enabled)).run().catch(()=>{});
      await send(env,m.chat.id,(enabled?"✅ فعال شد: ":"⛔ غیرفعال شد: ")+FEATURES[key]);return true;
    }
  }
  if(q?.from?.id&&q.message?.chat?.id){
    const uid=String(q.from.id),data=String(q.data||""),feature=callbackFeature(data);
    const admin=await isAdmin(env,uid);
    if(data==="feature:panel"){
      if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id});await showFeaturePanel(env,q.message.chat.id);return true;
    }
    if(data.startsWith("feature:toggle:")){
      if(!(await isAdmin(env,uid))){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"دسترسی ادمین لازم است.",show_alert:true});return true;}
      const key=data.slice("feature:toggle:".length);
      if(!Object.hasOwn(FEATURES,key)){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"قابلیت نامعتبر است.",show_alert:true});return true;}
      const current=await env.DB.prepare("SELECT enabled FROM zerynx_feature_flags WHERE feature_key=?").bind(key).first();
      const enabled=Number(current?.enabled??1)===1?0:1;
      await env.DB.prepare("INSERT INTO zerynx_feature_flags(feature_key,enabled,updated_by) VALUES(?,?,?) ON CONFLICT(feature_key) DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,enabled,uid).run();
      await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:(enabled?"فعال شد: ":"غیرفعال شد: ")+FEATURES[key]});
      await showFeaturePanel(env,q.message.chat.id);return true;
    }
    if(!admin&&feature&&!await featureEnabled(env,feature)){await tg(env,"answerCallbackQuery",{callback_query_id:q.id,text:"این قابلیت فعلاً غیرفعال است.",show_alert:true});return true;}
    if(q.data==="menu:missions"){await tg(env,"answerCallbackQuery",{callback_query_id:q.id});await showMissions(env,q.message.chat.id,uid);return true;}
    if(q.data==="menu:profile"){await tg(env,"answerCallbackQuery",{callback_query_id:q.id});await showProfile(env,q.message.chat.id,uid,q.from);return true;}
    if(q.data==="cmd:top_week"){await tg(env,"answerCallbackQuery",{callback_query_id:q.id});await weeklyLeaderboard(env,q.message.chat.id);return true;}
    if(String(q.data||"").startsWith("mission:claim:")){await claimMission(env,q,String(q.data).slice("mission:claim:".length));return true;}
  }
  return false;
}
