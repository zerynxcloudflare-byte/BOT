import { createAdminVlessService, disableVpnService, setVpnServiceAccess } from "./vpn-service.js";

const STATE_TTL = 600;
const MAX_PAGE = 1000;

function esc(value="") {
  return String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
function buttonStyle(text,data) {
  const label=String(text||"");
  const callback=String(data||"");
  if (/(حذف|مسدودسازی|مسدود کردن|صفر کردن|توقف|خاموش|غیرفعال‌سازی|غیرفعال سازی|بستن|آرشیو|لغو|reset|delete|remove|ban|disable|pause|cancel|close)/i.test(label+" "+callback)) return "danger";
  if (/(فعال‌سازی|فعال سازی|روشن|ادامه|رفع مسدودیت|بازگشایی|تأیید|انتشار|روشن‌کردن|enable|resume|approve|publish|confirm)/i.test(label+" "+callback)) return "success";
  return "primary";
}
function keyboard(rows) {
  return { inline_keyboard: rows.map(row => row.map(([text, data]) => ({ text, callback_data: data, style: buttonStyle(text,data) }))) };
}
async function telegram(env, method, payload) {
  if (!env?.BOT_TOKEN) throw new Error("BOT_TOKEN is not configured");
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(7000)
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error("Telegram " + method + " failed: " + String(body?.description || response.status).slice(0, 180));
  return body.result;
}
async function answer(env, id, text="") {
  if (!id) return;
  try { await telegram(env, "answerCallbackQuery", { callback_query_id: id, text: String(text).slice(0, 190) }); } catch {}
}
async function send(env, chatId, text, markup) {
  return telegram(env, "sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML",
    ...(markup ? { reply_markup: markup } : {})
  });
}
async function edit(env, chatId, messageId, text, markup) {
  try {
    return await telegram(env, "editMessageText", {
      chat_id: chatId, message_id: messageId, text, parse_mode: "HTML",
      ...(markup ? { reply_markup: markup } : {})
    });
  } catch (error) {
    if (/message is not modified/i.test(String(error?.message || error))) return null;
    return send(env, chatId, text, markup);
  }
}
async function rootId(env) {
  try { return await env.BOT_STATE?.get("ADMIN_ID"); } catch { return null; }
}
async function roleFor(env, id) {
  if (!id) return null;
  const root = await rootId(env);
  if (root && String(root) === String(id)) return { role: "superadmin", permissions_json: "[]", is_active: 1, is_owner: true };
  try {
    return await env.DB.prepare("SELECT role,permissions_json,is_active FROM zerynx_admin_roles WHERE telegram_id=?")
      .bind(String(id)).first();
  } catch { return null; }
}
async function canManage(env, id) {
  // Only the ID established by the one-time ADMIN_SETUP_TOKEN flow is the owner.
  const root = await rootId(env);
  return Boolean(root && String(root) === String(id));
}
async function audit(env, actor, action, target="", details="") {
  try {
    await env.DB.prepare("INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)")
      .bind(String(actor), String(action).slice(0,100), String(target).slice(0,100), String(details).slice(0,1000)).run();
  } catch (error) {
    console.error("ZERYNX_ADMIN_AUDIT_FAILURE", String(error?.message || error).slice(0,180));
  }
}
function mainMenu() {
  return keyboard([
    [["📊 داشبورد", "zadmin:dashboard"], ["👥 کاربران", "zadmin:users:0"]],
    [["📡 وضعیت کانفیگ کاربران", "zadmin:vpnusers:0"], ["🛠 مدیریت VPN", "zadmin:vpn"]],
    [["💰 کیف پول و تراکنش‌ها", "zadmin:wallet"], ["👮 مدیران و دسترسی‌ها", "zadmin:admins"]],
    [["🤖 هوش مصنوعی و سیستم", "zadmin:ai"], ["⚙️ تنظیمات", "zadmin:settings"]],
    [["📰 محتوا و چالش‌ها", "zadmin:content"], ["📢 کانال‌ها", "zadmin:channels"]],
    [["🔳 ساخت QR", "zadmin:qr"], ["📈 رتبه‌بندی", "zadmin:ranking"]],
    [["🛡 سلامت Worker و ظرفیت", "zadmin:capacity"], ["📋 گزارش‌ها و خطاها", "zadmin:logs"]],
    [["🎫 پشتیبانی", "zadmin:support"], ["🛍 فروشگاه و خدمات", "zadmin:commerce"]],
    [["🔐 ساخت مجموعه خصوصی · مدیر اصلی", "zadmin:ownerconfig"]],
    [["📣 پیام همگانی", "admin:broadcast"], ["✉️ پیام مستقیم", "zadmin:direct"]]
  ]);
}
async function controlCenterMenu(env, chatId, messageId) {
  const markup = keyboard([
    [["🔎 جست‌وجوی مستقیم کاربر", "zadmin:search"], ["➕ افزودن مدیر یا زیردست", "zadmin:adminadd"]],
    [["🎁 مدیریت پیشنهاد رایگان", "zadmin:freeoffer"], ["⚙️ تنظیمات جزئی سیستم", "zadmin:settings"]],
    [["🧩 تنظیمات و محدودیت‌های AI", "zadmin:ai"], ["📈 کنترل ظرفیت و فشار", "zadmin:capacity"]],
    [["🧾 فرم کانفیگ دستی VPN", "zadmin:configwizard"], ["🛠 کنترل VPN و کانفیگ", "zadmin:vpn"]],
    [["✉️ ارسال پیام مستقیم", "zadmin:direct"], ["📢 مدیریت کانال‌ها", "zadmin:channels"]],
    [["📰 مدیریت مقاله‌ها", "zadmin:articlelist"], ["🧩 مدیریت چالش‌ها", "zadmin:challengelist"]],
    [["🛍 محصولات فروشگاه", "admin:products"], ["➕ ثبت محصول جدید", "admin:product_new"]],
    [["🎫 تیکت‌های قدیمی", "admin:tickets"], ["📊 آمار ربات", "admin:stats"]],
    [["📣 پیام همگانی", "admin:broadcast"], ["✉️ پیام مستقیم قدیمی", "admin:direct"]],
    [["🌐 پروکسی‌های رایگان", "z36admin:proxy"], ["🎟 کدهای تخفیف", "z36admin:discounts"]],
    [["📰 پنل مقاله‌های قدیمی", "z36admin:articles"], ["🧩 پنل چالش‌های قدیمی", "z36admin:challenges"]],
    [["⚙️ تنظیمات و گزارش‌های قدیمی", "z36admin:settings"], ["📋 گزارش عملیات مدیران", "zadmin:logs:all"]],
    [["🛡 بررسی سلامت سرویس", "zadmin:health"], ["👥 کاربران و یادداشت‌ها", "zadmin:users:0"]],
    [["💰 سوابق مالی کاربران", "zadmin:wallet"], ["⬅️ بازگشت به صفحه اصلی پنل", "zadmin:home"]]
  ]);
  const text = "🧭 <b>مرکز کنترل و راهنمایی ZERYNX AI</b>\n\n" +
    "در این بخش میان‌بر قابلیت‌های تکمیلی و ابزارهای مدیریتی پنل قرار دارد. قابلیت‌های اصلی صفحه نخست حذف یا جابه‌جا نشده‌اند.\n\n" +
    "برای ابزارهای وابسته به کاربر، ابتدا کاربر را از بخش مدیریت کاربران انتخاب کن. دسترسی هر گزینه مطابق مجوز مدیریتی همان بخش کنترل می‌شود.";
  if (messageId) await edit(env, chatId, messageId, text, markup);
  else await send(env, chatId, text, markup);
}
async function dashboard(env, chatId, messageId) {
  const today = new Date().toISOString().slice(0,10);
  const queries = [
    ["users","SELECT COUNT(*) n FROM users"],
    ["today","SELECT COUNT(*) n FROM users WHERE date(created_at)=?"],
    ["banned","SELECT COUNT(*) n FROM zerynx_bans WHERE is_active=1"],
    ["admins","SELECT COUNT(*) n FROM zerynx_admin_roles WHERE is_active=1"],
    ["requests","SELECT request_count n FROM zerynx_daily_request_usage WHERE usage_date=?"],
    ["failed","SELECT COUNT(*) n FROM zerynx_telegram_updates WHERE status='failed' AND updated_at>=datetime('now','-1 day')"]
  ];
  const values = {};
  for (const [key, sql] of queries) {
    try {
      const row = key === "today" || key === "requests"
        ? await env.DB.prepare(sql).bind(today).first()
        : await env.DB.prepare(sql).first();
      values[key] = Number(row?.n ?? row?.request_count ?? 0);
    } catch { values[key] = null; }
  }
  const text = [
    "📊 <b>داشبورد ZERYNX AI</b>",
    "",
    "👥 کل کاربران: " + (values.users ?? "نامشخص"),
    "🆕 کاربران امروز: " + (values.today ?? "نامشخص"),
    "⛔ مسدودشده‌ها: " + (values.banned ?? "نامشخص"),
    "👮 نقش‌های مدیریتی: " + (values.admins ?? "نامشخص"),
    "📨 درخواست‌های امروز: " + (values.requests ?? "نامشخص"),
    "⚠️ آپدیت ناموفق ۲۴ ساعت: " + (values.failed ?? "نامشخص"),
    "",
    "اطلاعات هر بخش مستقل خوانده می‌شود؛ خطای یک Query داشبورد را از کار نمی‌اندازد."
  ].join("\n");
  const markup = keyboard([[["🔄 تازه‌سازی", "zadmin:dashboard"],["⬅️ منوی اصلی", "zadmin:home"]]]);
  if (messageId) await edit(env, chatId, messageId, text, markup);
  else await send(env, chatId, text, markup);
}
async function usersPage(env, chatId, messageId, page=0) {
  page = Math.max(0, Math.min(MAX_PAGE, Number(page) || 0));
  const size = 8, offset = page * size;
  const result = await env.DB.prepare(
    "SELECT telegram_id,username,first_name,zp_balance,created_at,updated_at FROM users ORDER BY updated_at DESC LIMIT ? OFFSET ?"
  ).bind(size + 1, offset).all();
  const rows = result.results || [], more = rows.length > size;
  rows.length = Math.min(rows.length, size);
  const buttons = rows.map(user => [[
    (user.first_name || user.username || user.telegram_id).toString().slice(0,28),
    "zadmin:user:" + String(user.telegram_id)
  ]]);
  const nav = [];
  if (page > 0) nav.push(["⬅️ قبلی", "zadmin:users:" + (page - 1)]);
  if (more) nav.push(["بعدی ➡️", "zadmin:users:" + (page + 1)]);
  if (nav.length) buttons.push(nav);
  buttons.push([["🔎 جست‌وجوی شناسه", "zadmin:search"], ["🏠 منو", "zadmin:home"]]);
  const text = "👥 <b>کاربران</b> · صفحه " + (page + 1) + "\n\n" +
    (rows.map((u,i) => (offset+i+1) + ". " + esc(u.first_name || u.username || "بدون نام") +
      "\n🆔 <code>" + esc(u.telegram_id) + "</code> · " + Number(u.zp_balance || 0).toLocaleString("en-US") + " ZP").join("\n\n") || "کاربری ثبت نشده است.");
  const markup = keyboard(buttons);
  if (messageId) await edit(env, chatId, messageId, text, markup);
  else await send(env, chatId, text, markup);
}
async function userDetail(env, chatId, messageId, id) {
  const user = await env.DB.prepare("SELECT telegram_id,username,first_name,zp_balance,points,wins,losses,games_played,created_at,updated_at FROM users WHERE telegram_id=?")
    .bind(String(id)).first();
  if (!user) {
    const markup = keyboard([[["⬅️ کاربران", "zadmin:users:0"], ["🏠 منو", "zadmin:home"]]]);
    if (messageId) await edit(env,chatId,messageId,"کاربر پیدا نشد.",markup); else await send(env,chatId,"کاربر پیدا نشد.",markup);
    return;
  }
  let banned = false, activity = null, vpnService = null, vpnAccess = true;
  const vpnNow=Math.floor(Date.now()/1000);
  try { vpnService = await env.DB.prepare("SELECT telegram_id,expires_at,status,panel_user_id,request_key FROM zerynx_vpn_services WHERE telegram_id=?").bind(String(id)).first(); } catch {}
  const registryIsLive=vpnService?.status==="active"&&(Number(vpnService.expires_at)===0||Number(vpnService.expires_at)>vpnNow);
  if (!registryIsLive) {
    try {
      const manual = await env.DB.prepare(
        "SELECT d.telegram_id,NULL AS panel_user_id,"+
        "CAST(strftime('%s',d.created_at) AS INTEGER)+COALESCE(c.validity_hours,48)*3600 AS expires_at,"+
        "'active' AS status,d.request_key FROM zerynx_config_deliveries d "+
        "LEFT JOIN zerynx_config c ON c.id=1 WHERE d.telegram_id=? AND d.status='delivered' ORDER BY d.id DESC LIMIT 1"
      ).bind(String(id)).first();
      if(manual && Number(manual.expires_at)>vpnNow) vpnService=manual;
      else if(!vpnService) vpnService=manual;
    } catch {}
  }
  if (vpnService) {
    const access = await env.BOT_STATE.get("ZERYNX_VPN_ACCESS:" + String(id)).catch(() => null);
    vpnAccess = access !== "0";
  }
  const ownerCanManageVpn = await canManage(env, chatId);
  const vpnServiceValid = vpnService?.status === "active" && (Number(vpnService.expires_at) === 0 || Number(vpnService.expires_at) > vpnNow);
  const vpnServiceExpired = vpnService?.status === "active" && Number(vpnService.expires_at)>0 && Number(vpnService.expires_at)<=vpnNow;
  try { banned = Number((await env.DB.prepare("SELECT is_active FROM zerynx_bans WHERE telegram_id=?").bind(String(id)).first())?.is_active || 0) === 1; } catch {}
  try { activity = await env.DB.prepare("SELECT COALESCE(SUM(messages),0) messages,COALESCE(SUM(ai_requests),0) ai_requests,COALESCE(SUM(mines_games),0) mines_games,MAX(activity_date) last_day FROM zerynx_user_activity WHERE telegram_id=?").bind(String(id)).first(); } catch {}
  await env.BOT_STATE.put("ZADMIN_TARGET:" + chatId, String(id), { expirationTtl: STATE_TTL });
  const text = "👤 <b>پروفایل کاربر</b>\n\nنام: " + esc(user.first_name || "—") +
    "\nیوزرنیم: " + esc(user.username ? "@" + user.username : "ندارد") +
    "\nشناسه: <code>" + esc(user.telegram_id) + "</code>" +
    "\nموجودی: <b>" + Number(user.zp_balance || 0).toLocaleString("en-US") + " ZP</b>" +
    "\nوضعیت: " + (banned ? "⛔ مسدود" : "🟢 فعال") +
    "\nوضعیت کانفیگ: " + (vpnServiceValid ? (vpnAccess ? "فعال" : "دسترسی قطع‌شده") : vpnServiceExpired ? "منقضی شده" : "کانفیگ فعال ندارد") +
    "\nعضویت: " + esc(user.created_at || "—") +
    "\nآخرین فعالیت: " + esc(activity?.last_day || user.updated_at || "—") +
    "\nپیام‌های ثبت‌شده: " + Number(activity?.messages || 0) + "\nدرخواست‌های AI: " + Number(activity?.ai_requests || 0) + "\nبازی‌ها: " + Number(activity?.mines_games || 0);
  const markup = keyboard([
    [["➕ افزایش ZP", "zadmin:balance:credit:" + id], ["➖ کاهش ZP", "zadmin:balance:debit:" + id]],
    [[banned ? "🟢 رفع مسدودیت" : "⛔ مسدودسازی", "zadmin:ban:" + id]],
    [["♻️ صفر کردن موجودی","zadmin:balance:reset:"+id]],
    [["📜 سوابق مالی", "zadmin:ledger:" + id]],
    [["📝 یادداشت‌های ادمین","zadmin:notes:"+id]],
    ...(ownerCanManageVpn && vpnServiceValid ? [[[vpnAccess ? "قطع دسترسی کانفیگ" : "وصل‌کردن کانفیگ", "zadmin:vpnaccess:"+id+":"+(vpnAccess?"0":"1")]], [["حذف کانفیگ فعال", "zadmin:vpndelete:"+id]]] : []),
    [["⬅️ کاربران", "zadmin:users:0"], ["🏠 منو", "zadmin:home"]]
  ]);
  if (messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function userNotes(env,chatId,messageId,id) {
  const rows=(await env.DB.prepare("SELECT id,note,actor_id,created_at FROM zerynx_admin_user_notes WHERE telegram_id=? ORDER BY id DESC LIMIT 10").bind(String(id)).all()).results||[];
  const text="📝 <b>یادداشت‌های داخلی مدیران</b> · <code>"+esc(id)+"</code>\n\n"+
    (rows.map(x=>"#"+x.id+" · مدیر "+esc(x.actor_id)+" · "+esc(x.created_at)+"\n"+esc(x.note)).join("\n\n")||"یادداشتی ثبت نشده است.");
  const markup=keyboard([[["➕ افزودن یادداشت","zadmin:noteadd:"+id]],[["⬅️ پروفایل","zadmin:user:"+id],["🏠 منو","zadmin:home"]]]);
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function wallet(env, chatId, messageId) {
  let total = null, count = null, recent = [];
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) users,COALESCE(SUM(zp_balance),0) total FROM users").first();
    count = Number(row?.users || 0); total = Number(row?.total || 0);
  } catch {}
  try { recent = (await env.DB.prepare("SELECT id,telegram_id,direction,amount,actor_id,created_at FROM z36_ledger ORDER BY id DESC LIMIT 5").all()).results || []; } catch {}
  const text = "💰 <b>کیف پول ZP</b>\n\nکاربران: " + (count ?? "نامشخص") +
    "\nمجموع موجودی: " + (total === null ? "نامشخص" : total.toLocaleString("en-US") + " ZP") +
    "\n\n<b>آخرین تراکنش‌های مدیریتی</b>\n" +
    (recent.map(x => "#" + x.id + " · " + esc(x.telegram_id) + " · " + x.direction + " " + Number(x.amount).toLocaleString("en-US") + " · مدیر " + esc(x.actor_id || "—")).join("\n") || "تراکنش ثبت‌شده‌ای در دفترکل مدیریتی وجود ندارد.");
  const markup = keyboard([[["🔎 جست‌وجوی کاربر", "zadmin:search"]],[["🔄 تازه‌سازی", "zadmin:wallet"],["🏠 منو", "zadmin:home"]]]);
  if (messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function ledger(env, chatId, messageId, id) {
  let rows = [];
  try { rows = (await env.DB.prepare("SELECT id,direction,amount,actor_id,details,created_at FROM z36_ledger WHERE telegram_id=? ORDER BY id DESC LIMIT 10").bind(String(id)).all()).results || []; } catch {}
  const text = "📜 <b>سوابق مالی</b> · <code>" + esc(id) + "</code>\n\n" +
    (rows.map(x => "#" + x.id + " · " + x.direction + " " + Number(x.amount).toLocaleString("en-US") + " ZP\nمدیر: " + esc(x.actor_id || "—") + "\nدلیل: " + esc(x.details || "—") + "\n" + esc(x.created_at || "")).join("\n\n") || "سابقه‌ای در دفترکل مدیریتی ثبت نشده است.");
  const markup = keyboard([[["⬅️ پروفایل", "zadmin:user:" + id],["🏠 منو", "zadmin:home"]]]);
  if (messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
const PANEL_PERMISSIONS = [
  ["dashboard","داشبورد"],["users","کاربران"],["wallet","کیف پول"],["admins","مدیران"],
  ["broadcast","پیام همگانی"],["ai","مدیریت AI"],["articles","مقاله‌ها"],["challenges","چالش‌ها"],
  ["settings","تنظیمات"],["channels","کانال‌ها"],["qr","QR"],["logs","گزارش‌ها"],
  ["health","سلامت"],["capacity","ظرفیت"],["ranking","رتبه‌بندی"],["support","پشتیبانی"],
  ["shop","فروشگاه"],["proxy","پروکسی"],["vpn","VPN"]
];
function rolePermissions(role) {
  try { return JSON.parse(role?.permissions_json || "[]"); } catch { return []; }
}
export function hasPermission(role, permission) {
  if (!role || !permission) return false;
  if (role.role === "superadmin" && role.is_owner === true) return true;
  const permissions = rolePermissions(role);
  return permissions.includes("*") || permissions.includes(permission);
}

const ADMIN_ACTION_PERMISSIONS = Object.freeze({
  dashboard:"dashboard",users:"users",search:"users",user:"users",notes:"users",noteadd:"users",content:"articles",
  ban:"users",banconfirm:"users",unban:"users",
  vpnusers:"vpn",vpnuser:"vpn",vpnaccess:"vpn",vpndelete:"vpn",ownerconfig:"vpn",
  wallet:"wallet",ledger:"wallet",balance:"wallet",credit:"wallet",debit:"wallet",
  admins:"admins",admin:"admins",adminadd:"admins",adminperms:"admins",adminrole:"admins",
  adminperm:"admins",adminremove:"admins",adminremoveconfirm:"admins",adminremovecancel:"admins",
  broadcast:"broadcast",ai:"ai",articles:"articles",articlelist:"articles",article:"articles",
  articlecreate:"articles",articlepublish:"articles",articlearchive:"articles",
  challenges:"challenges",challengelist:"challenges",challenge:"challenges",
  challengepublish:"challenges",challengearchive:"challenges",
  settings:"settings",setting:"settings",settingtoggle:"settings",appsetting:"settings",
  freeoffer:"settings",freeofferedit:"settings",freeoffertoggle:"settings",freeofferpreview:"settings",
  channels:"channels",channel:"channels",channeladd:"channels",channeltoggle:"channels",
  channelurl:"channels",channelremove:"channels",channelremoveconfirm:"channels",
  qr:"qr",logs:"logs",health:"health",capacity:"capacity",ranking:"ranking",
  support:"support",direct:"support",supportticket:"support",supportreply:"support",
  supportclose:"support",supportreopen:"support",commerce:"shop",vpn:"vpn",configwizard:"vpn"
});
const ADMIN_SAFE_ACTIONS = new Set(["home","control","bancancel"]);
export function permissionForAdminAction(action) {
  if (Object.hasOwn(ADMIN_ACTION_PERMISSIONS, action)) return ADMIN_ACTION_PERMISSIONS[action];
  return ADMIN_SAFE_ACTIONS.has(action) ? null : undefined;
}
async function adminList(env, chatId, messageId) {
  const rows = (await env.DB.prepare("SELECT telegram_id,role,is_active,permissions_json FROM zerynx_admin_roles ORDER BY role,telegram_id LIMIT 50").all()).results || [];
  const buttons = rows.map(x => [[
    (x.is_active ? "🟢 " : "⚪ ") + String(x.telegram_id) + " · " + x.role,
    "zadmin:admin:" + String(x.telegram_id)
  ]]);
  buttons.push([["➕ افزودن مدیر یا زیردست", "zadmin:adminadd"]]);
  buttons.push([["🔄 تازه‌سازی", "zadmin:admins"], ["🏠 منوی اصلی", "zadmin:home"]]);
  const text = "👮 <b>مدیریت مدیران و زیردست‌ها</b>\n\n" +
    (rows.map(x => "<code>" + esc(x.telegram_id) + "</code> · " + esc(x.role) + " · " + (x.is_active ? "فعال" : "غیرفعال")).join("\n") || "مدیر دیگری ثبت نشده است.") +
    "\n\nمدیر اصلی محافظت شده است؛ مجوز هر نقش از همین بخش قابل تنظیم است.";
  const markup = keyboard(buttons);
  if (messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function adminDetail(env, chatId, messageId, target) {
  const row = await env.DB.prepare("SELECT telegram_id,role,is_active,permissions_json FROM zerynx_admin_roles WHERE telegram_id=?").bind(String(target)).first();
  if (!row) { await edit(env,chatId,messageId,"این مدیر پیدا نشد.",keyboard([[["⬅️ مدیران","zadmin:admins"]]])); return; }
  const perms = rolePermissions(row);
  const text = "👮 <b>جزئیات دسترسی</b>\n\nشناسه: <code>"+esc(row.telegram_id)+"</code>\nنقش: "+esc(row.role)+"\nوضعیت: "+(row.is_active?"فعال":"غیرفعال")+"\nمجوزها: "+esc(perms.join(", ")||"بدون مجوز");
  const buttons = [
    [["🧩 تنظیم مجوزها","zadmin:adminperms:"+row.telegram_id]],
    [["⛔ حذف دسترسی","zadmin:adminremove:"+row.telegram_id]],
    [["⬅️ فهرست مدیران","zadmin:admins"],["🏠 منو","zadmin:home"]]
  ];
  await edit(env,chatId,messageId,text,keyboard(buttons));
}
async function adminPermissions(env, chatId, messageId, target) {
  const row = await env.DB.prepare("SELECT role,permissions_json FROM zerynx_admin_roles WHERE telegram_id=?").bind(String(target)).first();
  if (!row) { await edit(env,chatId,messageId,"مدیر پیدا نشد.",keyboard([[["⬅️ مدیران","zadmin:admins"]]])); return; }
  const current = rolePermissions(row);
  const buttons = PANEL_PERMISSIONS.map(([key,label]) => [[(current.includes("*")||current.includes(key)?"✅ ":"▫️ ")+label,"zadmin:adminperm:"+target+":"+key]]);
  buttons.push([["⬅️ جزئیات مدیر","zadmin:admin:"+target],["🏠 منو","zadmin:home"]]);
  await edit(env,chatId,messageId,"🧩 <b>مجوزهای مدیر</b>\nشناسه: <code>"+esc(target)+"</code>\nبرای روشن/خاموش‌کردن هر مجوز دکمه‌اش را بزن.",keyboard(buttons));
}
async function channels(env, chatId, messageId) {
  const rows = (await env.DB.prepare("SELECT id,chat_id,title,invite_url,is_active FROM zerynx_channels ORDER BY sort_order,id LIMIT 40").all()).results || [];
  const buttons = rows.map(x => [[(x.is_active?"🟢 ":"🔴 ")+String(x.title||x.chat_id).slice(0,25),"zadmin:channel:"+x.id],
    [x.is_active?"خاموش":"روشن","zadmin:channeltoggle:"+x.id]]);
  for (const x of rows) buttons.push([["🔗 لینک #"+x.id,"zadmin:channelurl:"+x.id],["🗑 حذف #"+x.id,"zadmin:channelremove:"+x.id]]);
  buttons.push([["➕ افزودن کانال","zadmin:channeladd"]]);
  buttons.push([["🔄 تازه‌سازی","zadmin:channels"],["🏠 منو","zadmin:home"]]);
  const text = "📢 <b>کانال‌های اجباری</b>\n\n"+
    (rows.map(x => "#"+x.id+" · "+(x.is_active?"فعال":"غیرفعال")+" · "+esc(x.title)+"\n"+esc(x.chat_id)+"\n"+esc(x.invite_url)).join("\n\n")||"کانالی ثبت نشده است.");
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function commerceMenu(env, chatId, messageId) {
  const markup=keyboard([
    [["🛍 محصولات فروشگاه","admin:products"],["➕ محصول جدید","admin:product_new"]],
    [["🌐 پروکسی‌های رایگان","z36admin:proxy"],["🎟 کدهای تخفیف","z36admin:discounts"]],
    [["🛠 مدیریت VPN و کانفیگ","zadmin:vpn"]],
    [["⬅️ منوی اصلی","zadmin:home"]]
  ]);
  const text="🛍 <b>فروشگاه، پروکسی و تخفیف</b>\nهر بخش از پنل اصلی خودش باز می‌شود.";
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function contentMenu(env, chatId, messageId) {
  const markup=keyboard([
    [["📰 فهرست مقاله‌ها","zadmin:articlelist"],["➕ مقاله جدید","zadmin:articlecreate"]],
    [["🧩 فهرست چالش‌ها","zadmin:challengelist"]],
    [["🤖 تولید محتوای روزانه","content:generate"]],
    [["⬅️ منوی اصلی","zadmin:home"]]
  ]);
  const text="📰 <b>مدیریت محتوا</b>\nمقاله‌ها، چالش‌ها و تولید محتوای روزانه.";
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function supportTickets(env, chatId, messageId) {
  const rows=(await env.DB.prepare("SELECT id,telegram_id,category,status,details,created_at FROM tickets ORDER BY id DESC LIMIT 20").all()).results||[];
  const buttons=rows.map(x=>[[ "#"+x.id+" · "+x.category+" · "+x.status,"zadmin:supportticket:"+x.id ]]);
  buttons.push([["✉️ پیام مستقیم","zadmin:direct"]]);
  buttons.push([["🔄 تازه‌سازی","zadmin:support"],["🏠 منو","zadmin:home"]]);
  const text="🎫 <b>تیکت‌های پشتیبانی باز</b>\n\n"+(rows.map(x=>"#"+x.id+" · "+esc(x.telegram_id)+" · "+esc(x.category)+"\n"+esc(String(x.details||"").slice(0,160))).join("\n\n")||"تیکت بازی وجود ندارد.");
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function articleList(env, chatId, messageId) {
  const rows=(await env.DB.prepare("SELECT id,title,status,created_at FROM z36_articles ORDER BY id DESC LIMIT 20").all()).results||[];
  const buttons=rows.map(x=>[[ "#"+x.id+" · "+String(x.title).slice(0,28)+" · "+x.status,"zadmin:article:"+x.id ]]);
  buttons.push([["➕ مقاله جدید","zadmin:articlecreate"],["⬅️ محتوا","zadmin:content"]]);
  const text="📰 <b>مقاله‌ها</b>\n\n"+(rows.map(x=>"#"+x.id+" · "+esc(x.title)+" · "+esc(x.status)).join("\n")||"مقاله‌ای ثبت نشده است.");
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function articleDetail(env, chatId, messageId, id) {
  const row=await env.DB.prepare("SELECT id,title,body,status FROM z36_articles WHERE id=?").bind(Number(id)).first();
  if(!row){await edit(env,chatId,messageId,"مقاله پیدا نشد.",keyboard([[["⬅️ مقاله‌ها","zadmin:articlelist"]]]));return;}
  await edit(env,chatId,messageId,"📰 <b>"+esc(row.title)+"</b> · "+esc(row.status)+"\n\n"+esc(String(row.body||"").slice(0,1800)),keyboard([
    [["🚀 انتشار","zadmin:articlepublish:"+id],["📦 آرشیو","zadmin:articlearchive:"+id]],
    [["⬅️ مقاله‌ها","zadmin:articlelist"],["🏠 منو","zadmin:home"]]
  ]));
}
async function challengeList(env, chatId, messageId) {
  const rows=(await env.DB.prepare("SELECT id,title,status,deadline_at FROM z36_challenges ORDER BY id DESC LIMIT 20").all()).results||[];
  const buttons=rows.map(x=>[[ "#"+x.id+" · "+String(x.title).slice(0,30)+" · "+x.status,"zadmin:challenge:"+x.id ]]);
  buttons.push([["⬅️ محتوا","zadmin:content"],["🏠 منو","zadmin:home"]]);
  const text="🧩 <b>چالش‌ها</b>\n\n"+(rows.map(x=>"#"+x.id+" · "+esc(x.title)+" · "+esc(x.status)).join("\n")||"چالشی ثبت نشده است.");
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function supportTicketDetail(env, chatId, messageId, id) {
  const row=await env.DB.prepare("SELECT id,telegram_id,chat_id,category,details,status FROM tickets WHERE id=?").bind(Number(id)).first();
  if(!row){await edit(env,chatId,messageId,"تیکت پیدا نشد.",keyboard([[["⬅️ تیکت‌ها","zadmin:support"]]]));return;}
  const actions=row.status==="closed"
    ? [[["🔓 بازگشایی","zadmin:supportreopen:"+id]]]
    : [[["✉️ پاسخ","zadmin:supportreply:"+id],["🔒 بستن","zadmin:supportclose:"+id]]];
  actions.push([["⬅️ تیکت‌ها","zadmin:support"],["🏠 منو","zadmin:home"]]);
  await edit(env,chatId,messageId,"🎫 <b>تیکت #"+row.id+"</b>\nکاربر: <code>"+esc(row.telegram_id)+"</code>\nبخش: "+esc(row.category)+"\nوضعیت: "+esc(row.status)+"\n\n"+esc(row.details),keyboard(actions));
}

const APP_SETTINGS_FIELDS = [
  ["support_username","شناسه پشتیبانی"],
  ["order_url","لینک سفارش سایت"],
  ["support_text","متن راهنمای پشتیبانی"],
  ["help_static_text","متن راهنمای ثابت ربات"]
];
const EDITABLE_SETTINGS = [
  ["ai_daily_limit","سقف روزانه AI هر کاربر",0,500],
  ["ai_global_daily_limit","سقف روزانه AI کل سیستم",0,100000],
  ["daily_request_limit","سقف درخواست روزانه کل",0,1000000],
  ["runtime_user_per_minute","سقف هر کاربر در دقیقه",1,1000],
  ["runtime_global_per_minute","سقف کل در دقیقه",1,10000],
  ["pressure_minute_percent","آستانه فشار دقیقه‌ای",50,95],
  ["pressure_db_latency_ms","آستانه تأخیر D1 (ms)",150,10000]
];
async function freeOfferPanel(env,chatId,messageId) {
  const rows=await env.DB.prepare("SELECT key,value FROM zerynx_app_settings WHERE key IN ('free_offer_text','free_offer_enabled')").all();
  const values=new Map((rows.results||[]).map(x=>[x.key,x.value]));
  const enabled=values.get("free_offer_enabled")==="1",offer=String(values.get("free_offer_text")||"");
  const text="🎁 <b>مدیریت پیشنهاد رایگان</b>\n\nوضعیت: "+(enabled?"🟢 فعال":"🔴 غیرفعال")+"\nمتن پیشنهاد: "+(offer?esc(offer.slice(0,1200)):"<i>هنوز متنی ثبت نشده</i>");
  const markup=keyboard([
    [["✏️ ویرایش متن پیشنهاد","zadmin:freeofferedit"],[enabled?"⛔ غیرفعال‌سازی":"🟢 فعال‌سازی","zadmin:freeoffertoggle"]],
    [["👁 پیش‌نمایش","zadmin:freeofferpreview"],["🔄 تازه‌سازی","zadmin:freeoffer"]],
    [["⬅️ تنظیمات","zadmin:settings"],["🏠 منو","zadmin:home"]]
  ]);
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function settingsPanel(env,chatId,messageId) {
  const keys=EDITABLE_SETTINGS.map(x=>x[0]);
  const placeholders=keys.map(()=>"?").join(",");
  const result=await env.DB.prepare("SELECT key,value FROM z36_settings WHERE key IN ("+placeholders+")").bind(...keys).all();
  const values=new Map((result.results||[]).map(x=>[x.key,x.value]));
  const appRows=await env.DB.prepare("SELECT key,value FROM zerynx_app_settings WHERE key IN ('support_username','order_url','support_text','help_static_text')").all();
  const appValues=new Map((appRows.results||[]).map(x=>[x.key,x.value]));
  const buttons=EDITABLE_SETTINGS.map(([key,label])=>[[label+" · "+String(values.get(key)??"پیش‌فرض"),"zadmin:setting:"+key]]);
  for(const [key,label] of APP_SETTINGS_FIELDS) buttons.push([[label+" · "+String(appValues.get(key)||"تنظیم نشده").slice(0,28),"zadmin:appsetting:"+key]]);
  const pressureEnabled=String(values.get("pressure_control_enabled")??"0")==="1";
  buttons.push([[pressureEnabled?"🔴 خاموش‌کردن کنترل فشار":"🟢 روشن‌کردن کنترل فشار","zadmin:settingtoggle:pressure_control_enabled"]]);
  buttons.push([["🎁 مدیریت پیشنهاد رایگان","zadmin:freeoffer"]]);
  buttons.push([["⬅️ منوی اصلی","zadmin:home"]]);
  const text="⚙️ <b>تنظیمات قابل ویرایش</b>\n\n"+EDITABLE_SETTINGS.map(([key,label])=>label+": <code>"+esc(values.get(key)??"پیش‌فرض")+"</code>").join("\n")+
    "\n\nفقط کلیدهای مجاز این فهرست قابل تغییرند؛ سایر تنظیمات و اسرار Worker از اینجا دستکاری نمی‌شوند.";
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function aiPanel(env,chatId,messageId) {
  const day=new Date().toISOString().slice(0,10);
  let userUsage=0,globalUsage=0,limit=20,globalLimit=5000,errors=0,paused="0";
  try { userUsage=Number((await env.DB.prepare("SELECT COALESCE(SUM(request_count),0) n FROM z36_ai_usage WHERE usage_date=?").bind(day).first())?.n||0); } catch {}
  try { globalUsage=Number((await env.DB.prepare("SELECT request_count FROM zerynx_ai_global_usage WHERE usage_date=?").bind(day).first())?.request_count||0); } catch {}
  try { const r=await env.DB.prepare("SELECT key,value FROM z36_settings WHERE key IN ('ai_daily_limit','ai_global_daily_limit','runtime_paused')").all(); for(const x of r.results||[]){if(x.key==="ai_daily_limit")limit=Number(x.value);if(x.key==="ai_global_daily_limit")globalLimit=Number(x.value);if(x.key==="runtime_paused")paused=String(x.value);}} catch {}
  try { errors=Number((await env.DB.prepare("SELECT COUNT(*) n FROM z36_error_logs WHERE created_at>=datetime('now','-1 day') AND (lower(source) LIKE '%ai%' OR lower(source) LIKE '%content%')").first())?.n||0); } catch {}
  const text="🤖 <b>مدیریت Cyber AI</b>\n\nBinding: "+(env.Cyber_AI?"متصل":"ناموجود")+"\nوضعیت: "+(paused==="1"?"⏸ متوقف":"🟢 فعال")+
    "\nمصرف AI امروز: "+userUsage+" درخواست ثبت‌شده\nسقف هر کاربر: "+limit+"\nمصرف کل امروز: "+globalUsage+" / "+globalLimit+
    "\nخطاهای AI/محتوا در ۲۴ ساعت: "+errors+"\n\nنام مدل از تنظیمات Workers AI در Cloudflare تأمین می‌شود.";
  const markup=keyboard([
    [[paused==="1"?"▶️ فعال‌سازی AI":"⏸ توقف AI","zadmin:settingtoggle:runtime_paused"],["🔄 تازه‌سازی","zadmin:ai"]],
    [["✏️ سقف هر کاربر","zadmin:setting:ai_daily_limit"],["✏️ سقف کل","zadmin:setting:ai_global_daily_limit"]],
    [["🧩 روشن/خاموش قابلیت AI","feature:toggle:ai"],["📰 تولید محتوای روزانه","content:generate"]],
    [["⬅️ تنظیمات","zadmin:settings"],["🏠 منو","zadmin:home"]]
  ]);
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function vpnUsersPage(env, chatId, messageId, page=0) {
  page=Math.max(0,Math.min(MAX_PAGE,Number(page)||0));
  const size=8,offset=page*size;
  const rows=(await env.DB.prepare(
    "SELECT u.telegram_id,u.username,u.first_name,"+
    "CASE WHEN s.status='active' AND (s.expires_at=0 OR s.expires_at>strftime('%s','now')) THEN s.status WHEN md.id IS NOT NULL THEN 'active' ELSE s.status END AS status,"+
    "CASE WHEN s.status='active' AND (s.expires_at=0 OR s.expires_at>strftime('%s','now')) THEN s.expires_at WHEN md.id IS NOT NULL THEN CAST(strftime('%s',md.created_at) AS INTEGER)+COALESCE(c.validity_hours,48)*3600 ELSE s.expires_at END AS expires_at "+
    "FROM users u LEFT JOIN zerynx_vpn_services s ON s.telegram_id=u.telegram_id "+
    "LEFT JOIN zerynx_config_deliveries md ON md.id=(SELECT MAX(d.id) FROM zerynx_config_deliveries d WHERE d.telegram_id=u.telegram_id AND d.status='delivered') "+
    "LEFT JOIN zerynx_config c ON c.id=1 "+
    "ORDER BY CASE WHEN COALESCE(s.status,CASE WHEN md.id IS NOT NULL THEN 'active' END)='active' THEN 0 ELSE 1 END,u.updated_at DESC LIMIT ? OFFSET ?"
  ).bind(size+1,offset).all()).results||[];
  const more=rows.length>size; rows.length=Math.min(rows.length,size);
  const now=Math.floor(Date.now()/1000);
  const states=await Promise.all(rows.map(async u=>{
    const active=u.status==="active"&&(Number(u.expires_at)===0||Number(u.expires_at)>now);
    const access=active?await env.BOT_STATE.get("ZERYNX_VPN_ACCESS:"+String(u.telegram_id)).catch(()=>null):null;
    return {...u,displayStatus:!active?(u.status==="active"?"منقضی شده":"کانفیگ ندارد"):(access==="0"?"دسترسی قطع شده":"کانفیگ فعال")};
  }));
  const buttons=states.map(u=>[[(u.first_name||u.username||u.telegram_id)+" · "+u.displayStatus,"zadmin:vpnuser:"+u.telegram_id]]);
  const nav=[]; if(page>0)nav.push(["قبلی","zadmin:vpnusers:"+(page-1)]);if(more)nav.push(["بعدی","zadmin:vpnusers:"+(page+1)]);
  if(nav.length)buttons.push(nav);
  buttons.push([["بازگشت به پنل","zadmin:home"]]);
  const text="<b>وضعیت کانفیگ کاربران</b> · صفحه "+(page+1)+"\n\n"+
    (states.map((u,i)=>(offset+i+1)+". "+esc(u.first_name||u.username||"بدون نام")+" · <code>"+esc(u.telegram_id)+"</code>\n"+esc(u.displayStatus)).join("\n\n")||"کاربری ثبت نشده است.");
  if(messageId)await edit(env,chatId,messageId,text,keyboard(buttons));else await send(env,chatId,text,keyboard(buttons));
}

async function vpnMenu(env, chatId, messageId) {
  const markup=keyboard([
    [["⚙️ خودکار","vpnadmin:auto"],["🧾 دستی","vpnadmin:manual"]],
    [["▶️ فعال‌سازی","vpnadmin:enable"],["⛔ توقف سفارش","vpnadmin:disable"]],
    [["⏸ مکث ۶۰ دقیقه","vpnadmin:pause"],["▶️ ادامه","vpnadmin:resume"]],
    [["📊 وضعیت","vpnadmin:status"],["🧾 فرم کانفیگ دستی","zadmin:configwizard"]],
    [["⬅️ منوی اصلی","zadmin:home"]]
  ]);
  const text="🛠 <b>مدیریت VPN و کانفیگ</b>\nانتخاب حالت و کنترل پذیرش سرویس جدید. سرویس‌های فعال کاربران با توقف سفارش قطع نمی‌شوند.";
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}

async function logs(env, chatId, messageId, filter="all") {
  const allowed=["all","wallet","ban","broadcast","settings","admins","errors"];
  if(!allowed.includes(filter)) filter="all";
  let auditRows=[],errorRows=[],campaignRows=[];
  if(filter==="all"||filter==="broadcast"){
    try { campaignRows=(await env.DB.prepare("SELECT id,status,audience_count,success_count,failed_count,started_at,finished_at FROM zerynx_broadcast_campaigns ORDER BY id DESC LIMIT 8").all()).results||[]; } catch {}
  }
  if(filter!=="errors"){
    const pattern=filter==="all"?"%":filter==="wallet"?"wallet_%":filter==="ban"?"user_ban%":filter==="broadcast"?"admin_broadcast%":filter==="settings"?"%setting%":"admin_role_%";
    try { auditRows=(await env.DB.prepare("SELECT actor_id,action,target_id,details,created_at FROM z36_audit_logs WHERE action LIKE ? ORDER BY id DESC LIMIT 12").bind(pattern).all()).results||[]; } catch {}
  }
  if(filter==="all"||filter==="errors"){
    try { errorRows=(await env.DB.prepare("SELECT source,error_message,details,created_at FROM z36_error_logs ORDER BY id DESC LIMIT 8").all()).results||[]; } catch {}
  }
  const filters=[["همه","all"],["مالی","wallet"],["مسدودسازی","ban"],["پیام همگانی","broadcast"],["تنظیمات","settings"],["مدیران","admins"],["خطاها","errors"]];
  const buttons=filters.map(([label,key])=>[[ (filter===key?"• ":"")+label,"zadmin:logs:"+key ]]);
  buttons.push([["🏠 منو","zadmin:home"]]);
  const text="📋 <b>گزارش‌ها · "+filter+"</b>\n\n<b>عملیات مدیران</b>\n"+
    (auditRows.map(x=>esc(x.created_at||"")+"\n"+esc(x.action)+" · مدیر "+esc(x.actor_id)+" · مقصد "+esc(x.target_id||"—")+"\n"+esc(x.details||"").slice(0,140)).join("\n\n")||"موردی برای این فیلتر وجود ندارد.")+
    (filter==="all"||filter==="broadcast"?"\n\n<b>کمپین‌های پیام همگانی</b>\n"+(campaignRows.map(x=>"#"+x.id+" · "+esc(x.status)+" · "+Number(x.success_count||0)+"/"+Number(x.audience_count||0)+" موفق · "+Number(x.failed_count||0)+" ناموفق\n"+esc(x.started_at||"")+" · "+esc(x.finished_at||"در حال اجرا")).join("\n")||"کمپینی ثبت نشده است."):"")+
    (filter==="all"||filter==="errors"?"\n\n<b>خطاهای برنامه</b>\n"+(errorRows.map(x=>esc(x.created_at||"")+" · "+esc(x.source)+"\n"+esc(x.error_message).slice(0,220)).join("\n\n")||"خطای ثبت‌شده‌ای وجود ندارد."):"");
  if(messageId) await edit(env,chatId,messageId,text,keyboard(buttons)); else await send(env,chatId,text,keyboard(buttons));
}
async function health(env, chatId, messageId) {
  const checks = [];
  try { await env.DB.prepare("SELECT 1 AS ok").first(); checks.push("🟢 D1: در دسترس"); } catch { checks.push("🔴 D1: خطا"); }
  try { await env.BOT_STATE.get("ZERYNX_HEALTH_CHECK"); checks.push("🟢 KV: در دسترس"); } catch { checks.push("🔴 KV: خطا یا Binding موجود نیست"); }
  checks.push(env.Cyber_AI ? "🟢 Workers AI: Binding متصل است" : "🔴 Workers AI: Binding موجود نیست");
  let failed="نامشخص", latestError="ثبت نشده";
  try { failed=String(Number((await env.DB.prepare("SELECT COUNT(*) n FROM zerynx_telegram_updates WHERE status='failed' AND updated_at>=datetime('now','-24 hours')").first())?.n||0)); } catch {}
  try { const e=await env.DB.prepare("SELECT source,error_message,created_at FROM z36_error_logs ORDER BY id DESC LIMIT 1").first(); if(e) latestError=esc(e.source)+": "+esc(String(e.error_message||"").slice(0,180))+" · "+esc(e.created_at||""); } catch {}
  const text="🛡 <b>سلامت سیستم</b>\n\n"+checks.join("\n")+"\n\nآپدیت ناموفق ۲۴ ساعت: "+failed+"\nآخرین خطای ثبت‌شده: "+latestError+"\n\nاین صفحه فقط Query خواندنی اجرا می‌کند و درخواست آزمایشی هزینه‌دار AI نمی‌فرستد.";
  const markup=keyboard([[[ "🔄 بررسی مجدد","zadmin:health"],["🏠 منو","zadmin:home"]]]);
  if(messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function capacity(env, chatId, messageId) {
  const today = new Date().toISOString().slice(0,10), minute = Math.floor(Date.now()/60000)*60;
  let daily = 0, minuteCount = 0;
  const settings = { daily_request_limit:10000, runtime_user_per_minute:15, runtime_global_per_minute:40, pressure_minute_percent:90, pressure_db_latency_ms:700, pressure_control_enabled:1 };
  let pressure = null;
  try { daily = Number((await env.DB.prepare("SELECT request_count FROM zerynx_daily_request_usage WHERE usage_date=?").bind(today).first())?.request_count || 0); } catch {}
  try { minuteCount = Number((await env.DB.prepare("SELECT request_count FROM zerynx_runtime_buckets WHERE bucket_key='global' AND bucket_start=?").bind(minute).first())?.request_count || 0); } catch {}
  try {
    const rows = await env.DB.prepare("SELECT key,value FROM z36_settings WHERE key IN ('daily_request_limit','runtime_user_per_minute','runtime_global_per_minute','pressure_minute_percent','pressure_db_latency_ms','pressure_control_enabled')").all();
    for (const row of rows.results || []) if (Object.hasOwn(settings,row.key)) settings[row.key] = Number(row.value);
  } catch {}
  settings.daily_request_limit = Number.isFinite(settings.daily_request_limit) && settings.daily_request_limit > 0
    ? Math.min(10000, Math.max(1000, Math.floor(settings.daily_request_limit))) : 10000;
  settings.runtime_user_per_minute = Number.isFinite(settings.runtime_user_per_minute) && settings.runtime_user_per_minute > 0
    ? Math.min(20, Math.max(5, Math.floor(settings.runtime_user_per_minute))) : 15;
  settings.runtime_global_per_minute = Number.isFinite(settings.runtime_global_per_minute) && settings.runtime_global_per_minute > 0
    ? Math.min(50, Math.max(20, Math.floor(settings.runtime_global_per_minute))) : 40;
  settings.pressure_control_enabled = 1;
  try {
    const raw = await env.BOT_STATE?.get("SYSTEM_PRESSURE");
    if (raw) { const parsed = JSON.parse(raw); if (Number(parsed.until || 0) > Math.floor(Date.now()/1000)) pressure = parsed; }
  } catch {}
  const pressureUntil = Number(pressure?.until || 0);
  const pressureDate = pressureUntil > 0 ? new Date(pressureUntil * 1000) : null;
  const pressureDateText = pressureDate && Number.isFinite(pressureDate.getTime()) ? pressureDate.toISOString() : "زمان نامشخص";
  const text = "📈 <b>مرکز ظرفیت و محافظت Worker · Free</b>\n\n" +
    "درخواست امروز: <b>" + daily.toLocaleString("en-US") + " / " + Number(settings.daily_request_limit).toLocaleString("en-US") + "</b>" +
    "\nدرخواست این دقیقه: <b>" + minuteCount + " / " + Number(settings.runtime_global_per_minute) + "</b>" +
    "\nسقف هر کاربر: " + Number(settings.runtime_user_per_minute) + " درخواست در دقیقه" +
    "\nآستانه ورود به حالت محافظت: " + Number(settings.pressure_minute_percent) + "%" +
    "\nآستانه تأخیر D1: " + Number(settings.pressure_db_latency_ms) + "ms" +
    "\nمحافظت خودکار: " + (Number(settings.pressure_control_enabled) ? "فعال" : "خاموش") +
    "\n\nوضعیت فشار: " + (pressure ? "⏸️ " + esc(pressure.reason || "high") + " · تا " + pressureDateText : "🟢 عادی") +
    "\n\nپروفایل Free متعادل است: حداکثر ۱۰هزار درخواست روزانه، ۴۰ درخواست در دقیقه برای کل ربات و ۱۵ درخواست در دقیقه برای هر کاربر. هشدار فشار به‌تنهایی تحویل کانفیگ را متوقف نمی‌کند؛ توقف فقط در حالت اضطراری واقعی یا رسیدن به سهمیه سخت روزانه اعمال می‌شود." +
    "\n\nمحدودیت‌های CPU و حافظه Cloudflare مستقل از این شمارنده‌ها هستند؛ این پنل آن‌ها را دور نمی‌زند.";
  const markup = keyboard([[["🔄 تازه‌سازی", "zadmin:capacity"],["🛡 سلامت Worker", "zadmin:health"]],[["⏸ وضعیت توقف", "zadmin:worker_status"],["🔴 توقف اضطراری", "zadmin:worker_emergency"]],[["🟢 بازیابی خودکار/دستی", "zadmin:worker_recover"]],[["⚙️ تنظیمات سیستم", "zadmin:settings"],["🏠 منو", "zadmin:home"]]]);
  if (messageId) await edit(env, chatId, messageId, text, markup); else await send(env, chatId, text, markup);
}
async function ranking(env, chatId, messageId) {
  const [walletRows, activityRows] = await Promise.all([
    env.DB.prepare("SELECT telegram_id,first_name,zp_balance FROM users ORDER BY zp_balance DESC LIMIT 10").all(),
    env.DB.prepare("SELECT telegram_id,SUM(messages) messages FROM zerynx_user_activity WHERE activity_date>=date('now','-7 days') GROUP BY telegram_id ORDER BY messages DESC LIMIT 10").all().catch(() => ({results:[]}))
  ]);
  const text = "🏆 <b>رتبه‌بندی کاربران</b>\n\n<b>بر اساس موجودی</b>\n" +
    ((walletRows.results || []).map((x,i) => (i+1)+". "+esc(x.first_name || x.telegram_id)+" · "+Number(x.zp_balance||0).toLocaleString("en-US")+" ZP").join("\n") || "—") +
    "\n\n<b>فعالیت هفتگی</b>\n" +
    ((activityRows.results || []).map((x,i) => (i+1)+". <code>"+esc(x.telegram_id)+"</code> · "+Number(x.messages||0)+" پیام").join("\n") || "داده فعالیت هفتگی در دسترس نیست.");
  const markup = keyboard([[["🔄 تازه‌سازی", "zadmin:ranking"],["🏠 منو", "zadmin:home"]]]);
  if (messageId) await edit(env,chatId,messageId,text,markup); else await send(env,chatId,text,markup);
}
async function beginSearch(env, chatId, id) {
  await env.BOT_STATE.put("ZADMIN_MODE:" + id, "search", { expirationTtl: STATE_TTL });
  await send(env, chatId, "🔎 شناسه عددی تلگرام کاربر را بفرست.\nبرای لغو، دکمه زیر را بزن.", keyboard([[["❌ لغو", "zadmin:home"]]]));
}
async function beginBalance(env, chatId, adminId, targetId, action) {
  await env.BOT_STATE.put("ZADMIN_PENDING:" + adminId, JSON.stringify({ targetId:String(targetId), action, step:"amount" }), { expirationTtl: STATE_TTL });
  await send(env, chatId, (action === "credit" ? "➕ افزایش" : "➖ کاهش") + " موجودی برای <code>" + esc(targetId) + "</code>\n\nمبلغ صحیح مثبت را بفرست؛ برای لغو از /cancel استفاده کن.", keyboard([[["❌ لغو", "zadmin:home"]]]));
}
async function onMessage(env, message) {
  const id = String(message.from?.id || ""), chatId = message.chat?.id;
  if (!id || !chatId || message.chat?.type !== "private") return false;
  const role = await roleFor(env, id);
  if (!role || (role.is_active !== undefined && Number(role.is_active) !== 1)) return false;
  if (!(await canManage(env,id))) return false;
  const mode = await env.BOT_STATE.get("ZADMIN_MODE:" + id).catch(() => null);
  const pendingRaw = await env.BOT_STATE.get("ZADMIN_PENDING:" + id).catch(() => null);
  const text = String(message.text || "").trim();
  const modePermissions={user_note:"users",ticket_reply:"support",article_title:"articles",article_body:"articles",channel_add_id:"channels",channel_edit_url:"channels",setting_value:"settings",app_setting_value:"settings",free_offer_text:"settings",direct_target:"support",direct_message:"support",ban_reason:"users",search:"users",admin_add_id:"admins",owner_config_target:"vpn",owner_config_days:"vpn"};
  if(mode&&modePermissions[mode]&&!hasPermission(role,modePermissions[mode])){
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await send(env,chatId,"مجوز این عملیات دیگر فعال نیست.");
    return true;
  }
  if((mode==="admin_add_id"||mode==="owner_config_target")&&!(await canManage(env,id))){
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await send(env,chatId,"فقط مدیر اصلی می‌تواند مدیر جدید اضافه کند.");
    return true;
  }
  if(pendingRaw&&!hasPermission(role,"wallet")){
    await env.BOT_STATE.delete("ZADMIN_PENDING:"+id);
    await send(env,chatId,"مجوز مدیریت کیف پول برای این حساب فعال نیست.");
    return true;
  }
  if (mode === "owner_config_target") {
    if(!/^\d{3,25}$/.test(text)){await send(env,chatId,"شناسه تلگرام باید فقط شامل ۳ تا ۲۵ رقم باشد.");return true;}
    const target=text;
    const existing=await env.DB.prepare("SELECT status FROM zerynx_vpn_services WHERE telegram_id=?").bind(target).first();
    if(existing&&["provisioning","reconcile"].includes(existing.status)){await send(env,chatId,"برای این کاربر یک ساخت سرویس در حال بررسی است؛ ابتدا وضعیت آن را تعیین تکلیف کن.");return true;}
    await env.BOT_STATE.put("ZADMIN_OWNER_CONFIG_TARGET:"+id,target,{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"owner_config_days",{expirationTtl:STATE_TTL});
    await send(env,chatId,"مدت اعتبار کانفیگ اختصاصی برای "+target+" را به روز بفرست. عدد ۰ یعنی بدون انقضا؛ بازه مجاز ۰ تا ۳۶۵۰ روز است. برای لغو /cancel");
    return true;
  }
  if (mode === "owner_config_days") {
    const days=Number(text);
    if(!/^\d{1,4}$/.test(text)||!Number.isInteger(days)||days<0||days>3650){await send(env,chatId,"مدت باید عدد صحیح بین ۰ تا ۳۶۵۰ روز باشد؛ ۰ یعنی بدون انقضا.");return true;}
    const target=await env.BOT_STATE.get("ZADMIN_OWNER_CONFIG_TARGET:"+id);
    if(!target||!/^[0-9]{3,25}$/.test(String(target))){await env.BOT_STATE.delete("ZADMIN_MODE:"+id);await send(env,chatId,"درخواست ساخت منقضی شده؛ دوباره از پنل شروع کن.");return true;}
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await env.BOT_STATE.delete("ZADMIN_OWNER_CONFIG_TARGET:"+id);
    const expiryLabel=days===0?"بدون انقضا":days+" روز";
    await send(env,chatId,"در حال ساخت ۱۰ کانفیگ اختصاصی برای "+target+" با اعتبار "+expiryLabel+"...");
    try {
      const service=await createAdminVlessService(env,String(target),days,0,0,{configCount:10,name:"ZERYNX-OWNER"});
      const batches=[];let batch=[],length=0;
      for(let i=0;i<service.configs.length;i++){
        const line="<b>"+(i+1)+".</b> <code>"+esc(service.configs[i])+"</code>";
        if(batch.length&&length+line.length>3000){batches.push(batch.join("\n\n"));batch=[];length=0;}
        batch.push(line);length+=line.length;
      }
      if(batch.length)batches.push(batch.join("\n\n"));
      for(let i=0;i<batches.length;i++) await telegram(env,"sendMessage",{chat_id:target,text:"🔐 <b>ZERYNX · سرویس اختصاصی مدیر اصلی ("+(i+1)+"/"+batches.length+")</b>\n\n"+batches[i]+(i===batches.length-1?"\n\nاعتبار: "+expiryLabel+"\nترافیک: نامحدود (محدودیت پروتکل Worker پابرجاست)":""),
        parse_mode:"HTML",disable_web_page_preview:true});
      if(service.subscriptionUrl) await telegram(env,"sendMessage",{chat_id:target,text:"لینک اشتراک اختصاصی:\n<code>"+esc(service.subscriptionUrl)+"</code>",parse_mode:"HTML"});
      await audit(env,id,"owner_config_issue",String(target),"days="+days+";configs="+service.configs.length);
      await send(env,chatId,"۱۰ کانفیگ اختصاصی برای "+target+" ارسال شد. اعتبار: "+expiryLabel+".",keyboard([[["بازگشت به پنل","zadmin:home"]]]));
    } catch(error) {
      console.error("ZERYNX_OWNER_CONFIG_ISSUE_FAILED",String(error?.message||error).slice(0,240));
      await send(env,chatId,"ساخت سرویس اختصاصی ناموفق بود: "+esc(String(error?.message||error).slice(0,220)),keyboard([[["بازگشت به پنل","zadmin:home"]]]));
    }
    return true;
  }
  if (text === "/cancel") {
    await env.BOT_STATE.delete("ZADMIN_MODE:" + id);
    await env.BOT_STATE.delete("ZADMIN_PENDING:" + id);
    await env.BOT_STATE.delete("ZADMIN_CHANNEL_WIZARD:"+id);
    await env.BOT_STATE.delete("ZADMIN_TICKET_TARGET:"+id);
    await env.BOT_STATE.delete("ZADMIN_NOTE_TARGET:"+id);
    await env.BOT_STATE.delete("ZADMIN_CHANNEL_TARGET:"+id);
    await env.BOT_STATE.delete("ZADMIN_NEW_ADMIN:"+id);
    await env.BOT_STATE.delete("ZADMIN_RESET_PENDING:"+id);
    await env.BOT_STATE.delete("ZADMIN_BAN_PENDING:"+id);
    await env.BOT_STATE.delete("ZADMIN_DIRECT_TARGET:"+id);
    await env.BOT_STATE.delete("ZADMIN_ARTICLE_DRAFT:"+id);
    await env.BOT_STATE.delete("ZADMIN_SETTING_TARGET:"+id);
    await env.BOT_STATE.delete("ZADMIN_APP_SETTING_TARGET:"+id);
    await send(env, chatId, "عملیات لغو شد.", mainMenu());
    return true;
  }
  if (mode === "app_setting_value") {
    const key=await env.BOT_STATE.get("ZADMIN_APP_SETTING_TARGET:"+id);
    const field=APP_SETTINGS_FIELDS.find(x=>x[0]===key);
    if(!field||text.length<3||text.length>1200){await send(env,chatId,"مقدار نامعتبر است؛ متن باید بین ۳ تا ۱۲۰۰ نویسه باشد.");return true;}
    if(key==="support_username"&&!/^(@[A-Za-z0-9_]{5,}|https:\/\/t\.me\/[A-Za-z0-9_]{5,})$/i.test(text)){await send(env,chatId,"شناسه پشتیبانی باید @username یا لینک https://t.me/username باشد.");return true;}
    if(key==="order_url"&&!text.toLowerCase().startsWith("https://")){await send(env,chatId,"لینک سفارش باید با https:// شروع شود.");return true;}
    await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,text).run();
    await env.BOT_STATE.delete("ZADMIN_APP_SETTING_TARGET:"+id);await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await audit(env,id,"app_setting_update",key,"length="+text.length);
    await settingsPanel(env,chatId,null);return true;
  }
  if (mode === "free_offer_text") {
    if(text.length<3||text.length>3500){await send(env,chatId,"متن پیشنهاد باید بین ۳ تا ۳۵۰۰ نویسه باشد.");return true;}
    await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('free_offer_text',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(text).run();
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await audit(env,id,"free_offer_text_update","", "length="+text.length);
    await freeOfferPanel(env,chatId,null);return true;
  }
  if (mode === "setting_value") {
    const key=await env.BOT_STATE.get("ZADMIN_SETTING_TARGET:"+id);
    const field=EDITABLE_SETTINGS.find(x=>x[0]===key);
    const value=Number(text.replace(/[٬,،\s]/g,""));
    if(!field||!Number.isSafeInteger(value)||value<field[2]||value>field[3]){await send(env,chatId,"مقدار نامعتبر است؛ بازه مجاز: "+(field?field[2]+" تا "+field[3]:"نامشخص"));return true;}
    await env.DB.prepare("INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,String(value)).run();
    await env.BOT_STATE.delete("EXT_SETTING:"+key).catch(()=>{});
    await env.BOT_STATE.delete("ZADMIN_SETTING_TARGET:"+id);await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await audit(env,id,"setting_update",key,String(value));
    await settingsPanel(env,chatId,null);return true;
  }
  if (mode === "ban_reason") {
    const raw=await env.BOT_STATE.get("ZADMIN_BAN_PENDING:"+id);let pending;try{pending=JSON.parse(raw||"null");}catch{pending=null;}
    if(!pending||pending.action!=="ban"){await env.BOT_STATE.delete("ZADMIN_MODE:"+id);return true;}
    pending.reason=text==="/skip"?"بدون توضیح":text.slice(0,300);
    await env.BOT_STATE.put("ZADMIN_BAN_PENDING:"+id,JSON.stringify(pending),{expirationTtl:180});
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await send(env,chatId,"⚠️ <b>تأیید مسدودسازی</b>\nکاربر: <code>"+esc(pending.target)+"</code>\nدلیل: "+esc(pending.reason)+"\nتأیید می‌کنی؟",keyboard([[["✅ تأیید","zadmin:banconfirm"],["❌ لغو","zadmin:bancancel"]]]));
    return true;
  }
  if (mode === "direct_target") {
    if(!/^\d{3,25}$/.test(text)){await send(env,chatId,"شناسه کاربر باید فقط عدد باشد.");return true;}
    const target=await env.DB.prepare("SELECT telegram_id FROM users WHERE telegram_id=?").bind(text).first();
    if(!target){await send(env,chatId,"کاربر پیدا نشد یا هنوز ربات را Start نکرده است.");return true;}
    await env.BOT_STATE.put("ZADMIN_DIRECT_TARGET:"+id,text,{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"direct_message",{expirationTtl:STATE_TTL});
    await send(env,chatId,"متن پیام برای کاربر "+text+" را بفرست.");
    return true;
  }
  if (mode === "direct_message") {
    const target=await env.BOT_STATE.get("ZADMIN_DIRECT_TARGET:"+id);
    if(!target||text.length<1||text.length>3500){await send(env,chatId,"متن پیام نامعتبر است.");return true;}
    await telegram(env,"sendMessage",{chat_id:target,text});
    await env.BOT_STATE.delete("ZADMIN_DIRECT_TARGET:"+id);await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await audit(env,id,"admin_direct_message",target,"text_length="+text.length);
    await send(env,chatId,"پیام مستقیم ارسال شد.",mainMenu());return true;
  }
  if (mode === "user_note") {
    const target=await env.BOT_STATE.get("ZADMIN_NOTE_TARGET:"+id);
    if(!target||text.length<2||text.length>1000){await send(env,chatId,"یادداشت باید بین ۲ تا ۱۰۰۰ نویسه باشد.");return true;}
    await env.DB.prepare("INSERT INTO zerynx_admin_user_notes(telegram_id,note,actor_id) VALUES(?,?,?)").bind(String(target),text,id).run();
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);await env.BOT_STATE.delete("ZADMIN_NOTE_TARGET:"+id);
    await audit(env,id,"user_note_add",target,"length="+text.length);
    await userNotes(env,chatId,null,target);return true;
  }
  if (mode === "ticket_reply") {
    const ticketId=await env.BOT_STATE.get("ZADMIN_TICKET_TARGET:"+id);
    const ticket=await env.DB.prepare("SELECT telegram_id,chat_id,status FROM tickets WHERE id=?").bind(Number(ticketId)).first();
    if(!ticket||ticket.status==="closed"){await env.BOT_STATE.delete("ZADMIN_MODE:"+id);await env.BOT_STATE.delete("ZADMIN_TICKET_TARGET:"+id);await send(env,chatId,"تیکت پیدا نشد یا بسته شده است.");return true;}
    await telegram(env,"sendMessage",{chat_id:ticket.chat_id||ticket.telegram_id,text:"📩 پاسخ پشتیبانی · تیکت #"+ticketId+"\n\n"+text.slice(0,3500)});
    await env.DB.prepare("UPDATE tickets SET status='answered',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(Number(ticketId)).run();
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);await env.BOT_STATE.delete("ZADMIN_TICKET_TARGET:"+id);
    await audit(env,id,"support_reply",ticketId);
    await send(env,chatId,"پاسخ برای کاربر ارسال شد.",mainMenu());return true;
  }
  if (mode === "article_title") {
    if(text.length<3||text.length>200){await send(env,chatId,"عنوان باید بین ۳ تا ۲۰۰ نویسه باشد.");return true;}
    await env.BOT_STATE.put("ZADMIN_ARTICLE_DRAFT:"+id,JSON.stringify({title:text}),{expirationTtl:1800});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"article_body",{expirationTtl:1800});
    await send(env,chatId,"متن کامل مقاله را بفرست.");
    return true;
  }
  if (mode === "article_body") {
    const raw=await env.BOT_STATE.get("ZADMIN_ARTICLE_DRAFT:"+id);let draft;try{draft=JSON.parse(raw||"null");}catch{draft=null;}
    if(!draft){await env.BOT_STATE.delete("ZADMIN_MODE:"+id);return true;}
    if(text.length<30||text.length>12000){await send(env,chatId,"متن مقاله باید بین ۳۰ تا ۱۲۰۰۰ نویسه باشد.");return true;}
    const result=await env.DB.prepare("INSERT INTO z36_articles(title,body,status,created_by) VALUES(?,?,'draft',?)").bind(draft.title,text,id).run();
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);await env.BOT_STATE.delete("ZADMIN_ARTICLE_DRAFT:"+id);
    await audit(env,id,"article_create",result.meta?.last_row_id,draft.title);
    await send(env,chatId,"مقاله به‌صورت پیش‌نویس ثبت شد.",keyboard([[["📄 فهرست مقاله‌ها","zadmin:articlelist"],["🏠 منو","zadmin:home"]]]));return true;
  }
  if (mode === "admin_add_id") {
    await env.BOT_STATE.delete("ZADMIN_MODE:" + id);
    if (!/^\d{3,25}$/.test(text) || text === id) { await send(env,chatId,"شناسه نامعتبر است یا نمی‌توانی خودت را دوباره اضافه کنی."); return true; }
    await env.BOT_STATE.put("ZADMIN_NEW_ADMIN:"+id,text,{expirationTtl:STATE_TTL});
    await send(env,chatId,"نقش مدیر جدید را انتخاب کن:",keyboard([
      [["مدیر کامل","zadmin:adminrole:admin:"+text]],
      [["پشتیبانی","zadmin:adminrole:support:"+text],["مدیر محتوا","zadmin:adminrole:content:"+text]],
      [["❌ لغو","zadmin:home"]]
    ]));
    return true;
  }
  if (mode === "channel_add_id") {
    if (!/^(@[A-Za-z0-9_]{5,}|-100\d+)$/.test(text)) { await send(env,chatId,"شناسه کانال باید @username یا شناسه -100 باشد."); return true; }
    await env.BOT_STATE.put("ZADMIN_CHANNEL_WIZARD:"+id,JSON.stringify({step:"title",chat_id:text}),{expirationTtl:STATE_TTL});
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id);
    await send(env,chatId,"عنوان نمایشی کانال را بفرست.");
    return true;
  }
  if (mode === "channel_edit_url") {
    const target=await env.BOT_STATE.get("ZADMIN_CHANNEL_TARGET:"+id);
    if (!target || !text.toLowerCase().startsWith("https://")) { await send(env,chatId,"لینک باید با https:// شروع شود."); return true; }
    await env.DB.prepare("UPDATE zerynx_channels SET invite_url=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(text.slice(0,500),Number(target)).run();
    await env.BOT_STATE.delete("ZADMIN_MODE:"+id); await env.BOT_STATE.delete("ZADMIN_CHANNEL_TARGET:"+id);
    await audit(env,id,"channel_invite_update",target);
    await send(env,chatId,"لینک عضویت به‌روزرسانی شد.",mainMenu()); return true;
  }
  const channelWizardRaw=await env.BOT_STATE.get("ZADMIN_CHANNEL_WIZARD:"+id).catch(()=>null);
  if(channelWizardRaw&&!hasPermission(role,"channels")){
    await env.BOT_STATE.delete("ZADMIN_CHANNEL_WIZARD:"+id);
    await send(env,chatId,"مجوز مدیریت کانال‌ها دیگر فعال نیست.");return true;
  }
  if (channelWizardRaw) {
    let wizard; try { wizard=JSON.parse(channelWizardRaw); } catch { wizard=null; }
    if (!wizard) { await env.BOT_STATE.delete("ZADMIN_CHANNEL_WIZARD:"+id); return true; }
    if (text === "/cancel") { await env.BOT_STATE.delete("ZADMIN_CHANNEL_WIZARD:"+id); await send(env,chatId,"افزودن کانال لغو شد.",mainMenu()); return true; }
    if (wizard.step === "title") {
      wizard.title=text.slice(0,100); wizard.step="url";
      await env.BOT_STATE.put("ZADMIN_CHANNEL_WIZARD:"+id,JSON.stringify(wizard),{expirationTtl:STATE_TTL});
      await send(env,chatId,"لینک دعوت https://t.me/... را بفرست.");
      return true;
    }
    if (wizard.step === "url") {
      if (!text.toLowerCase().startsWith("https://")) { await send(env,chatId,"لینک معتبر https:// بفرست."); return true; }
      try {
        const me=await telegram(env,"getMe",{});
        const member=await telegram(env,"getChatMember",{chat_id:wizard.chat_id,user_id:me.id});
        if (!["creator","administrator"].includes(member.status)) throw new Error("bot is not channel admin");
      } catch { await send(env,chatId,"ربات باید در کانال مدیر باشد و شناسه کانال قابل دسترسی باشد."); return true; }
      await env.DB.prepare("INSERT INTO zerynx_channels(chat_id,title,invite_url,created_by) VALUES(?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,invite_url=excluded.invite_url,is_active=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(wizard.chat_id,wizard.title,text.slice(0,500),id).run();
      await env.BOT_STATE.delete("ZADMIN_CHANNEL_WIZARD:"+id);
      await audit(env,id,"channel_add",wizard.chat_id,wizard.title);
      await send(env,chatId,"کانال ثبت و فعال شد.",mainMenu()); return true;
    }
  }
  if (mode === "search") {
    await env.BOT_STATE.delete("ZADMIN_MODE:" + id);
    if (!/^\d{3,25}$/.test(text)) { await send(env,chatId,"شناسه باید فقط عدد باشد."); return true; }
    await userDetail(env,chatId,null,text);
    return true;
  }
  if (pendingRaw) {
    let pending;
    try { pending = JSON.parse(pendingRaw); } catch { await env.BOT_STATE.delete("ZADMIN_PENDING:" + id); return true; }
    if (pending.step === "amount") {
      const amount = Number(text.replace(/[٬,،\s]/g,""));
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000000) { await send(env,chatId,"مبلغ نامعتبر است؛ عدد صحیح مثبت بفرست."); return true; }
      pending.amount = amount; pending.step = "reason";
      await env.BOT_STATE.put("ZADMIN_PENDING:" + id,JSON.stringify(pending),{expirationTtl:STATE_TTL});
      await send(env,chatId,"دلیل این تغییر موجودی را بفرست (حداکثر ۳۰۰ نویسه).");
      return true;
    }
    if (pending.step === "reason") {
      pending.reason = text.slice(0,300) || "بدون توضیح";
      pending.step = "confirm";
      await env.BOT_STATE.put("ZADMIN_PENDING:" + id,JSON.stringify(pending),{expirationTtl:STATE_TTL});
      await send(env,chatId,"🧾 <b>تأیید تغییر موجودی</b>\n\nکاربر: <code>"+esc(pending.targetId)+"</code>\nعملیات: "+(pending.action==="credit"?"افزایش":"کاهش")+"\nمبلغ: <b>"+pending.amount.toLocaleString("en-US")+" ZP</b>\nدلیل: "+esc(pending.reason)+"\n\nآیا تأیید می‌کنی؟",keyboard([[["✅ تأیید", "zadmin:balance:confirm"],["❌ لغو", "zadmin:balance:cancel"]]]));
      return true;
    }
    return true;
  }
  if (text === "/admin" || text === "🛡️ پنل ادمین") {
    await audit(env,id,"admin_panel_open",id);
    await send(env,chatId,"🛡️ <b>پنل مدیریت ZERYNX AI</b>\nیک بخش را انتخاب کن:",mainMenu());
    return true;
  }
  return false;
}
async function onCallback(env, query) {
  const id = String(query.from?.id || ""), chatId = query.message?.chat?.id, messageId = query.message?.message_id;
  const callbackData = String(query.data || "");
  if (["menu:admin", "admin:home", "admin:extended"].includes(callbackData)) {
    if (!id || !chatId || query.message?.chat?.type !== "private") {
      await answer(env, query.id, "پنل مدیریت فقط در گفت‌وگوی خصوصی در دسترس است.");
      return true;
    }
    const entryRole = await roleFor(env, id);
    if (!entryRole || (entryRole.is_active !== undefined && Number(entryRole.is_active) !== 1) || !(await canManage(env,id))) {
      await answer(env, query.id, "⛔ دسترسی مدیریتی ندارید.", true);
      return true;
    }
    await answer(env, query.id);
    if (callbackData === "admin:extended") {
      await edit(env,chatId,messageId,"🛡️ <b>پنل مدیریت ZERYNX AI</b>\\nیک بخش را انتخاب کن:",mainMenu());
    } else {
      await send(env, chatId, "🛡️ <b>پنل مدیریت ZERYNX AI</b>\\n\\nهمه ابزارهای مدیریتی از این بخش در دسترس هستند:", mainMenu());
    }
    return true;
  }
  if (!id || !chatId || !callbackData.startsWith("zadmin:")) return false;
  const role = await roleFor(env,id);
  if (!role || (role.is_active !== undefined && Number(role.is_active) !== 1) || !(await canManage(env,id))) {
    await answer(env,query.id,"فقط ادمین اصلی به پنل کامل دسترسی دارد.");
    return true;
  }
  const data = String(query.data).split(":");
  await answer(env,query.id);
  const action = data[1];
  const requiredPermission=permissionForAdminAction(action);
  if(requiredPermission===undefined){
    await answer(env,query.id,"این مسیر مدیریتی تعریف نشده است.");
    return true;
  }
  if (["adminadd","admin","adminperms","adminrole","adminperm","adminremove","adminremoveconfirm","adminremovecancel","vpn","configwizard","vpnusers","vpnuser","vpnaccess","vpndelete"].includes(action) && !(await canManage(env,id))) {
    await answer(env,query.id,"فقط ادمین اصلی می‌تواند نقش‌ها و مجوزها را تغییر دهد.");
    return true;
  }

  if (requiredPermission && !hasPermission(role,requiredPermission)) { await answer(env,query.id,"برای این بخش مجوز نداری."); return true; }
  if (action === "control") { await edit(env,chatId,messageId,"🛡️ <b>پنل مدیریت ZERYNX AI</b>",mainMenu()); return true; }
  if (action === "home") { await edit(env,chatId,messageId,"🛡️ <b>پنل مدیریت ZERYNX AI</b>\nیک بخش را انتخاب کن:",mainMenu()); return true; }
  if (action === "notes") { await userNotes(env,chatId,messageId,data[2]);return true; }
  if (action === "noteadd") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"user_note",{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_NOTE_TARGET:"+id,String(data[2]),{expirationTtl:STATE_TTL});
    await send(env,chatId,"یادداشت داخلی برای کاربر "+data[2]+" را بفرست (حداکثر ۱۰۰۰ نویسه). برای لغو /cancel را بفرست.");return true;
  }
  if (action === "direct") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"direct_target",{expirationTtl:STATE_TTL});
    await send(env,chatId,"شناسه عددی کاربر مقصد را بفرست.");
    return true;
  }
  if (action === "support") { await supportTickets(env,chatId,messageId); return true; }
  if (action === "supportticket") { await supportTicketDetail(env,chatId,messageId,data[2]); return true; }
  if (action === "supportreply") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"ticket_reply",{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_TICKET_TARGET:"+id,String(data[2]),{expirationTtl:STATE_TTL});
    await send(env,chatId,"متن پاسخ تیکت #"+data[2]+" را بفرست. برای لغو /cancel را بفرست.");return true;
  }
  if (action === "supportclose") {
    await env.DB.prepare("UPDATE tickets SET status='closed',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(Number(data[2])).run();
    await audit(env,id,"support_close",data[2]);
    await supportTickets(env,chatId,messageId);return true;
  }
  if (action === "supportreopen") {
    await env.DB.prepare("UPDATE tickets SET status='open',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(Number(data[2])).run();
    await audit(env,id,"support_reopen",data[2]);
    await supportTickets(env,chatId,messageId);return true;
  }
  if (action === "articlelist") { await articleList(env,chatId,messageId);return true; }
  if (action === "articlecreate") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"article_title",{expirationTtl:STATE_TTL});
    await send(env,chatId,"عنوان مقاله جدید را بفرست. برای لغو /cancel را بفرست.");return true;
  }
  if (action === "article") { await articleDetail(env,chatId,messageId,data[2]);return true; }
  if (action === "articlepublish" || action === "articlearchive") {
    const status=action==="articlepublish"?"published":"archived";
    await env.DB.prepare("UPDATE z36_articles SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(status,Number(data[2])).run();
    await audit(env,id,"article_"+status,data[2]);
    await articleDetail(env,chatId,messageId,data[2]);return true;
  }
  if (action === "challengelist") { await challengeList(env,chatId,messageId);return true; }
  if (action === "challenge") {
    const row=await env.DB.prepare("SELECT id,title,subject,description,rules,hints,evaluation_criteria,status,deadline_at FROM z36_challenges WHERE id=?").bind(Number(data[2])).first();
    if(!row){await edit(env,chatId,messageId,"چالش پیدا نشد.",keyboard([[["⬅️ چالش‌ها","zadmin:challengelist"]]]));return true;}
    await edit(env,chatId,messageId,"🧩 <b>"+esc(row.title)+"</b> · "+esc(row.status)+"\nموضوع: "+esc(row.subject)+"\n\n"+esc(String(row.description||"").slice(0,900)),keyboard([
      [["🚀 انتشار","zadmin:challengepublish:"+data[2]],["📦 آرشیو","zadmin:challengearchive:"+data[2]]],
      [["⬅️ چالش‌ها","zadmin:challengelist"],["🏠 منو","zadmin:home"]]
    ]));return true;
  }
  if (action === "challengepublish" || action === "challengearchive") {
    const status=action==="challengepublish"?"published":"archived";
    await env.DB.prepare("UPDATE z36_challenges SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(status,Number(data[2])).run();
    await audit(env,id,"challenge_"+status,data[2]);
    await challengeList(env,chatId,messageId);return true;
  }
  if (action === "freeoffer") { await freeOfferPanel(env,chatId,messageId); return true; }
  if (action === "freeofferedit") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"free_offer_text",{expirationTtl:STATE_TTL});
    await send(env,chatId,"متن جدید پیشنهاد رایگان را بفرست (۳ تا ۳۵۰۰ نویسه). برای لغو /cancel را بفرست.");return true;
  }
  if (action === "freeoffertoggle") {
    const row=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='free_offer_enabled'").first();
    const next=String(row?.value==="1"?0:1);
    const offer=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='free_offer_text'").first();
    if(next==="1"&&!offer?.value){await answer(env,query.id,"ابتدا متن پیشنهاد را ثبت کن.");return true;}
    await env.DB.prepare("INSERT INTO zerynx_app_settings(key,value) VALUES('free_offer_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(next).run();
    await audit(env,id,"free_offer_toggle","",next);await freeOfferPanel(env,chatId,messageId);return true;
  }
  if (action === "freeofferpreview") {
    const offer=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='free_offer_text'").first();
    await send(env,chatId,offer?.value||"هنوز متنی ثبت نشده است.");
    return true;
  }
  if (action === "appsetting") {
    const key=data[2],field=APP_SETTINGS_FIELDS.find(x=>x[0]===key);
    if(!field){await answer(env,query.id,"این تنظیم قابل ویرایش نیست.");return true;}
    const current=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key=?").bind(key).first();
    await env.BOT_STATE.put("ZADMIN_APP_SETTING_TARGET:"+id,key,{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"app_setting_value",{expirationTtl:STATE_TTL});
    await send(env,chatId,field[1]+" را بفرست. مقدار فعلی: "+String(current?.value||"تنظیم نشده")+"\nبرای لغو /cancel را بفرست.");
    return true;
  }
  if (action === "settings") { await settingsPanel(env,chatId,messageId); return true; }
  if (action === "ai") { await aiPanel(env,chatId,messageId); return true; }
  if (action === "setting") {
    const key=data[2],field=EDITABLE_SETTINGS.find(x=>x[0]===key);
    if(!field){await answer(env,query.id,"این تنظیم قابل ویرایش نیست.");return true;}
    const current=await env.DB.prepare("SELECT value FROM z36_settings WHERE key=?").bind(key).first();
    await env.BOT_STATE.put("ZADMIN_SETTING_TARGET:"+id,key,{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"setting_value",{expirationTtl:STATE_TTL});
    await send(env,chatId,field[1]+" را وارد کن. مقدار فعلی: "+String(current?.value??"پیش‌فرض")+"\nبازه مجاز: "+field[2]+" تا "+field[3]+".");
    return true;
  }
  if (action === "settingtoggle") {
    const key=data[2];
    if(!["runtime_paused","pressure_control_enabled"].includes(key)){await answer(env,query.id,"تنظیم نامعتبر است.");return true;}
    const row=await env.DB.prepare("SELECT value FROM z36_settings WHERE key=?").bind(key).first();
    const next=String(Number(row?.value||0)===1?0:1);
    await env.DB.prepare("INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(key,next).run();
    await env.BOT_STATE.delete("EXT_SETTING:"+key).catch(()=>{});
    await audit(env,id,"setting_toggle",key,next);
    if(key==="runtime_paused") await aiPanel(env,chatId,messageId); else await settingsPanel(env,chatId,messageId);
    return true;
  }
  if (action === "content") { await contentMenu(env,chatId,messageId); return true; }
  if (action === "commerce") { await commerceMenu(env,chatId,messageId); return true; }
  if (action === "vpn") { await vpnMenu(env,chatId,messageId); return true; }
  if (action === "ownerconfig") { await env.BOT_STATE.put("ZADMIN_MODE:"+id,"owner_config_target",{expirationTtl:STATE_TTL}); await send(env,chatId,"شناسه عددی کاربر مقصد را بفرست. برای لغو /cancel را بفرست."); return true; }
  if (action === "vpnusers") { await vpnUsersPage(env,chatId,messageId,data[2]||0); return true; }
  if (action === "vpnuser") { await userDetail(env,chatId,messageId,data[2]); return true; }
  if (action === "vpnaccess") {
    const target=data[2],enabled=data[3]==="1";
    if(!/^\d{3,25}$/.test(target)){await answer(env,query.id,"شناسه کاربر نامعتبر است.");return true;}
    try { await setVpnServiceAccess(env,target,enabled); await audit(env,id,"vpn_access_toggle",target,enabled?"enabled":"disabled"); await userDetail(env,chatId,messageId,target); }
    catch(error){const message=String(error?.message||"خطا در تغییر دسترسی").slice(0,180);await send(env,chatId,"تغییر دسترسی کانفیگ انجام نشد: "+esc(message));await userDetail(env,chatId,messageId,target).catch(()=>{});}
    return true;
  }
  if (action === "vpndelete") {
    const target=data[2];
    if(!/^\d{3,25}$/.test(target)){await answer(env,query.id,"شناسه کاربر نامعتبر است.");return true;}
    const row=await env.DB.prepare("SELECT status FROM zerynx_vpn_services WHERE telegram_id=?").bind(target).first();
    if(row?.status!=="active"){await answer(env,query.id,"کانفیگ فعالی برای این کاربر وجود ندارد.");return true;}
    try { await disableVpnService(env,target); await env.BOT_STATE.delete("ZERYNX_VPN_ACCESS:"+target).catch(()=>{}); await audit(env,id,"vpn_config_delete",target); await userDetail(env,chatId,messageId,target); }
    catch(error){const message=String(error?.message||"حذف کانفیگ ناموفق بود").slice(0,180);await send(env,chatId,"حذف کانفیگ انجام نشد: "+esc(message));await userDetail(env,chatId,messageId,target).catch(()=>{});}
    return true;
  }
  if (action === "qr") {
    await env.BOT_STATE.put("MODE:"+id,"qr",{expirationTtl:300});
    await send(env,chatId,"🔳 لینک کامل HTTP یا HTTPS را بفرست تا QR ساخته شود. برای لغو /cancel را بفرست.");
    return true;
  }
  if (action === "configwizard") {
    await env.BOT_STATE.put("CONFIG_WIZARD:"+id,JSON.stringify({step:"name"}),{expirationTtl:900});
    await send(env,chatId,"🧾 نام نمایشی کانفیگ را بفرست تا فرم تنظیم دستی شروع شود.");
    return true;
  }
  if (action === "channels") { await channels(env,chatId,messageId); return true; }
  if (action === "channel") {
    const channelId=Number(data[2]);
    const row=await env.DB.prepare("SELECT id,chat_id,title,invite_url,is_active FROM zerynx_channels WHERE id=?").bind(channelId).first();
    if(!row){await edit(env,chatId,messageId,"کانال پیدا نشد.",keyboard([[["⬅️ کانال‌ها","zadmin:channels"]]]));return true;}
    await edit(env,chatId,messageId,"📢 <b>"+esc(row.title||row.chat_id)+"</b>\nشناسه: <code>"+esc(row.chat_id)+"</code>\nلینک: "+esc(row.invite_url)+"\nوضعیت: "+(row.is_active?"فعال":"غیرفعال"),keyboard([
      [[row.is_active?"خاموش‌کردن":"فعال‌سازی","zadmin:channeltoggle:"+row.id],["تغییر لینک","zadmin:channelurl:"+row.id]],
      [["حذف کانال","zadmin:channelremove:"+row.id]],
      [["⬅️ کانال‌ها","zadmin:channels"],["🏠 منو","zadmin:home"]]
    ]));return true;
  }
  if (action === "channeladd") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"channel_add_id",{expirationTtl:STATE_TTL});
    await send(env,chatId,"شناسه کانال را به‌شکل @channel یا -100... بفرست. ربات باید مدیر کانال باشد.");
    return true;
  }
  if (action === "channeltoggle") {
    const channelId=Number(data[2]);
    const row=await env.DB.prepare("SELECT is_active,chat_id FROM zerynx_channels WHERE id=?").bind(channelId).first();
    if(!row){await answer(env,query.id,"کانال پیدا نشد.");return true;}
    await env.DB.prepare("UPDATE zerynx_channels SET is_active=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(Number(row.is_active)?0:1,channelId).run();
    await audit(env,id,"channel_toggle",row.chat_id,Number(row.is_active)?"disabled":"enabled");
    await channels(env,chatId,messageId); return true;
  }
  if (action === "channelurl") {
    const channelId=Number(data[2]);
    await env.BOT_STATE.put("ZADMIN_CHANNEL_TARGET:"+id,String(channelId),{expirationTtl:STATE_TTL});
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"channel_edit_url",{expirationTtl:STATE_TTL});
    await send(env,chatId,"لینک دعوت جدید را با https:// بفرست.");
    return true;
  }
  if (action === "channelremove") {
    const channelId=Number(data[2]);
    const row=await env.DB.prepare("SELECT chat_id,title FROM zerynx_channels WHERE id=?").bind(channelId).first();
    if(!row){await answer(env,query.id,"کانال پیدا نشد.");return true;}
    await env.BOT_STATE.put("ZADMIN_CHANNEL_REMOVE:"+id,JSON.stringify({id:channelId,chat_id:row.chat_id}),{expirationTtl:180});
    await edit(env,chatId,messageId,"⚠️ حذف کانال "+esc(row.title||row.chat_id)+" را تأیید می‌کنی؟",keyboard([[["✅ تأیید حذف","zadmin:channelremoveconfirm"],["❌ لغو","zadmin:channels"]]]));
    return true;
  }
  if (action === "channelremoveconfirm") {
    const raw=await env.BOT_STATE.get("ZADMIN_CHANNEL_REMOVE:"+id);
    let p;try{p=JSON.parse(raw||"null");}catch{p=null;}
    if(!p){await edit(env,chatId,messageId,"درخواست حذف منقضی شده است.",keyboard([[["⬅️ کانال‌ها","zadmin:channels"]]]));return true;}
    await env.DB.prepare("DELETE FROM zerynx_channels WHERE id=?").bind(Number(p.id)).run();
    await env.BOT_STATE.delete("ZADMIN_CHANNEL_REMOVE:"+id);
    await audit(env,id,"channel_remove",p.chat_id);
    await channels(env,chatId,messageId);return true;
  }
  if (action === "adminadd") {
    await env.BOT_STATE.put("ZADMIN_MODE:"+id,"admin_add_id",{expirationTtl:STATE_TTL});
    await send(env,chatId,"شناسه عددی تلگرام مدیر جدید را بفرست.");
    return true;
  }
  if (action === "admin") { await adminDetail(env,chatId,messageId,data.slice(2).join(":")); return true; }
  if (action === "adminperms") { await adminPermissions(env,chatId,messageId,data.slice(2).join(":")); return true; }
  if (action === "adminperm") {
    const target=data[2],permission=data[3];
    const row=await env.DB.prepare("SELECT role,permissions_json FROM zerynx_admin_roles WHERE telegram_id=?").bind(target).first();
    if(!row||row.role==="superadmin"){await answer(env,query.id,"مدیر اصلی قابل تغییر نیست.");return true;}
    let perms=rolePermissions(row);
    if(perms.includes("*")) perms=PANEL_PERMISSIONS.map(x=>x[0]);
    perms=perms.includes(permission)?perms.filter(x=>x!==permission):[...perms,permission];
    await env.DB.prepare("UPDATE zerynx_admin_roles SET permissions_json=? WHERE telegram_id=?").bind(JSON.stringify(perms),target).run();
    await audit(env,id,"admin_permission_update",target,permission+":"+perms.includes(permission));
    await adminPermissions(env,chatId,messageId,target);return true;
  }
  if (action === "adminrole") {
    const roleName=data[2],target=data[3];
    const pendingTarget=await env.BOT_STATE.get("ZADMIN_NEW_ADMIN:"+id);
    const defaults={admin:["*"],support:["users","support"],content:["articles","challenges"]};
    if(pendingTarget!==target){await answer(env,query.id,"فرم افزودن مدیر منقضی شده است.");return true;}
    if(!Object.hasOwn(defaults,roleName)||!/^\d{3,25}$/.test(target)||target===await rootId(env)){await answer(env,query.id,"نقش یا شناسه نامعتبر است.");return true;}
    await env.DB.prepare("INSERT INTO zerynx_admin_roles(telegram_id,role,permissions_json,is_active,created_by) VALUES(?,?,?,1,?) ON CONFLICT(telegram_id) DO UPDATE SET role=excluded.role,permissions_json=excluded.permissions_json,is_active=1,created_by=excluded.created_by").bind(target,roleName,JSON.stringify(defaults[roleName]),id).run();
    await env.BOT_STATE.delete("ZADMIN_NEW_ADMIN:"+id);
    await audit(env,id,"admin_role_grant",target,roleName);
    await adminList(env,chatId,messageId);return true;
  }
  if (action === "adminremove") {
    const target=data.slice(2).join(":");
    if(target===await rootId(env)){await answer(env,query.id,"ادمین اصلی قابل حذف نیست.");return true;}
    await env.BOT_STATE.put("ZADMIN_ADMIN_REMOVE:"+id,target,{expirationTtl:180});
    await edit(env,chatId,messageId,"⚠️ حذف دسترسی مدیر <code>"+esc(target)+"</code> را تأیید می‌کنی؟",keyboard([[["✅ تأیید حذف","zadmin:adminremoveconfirm"],["❌ لغو","zadmin:adminremovecancel"]]]));
    return true;
  }
  if (action === "adminremoveconfirm") {
    const target=await env.BOT_STATE.get("ZADMIN_ADMIN_REMOVE:"+id);
    if(!target||target===await rootId(env)){await answer(env,query.id,"درخواست حذف منقضی یا نامعتبر است.");return true;}
    await env.DB.prepare("DELETE FROM zerynx_admin_roles WHERE telegram_id=?").bind(target).run();
    await env.BOT_STATE.delete("ZADMIN_ADMIN_REMOVE:"+id);
    await audit(env,id,"admin_role_revoke",target);
    await adminList(env,chatId,messageId);return true;
  }
  if (action === "adminremovecancel") {
    await env.BOT_STATE.delete("ZADMIN_ADMIN_REMOVE:"+id);
    await adminList(env,chatId,messageId);return true;
  }
  if (action === "dashboard") { await dashboard(env,chatId,messageId); return true; }
  if (action === "users") { await usersPage(env,chatId,messageId,data[2]); return true; }
  if (action === "search") { await beginSearch(env,chatId,id); return true; }
  if (action === "user") { await userDetail(env,chatId,messageId,data.slice(2).join(":")); return true; }
  if (action === "wallet") { await wallet(env,chatId,messageId); return true; }
  if (action === "ledger") { await ledger(env,chatId,messageId,data.slice(2).join(":")); return true; }
  if (action === "admins") { if (!(await canManage(env,id))) { await answer(env,query.id,"فقط ادمین اصلی می‌تواند این بخش را مدیریت کند."); return true; } await adminList(env,chatId,messageId); return true; }
  if (action === "logs") { await logs(env,chatId,messageId,data[2]||"all"); return true; }
  if (action === "health") { await health(env,chatId,messageId); return true; }
  if (action === "capacity") { await capacity(env,chatId,messageId); return true; }
  if (action === "ranking") { await ranking(env,chatId,messageId); return true; }
  if (action === "ban") {
    if (!hasPermission(role,"users")) { await answer(env,query.id,"مجوز مدیریت کاربران ندارید."); return true; }
    const target = data.slice(2).join(":");
    const current = await env.DB.prepare("SELECT is_active FROM zerynx_bans WHERE telegram_id=?").bind(target).first();
    const isBanned = Number(current?.is_active || 0) === 1;
    await env.BOT_STATE.put("ZADMIN_BAN_PENDING:" + id, JSON.stringify({ target, action: isBanned ? "unban" : "ban" }), { expirationTtl: 180 });
    if(!isBanned){
      await env.BOT_STATE.put("ZADMIN_MODE:"+id,"ban_reason",{expirationTtl:180});
      await send(env,chatId,"دلیل مسدودسازی را بفرست؛ برای ثبت بدون دلیل /skip را بزن.");
      return true;
    }
    await edit(env,chatId,messageId,"⚠️ تأیید رفع مسدودیت\\nکاربر: <code>"+esc(target)+"</code>\\nاین عملیات را تأیید می‌کنی؟",keyboard([[["✅ تأیید","zadmin:banconfirm"],["❌ لغو","zadmin:bancancel"]]]));
    return true;
  }
  if (action === "bancancel") {
    await env.BOT_STATE.delete("ZADMIN_BAN_PENDING:" + id);
    await edit(env,chatId,messageId,"عملیات لغو شد.",mainMenu());
    return true;
  }
  if (action === "banconfirm") {
    if (!hasPermission(role,"users")) { await answer(env,query.id,"مجوز مدیریت کاربران ندارید."); return true; }
    const raw = await env.BOT_STATE.get("ZADMIN_BAN_PENDING:" + id);
    let pending; try { pending = JSON.parse(raw || "null"); } catch { pending = null; }
    if (!pending || !/^\d{3,25}$/.test(String(pending.target))) {
      await edit(env,chatId,messageId,"درخواست منقضی یا نامعتبر است.",mainMenu());
      return true;
    }
    if (pending.action === "unban") {
      await env.DB.prepare("UPDATE zerynx_bans SET is_active=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=?").bind(pending.target).run();
      await audit(env,id,"user_unban",pending.target);
    } else {
      await env.DB.prepare("INSERT INTO zerynx_bans(telegram_id,reason,banned_by,is_active) VALUES(?,?,?,1) ON CONFLICT(telegram_id) DO UPDATE SET reason=excluded.reason,banned_by=excluded.banned_by,is_active=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')") .bind(pending.target,pending.reason||"بدون توضیح",id).run();
      await audit(env,id,"user_ban",pending.target,pending.reason||"بدون توضیح");
    }
    await env.BOT_STATE.delete("ZADMIN_BAN_PENDING:" + id);
    await userDetail(env,chatId,messageId,pending.target);
    return true;
  }
  if (action === "balance" && data[2] === "reset") {
    if (!hasPermission(role,"wallet")) { await answer(env,query.id,"مجوز مدیریت کیف پول ندارید.");return true; }
    const target=data[3];
    const user=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(String(target)).first();
    if(!user){await answer(env,query.id,"کاربر پیدا نشد.");return true;}
    await env.BOT_STATE.put("ZADMIN_RESET_PENDING:"+id,String(target),{expirationTtl:180});
    await edit(env,chatId,messageId,"⚠️ <b>تأیید صفر کردن موجودی</b>\nکاربر: <code>"+esc(target)+"</code>\nموجودی فعلی: "+Number(user.zp_balance||0).toLocaleString("en-US")+" ZP\nاین عملیات برگشت‌ناپذیر است. تأیید می‌کنی؟",keyboard([[["✅ صفر کردن موجودی","zadmin:balance:resetconfirm"],["❌ لغو","zadmin:balance:resetcancel"]]]));
    return true;
  }
  if (action === "balance" && data[2] === "resetcancel") {
    await env.BOT_STATE.delete("ZADMIN_RESET_PENDING:"+id);
    await userDetail(env,chatId,messageId,await env.BOT_STATE.get("ZADMIN_TARGET:"+chatId)||"");
    return true;
  }
  if (action === "balance" && data[2] === "resetconfirm") {
    if (!hasPermission(role,"wallet")) { await answer(env,query.id,"مجوز مدیریت کیف پول ندارید.");return true; }
    const target=await env.BOT_STATE.get("ZADMIN_RESET_PENDING:"+id);
    if(!target){await edit(env,chatId,messageId,"درخواست صفر کردن منقضی شده است.",mainMenu());return true;}
    const user=await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(target).first();
    if(!user){await env.BOT_STATE.delete("ZADMIN_RESET_PENDING:"+id);await edit(env,chatId,messageId,"کاربر پیدا نشد.",mainMenu());return true;}
    const amount=Math.max(0,Number(user.zp_balance||0));
    if(amount>0){
      const key="zadmin-reset:"+crypto.randomUUID();
      const result=await env.DB.batch([
        env.DB.prepare("UPDATE users SET zp_balance=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND zp_balance=?").bind(target,amount),
        env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,idempotency_key,actor_id,balance_after,details) SELECT ?,'debit',?,'admin_reset',?,?,0,'Balance reset from admin panel' WHERE changes()=1").bind(target,amount,key,id)
      ]);
      if(!result?.[0]?.meta?.changes){await answer(env,query.id,"موجودی تغییر کرده است؛ دوباره بررسی کن.");return true;}
    }
    await env.BOT_STATE.delete("ZADMIN_RESET_PENDING:"+id);
    await audit(env,id,"wallet_reset",target,"previous_balance="+amount);
    await userDetail(env,chatId,messageId,target);return true;
  }
  if (action === "balance" && data[2] === "cancel") {
    await env.BOT_STATE.delete("ZADMIN_PENDING:" + id);
    await edit(env,chatId,messageId,"عملیات مالی لغو شد.",keyboard([[["⬅️ منو","zadmin:home"]]]));
    return true;
  }
  if (action === "balance" && data[2] === "confirm") {
    if (!hasPermission(role,"wallet")) { await answer(env,query.id,"مجوز مدیریت کیف پول ندارید."); return true; }
    const raw = await env.BOT_STATE.get("ZADMIN_PENDING:" + id);
    let p; try { p = JSON.parse(raw || "null"); } catch { p = null; }
    if (!p || p.step !== "confirm") { await edit(env,chatId,messageId,"فرم مالی منقضی شده است.",mainMenu()); return true; }
    const key = "zadmin:" + crypto.randomUUID();
    const updateSql = p.action === "credit"
      ? "UPDATE users SET zp_balance=COALESCE(zp_balance,0)+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=?"
      : "UPDATE users SET zp_balance=COALESCE(zp_balance,0)-?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE telegram_id=? AND COALESCE(zp_balance,0)>=?";
    const update = p.action === "credit"
      ? env.DB.prepare(updateSql).bind(p.amount,p.targetId)
      : env.DB.prepare(updateSql).bind(p.amount,p.targetId,p.amount);
    const direction = p.action === "credit" ? "credit" : "debit";
    const insert = env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,idempotency_key,actor_id,details) SELECT ?,?,?,?,?,?,? WHERE changes()=1")
      .bind(p.targetId,direction,p.amount,"admin_adjustment",key,id,p.reason);
    const result = await env.DB.batch([update,insert]);
    await env.BOT_STATE.delete("ZADMIN_PENDING:" + id);
    if (!result?.[0]?.meta?.changes) { await edit(env,chatId,messageId,"عملیات انجام نشد؛ کاربر وجود ندارد یا موجودی کافی نیست.",mainMenu()); return true; }
    await audit(env,id,"wallet_"+direction,p.targetId,"amount="+p.amount+";reason="+p.reason);
    const user = await env.DB.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").bind(p.targetId).first();
    await edit(env,chatId,messageId,"✅ تغییر موجودی ثبت شد.\nکاربر: <code>"+esc(p.targetId)+"</code>\nموجودی جدید: <b>"+Number(user?.zp_balance||0).toLocaleString("en-US")+" ZP</b>",keyboard([[["📜 سوابق مالی","zadmin:ledger:"+p.targetId],["👤 پروفایل","zadmin:user:"+p.targetId]],[["🏠 منو","zadmin:home"]]]));
    return true;
  }
  if (action === "balance" && (data[2] === "credit" || data[2] === "debit")) {
    if (!hasPermission(role,"wallet")) { await answer(env,query.id,"مجوز مدیریت کیف پول ندارید."); return true; }
    await beginBalance(env,chatId,id,data[3],data[2]); return true;
  }
  await answer(env,query.id,"این گزینه هنوز در این مرحله فعال نشده است.");
  return true;
}
export async function handleAdminPanelUpdate(update, env) {
  try {
    if (update?.message) return await onMessage(env,update.message);
    if (update?.callback_query) return await onCallback(env,update.callback_query);
    return false;
  } catch (error) {
    console.error("ZERYNX_ADMIN_PANEL_FAILURE", JSON.stringify({
      update_id: update?.update_id || null,
      error: String(error?.message || error).slice(0,300)
    }));
    const chatId = update?.message?.chat?.id || update?.callback_query?.message?.chat?.id;
    if (chatId) {
      try { await send(env,chatId,"⚠️ این عملیات انجام نشد. اطلاعات قبلی حفظ شده؛ لطفاً دوباره تلاش کن یا لاگ Worker را بررسی کن."); } catch {}
    }
    if (update?.callback_query?.id) await answer(env,update.callback_query.id,"عملیات ناموفق بود.");
    return true;
  }
}
