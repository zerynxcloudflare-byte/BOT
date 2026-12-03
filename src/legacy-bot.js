// ZERYNX AI Worker v3.5.0 — audited feature patch for Cloudflare Workers + D1 + KV + Workers AI
// Required bindings: DB (D1), BOT_STATE (KV), Cyber_AI (Workers AI)
// Required secrets: BOT_TOKEN, ADMIN_SETUP_TOKEN

import { telegramApiRequest, retryTransient } from './platform/retry.js';

const VERSION = '4.0.0';
const MODEL = '@cf/google/gemma-4-26b-a4b-it';
const DAILY_REWARD = 50000;
const BOMB_COUNT = 5;
const BOARD_SIZE = 16;
const GROUP_REWARD = 3000;
const GROUP_COOLDOWN_MS = 10 * 60 * 1000;
const CHANNELS = ['@ZerynxITComputer', '@ZerynxITGap', '@archiveCourseZerynx'];
const CHANNEL_URLS = ['https://t.me/ZerynxITComputer', 'https://t.me/ZerynxITGap', 'https://t.me/archiveCourseZerynx'];
// Products are stored in D1 (shop_products_v34); no code edit is needed to add products.

const MENU = [
  [{ text: '🤖 Cyber AI', callback_data: 'menu:ai' }, { text: '🎁 جایزه روزانه', callback_data: 'menu:daily' }],
  [{ text: '💎 موجودی ZP', callback_data: 'menu:balance' }, { text: '💸 انتقال ZP', callback_data: 'menu:transfer' }],
  [{ text: '🏆 رتبه‌بندی', callback_data: 'menu:leaderboard' }, { text: '📆 رتبه هفتگی', callback_data: 'cmd:top_week' }],
  [{ text: '🎯 مأموریت روزانه', callback_data: 'menu:missions' }, { text: '👤 پروفایل من', callback_data: 'menu:profile' }],
  [{ text: '💣 بازی مین', callback_data: 'menu:mines' }, { text: '📈 امتیاز بازی', callback_data: 'menu:score' }],
  [{ text: '🎫 پشتیبانی', callback_data: 'menu:support' }, { text: '🌐 سفارش سایت', callback_data: 'menu:website' }],
  [{ text: '🛍️ فروشگاه', callback_data: 'menu:shop' }, { text: '🌐 پروکسی رایگان', callback_data: 'menu:proxy' }],
  [{ text: '📚 مقاله‌ها', callback_data: 'menu:articles' }, { text: '🧩 چالش امنیتی', callback_data: 'menu:challenges' }],
  [{ text: '📘 راهنما', callback_data: 'menu:help' }],
  [{ text: '📡 دریافت کانفیگ', callback_data: 'menu:config' }, { text: '🔗 دعوت دوستان', callback_data: 'menu:referral' }],
  [{ text: '🔳 ساخت QR', callback_data: 'menu:qr' }, { text: '🚀 تست سرعت', callback_data: 'menu:speed' }]
];

export async function dispatchLegacyUpdate(update, env, ctx) {
  if (update?.message) return handleMessage(env, update.message, ctx);
  if (update?.callback_query) return handleCallback(env, update.callback_query);
  if (update?.edited_message) return handleMessage(env, update.edited_message, ctx);
}

async function tg(env, method, data = {}) {
  if (!env.BOT_TOKEN) throw new Error('Missing BOT_TOKEN secret');
  const result=await telegramApiRequest(env.BOT_TOKEN,method,data);
  return {ok:true,result};
}
async function sendText(env, chatId, text, extra = {}) { return tg(env, 'sendMessage', { chat_id: chatId, text, ...extra }); }
async function answerCb(env, id, text = '', alert = false) {
  try {
    return await tg(env, 'answerCallbackQuery', { callback_query_id: id, text, show_alert: alert });
  } catch (error) {
    const message=String(error?.message||error||'');
    if(/query is too old|response timeout expired|query ID is invalid/i.test(message)){
      console.warn('ZERYNX_CALLBACK_EXPIRED');
      return {ok:false,expired:true};
    }
    throw error;
  }
}
// Inline keyboard: buttons are attached below each message, not shown in the phone typing keyboard.
function keyboard(isAdmin = false) {
  const rows = MENU.map(row => row.map(button => ({ ...button })));
  if (isAdmin) rows.push([{ text: '🛡️ پنل ادمین', callback_data: 'menu:admin' }]);
  return inline(rows);
}
async function isAdmin(env, id) {
  const admin = await env.BOT_STATE.get('ADMIN_ID');
  if (admin && String(admin) === String(id)) return true;
  try {
    const role = await env.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1")
      .bind(String(id)).first();
    return role?.role === 'admin';
  } catch { return false; }
}

async function hasAdminPanelAccess(env,id) {
  const root=await env.BOT_STATE.get('ADMIN_ID').catch(()=>null);
  if(root&&String(root)===String(id)) return true;
  const row=await env.DB.prepare("SELECT is_active FROM zerynx_admin_roles WHERE telegram_id=?")
    .bind(String(id)).first().catch(()=>null);
  return Number(row?.is_active||0)===1;
}
export async function hasAdminPermission(env,id,permission) {
  const root=await env.BOT_STATE.get('ADMIN_ID').catch(()=>null);
  if(root&&String(root)===String(id)) return true;
  try {
    const role=await env.DB.prepare("SELECT role,permissions_json,is_active FROM zerynx_admin_roles WHERE telegram_id=?").bind(String(id)).first();
    if(!role||Number(role.is_active)!==1) return false;
    let permissions=[];try{permissions=JSON.parse(role.permissions_json||"[]");}catch{}
    return Array.isArray(permissions)&&(permissions.includes("*")||permissions.includes(permission));
  } catch { return false; }
}
async function legacyCallbackPermission(env,id,data) {
  const parts=String(data||"").split(":");
  if(parts[0]==="admin") {
    const action=parts[1];
    if(action==="home"||action==="extended") return true;
    const map={products:"shop",product_new:"shop",product_confirm:"shop",product_cancel:"shop",product_detail:"shop",product_toggle:"shop",users:"users",search:"users",user:"users",credit:"wallet",debit:"wallet",stats:"dashboard",tickets:"support",broadcast:"broadcast",broadcast_pause:"broadcast",broadcast_resume:"broadcast",broadcast_cancel:"broadcast",direct:"support"};
    if(action.startsWith("message_")) {
      const raw=await env.BOT_STATE.get("ADMIN_MESSAGE_WIZARD:"+id).catch(()=>null);
      let state;try{state=JSON.parse(raw||"null");}catch{}
      return hasAdminPermission(env,id,state?.type==="broadcast"?"broadcast":"support");
    }
    return map[action]?hasAdminPermission(env,id,map[action]):false;
  }
  if(parts[0]==="z36admin") {
    const action=parts[1];
    const map={proxy:"proxy",proxy_new:"proxy",confirm_proxy:"proxy",discounts:"shop",article_new:"articles",confirm_article:"articles",articles:"articles",challenges:"challenges",settings:"settings"};
    if(action==="cancel_wizard") {
      const raw=await env.BOT_STATE.get("ADMIN_WIZARD:"+id).catch(()=>null);
      let state;try{state=JSON.parse(raw||"null");}catch{}
      return hasAdminPermission(env,id,state?.type==="proxy"?"proxy":state?.type==="article"?"articles":"challenges");
    }
    return map[action]?hasAdminPermission(env,id,map[action]):false;
  }
  return false;
}
function inline(rows) { return { inline_keyboard: rows.map(row => row.map(button => ({ ...button, style: button.style || (/disable|remove|cancel|reject|ban/i.test(String(button.callback_data||'')) ? 'danger' : /buy|confirm|enable|approve|success|daily/i.test(String(button.callback_data||'')) ? 'success' : 'primary') }))) }; }
function html(s = '') { return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
function nameOf(u) { return u?.first_name || (u?.username ? `@${u.username}` : 'کاربر'); }
function zp(n) { return `${Number(n || 0).toLocaleString('en-US')} ZP`; }
function nowSql() { return "strftime('%Y-%m-%dT%H:%M:%fZ','now')"; }

// ---- D1 users / transactions ----
async function ensureUser(env, u) {
  if (!u?.id || u.is_bot) return false;
  const inserted=await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_id,username,first_name,zp_balance) VALUES (?,?,?,50000)")
    .bind(String(u.id),u.username||null,u.first_name||null).run();
  if(!inserted.meta?.changes) {
    await env.DB.prepare(`UPDATE users SET username=?,first_name=?,updated_at=${nowSql()} WHERE telegram_id=?`)
      .bind(u.username||null,u.first_name||null,String(u.id)).run();
  }
  return Boolean(inserted.meta?.changes);
}
async function notifyNewUserToOwner(env,u,message) {
  const id=String(u?.id||"");
  if(!id||u?.is_bot) return;
  const noticeKey="ZERYNX_NEW_USER_NOTICE:"+id;
  if(await env.BOT_STATE?.get(noticeKey).catch(()=>null)) return;
  const ownerId=await env.BOT_STATE?.get("ADMIN_ID").catch(()=>null);
  if(!ownerId) return;
  const timestamp=Number(message?.date)||Math.floor(Date.now()/1000);
  const joinedAt=new Date(timestamp*1000).toLocaleString("fa-IR",{
    timeZone:"Asia/Tehran",dateStyle:"full",timeStyle:"medium"
  });
  const fullName=[u.first_name,u.last_name].filter(Boolean).join(" ")||"—";
  const username=u.username?"@"+u.username:"ندارد";
  const notice="🆕 <b>کاربر جدید وارد ربات شد</b>\n\n"+
    "👤 نام: "+html(fullName)+"\n"+
    "🔗 یوزرنیم: "+html(username)+"\n"+
    "🆔 شناسه تلگرام: <code>"+html(id)+"</code>\n"+
    "📅 روز و ساعت اولین ورود: "+html(joinedAt)+"\n"+
    "🕰 منطقه زمانی: تهران";
  await sendText(env,ownerId,notice,{parse_mode:"HTML"});
  await env.BOT_STATE?.put(noticeKey,"1");
}
async function getUser(env, id) { return env.DB.prepare('SELECT * FROM users WHERE telegram_id=?').bind(String(id)).first(); }
async function logTx(env, sender, receiver, amount, type, ref = null) {
  return env.DB.prepare('INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type, reference_id) VALUES (?, ?, ?, ?, ?)')
    .bind(sender == null ? 'SYSTEM' : String(sender), receiver == null ? 'SYSTEM' : String(receiver), amount, type, ref == null ? null : String(ref)).run();
}
function transferError(reason) {
  return ({ self:'❌ نمی‌تونی به خودت ZP انتقال بدی.', amount:'❌ مبلغ باید عدد صحیح مثبت باشد.', missing:'❌ یکی از کاربران در دیتابیس ثبت نشده است.', balance:'❌ موجودی ZP کافی نیست.' })[reason] || '❌ انتقال انجام نشد؛ دوباره تلاش کن.';
}

// Atomic conditional transfer: the second and third statements only run when the prior statement changed one row.
async function transferZP(env, from, to, amount) {
  if (String(from) === String(to)) return { ok:false, reason:'self' };
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok:false, reason:'amount' };
  const a = await getUser(env, from), b = await getUser(env, to);
  if (!a || !b) return { ok:false, reason:'missing' };
  if (await isAdmin(env, from)) {
    // Admin has an infinite wallet: credit the recipient, but never debit the admin.
    // Keep the transaction type compatible with the existing transfer ledger.
    const results = await env.DB.batch([
      env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?, updated_at=${nowSql()} WHERE telegram_id=?`).bind(amount, String(to)),
      env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type, reference_id) SELECT ?, ?, ?, 'transfer', 'admin-infinite' WHERE changes()=1`).bind(String(from), String(to), amount)
    ]);
    return results[0]?.meta?.changes ? {ok:true} : {ok:false,reason:'missing'};
  }
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?, updated_at=${nowSql()} WHERE telegram_id=? AND zp_balance>=?`).bind(amount, String(from), amount),
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?, updated_at=${nowSql()} WHERE telegram_id=? AND changes()=1`).bind(amount, String(to)),
    env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type) SELECT ?, ?, ?, 'transfer' WHERE changes()=1`).bind(String(from), String(to), amount)
  ]);
  if (!results[0]?.meta?.changes || !results[1]?.meta?.changes) return { ok:false, reason:'balance' };
  return { ok:true };
}

async function checkMembership(env, userId) {
  let channels = CHANNELS;
  try {
    const rows = await env.DB.prepare('SELECT chat_id FROM zerynx_channels WHERE is_active=1 ORDER BY sort_order,id').all();
    channels = (rows.results || []).map(x => x.chat_id);
  } catch {}
  for (const channel of channels) {
    try {
      const r = await tg(env, 'getChatMember', { chat_id: channel, user_id: userId });
      if (!r.ok || !['creator','administrator','member'].includes(r.result?.status)) return false;
    } catch { return false; }
  }
  return true;
}

async function membershipPrompt(env, chatId) {
  let channels = CHANNEL_URLS.map((url, i) => ({ title:`کانال ${i+1}`, invite_url:url }));
  try {
    const rows = await env.DB.prepare('SELECT title,invite_url FROM zerynx_channels WHERE is_active=1 ORDER BY sort_order,id').all();
    channels = rows.results || [];
  } catch {}
  const rows = channels.filter(c => /^https:\/\//i.test(String(c.invite_url||''))).map((c, i) =>
    [{ text:`عضویت در ${String(c.title || `کانال ${i+1}`).slice(0,40)}`, url:c.invite_url }]);
  if (!rows.length) {
    await sendText(env, chatId, '🔐 در حال حاضر کانال اجباری فعالی تعریف نشده است.');
    return;
  }
  rows.push([{ text:'✅ بررسی عضویت',callback_data:'check_membership' }]);
  await sendText(env, chatId, '🔐 <b>ورود به ZERYNX AI</b>\n\nدر کانال‌های فعال عضو شو و بعد بررسی عضویت رو بزن.', { parse_mode:'HTML', reply_markup:inline(rows) });
}

async function mainMenu(env, chatId, user) {
  // Remove the old persistent reply keyboard for users who had an earlier bot version.
  const removedKey = `OLD_REPLY_KEYBOARD_REMOVED:${user.id}`;
  if (!(await env.BOT_STATE.get(removedKey))) {
    await sendText(env, chatId, '⌨️ منوی قدیمی حذف شد؛ از این به بعد دکمه‌ها زیر پیام‌ها نمایش داده می‌شوند.', { reply_markup: { remove_keyboard: true } });
    await env.BOT_STATE.put(removedKey, '1', { expirationTtl: 31536000 });
  }
  await sendText(env, chatId, `سلام ${html(nameOf(user))} 👋\n\nبه <b>کانفیگ رایگان | ZERYNX AI</b> خوش اومدی!\nنسخه: <code>${VERSION}</code>\n\nاز دکمه‌های زیر همین پیام انتخاب کن. 💙`, { parse_mode:'HTML', reply_markup:keyboard(await hasAdminPanelAccess(env, user.id)) });
}

// ---- Balance, daily reward, shop ----
async function showBalance(env, chatId, id) {
  const u = await getUser(env, id);
  const admin = await isAdmin(env, id);
  const balance = admin ? '∞ (بی‌نهایت)' : zp(u?.zp_balance);
  await sendText(env, chatId, `💎 <b>کیف پول ZERYNX</b>\n\nموجودی: <b>${balance}</b>`, { parse_mode:'HTML', reply_markup:keyboard(admin) });
}
async function dailyReward(env, chatId, user) {
  await ensureUser(env, user);
  const reward = Math.max(0, Number(await z36Setting(env,'daily_reward',String(DAILY_REWARD))));
  const key = `DAILY_LOCK:${user.id}`;
  // KV guard reduces duplicate claims; D1's conditional timestamp update is authoritative.
  if (await env.BOT_STATE.get(key)) {
    await sendText(env, chatId, '⏳ جایزه روزانه‌ات رو قبلاً گرفتی. فردا دوباره امتحان کن.'); return;
  }
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?, last_daily_claim_at=${nowSql()}, updated_at=${nowSql()}
      WHERE telegram_id=? AND (last_daily_claim_at IS NULL OR julianday('now')-julianday(last_daily_claim_at)>=1)`)
      .bind(reward, String(user.id)),
    env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type, reference_id)
      SELECT 'SYSTEM', ?, ?, 'daily_reward', 'daily' WHERE changes()=1`).bind(String(user.id), reward)
  ]);
  const r = results[0];
  if (!r?.meta?.changes) {
    const u = await getUser(env, user.id);
    const last = u?.last_daily_claim_at ? Date.parse(u.last_daily_claim_at) : Date.now();
    const rem = Math.max(0, 86400000 - (Date.now() - last));
    await sendText(env, chatId, `⏳ جایزه امروز قبلاً دریافت شده.\nزمان باقی‌مانده: ${Math.floor(rem/3600000)} ساعت و ${Math.floor(rem%3600000/60000)} دقیقه.`); return;
  }
  await env.BOT_STATE.put(key, '1', { expirationTtl:86400 });
  await sendText(env, chatId, `🎉 <b>جایزه روزانه دریافت شد!</b>\n\n💰 پاداش: <b>${zp(reward)}</b>`, { parse_mode:'HTML', reply_markup:keyboard() });
}
async function showShop(env, chatId, page = 0) {
  const pageSize = 6;
  page = Math.max(0, Number(page) || 0);
  const r = await env.DB.prepare('SELECT id, name, price FROM shop_products_v34 WHERE is_active=1 ORDER BY id DESC LIMIT ? OFFSET ?').bind(pageSize + 1, page * pageSize).all();
  const products = r.results || [];
  const hasNext = products.length > pageSize;
  products.splice(pageSize);
  if (!products.length) {
    await sendText(env, chatId, '🛍️ <b>فروشگاه ZERYNX</b>\n\nفعلاً محصول فعالی ثبت نشده است. به‌زودی برمی‌گردیم! 💙', {
      parse_mode: 'HTML', reply_markup: inline([[{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]])
    });
    return;
  }
  const rows = [];
  let body = '🛍️ <b>فروشگاه ZERYNX</b>\n\nمحصول موردنظرت رو انتخاب کن:\n\n';
  for (const product of products) {
    body += `📦 <b>${html(String(product.name).slice(0, 60))}</b>\n💎 قیمت: <b>${zp(product.price)}</b>\n\n`;
    rows.push([{ text: `📦 ${String(product.name).slice(0, 28)}`, callback_data: `product:${product.id}` }]);
  }
  const nav = [];
  if (page > 0) nav.push({ text: '⬅️ قبلی', callback_data: `shop:page:${page - 1}` });
  if (hasNext) nav.push({ text: 'بعدی ➡️', callback_data: `shop:page:${page + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]);
  body += `صفحهٔ ${page + 1}`;
  await sendText(env, chatId, body.slice(0, 3900), { parse_mode: 'HTML', reply_markup: inline(rows) });
}

async function showProduct(env, chatId, productId) {
  const product = await env.DB.prepare('SELECT * FROM shop_products_v34 WHERE id=? AND is_active=1').bind(String(productId)).first();
  if (!product) {
    await sendText(env, chatId, '❌ این محصول دیگر در فروشگاه فعال نیست.', { reply_markup: inline([[{ text: '🛍️ بازگشت به فروشگاه', callback_data: 'menu:shop' }]]) });
    return;
  }
  const description = String(product.description || 'توضیحات تکمیلی پس از خرید ارسال می‌شود.').slice(0, 400);
  const text = `📦 <b>${html(product.name)}</b>\n\n💎 قیمت: <b>${zp(product.price)}</b>\n\n📝 <b>توضیحات محصول</b>\n${html(description)}\n\n${product.delivery_file_id ? '📎 این محصول همراه فایل یا عکس تحویل داده می‌شود.' : '📨 تحویل محصول به‌صورت پیام متنی است.'}`;
  await sendText(env, chatId, text.slice(0, 3900), {
    parse_mode: 'HTML', reply_markup: inline([
      [{ text: `🛒 خرید · ${zp(product.price)}`, callback_data: `buy:${product.id}`, style:'success' }],
      [{ text: '🎟️ خرید با کد تخفیف', callback_data: `buycoupon:${product.id}`, style:'primary' }],
      [{ text: '⬅️ بازگشت به فروشگاه', callback_data: 'menu:shop' }]
    ])
  });
}

async function deliverProduct(env, chatId, product, purchaseId, remaining, adminBuyer) {
  const deliveryText = String(product.delivery_text || 'محصول خریداری‌شده با موفقیت ثبت شد.').slice(0, 1200);
  const text = `🎉 <b>خرید موفق بود!</b>\n\n📦 محصول: <b>${html(product.name)}</b>\n💎 مبلغ: <b>${zp(product.price)}</b>\n🧾 شماره سفارش: <code>${purchaseId}</code>\n💰 موجودی باقی‌مانده: <b>${adminBuyer ? '∞ (بی‌نهایت)' : zp(remaining)}</b>\n\n📝 <b>توضیحات و پیام تحویل</b>\n${html(deliveryText)}\n\nاز خریدت ممنونیم! 💙`;
  const sent = await sendText(env, chatId, text.slice(0, 3900), {
    parse_mode: 'HTML', reply_markup: inline([
      [{ text: '🛍️ بازگشت به فروشگاه', callback_data: 'menu:shop' }],
      [{ text: '🏠 منوی اصلی', callback_data: 'menu:home' }]
    ])
  });
  if (!sent?.ok) throw new Error(`Receipt message failed for purchase ${purchaseId}`);
  if (product.delivery_file_id) {
    const method = product.delivery_file_type === 'photo' ? 'sendPhoto' : product.delivery_file_type === 'video' ? 'sendVideo' : 'sendDocument';
    const field = product.delivery_file_type === 'photo' ? 'photo' : product.delivery_file_type === 'video' ? 'video' : 'document';
    const caption = `📎 فایل/عکس محصول: ${String(product.name).slice(0, 700)}`;
    const media = await tg(env, method, { chat_id: chatId, [field]: product.delivery_file_id, caption });
    if (!media?.ok) {
      console.error(`[SHOP] Product media delivery failed for purchase ${purchaseId}:`, media?.description || media);
      await sendText(env, chatId, `⚠️ سفارش شماره ${purchaseId} ثبت شده، اما ارسال فایل با خطا مواجه شد. لطفاً شماره سفارش را برای پشتیبانی بفرست.`);
      await env.DB.prepare("UPDATE shop_purchases_v34 SET status='delivery_issue' WHERE id=?").bind(purchaseId).run();
      const attempts=await env.DB.prepare("SELECT COUNT(*) n FROM z36_delivery_attempts WHERE purchase_type='shop' AND purchase_id=?").bind(purchaseId).first();
      await env.DB.prepare("INSERT INTO z36_delivery_attempts(purchase_type,purchase_id,attempt_number,status,error_message) VALUES('shop',?,?,?,?)").bind(purchaseId,Number(attempts?.n||0)+1,'failed',String(media?.description||'media delivery failed')).run();
      return;
    }
  }
  await env.DB.prepare("UPDATE shop_purchases_v34 SET status='delivered' WHERE id=? AND status IN ('paid','delivery_issue')").bind(purchaseId).run();
  const attempts=await env.DB.prepare("SELECT COUNT(*) n FROM z36_delivery_attempts WHERE purchase_type='shop' AND purchase_id=?").bind(purchaseId).first();
  await env.DB.prepare("INSERT INTO z36_delivery_attempts(purchase_type,purchase_id,attempt_number,status,error_message) VALUES('shop',?,?,?,?)").bind(purchaseId,Number(attempts?.n||0)+1,'success','').run();
}

async function buyProduct(env, q, requestedProductId) {
  const chat = q.message?.chat;
  const chatId = chat?.id;
  const user = q.from;
  if (!chatId || chat?.type !== 'private') {
    await answerCb(env, q.id, 'خرید فقط در گفت‌وگوی خصوصی انجام می‌شود.', true); return;
  }
  if (!env.DB || !env.BOT_STATE) {
    await answerCb(env, q.id, 'تنظیمات سرور کامل نیست؛ ادمین باید Bindingها را بررسی کند.', true); return;
  }
  if (!user?.id) { await answerCb(env, q.id, 'شناسه کاربر دریافت نشد؛ دوباره تلاش کن.', true); return; }
  if (!(await isAdmin(env, user.id)) && !(await checkMembership(env, user.id))) {
    await answerCb(env, q.id, 'اول عضویت هر سه کانال را تأیید کن.', true);
    await membershipPrompt(env, chatId); return;
  }
  // Always resolve the exact product ID first; never silently charge for another product.
  let product = await env.DB.prepare('SELECT * FROM shop_products_v34 WHERE id=? AND is_active=1').bind(String(requestedProductId)).first();
  if (!product && String(requestedProductId) === 'config6m') {
    product = await env.DB.prepare('SELECT * FROM shop_products_v34 WHERE id=? AND is_active=1').bind('config6m').first();
  }
  if (!product || !Number.isSafeInteger(Number(product.price)) || Number(product.price) <= 0) {
    await answerCb(env, q.id, 'این محصول موجود نیست یا غیرفعال شده است.', true); return;
  }
  const processedKey = `BUY_CALLBACK:${q.id}`;
  const requestKey = `${user.id}:${product.id}:${q.message.message_id}`;
  const lockKey = `BUY_LOCK:${user.id}:${product.id}`;
  let lockOwned = false;
  try {
    if (await env.BOT_STATE.get(processedKey) === 'DONE') {
      await answerCb(env, q.id, 'این خرید قبلاً پردازش شده است.', true); return;
    }
    if (await env.BOT_STATE.get(lockKey)) {
      await answerCb(env, q.id, 'یک خرید در حال پردازش است؛ چند ثانیه دیگر تلاش کن.', true); return;
    }
    await env.BOT_STATE.put(processedKey, 'PROCESSING', { expirationTtl: 300 });
    await env.BOT_STATE.put(lockKey, String(q.id), { expirationTtl: 90 });
    lockOwned = true;
    await ensureUser(env, user);
    const adminBuyer = await isAdmin(env, user.id);
    let purchaseId = null;
    if (adminBuyer) {
      const inserted = await env.DB.prepare(`INSERT INTO shop_purchases_v34 (telegram_id, product_id, product_name, amount, status, request_key)
        SELECT ?, id, name, price, 'paid', ? FROM shop_products_v34 WHERE id=? AND is_active=1`).bind(String(user.id), requestKey, product.id).run();
      if (!inserted.meta?.changes) throw new Error('Product became inactive before admin purchase');
      purchaseId = inserted.meta.last_row_id;
    } else {
      const results = await env.DB.batch([
        env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?, updated_at=${nowSql()}
          WHERE telegram_id=? AND zp_balance>=? AND EXISTS (SELECT 1 FROM shop_products_v34 WHERE id=? AND is_active=1)`)
          .bind(Number(product.price), String(user.id), Number(product.price), product.id),
        env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type, reference_id)
          SELECT ?, 'SYSTEM', ?, 'shop_purchase', ? WHERE changes()=1`)
          .bind(String(user.id), Number(product.price), String(product.id)),
        env.DB.prepare(`INSERT INTO shop_purchases_v34 (telegram_id, product_id, product_name, amount, status, request_key)
          SELECT ?, ?, ?, ?, 'paid', ? WHERE changes()=1`)
          .bind(String(user.id), product.id, product.name, Number(product.price), requestKey)
      ]);
      if (!results[0]?.meta?.changes || !results[2]?.meta?.changes) {
        await env.BOT_STATE.delete(processedKey);
        const account = await getUser(env, user.id);
        await answerCb(env, q.id, 'موجودی ZP کافی نیست یا محصول غیرفعال شده است.', true);
        await sendText(env, chatId, `❌ خرید انجام نشد.\nقیمت محصول: ${zp(product.price)}\nموجودی فعلی: ${zp(account?.zp_balance)}`);
        return;
      }
      purchaseId = results[2].meta.last_row_id;
    }
    await env.BOT_STATE.put(processedKey, 'DONE', { expirationTtl: 86400 });
    const account = adminBuyer ? null : await getUser(env, user.id);
    await answerCb(env, q.id, 'خرید ثبت شد! 🎉');
    await deliverProduct(env, chatId, product, purchaseId, account?.zp_balance, adminBuyer);
  } catch (e) {
    console.error('[SHOP PURCHASE ERROR]', e?.stack || e);
    const existing = await env.DB.prepare('SELECT id, status FROM shop_purchases_v34 WHERE request_key=?').bind(requestKey).first().catch(() => null);
    if (existing) {
      await env.BOT_STATE.put(processedKey, 'DONE', { expirationTtl: 86400 }).catch(() => {});
      await answerCb(env, q.id, 'سفارش ثبت شده؛ وضعیت تحویل را بررسی کن.', true);
      await sendText(env, chatId, `سفارش شماره ${existing.id} ثبت شده است. وضعیت: ${html(existing.status)}. اگر محصول را دریافت نکردی با پشتیبانی تماس بگیر.`);
    } else {
      await env.BOT_STATE.delete(processedKey).catch(() => {});
      await answerCb(env, q.id, 'خرید کامل نشد؛ دوباره تلاش کن.', true);
      await sendText(env, chatId, '❌ خرید کامل نشد. اگر از موجودی کم شده ولی سفارش نمایش داده نمی‌شود، با پشتیبانی تماس بگیر.');
    }
  } finally {
    if (lockOwned) {
      try { if (await env.BOT_STATE.get(lockKey) === String(q.id)) await env.BOT_STATE.delete(lockKey); } catch (e) { console.error('BUY lock cleanup failed:', e); }
    }
  }
}

// ---- Transfers ----
async function privateTransfer(env, message) {
  const m = message.text.trim().match(/^@([A-Za-z0-9_]{5,32})\s+(\d+)$/);
  if (!m) { await sendText(env, message.chat.id, '💸 قالب انتقال:\n<code>@username 1000</code>\nکاربر مقصد باید قبلاً ربات را Start کرده باشد.', { parse_mode:'HTML' }); return; }
  const amount = Number(m[2]);
  if (!Number.isSafeInteger(amount) || amount <= 0) { await sendText(env, message.chat.id, transferError('amount')); return; }
  const recipient = await env.DB.prepare('SELECT * FROM users WHERE lower(username)=? LIMIT 1').bind(m[1].toLowerCase()).first();
  if (!recipient) { await sendText(env, message.chat.id, '❌ کاربر پیدا نشد؛ باید قبلاً ربات را شروع کرده باشد.'); return; }
  const result = await transferZP(env, message.from.id, recipient.telegram_id, amount);
  if (!result.ok) { await sendText(env, message.chat.id, transferError(result.reason)); return; }
  await sendText(env, message.chat.id, `✅ انتقال انجام شد!\nمبلغ: ${zp(amount)}\nمقصد: @${html(m[1])}`);
  try { await sendText(env, recipient.telegram_id, `💰 <b>ZP دریافت کردی!</b>\n\nمبلغ: ${zp(amount)}\nفرستنده: ${html(nameOf(message.from))}`, { parse_mode:'HTML' }); } catch (e) { console.error('DM transfer notice:', e); }
}

// ---- Group commands ----
async function groupMessage(env, m) {
  const text = (m.text || '').trim(), user = m.from, chatId = m.chat.id;
  if (!user || user.is_bot || !text) return;
  await ensureUser(env, user);
  if (text === 'زد') { await groupZed(env, m); return; }
  const tm = text.match(/^انتقال\s+(\d+)$/);
  if (tm) { await groupTransfer(env, m, Number(tm[1])); return; }
  if (text === 'مین') { await sendText(env,chatId,'💣 برای انجام بازی مین، وارد گفت‌وگوی خصوصی ربات شو و از دکمه «بازی مین» یا دستور /mines استفاده کن. بازی در گروه شروع نمی‌شود تا دکمه‌های بازی و برداشت امن بمانند.',{reply_to_message_id:m.message_id}); return; }

}
async function groupZed(env, m) {
  const u = m.from, chatId = m.chat.id, now = Date.now();
  const reward = Math.max(0, Number(await z36Setting(env,'group_reward',String(GROUP_REWARD))));
  const cooldownMs = Math.max(0, Number(await z36Setting(env,'group_reward_cooldown',String(GROUP_COOLDOWN_MS/1000)))) * 1000;
  // Atomic per-user cooldown claim in D1; no KV race for reward eligibility.
  const lock = await env.DB.prepare(`INSERT INTO group_reward_cooldowns (telegram_id, last_claim_at)
    VALUES (?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET last_claim_at=excluded.last_claim_at
    WHERE group_reward_cooldowns.last_claim_at <= ?`)
    .bind(String(u.id), now, now - cooldownMs).run();
  if (!lock.meta?.changes) {
    const row = await env.DB.prepare('SELECT last_claim_at FROM group_reward_cooldowns WHERE telegram_id=?')
      .bind(String(u.id)).first();
    const rem = Math.max(0, cooldownMs - (now - Number(row?.last_claim_at || now)));
    await sendText(env, chatId,
      `⏳ ${html(nameOf(u))}، هنوز وقتش نشده!\n\nدریافت بعدی: <b>${Math.floor(rem / 60000)} دقیقه و ${Math.floor((rem % 60000) / 1000)} ثانیه</b> دیگه.`,
      { parse_mode:'HTML', reply_to_message_id:m.message_id });
    return;
  }
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?, updated_at=${nowSql()} WHERE telegram_id=?`).bind(reward, String(u.id)),
    env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id, receiver_id, amount, type) SELECT 'SYSTEM', ?, ?, 'group_reward' WHERE changes()=1`).bind(String(u.id), reward)
  ]);
  if (!results[0]?.meta?.changes) {
    // Release cooldown if crediting the user failed, so they don't lose their reward opportunity.
    await env.DB.prepare('DELETE FROM group_reward_cooldowns WHERE telegram_id=? AND last_claim_at=?')
      .bind(String(u.id), now).run();
    await sendText(env, chatId, '❌ جایزه ثبت نشد؛ دوباره تلاش کن.');
    return;
  }
  await sendText(env, chatId,
    `⚡ <b>زدن موفق!</b>\n\n👤 بازیکن: ${html(nameOf(u))}\n💰 جایزه: <b>${zp(reward)}</b>\n⏱️ جایزه بعدی پس از ${Math.floor(cooldownMs/60000)} دقیقه`,
    { parse_mode:'HTML', reply_to_message_id:m.message_id });
}
async function groupTransfer(env, m, amount) {
  const recipient = m.reply_to_message?.from, sender = m.from, chatId = m.chat.id;
  if (!m.reply_to_message || !recipient) { await sendText(env, chatId, '💸 برای انتقال، به پیام مقصد ریپلای کن و بنویس <code>انتقال 1000</code>.', { parse_mode:'HTML' }); return; }
  if (recipient.is_bot) { await sendText(env, chatId, '❌ انتقال به ربات امکان‌پذیر نیست.'); return; }
  if (!Number.isSafeInteger(amount) || amount <= 0) { await sendText(env, chatId, transferError('amount')); return; }
  await ensureUser(env, sender); await ensureUser(env, recipient);
  const r = await transferZP(env, sender.id, recipient.id, amount);
  if (!r.ok) { await sendText(env, chatId, transferError(r.reason), { reply_to_message_id:m.message_id }); return; }
  await sendText(env, chatId, `✅ <b>انتقال ZP انجام شد!</b>\n\n👤 فرستنده: ${html(nameOf(sender))}\n👤 گیرنده: ${html(nameOf(recipient))}\n💸 مبلغ: <b>${zp(amount)}</b>`, { parse_mode:'HTML', reply_to_message_id:m.message_id });
  try { await sendText(env, recipient.id, `💰 <b>ZP دریافت کردی!</b>\n\nاز طرف: ${html(nameOf(sender))}\nمبلغ: <b>${zp(amount)}</b>`, { parse_mode:'HTML' }); } catch (e) { console.error('Group DM notification failed:', e); }
}

// ---- ZERYNX MINES · ZP wager engine ----
const MIN_MINES_BET = 10000;
const MAX_MINES_BET = Math.floor(Number.MAX_SAFE_INTEGER / Math.pow(1.6, BOARD_SIZE-BOMB_COUNT));
const MINES_MULTIPLIER = 1.6;
function secureRandomInt(max) {
  if(!Number.isSafeInteger(max)||max<1||max>0x100000000) throw new Error("Invalid random range");
  const range=0x100000000,limit=Math.floor(range/max)*max,values=new Uint32Array(1);
  do { crypto.getRandomValues(values); } while(values[0]>=limit);
  return values[0]%max;
}
function bombsForGame() {
  const cells=Array.from({length:BOARD_SIZE},(_,i)=>i);
  for(let i=cells.length-1;i>0;i--){const j=secureRandomInt(i+1);[cells[i],cells[j]]=[cells[j],cells[i]];}
  return cells.slice(0,BOMB_COUNT);
}
function minePayout(game) {
  const stake=Number(game?.stake),safeCount=Number(game?.safe_count);
  if(!Number.isSafeInteger(stake)||stake<MIN_MINES_BET||stake>MAX_MINES_BET||
     !Number.isInteger(safeCount)||safeCount<0||safeCount>BOARD_SIZE-BOMB_COUNT) {
    throw new Error("Invalid Mines game state");
  }
  const payout=Math.floor(stake*Math.pow(MINES_MULTIPLIER,safeCount));
  if(!Number.isSafeInteger(payout)||payout<=0) throw new Error("Invalid Mines payout");
  return payout;
}
async function startMine(env, chatId, user) {
  if(!user?.id) return;
  await ensureUser(env,user);
  let active=null,dbChecked=false;
  try {
    const row=await env.DB.prepare("SELECT state_json FROM zerynx_mines_wagers WHERE telegram_id=? AND status='active' ORDER BY created_at DESC LIMIT 1").bind(String(user.id)).first();
    dbChecked=true;
    try { const parsed=row?.state_json?JSON.parse(row.state_json):null; if(parsed&&!parsed.ended) active=parsed; } catch {}
  } catch(error) {
    console.error("MINES_ACTIVE_STATE_READ_FAILED",String(error?.message||error).slice(0,160));
  }
  if(active) {
    await env.BOT_STATE.put(`MINES_GAME:${user.id}`,JSON.stringify(active),{expirationTtl:1800}).catch(()=>{});
  } else if(!dbChecked) {
    const cached=await env.BOT_STATE.get(`MINES_GAME:${user.id}`).catch(()=>null);
    try { const parsed=cached?JSON.parse(cached):null; if(parsed&&!parsed.ended) active=parsed; } catch {}
  }
  if(active) {
    await sendText(env,chatId,"♻️ بازی قبلی هنوز فعال است؛ همان بازی را ادامه بده.\n\n"+mineText(active,user),{parse_mode:'HTML',reply_markup:mineKeyboard(active)});
    return;
  }
  const orphan=await env.DB.prepare("SELECT game_id FROM zerynx_mines_wagers WHERE telegram_id=? AND status='active' ORDER BY created_at DESC LIMIT 1").bind(String(user.id)).first().catch(()=>null);
  if(orphan) { await sendText(env,chatId,"⚠️ یک بازی فعال قبلی پیدا شد اما وضعیت آن قابل بازیابی نیست. برای جلوگیری از کسر یا پرداخت اشتباه، بازی جدید فعلاً متوقف شده است."); return; }
  await env.BOT_STATE.put(`MODE:${user.id}`,"mines_bet",{expirationTtl:300});
  const u=await getUser(env,user.id);
  await sendText(env,chatId,
    `💣 <b>ZERYNX MINES · شرط‌بندی ZP</b>\n\nحداقل مبلغ بازی: <b>${zp(MIN_MINES_BET)}</b>\nحداکثر مبلغ فنی: <b>${zp(MAX_MINES_BET)}</b>\nموجودی تو: <b>${zp(u?.zp_balance)}</b>\n\nمبلغ شرط را به‌صورت عدد صحیح بفرست.\n\nضریب هر خانه امن: <b>×1.6</b>\nبرداشت بعد از هر خانه امن امکان‌پذیر است.\nلغو: /cancel`,
    {parse_mode:'HTML'});
}
async function createMine(env,chatId,user,stake) {
  const gameId=crypto.randomUUID().replace(/-/g,"").slice(0,16);
  const game={id:gameId,owner:String(user.id),stake,bombs:bombsForGame(),revealed:[],safe_count:0,pending:null,ended:false,result:null};
  const state=JSON.stringify(game);
  const results=await env.DB.batch([
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?,updated_at=${nowSql()} WHERE telegram_id=? AND zp_balance>=?`).bind(stake,String(user.id),stake),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after,details) SELECT ?,'debit',?,'mines_bet',?,'mines:stake:'||?,'SYSTEM',zp_balance,'Mines initial stake' FROM users WHERE telegram_id=? AND changes()=1").bind(String(user.id),stake,gameId,gameId,String(user.id)),
    env.DB.prepare("INSERT INTO zerynx_mines_wagers(game_id,telegram_id,stake,status,state_json) SELECT ?,?,?,'active',? WHERE changes()=1").bind(gameId,String(user.id),stake,state),
    env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT ?,'SYSTEM',?,'bet',? WHERE changes()=1").bind(String(user.id),stake,gameId)
  ]);
  if(!results[0]?.meta?.changes||!results[1]?.meta?.changes||!results[2]?.meta?.changes){
    await sendText(env,chatId,"❌ شرط ثبت نشد؛ موجودی کافی نیست یا عملیات تکراری بود.");
    return;
  }
  await env.BOT_STATE.put(`MINES_GAME:${user.id}`,state,{expirationTtl:1800});
  await sendText(env,chatId,mineText(game,user),{parse_mode:'HTML',reply_markup:mineKeyboard(game)});
}
function mineText(g,user) {
  const current=g.safe_count?minePayout(g):0;
  const next=Number(g.safe_count||0)<BOARD_SIZE-BOMB_COUNT
    ?minePayout({...g,safe_count:Number(g.safe_count||0)+1}):0;
  const status=g.ended?(g.result==='win'?'🎉 تمام خانه‌های امن پیدا شدند؛ بردی!':g.result==='cashout'?'💰 مبلغ با موفقیت برداشت شد.':'💥 مین پیدا شد؛ شرط این دور از دست رفت.'):(g.pending!==null?'خانه انتخاب‌شده را تأیید کن یا انتخاب را لغو کن.':'یک خانه را انتخاب کن. بعد از هر خانه امن می‌توانی برداشت کنی.');
  return `💣 <b>ZERYNX MINES</b>\n\n👤 بازیکن: ${html(nameOf(user))}\n💎 شرط اولیه: <b>${zp(g.stake)}</b>\n🟢 خانه‌های امن: <b>${g.safe_count}</b> از ${BOARD_SIZE-BOMB_COUNT}\n📈 ضریب فعلی: <b>×${Math.pow(MINES_MULTIPLIER,g.safe_count).toFixed(4)}</b>\n💰 مبلغ قابل برداشت: <b>${zp(current)}</b>\n🎯 برداشت احتمالی پس از خانه امن بعدی: <b>${zp(next)}</b>\n\n${status}\n\nهر خانه امن ضریب کل مبلغ شرط را در ۱.۶ ضرب می‌کند. برخورد با مین یعنی از دست رفتن شرط.`;
}
function mineKeyboard(g) {
  const bombs=Array.isArray(g.bombs)?g.bombs:[],revealed=Array.isArray(g.revealed)?g.revealed:[],rows=[];
  for(let r=0;r<4;r++){
    const row=[];
    for(let c=0;c<4;c++){
      const i=r*4+c,shown=revealed.includes(i),bomb=bombs.includes(i),pending=Number(g.pending)===i;
      row.push({text:shown?(bomb?'💣':'💎'):pending?'❔':'⬜',callback_data:shown?'mine:noop':`mine:pick:${g.id}:${i}`,style:shown?(bomb?'danger':'success'):pending?'primary':'primary'});
    }
    rows.push(row);
  }
  if(g.pending!==null&&!g.ended) rows.push([{text:'✅ تأیید بازکردن خانه',callback_data:`mine:confirm:${g.id}:${g.pending}`,style:'success'},{text:'↩️ لغو انتخاب',callback_data:`mine:cancel:${g.id}`,style:'danger'}]);
  if(!g.ended&&g.safe_count>0&&g.pending===null) rows.push([{text:'💰 برداشت '+zp(minePayout(g)),callback_data:`mine:cashout:${g.id}`,style:'success'},{text:'▶️ ادامه بازی',callback_data:`mine:continue:${g.id}`,style:'primary'}]);
  if(g.ended) rows.push([{text:'🔄 بازی جدید',callback_data:'mine:new',style:'success'},{text:'🏠 منوی اصلی',callback_data:'menu:home',style:'primary'}]);
  return inline(rows);
}
async function settleMineResult(env,userId,game) {
  const won=game.result==='win';
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO zerynx_mines_results_v36(game_id,telegram_id,safe_count,result) VALUES(?,?,?,?)")
      .bind(game.id,String(userId),Number(game.safe_count||0),won?'win':'loss'),
    env.DB.prepare(`UPDATE users SET points=COALESCE(points,0)+?,wins=COALESCE(wins,0)+?,losses=COALESCE(losses,0)+?,games_played=COALESCE(games_played,0)+1,updated_at=${nowSql()} WHERE telegram_id=? AND changes()=1`)
      .bind(Number(game.safe_count||0),won?1:0,won?0:1,String(userId)),
    env.DB.prepare("INSERT INTO zerynx_user_activity(telegram_id,activity_date,mines_games) SELECT ?,date('now'),1 WHERE changes()=1 ON CONFLICT(telegram_id,activity_date) DO UPDATE SET mines_games=mines_games+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(String(userId)),
    env.DB.prepare("INSERT INTO zerynx_mission_progress(telegram_id,mission_date,mission_key,progress) SELECT ?,date('now'),'mines_1',1 WHERE changes()=1 ON CONFLICT(telegram_id,mission_date,mission_key) DO UPDATE SET progress=MIN(1,progress+1),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE claimed_at IS NULL").bind(String(userId))
  ]);
}
async function settleMineLoss(env,userId,game) {
  const result=await env.DB.prepare("UPDATE zerynx_mines_wagers SET status='lost',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE game_id=? AND telegram_id=? AND status='active'").bind(game.id,String(userId)).run();
  if(result.meta?.changes) await settleMineResult(env,userId,{...game,result:'loss'});
}
async function settleMinePayout(env,userId,game) {
  const payout=minePayout(game);
  if(!Number.isSafeInteger(payout)||payout<=0) throw new Error("Invalid Mines payout");
  const results=await env.DB.batch([
    env.DB.prepare("UPDATE zerynx_mines_wagers SET status='cashed_out',payout=?,safe_count=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE game_id=? AND telegram_id=? AND status='active'").bind(payout,game.safe_count,game.id,String(userId)),
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?,updated_at=${nowSql()} WHERE telegram_id=? AND changes()=1`).bind(payout,String(userId)),
    env.DB.prepare("INSERT INTO z36_ledger(telegram_id,direction,amount,category,reference_id,idempotency_key,actor_id,balance_after,details) SELECT ?,'credit',?,'mines_payout',?,'mines:payout:'||?,'SYSTEM',zp_balance,'Mines cashout' FROM users WHERE telegram_id=? AND changes()=1").bind(String(userId),payout,game.id,game.id,String(userId)),
    env.DB.prepare("INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT 'SYSTEM',?,?,'payout',? WHERE changes()=1").bind(String(userId),payout,game.id)
  ]);
  if(!results[0]?.meta?.changes||!results[1]?.meta?.changes||!results[2]?.meta?.changes) throw new Error("Mines payout settlement failed");
  await settleMineResult(env,userId,{...game,result:'win'});
}
async function mineCallback(env,q,action,id,index) {
  const chatId=q.message?.chat?.id,userId=String(q.from?.id||'');
  if(!chatId||q.message?.chat?.type!=='private'){await answerCb(env,q.id,'بازی فقط در گفت‌وگوی خصوصی انجام می‌شود.',true);return;}
  const row=await env.DB.prepare("SELECT status,state_json FROM zerynx_mines_wagers WHERE game_id=? AND telegram_id=?")
    .bind(String(id),userId).first();
  if(!row||row.status!=="active"){
    await env.BOT_STATE.delete(`MINES_GAME:${userId}`).catch(()=>{});
    await answerCb(env,q.id,'این دور قبلاً تمام شده یا منقضی شده است. برای بازی دوباره، بازی جدید را بزن.',true);return;
  }
  let game;
  try{game=JSON.parse(row.state_json||"null");}catch{game=null;}
  if(!game||game.id!==String(id)||game.owner!==userId||!Array.isArray(game.bombs)||game.bombs.length!==BOMB_COUNT||
     !Array.isArray(game.revealed)||!Number.isSafeInteger(Number(game.stake))){
    await answerCb(env,q.id,'وضعیت ذخیره‌شده بازی معتبر نیست؛ برای جلوگیری از پرداخت اشتباه، این دور متوقف شد.',true);return;
  }
  if(game.ended){await answerCb(env,q.id,'این دور تمام شده است.',true);return;}
  const previousState=String(row.state_json);
  if(action==='pick'){
    const cell=Number(index);
    if(game.pending!==null){await answerCb(env,q.id,'ابتدا انتخاب فعلی را تأیید یا لغو کن.',true);return;}
    if(!Number.isInteger(cell)||cell<0||cell>=BOARD_SIZE||game.revealed.includes(cell)){await answerCb(env,q.id,'این خانه معتبر نیست یا قبلاً باز شده است.',true);return;}
    game.pending=cell;
  } else if(action==='cancel'){
    game.pending=null;
  } else if(action==='continue'){
    if(game.pending!==null){await answerCb(env,q.id,'ابتدا انتخاب فعلی را تأیید یا لغو کن.',true);return;}
  } else if(action==='cashout'){
    if(game.pending!==null||game.safe_count<1){await answerCb(env,q.id,'برای برداشت باید دست‌کم یک خانه امن باز کرده باشی و انتخاب معلقی نداشته باشی.',true);return;}
    await settleMinePayout(env,userId,game);
    game.ended=true;game.result='cashout';game.payout=minePayout(game);
  } else if(action==='confirm'){
    const cell=Number(index);
    if(game.pending===null||Number(game.pending)!==cell){await answerCb(env,q.id,'انتخاب منقضی شده است؛ دوباره انتخاب کن.',true);return;}
    if(!Number.isInteger(cell)||cell<0||cell>=BOARD_SIZE||game.revealed.includes(cell)){await answerCb(env,q.id,'این خانه قبلاً باز شده یا معتبر نیست.',true);return;}
    game.pending=null;game.revealed.push(cell);
    if(game.bombs.includes(cell)){
      game.ended=true;game.result='loss';game.revealed=Array.from({length:BOARD_SIZE},(_,i)=>i);
      await settleMineLoss(env,userId,game);
    } else {
      game.safe_count++;
      if(game.safe_count>=BOARD_SIZE-BOMB_COUNT){
        await settleMinePayout(env,userId,game);game.ended=true;game.result='win';game.payout=minePayout(game);
        game.revealed=Array.from({length:BOARD_SIZE},(_,i)=>i);
      }
    }
  } else {
    await answerCb(env,q.id,'عملیات نامعتبر است.',true);return;
  }
  const nextState=JSON.stringify(game);
  let saved;
  if(game.ended){
    const terminalStatus=game.result==='loss'?'lost':'cashed_out';
    saved=await env.DB.prepare("UPDATE zerynx_mines_wagers SET safe_count=?,state_json=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE game_id=? AND telegram_id=? AND status=?")
      .bind(Number(game.safe_count||0),nextState,String(id),userId,terminalStatus).run();
  } else {
    saved=await env.DB.prepare("UPDATE zerynx_mines_wagers SET safe_count=?,state_json=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE game_id=? AND telegram_id=? AND status='active' AND state_json=?")
      .bind(Number(game.safe_count||0),nextState,String(id),userId,previousState).run();
  }
  if(!saved.meta?.changes){
    await answerCb(env,q.id,'این حرکت هم‌زمان با درخواست دیگری تغییر کرده؛ صفحه را تازه کن.',true);return;
  }
  await env.BOT_STATE.put(`MINES_GAME:${userId}`,nextState,{expirationTtl:1800});
  await answerCb(env,q.id,game.ended?(game.result==='loss'?'💥 مین پیدا شد؛ شرط از دست رفت.':'💰 برداشت/برد با موفقیت ثبت شد.'):(action==='pick'?'خانه انتخاب شد.':action==='cancel'?'انتخاب خانه لغو شد.':action==='continue'?'ادامه بده؛ یک خانه انتخاب کن.':'خانه امن بود؛ می‌توانی برداشت کنی یا ادامه بدهی.'));
  await tg(env,'editMessageText',{chat_id:chatId,message_id:q.message.message_id,text:mineText(game,q.from),parse_mode:'HTML',reply_markup:mineKeyboard(game)});
}
export { secureRandomInt, bombsForGame, minePayout, mineText, MIN_MINES_BET, MAX_MINES_BET, MINES_MULTIPLIER };

// ---- Rock / Paper / Scissors: one point per win, no ZP stake ----
async function rpsStart(env,chatId,user) {
  await ensureUser(env,user);
  await sendText(env,chatId,'✊ <b>سنگ، کاغذ، قیچی</b>\n\nیک حرکت انتخاب کن. هر برد = ۱ امتیاز؛ هیچ شرط ZP ندارد.',{parse_mode:'HTML',reply_markup:inline([[{text:'✊ سنگ',callback_data:'rps:rock'},{text:'📄 کاغذ',callback_data:'rps:paper'},{text:'✂️ قیچی',callback_data:'rps:scissors'}]])});
}
async function showScore(env,chatId,id) {
  const u=await getUser(env,id); if(!u){await sendText(env,chatId,'حساب کاربری پیدا نشد؛ /start را بزن.');return;}
  await sendText(env,chatId,`📈 <b>آمار بازی</b>\n\n🏆 امتیاز: <b>${Number(u.points||0)}</b>\n✅ برد: ${Number(u.wins||0)}\n❌ باخت: ${Number(u.losses||0)}\n🤝 مساوی: ${Number(u.draws||0)}\n🎮 بازی‌ها: ${Number(u.games_played||0)}`,{parse_mode:'HTML'});
}
async function rpsChoice(env,q,choice) {
  const allowed=['rock','paper','scissors']; if(!allowed.includes(choice)){await answerCb(env,q.id,'حرکت نامعتبر است.',true);return;}
  const names={rock:'✊ سنگ',paper:'📄 کاغذ',scissors:'✂️ قیچی'}; const bot=allowed[Math.floor(Math.random()*3)];
  const outcome=choice===bot?'draw':((choice==='rock'&&bot==='scissors')||(choice==='paper'&&bot==='rock')||(choice==='scissors'&&bot==='paper'))?'win':'loss';
  const cols=outcome==='win'?{points:1,wins:1,losses:0,draws:0}:outcome==='loss'?{points:0,wins:0,losses:1,draws:0}:{points:0,wins:0,losses:0,draws:1};
  const upd=await env.DB.prepare(`UPDATE users SET points=COALESCE(points,0)+?, wins=COALESCE(wins,0)+?, losses=COALESCE(losses,0)+?, draws=COALESCE(draws,0)+?, games_played=COALESCE(games_played,0)+1, updated_at=${nowSql()} WHERE telegram_id=?`).bind(cols.points,cols.wins,cols.losses,cols.draws,String(q.from.id)).run();
  if(!upd.meta?.changes){await answerCb(env,q.id,'حساب کاربری پیدا نشد؛ /start را بزن.',true);return;}
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS rps_history_v35 (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, player_choice TEXT NOT NULL, bot_choice TEXT NOT NULL, result TEXT NOT NULL CHECK(result IN ('win','loss','draw')), points_earned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) )`).run();
  await env.DB.prepare('INSERT INTO rps_history_v35 (telegram_id, player_choice, bot_choice, result, points_earned) VALUES (?, ?, ?, ?, ?)').bind(String(q.from.id),choice,bot,outcome,cols.points).run();
  const u=await getUser(env,q.from.id); await answerCb(env,q.id,'بازی ثبت شد!');
  await sendText(env,q.message.chat.id,`${outcome==='win'?'🎉 <b>بردی!</b>':outcome==='loss'?'😅 <b>این دور رو باختی.</b>':'🤝 <b>مساوی شد!</b>'}\n\nتو: ${names[choice]}\nربات: ${names[bot]}\nامتیاز این دور: <b>+${cols.points}</b>\nامتیاز کل: <b>${Number(u?.points||0)}</b>`,{parse_mode:'HTML',reply_markup:inline([[{text:'🔁 دوباره بازی کن',callback_data:'menu:rps'},{text:'📈 امتیاز من',callback_data:'menu:score'}]])});
}

// ---- Leaderboard, tickets, admin ----
async function leaderboard(env, chatId) {
  const [walletResult,gameResult]=await Promise.all([
    env.DB.prepare('SELECT telegram_id,first_name,username,zp_balance FROM users ORDER BY zp_balance DESC LIMIT 10').all(),
    env.DB.prepare('SELECT telegram_id,first_name,username,points,wins FROM users WHERE COALESCE(points,0)>0 ORDER BY points DESC,wins DESC LIMIT 10').all()
  ]);
  const wallet=walletResult.results||[],games=gameResult.results||[];
  const medals=['🥇','🥈','🥉'],adminId=await env.BOT_STATE.get('ADMIN_ID');
  const walletText=wallet.length?wallet.map((u,i)=>`${medals[i]||`${i+1}.`} ${u.username?'@'+html(u.username):html(u.first_name||'کاربر')} · ${String(u.telegram_id)===String(adminId)?'∞ ZP':zp(u.zp_balance)}`).join('\n'):'هنوز کاربری ثبت نشده است.';
  const gameText=games.length?games.map((u,i)=>`${medals[i]||`${i+1}.`} ${u.username?'@'+html(u.username):html(u.first_name||'کاربر')} · 🎮 ${Number(u.points||0)} امتیاز · ${Number(u.wins||0)} برد`).join('\n'):'هنوز امتیاز بازی ثبت نشده است.';
  await sendText(env,chatId,`🏆 <b>رتبه‌بندی ZERYNX</b>\n\n💎 <b>بر اساس موجودی ZP</b>\n${walletText}\n\n🎮 <b>بر اساس امتیاز بازی</b>\n${gameText}`,{parse_mode:'HTML'});
}
async function ticketMode(env,m,mode) {
  const details=(m.text||'').trim(); await env.BOT_STATE.delete(`MODE:${m.from.id}`);
  const category=mode==='website_order'?'website_order':'support';
  const r=await env.DB.prepare('INSERT INTO tickets (telegram_id, chat_id, category, details, status) VALUES (?, ?, ?, ?, \'open\')').bind(String(m.from.id),String(m.chat.id),category,details).run();
  const id=r.meta.last_row_id;
  await sendText(env,m.chat.id,`✅ <b>درخواست ثبت شد!</b>\n\n🎫 شماره: <code>${id}</code>\n📂 بخش: ${category==='website_order'?'سفارش سایت':'پشتیبانی'}`,{parse_mode:'HTML',reply_markup:keyboard()});
  const admin=await env.BOT_STATE.get('ADMIN_ID');
  if(admin) try { await sendText(env,admin,`🎫 <b>درخواست جدید</b>\nشناسه: <code>${id}</code>\nکاربر: ${html(nameOf(m.from))}\nTelegram ID: <code>${m.from.id}</code>\nبخش: ${category}\n\n${html(details)}\n\nپاسخ: <code>/reply ${id} متن پاسخ</code>`,{parse_mode:'HTML'}); } catch(e) { console.error('ticket admin notice:',e); }
}

// ---- Button-based admin panel ----
async function adminPanel(env, chatId) {
  await sendText(env, chatId, '🛡️ <b>پنل مدیریت ZERYNX AI</b>\n\nیک بخش رو انتخاب کن:', {
    parse_mode:'HTML',
    reply_markup:inline([
      [{text:'👥 فهرست موجودی کاربران',callback_data:'admin:users:0'}],
      [{text:'🔎 جست‌وجو / مدیریت کاربر',callback_data:'admin:search'}],
      [{text:'🛍️ محصولات فروشگاه',callback_data:'admin:products'}],
      [{text:'➕ ثبت محصول جدید',callback_data:'admin:product_new'}],
      [{text:'🎫 تیکت‌ها',callback_data:'admin:tickets'}],
      [{text:'📣 پیام همگانی',callback_data:'admin:broadcast'}],
      [{text:'✉️ پیام به یک کاربر',callback_data:'admin:direct'}],
      [{text:'📊 آمار ربات',callback_data:'admin:stats'}],
      [{text:'🧭 مرکز کنترل و راهنمای سیستم',callback_data:'admin:extended'}],
      [{text:'🌐 مدیریت پروکسی‌های رایگان',callback_data:'z36admin:proxy'}],
      [{text:'🎟️ کدهای تخفیف',callback_data:'z36admin:discounts'}],
      [{text:'📰 مقاله‌ها',callback_data:'z36admin:articles'}],
      [{text:'🧩 چالش‌ها',callback_data:'z36admin:challenges'}],
      [{text:'⚙️ تنظیمات و گزارش‌ها',callback_data:'z36admin:settings'}]
    ])
  });
}
async function adminExtendedMenu(env, chatId) {
  await sendText(env, chatId, '🧭 <b>مرکز کنترل و راهنمایی ZERYNX AI</b>\\n\\nهمه ابزارهای تکمیلی مدیریت از این بخش در دسترس هستند. برای بازگشت، دکمه پنل ادمین را بزن.', {
    parse_mode:'HTML',
    reply_markup:inline([
      [{text:'🔎 جست‌وجوی مستقیم کاربر',callback_data:'zadmin:search'},{text:'➕ افزودن مدیر یا زیردست',callback_data:'zadmin:adminadd'}],
      [{text:'🎁 مدیریت پیشنهاد رایگان',callback_data:'zadmin:freeoffer'},{text:'⚙️ تنظیمات جزئی سیستم',callback_data:'zadmin:settings'}],
      [{text:'🧩 تنظیمات و محدودیت‌های AI',callback_data:'zadmin:ai'},{text:'📈 کنترل ظرفیت و فشار',callback_data:'zadmin:capacity'}],
      [{text:'🧾 فرم کانفیگ دستی VPN',callback_data:'zadmin:configwizard'},{text:'🛠 کنترل VPN و کانفیگ',callback_data:'zadmin:vpn'}],
      [{text:'✉️ ارسال پیام مستقیم',callback_data:'zadmin:direct'},{text:'📢 مدیریت کانال‌ها',callback_data:'zadmin:channels'}],
      [{text:'📰 مدیریت مقاله‌ها',callback_data:'zadmin:articlelist'},{text:'🧩 مدیریت چالش‌ها',callback_data:'zadmin:challengelist'}],
      [{text:'🛍 محصولات فروشگاه',callback_data:'admin:products'},{text:'🌐 پروکسی و کد تخفیف',callback_data:'z36admin:proxy'}],
      [{text:'📋 گزارش عملیات مدیران',callback_data:'zadmin:logs:all'},{text:'🛡 بررسی سلامت سرویس',callback_data:'zadmin:health'}],
      [{text:'👥 کاربران و یادداشت‌های مدیریتی',callback_data:'zadmin:users:0'},{text:'💰 سوابق مالی کاربران',callback_data:'zadmin:wallet'}],
      [{text:'🎟️ کدهای تخفیف',callback_data:'z36admin:discounts'},{text:'📰 مقاله‌ها و چالش‌های قدیمی',callback_data:'z36admin:articles'}],
      [{text:'⬅️ بازگشت به پنل ادمین',callback_data:'admin:home'}]
    ])
  });
}

async function adminProducts(env, chatId) {
  const r = await env.DB.prepare('SELECT id, name, price, is_active FROM shop_products_v34 ORDER BY id DESC LIMIT 20').all();
  const products = r.results || [];
  const rows = [];
  let text = '🛍️ <b>مدیریت محصولات</b>\n\n';
  for (const p of products) {
    text += `${p.is_active ? '🟢' : '⚪'} <b>#${p.id} ${html(p.name)}</b> — ${zp(p.price)}\n`;
    rows.push([{ text: `${p.is_active ? '🟢' : '⚪'} #${p.id} ${String(p.name).slice(0, 24)}`, callback_data: `admin:product_detail:${p.id}` }, { text: p.is_active ? 'غیرفعال‌سازی' : 'فعال‌سازی', callback_data: `admin:product_toggle:${p.id}` }]);
  }
  if (!products.length) text += 'هنوز محصولی ثبت نشده است.\n';
  rows.push([{ text: '➕ ثبت محصول جدید', callback_data: 'admin:product_new' }]);
  rows.push([{ text: '⬅️ پنل ادمین', callback_data: 'admin:home' }]);
  await sendText(env, chatId, text.slice(0, 3900), { parse_mode: 'HTML', reply_markup: inline(rows) });
}

async function startProductWizard(env, chatId, adminId) {
  const state = { type:'shop_product', step:'name', name:'', price:0, description:'', deliveryText:'', fileId:null, fileType:null };
  await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`, JSON.stringify(state), { expirationTtl: 1800 });
  await sendText(env, chatId, '➕ <b>ثبت محصول جدید فروشگاه</b>\n\nمرحله ۱: اسم محصول را بفرست.\nهر زمان خواستی لغو کنی: /cancel', { parse_mode:'HTML' });
}
async function saveProductWizard(env,chatId,adminId,state){
 state.step='confirm'; await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});
 const media=state.fileId?({photo:'عکس',video:'ویدیو',document:'فایل'}[state.fileType]||'رسانه'):'ندارد';
 const preview=`🧾 <b>پیش‌نمایش محصول</b>\n\n📦 نام: <b>${html(state.name)}</b>\n💎 قیمت: <b>${zp(state.price)}</b>\n\n👀 <b>توضیحات قبل از خرید:</b>\n${html(state.description||'ندارد').slice(0,700)}\n\n📨 <b>پیام بعد از خرید:</b>\n${html(state.deliveryText||'ندارد').slice(0,700)}\n\n📎 رسانه تحویل: ${media}\n\nبا تأیید، محصول در فروشگاه فعال می‌شود.`;
 await sendText(env,chatId,preview.slice(0,3900),{parse_mode:'HTML',reply_markup:inline([[{text:'✅ تأیید و انتشار',callback_data:'admin:product_confirm'}],[{text:'❌ لغو ثبت',callback_data:'admin:product_cancel'}]])});
}
async function handleProductWizardMessage(env,m,rawState,text){
 const adminId=m.from.id,chatId=m.chat.id;let state;
 try{state=JSON.parse(rawState)}catch{await env.BOT_STATE.delete(`PRODUCT_WIZARD:${adminId}`);await sendText(env,chatId,'حالت ثبت خراب بود؛ دوباره شروع کن.');return;}
 if(text==='/cancel'){await env.BOT_STATE.delete(`PRODUCT_WIZARD:${adminId}`);await sendText(env,chatId,'❌ ثبت محصول لغو شد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])});return;}
 if(state.step==='confirm'){await sendText(env,chatId,'برای ذخیره از دکمه «تأیید و انتشار» استفاده کن.');return;}
 if(state.step==='attachment'){
  if(m.photo?.length){state.fileId=m.photo[m.photo.length-1].file_id;state.fileType='photo';await saveProductWizard(env,chatId,adminId,state);return;}
  if(m.video?.file_id){state.fileId=m.video.file_id;state.fileType='video';await saveProductWizard(env,chatId,adminId,state);return;}
  if(m.document?.file_id){state.fileId=m.document.file_id;state.fileType='document';await saveProductWizard(env,chatId,adminId,state);return;}
  if(text==='/skip'){state.fileId=null;state.fileType=null;await saveProductWizard(env,chatId,adminId,state);return;}
  await sendText(env,chatId,'یک عکس، ویدیو یا فایل بفرست؛ یا برای رد کردن این مرحله /skip را بفرست.');return;
 }
 if(!text||m.photo||m.video||m.document){await sendText(env,chatId,'لطفاً پاسخ این مرحله را به‌صورت متن بفرست.');return;}
 if(state.step==='name'){state.name=text.slice(0,120).trim();if(!state.name){await sendText(env,chatId,'اسم محصول خالی است؛ دوباره بفرست.');return;}state.step='price';await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});await sendText(env,chatId,'مرحله ۲: قیمت محصول را به عدد صحیح مثبت برحسب ZP بفرست. مثال: 40000000');return;}
 if(state.step==='price'){const price=Number(text.replace(/[٬,،\s]/g,''));if(!Number.isSafeInteger(price)||price<=0){await sendText(env,chatId,'قیمت معتبر نیست. فقط عدد صحیح مثبت بفرست.');return;}state.price=price;state.step='pre_description';await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});await sendText(env,chatId,'مرحله ۳: توضیحات قبل از خرید را بفرست. این متن در صفحه محصول دیده می‌شود. برای بدون توضیحات /skip بفرست.');return;}
 if(state.step==='pre_description'){state.description=text==='/skip'?'':text.slice(0,2500);state.step='delivery_text';await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});await sendText(env,chatId,'مرحله ۴: پیام بعد از خرید را بفرست؛ این متن فقط پس از خرید برای مشتری ارسال می‌شود. برای متن پیش‌فرض /skip بفرست.');return;}
 if(state.step==='delivery_text'){state.deliveryText=text==='/skip'?'محصول خریداری‌شده با موفقیت ثبت شد.':text.slice(0,2500);state.step='attachment';await env.BOT_STATE.put(`PRODUCT_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});await sendText(env,chatId,'مرحله ۵ (اختیاری): عکس، ویدیو یا فایل تحویلی را بفرست. بعد از خرید برای مشتری ارسال می‌شود. برای رد کردن /skip بفرست.');return;}
}
async function confirmProductCreation(env,chatId,adminId){
 const raw=await env.BOT_STATE.get(`PRODUCT_WIZARD:${adminId}`);if(!raw){await sendText(env,chatId,'⌛ ثبت منقضی شده؛ دوباره شروع کن.');return;}let state;
 try{state=JSON.parse(raw)}catch{await env.BOT_STATE.delete(`PRODUCT_WIZARD:${adminId}`);await sendText(env,chatId,'اطلاعات ثبت معتبر نیست.');return;}
 if(state.step!=='confirm'||!state.name||!Number.isSafeInteger(state.price)||state.price<=0){await sendText(env,chatId,'اطلاعات محصول کامل نیست؛ دوباره ثبت کن.');return;}
 const productId=crypto.randomUUID();
 try{
  await env.DB.prepare(`INSERT INTO shop_products_v34 (id,name,price,description,delivery_text,delivery_file_id,delivery_file_type,is_active,created_by) VALUES (?,?,?,?,?,?,?,1,?)`).bind(productId,state.name,state.price,state.description||'',state.deliveryText||'محصول خریداری‌شده با موفقیت ثبت شد.',state.fileId,state.fileType,String(adminId)).run();
  await env.BOT_STATE.delete(`PRODUCT_WIZARD:${adminId}`);await z36Audit(env,adminId,'shop_product_create',productId,state.name);
  await sendText(env,chatId,`✅ محصول منتشر شد!\n\nشناسه: <code>${productId}</code>\nنام: <b>${html(state.name)}</b>\nقیمت: <b>${zp(state.price)}</b>\nتوضیحات قبل خرید و پیام بعد خرید جداگانه ذخیره شدند.`,{parse_mode:'HTML',reply_markup:inline([[{text:'🛍️ مدیریت محصولات',callback_data:'admin:products'}],[{text:'➕ ثبت محصول دیگر',callback_data:'admin:product_new'}],[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])});
 }catch(e){console.error('shop product create',e);try{await env.DB.prepare("INSERT INTO z36_error_logs(source,error_message,details) VALUES('shop_product_create',?,?)").bind(String(e?.message||e),String(adminId)).run()}catch{}await sendText(env,chatId,'❌ ذخیره محصول شکست خورد. هیچ مرحله‌ای را تکرار نکن تا لاگ Worker بررسی شود؛ ممکن است ستون delivery_text در جدول فعلی وجود نداشته باشد.');}
}

async function adminProductDetail(env, chatId, productId) {
  const p = await env.DB.prepare('SELECT * FROM shop_products_v34 WHERE id=?').bind(String(productId)).first();
  if (!p) { await sendText(env, chatId, 'محصول پیدا نشد.'); return; }
  await sendText(env, chatId, `📦 <b>${html(p.name)}</b>\nشناسه: <code>${p.id}</code>\nقیمت: <b>${zp(p.price)}</b>\nوضعیت: ${p.is_active ? 'فعال' : 'غیرفعال'}\nپیوست: ${p.delivery_file_id ? (p.delivery_file_type === 'photo' ? 'عکس' : 'فایل') : 'ندارد'}\n\n${html(p.description || '')}`.slice(0, 3900), { parse_mode: 'HTML', reply_markup: inline([
    [{ text: p.is_active ? '⚪ غیرفعال‌سازی' : '🟢 فعال‌سازی', callback_data: `admin:product_toggle:${p.id}` }],
    [{ text: '⬅️ فهرست محصولات', callback_data: 'admin:products' }]
  ]) });
}

async function adminUsersPage(env, chatId, page=0) {
  const size=8, offset=Math.max(0,page)*size;
  const r=await env.DB.prepare('SELECT telegram_id, username, first_name, zp_balance FROM users ORDER BY updated_at DESC LIMIT ? OFFSET ?').bind(size+1,offset).all();
  const rows=r.results||[], hasNext=rows.length>size; rows.splice(size);
  if (!rows.length && page>0) { await sendText(env,chatId,'صفحهٔ دیگری وجود ندارد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])}); return; }
  let body=`👥 <b>موجودی کاربران</b>\nصفحه: ${page+1}\n\n`;
  const adminId=await env.BOT_STATE.get('ADMIN_ID');
  body += rows.map((u,i)=>`${offset+i+1}. ${u.username?'@'+html(u.username):html(u.first_name||'بدون نام')}\n🆔 <code>${u.telegram_id}</code>  |  💎 <b>${String(u.telegram_id)===String(adminId)?'∞ (بی‌نهایت)':zp(u.zp_balance)}</b>`).join('\n\n') || 'هنوز کاربری ثبت نشده است.';
  const nav=[];
  if(page>0) nav.push({text:'⬅️ قبلی',callback_data:`admin:users:${page-1}`});
  if(hasNext) nav.push({text:'بعدی ➡️',callback_data:`admin:users:${page+1}`});
  const buttons=[]; if(nav.length) buttons.push(nav);
  buttons.push([{text:'🔎 جست‌وجو / مدیریت',callback_data:'admin:search'},{text:'🏠 پنل',callback_data:'admin:home'}]);
  await sendText(env,chatId,body,{parse_mode:'HTML',reply_markup:inline(buttons)});
}
async function adminUserDetail(env, chatId, id) {
  const u=await getUser(env,id);
  if(!u) { await sendText(env,chatId,'❌ کاربر پیدا نشد.'); return; }
  await env.BOT_STATE.put(`ADMIN_SELECTED:${chatId}`,String(id),{expirationTtl:900});
  await sendText(env,chatId,`👤 <b>مدیریت کاربر</b>\n\nنام: ${html(u.first_name||'—')}\nیوزرنیم: ${u.username?'@'+html(u.username):'ندارد'}\nشناسه: <code>${html(u.telegram_id)}</code>\nموجودی: <b>${(await isAdmin(env,id))?'∞ (بی‌نهایت)':zp(u.zp_balance)}</b>`,{
    parse_mode:'HTML',reply_markup:inline([
      [{text:'➕ افزایش موجودی',callback_data:`admin:credit:${u.telegram_id}`},{text:'➖ کاهش موجودی',callback_data:`admin:debit:${u.telegram_id}`}],
      [{text:'👥 فهرست کاربران',callback_data:'admin:users:0'},{text:'🏠 پنل',callback_data:'admin:home'}]
    ])
  });
}
async function adminAdjustPrompt(env, chatId, adminId, targetId, action) {
  const u=await getUser(env,targetId);
  if(!u) { await sendText(env,chatId,'❌ کاربر پیدا نشد.'); return; }
  await env.BOT_STATE.put(`ADMIN_BALANCE_ACTION:${adminId}`,JSON.stringify({targetId:String(targetId),action}),{expirationTtl:300});
  await sendText(env,chatId,`💎 ${action==='credit'?'افزایش':'کاهش'} موجودی برای ${u.username?'@'+html(u.username):html(u.first_name||u.telegram_id)}\n\nمبلغ رو فقط به‌صورت عدد صحیح مثبت بفرست.`,{parse_mode:'HTML'});
}
async function adminSearchPrompt(env, chatId, adminId) {
  await env.BOT_STATE.put(`MODE:${adminId}`,'admin_search',{expirationTtl:300});
  await sendText(env,chatId,'🔎 یوزرنیم (با یا بدون @) یا شناسهٔ عددی تلگرام رو بفرست.');
}
async function adminSearch(env, chatId, query) {
  const q=query.trim().replace(/^@/,'');
  let u=null;
  if(/^\d+$/.test(q)) u=await getUser(env,q);
  else u=await env.DB.prepare('SELECT * FROM users WHERE lower(username)=lower(?) LIMIT 1').bind(q).first();
  if(!u) { await sendText(env,chatId,'❌ کاربر پیدا نشد. باید حداقل یک بار ربات رو Start کرده باشد.'); return; }
  await adminUserDetail(env,chatId,u.telegram_id);
}
async function adminAdjustBalance(env, message, state) {
  const amount=Number((message.text||'').trim()), chatId=message.chat.id;
  await env.BOT_STATE.delete(`ADMIN_BALANCE_ACTION:${message.from.id}`);
  if(!Number.isSafeInteger(amount)||amount<=0) { await sendText(env,chatId,'❌ مبلغ باید عدد صحیح مثبت باشد.'); return; }
  const target=await getUser(env,state.targetId);
  if(!target) { await sendText(env,chatId,'❌ کاربر پیدا نشد.'); return; }
  let result;
  if(state.action==='credit') {
    result=await env.DB.batch([
      env.DB.prepare(`UPDATE users SET zp_balance=zp_balance+?, updated_at=${nowSql()} WHERE telegram_id=?`).bind(amount,String(state.targetId)),
      env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id,receiver_id,amount,type) SELECT ?, ?, ?, 'admin_credit' WHERE changes()=1`).bind(String(message.from.id),String(state.targetId),amount)
    ]);
  } else {
    result=await env.DB.batch([
      env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?, updated_at=${nowSql()} WHERE telegram_id=? AND zp_balance>=?`).bind(amount,String(state.targetId),amount),
      env.DB.prepare(`INSERT INTO zp_transactions_v34 (sender_id,receiver_id,amount,type) SELECT ?, ?, ?, 'admin_debit' WHERE changes()=1`).bind(String(message.from.id),String(state.targetId),amount)
    ]);
  }
  if(!result[0]?.meta?.changes) { await sendText(env,chatId,'❌ عملیات انجام نشد؛ برای کاهش، موجودی کاربر کافی نیست.'); return; }
  const updated=await getUser(env,state.targetId);
  await sendText(env,chatId,`✅ موجودی به‌روزرسانی شد.\nکاربر: ${updated.username?'@'+html(updated.username):html(updated.first_name||updated.telegram_id)}\nموجودی جدید: <b>${zp(updated.zp_balance)}</b>`,{parse_mode:'HTML',reply_markup:inline([[{text:'👤 جزئیات کاربر',callback_data:`admin:user:${updated.telegram_id}`}],[{text:'👥 فهرست کاربران',callback_data:'admin:users:0'},{text:'🏠 پنل',callback_data:'admin:home'}]])});
}

async function startAdminMessageWizard(env,chatId,adminId,type){
  const state={type,step:type==='direct'?'target':'content',targetId:null,sourceChatId:null,sourceMessageId:null};
  await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});
  await sendText(env,chatId,type==='broadcast'?'📣 <b>پیام همگانی</b>\n\nپیام موردنظرت را به‌صورت متن، عکس، ویدیو یا فایل بفرست. بعد از پیش‌نمایش می‌توانی یک دکمه لینک هم اضافه کنی.\nلغو: /cancel':'✉️ <b>پیام خصوصی به کاربر</b>\n\nاول شناسه عددی تلگرام کاربر را بفرست. کاربر باید قبلاً ربات را Start کرده باشد.\nلغو: /cancel',{parse_mode:'HTML'});
}
async function handleAdminMessageWizard(env,m,raw){
  const adminId=m.from.id,chatId=m.chat.id;
  let s; try{s=JSON.parse(raw)}catch{await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${adminId}`);await sendText(env,chatId,'حالت ارسال پیام خراب شد؛ دوباره از پنل شروع کن.');return;}
  const text=(m.text||'').trim();
  if(text==='/cancel') {await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${adminId}`);await sendText(env,chatId,'❌ ارسال پیام لغو شد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])});return;}
  if(s.step==='target'){
    if(!/^\d{3,25}$/.test(text)){await sendText(env,chatId,'شناسه باید فقط عدد باشد. دوباره شناسه تلگرام را بفرست.');return;}
    const target=await getUser(env,text);
    if(!target){await sendText(env,chatId,'این شناسه در فهرست کاربران نیست. کاربر باید قبلاً ربات را Start کرده باشد. شناسه دیگری بفرست یا /cancel.');return;}
    s.targetId=String(text);s.step='content';await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${adminId}`,JSON.stringify(s),{expirationTtl:1800});
    await sendText(env,chatId,`شناسه مقصد ثبت شد: ${text}\n\nحالا متن، عکس، ویدیو یا فایل پیام را بفرست. کپشن رسانه هم پشتیبانی می‌شود.`);return;
  }
  if(s.step==='content'){
    if(!m.text&&!m.photo&&!m.video&&!m.document&&!m.animation&&!m.audio&&!m.voice&&!m.sticker){await sendText(env,chatId,'یک پیام متنی یا رسانه‌ای بفرست.');return;}
    s.sourceChatId=String(chatId);s.sourceMessageId=m.message_id;s.contentType=m.photo?'photo':m.video?'video':m.document?'document':m.animation?'animation':m.audio?'audio':m.voice?'voice':m.sticker?'sticker':'text';s.step='confirm';
    await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${adminId}`,JSON.stringify(s),{expirationTtl:1800});
    const targetText=s.type==='broadcast'?'همه کاربران ثبت‌شده':`کاربر ${s.targetId}`;
    const previewText=m.text||m.caption||'پیام رسانه‌ای';
    await sendText(env,chatId,`🧾 <b>پیش‌نمایش ارسال</b>\n\n🎯 مقصد: ${html(targetText)}\n📎 نوع پیام: ${m.photo?'عکس':m.video?'ویدیو':m.document?'فایل':m.animation?'گیف':m.audio?'صوت':m.voice?'ویس':m.sticker?'استیکر':'متن'}\n\n${html(previewText).slice(0,900)}\n\nارسال را تأیید می‌کنی؟`,{parse_mode:'HTML',reply_markup:inline([[{text:'🔗 افزودن دکمه لینک',callback_data:'admin:message_button'}],[{text:'✅ تأیید و ارسال',callback_data:'admin:message_confirm'}],[{text:'❌ لغو',callback_data:'admin:message_cancel'}]])});return;
  }
  if(s.step==='button_label'){
    if(text.length<1||text.length>64){await sendText(env,chatId,'عنوان دکمه باید بین ۱ تا ۶۴ نویسه باشد.');return;}
    s.buttonText=text;s.step='button_url';
    await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${adminId}`,JSON.stringify(s),{expirationTtl:1800});
    await sendText(env,chatId,'لینک کامل دکمه را با https:// بفرست.');
    return;
  }
  if(s.step==='button_url'){
    if(!(text.startsWith("https://")||text.startsWith("http://"))){await sendText(env,chatId,'لینک باید با http:// یا https:// شروع شود.');return;}
    s.replyMarkup={inline_keyboard:[[{text:s.buttonText,url:text.slice(0,500)}]]};
    s.step='confirm';
    await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${adminId}`,JSON.stringify(s),{expirationTtl:1800});
    await sendText(env,chatId,'✅ دکمه لینک به پیش‌نمایش اضافه شد.\n\nبرای انتشار، تأیید را بزن.',{reply_markup:inline([[{text:s.buttonText,url:s.replyMarkup.inline_keyboard[0][0].url}],[{text:'🔗 تغییر دکمه لینک',callback_data:'admin:message_button'}],[{text:'✅ تأیید و ارسال',callback_data:'admin:message_confirm'}],[{text:'❌ لغو',callback_data:'admin:message_cancel'}]])});
    return;
  }
  if(s.step==='confirm') await sendText(env,chatId,'برای ارسال از دکمه «تأیید و ارسال» استفاده کن.');
}
async function copyAdminMessage(env,fromChatId,messageId,toChatId,replyMarkup){
  const send=()=>tg(env,'copyMessage',{chat_id:toChatId,from_chat_id:fromChatId,message_id:messageId,...(replyMarkup?{reply_markup:replyMarkup}:{})});
  try{return await send();}
  catch(error){
    const description=String(error?.message||error||'Telegram copy failed');
    const retryAfter=Number(description.match(/retry after\s+(\d+)/i)?.[1]||0);
    if(retryAfter>0&&retryAfter<=30){
      await new Promise(resolve=>setTimeout(resolve,(retryAfter+1)*1000));
      try{return await send();}
      catch(retryError){return {ok:false,description:String(retryError?.message||retryError||'Telegram copy failed')};}
    }
    return {ok:false,description};
  }
}
async function confirmAdminMessage(env,chatId,adminId){
  const raw=await env.BOT_STATE.get(`ADMIN_MESSAGE_WIZARD:${adminId}`);
  if(!raw){await sendText(env,chatId,'فرم ارسال منقضی شده؛ دوباره شروع کن.');return;}
  let s;try{s=JSON.parse(raw)}catch{await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${adminId}`);await sendText(env,chatId,'اطلاعات فرم نامعتبر است.');return;}
  if(s.step!=='confirm'||!s.sourceChatId||!s.sourceMessageId){await sendText(env,chatId,'اول محتوای پیام را بفرست.');return;}
  if(s.type==='direct'){
    const target=await getUser(env,s.targetId);
    if(!target){await sendText(env,chatId,'کاربر مقصد پیدا نشد؛ ارسال انجام نشد.');return;}
    const r=await copyAdminMessage(env,s.sourceChatId,s.sourceMessageId,s.targetId,s.replyMarkup);
    if(r?.ok){await z36Audit(env,adminId,'admin_direct_message',s.targetId,`source_message=${s.sourceMessageId}`);await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${adminId}`);await sendText(env,chatId,`✅ پیام برای کاربر ${s.targetId} ارسال شد.`,{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])});}
    else await sendText(env,chatId,`❌ ارسال ناموفق بود: ${html(r?.description||'خطای نامشخص')}\nفرم باز مانده؛ می‌توانی دوباره تلاش کنی یا /cancel بزنی.`,{parse_mode:'HTML'});
    return;
  }
  if(s.type==='broadcast'){
    const rows=await env.DB.prepare('SELECT telegram_id FROM users ORDER BY telegram_id').all();
    const ids=(rows.results||[]).map(x=>String(x.telegram_id));let ok=0,failed=0;
    const campaignResult=await env.DB.prepare("INSERT INTO zerynx_broadcast_campaigns(actor_id,status,audience_count,source_chat_id,source_message_id,content_type,button_json) VALUES(?,'running',?,?,?,?,?)")
      .bind(String(adminId),ids.length,String(s.sourceChatId),Number(s.sourceMessageId),String(s.contentType||"copy"),JSON.stringify(s.replyMarkup||null)).run();
    const campaignId=campaignResult.meta?.last_row_id||null;
    await env.BOT_STATE.delete('ADMIN_BROADCAST_PAUSED');
    await env.BOT_STATE.delete('ADMIN_BROADCAST_CANCELLED');
    const progress=await sendText(env,chatId,`⏳ ارسال همگانی شروع شد. تعداد مقصدها: ${ids.length}\nموفق: ۰ · ناموفق: ۰`,{reply_markup:inline([[{text:'⏸ توقف موقت',callback_data:'admin:broadcast_pause'}]])});
    let cancelled=false;
    for(const uid of ids){
      const pauseStart=Date.now();
      while(await env.BOT_STATE.get('ADMIN_BROADCAST_PAUSED')){
        if(Date.now()-pauseStart>600000){cancelled=true;break;}
        await new Promise(resolve=>setTimeout(resolve,3000));
      }
      if(cancelled)break;
      if(await env.BOT_STATE.get('ADMIN_BROADCAST_CANCELLED')){cancelled=true;break;}
      const r=await copyAdminMessage(env,s.sourceChatId,s.sourceMessageId,uid,s.replyMarkup);
      if(r?.ok) ok++; else failed++;
      if((ok+failed)%20===0) await new Promise(resolve=>setTimeout(resolve,1000));
      if((ok+failed)%50===0 && progress?.result?.message_id) await tg(env,'editMessageText',{chat_id:chatId,message_id:progress.result.message_id,text:`📣 ارسال همگانی در حال انجام است\nپیشرفت: ${ok+failed}/${ids.length}\nموفق: ${ok} · ناموفق: ${failed}`,reply_markup:inline([[{text:'⏸ توقف موقت',callback_data:'admin:broadcast_pause'}]])}).catch(()=>{});
      if((ok+failed)%50===0 && campaignId) await env.DB.prepare("UPDATE zerynx_broadcast_campaigns SET success_count=?,failed_count=? WHERE id=?").bind(ok,failed,campaignId).run().catch(()=>{});
      if(r?.parameters?.retry_after){await new Promise(resolve=>setTimeout(resolve,(Number(r.parameters.retry_after)+1)*1000));}
    }
    await env.BOT_STATE.delete('ADMIN_BROADCAST_PAUSED');
    await env.BOT_STATE.delete('ADMIN_BROADCAST_CANCELLED');
    if(campaignId) await env.DB.prepare("UPDATE zerynx_broadcast_campaigns SET status=?,success_count=?,failed_count=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(cancelled?"cancelled":"completed",ok,failed,campaignId).run().catch(()=>{});
    await z36Audit(env,adminId,'admin_broadcast',`${ok+failed}`,`success=${ok};failed=${failed};cancelled=${cancelled};campaign=${campaignId||"unknown"}`);
    await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${adminId}`);
    await sendText(env,chatId,`🏁 <b>ارسال همگانی ${cancelled?'متوقف شد':'تمام شد'}</b>\n\n👥 کل مقصدها: ${ids.length}\n✅ ارسال موفق: ${ok}\n❌ ناموفق: ${failed}\n⏸ متوقف‌شده: ${cancelled?'بله':'خیر'}`,{parse_mode:'HTML',reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])});return;
  }
  await sendText(env,chatId,'نوع ارسال نامعتبر است.');
}

async function adminCommand(env,m,text) {
  const admin=await env.BOT_STATE.get('ADMIN_ID'); if(!admin||String(m.from.id)!==String(admin)) return false;
  if(text==='/admin'||text==='🛡️ پنل ادمین') { await adminPanel(env,m.chat.id); return true; }
  if(text==='/stats') {
    const u=await env.DB.prepare('SELECT COUNT(*) total, COALESCE(SUM(zp_balance),0) total_zp FROM users').first();
    const t=await env.DB.prepare("SELECT COUNT(*) total FROM tickets WHERE status='open'").first();
    await sendText(env,m.chat.id,`📊 <b>آمار ZERYNX AI</b>\n\n👥 کاربران: ${u?.total||0}\n💎 مجموع موجودی: ${zp(u?.total_zp)}\n🎫 درخواست‌های باز: ${t?.total||0}`,{parse_mode:'HTML'}); return true;
  }
  if(text==='/tickets') {
    const r=await env.DB.prepare('SELECT id, telegram_id, category, status FROM tickets ORDER BY id DESC LIMIT 10').all();
    await sendText(env,m.chat.id,(r.results||[]).map(t=>`#${t.id} | ${t.category} | ${t.status} | ${t.telegram_id}`).join('\n')||'درخواستی ثبت نشده است.'); return true;
  }
  const match=text.match(/^\/reply\s+(\d+)\s+([\s\S]+)$/);
  if(match) {
    const id=Number(match[1]), reply=match[2].trim();
    const t=await env.DB.prepare('SELECT * FROM tickets WHERE id=?').bind(id).first();
    if(!t) { await sendText(env,m.chat.id,'❌ درخواست پیدا نشد.'); return true; }
    await sendText(env,t.telegram_id,`📩 <b>پاسخ تیم ZERYNX</b>\n\n🎫 درخواست #${id}\n\n${html(reply)}`,{parse_mode:'HTML'});
    await env.DB.prepare(`UPDATE tickets SET status='answered', updated_at=${nowSql()} WHERE id=?`).bind(id).run();
    await sendText(env,m.chat.id,'✅ پاسخ ارسال شد.'); return true;
  }
  return false;
}

// ---- AI ----
async function aiReply(env,chatId,userId,prompt) {
  const admin = await isAdmin(env,userId);
  if(!env.Cyber_AI) { await sendText(env,chatId,'⚠️ اتصال Workers AI با نام Cyber_AI تنظیم نشده است؛ سهمیه شما کسر نشد.'); return; }
  if (!admin) {
    const day = new Date().toISOString().slice(0,10);
    const limitRow = await env.DB.prepare("SELECT value FROM z36_settings WHERE key='ai_daily_limit'").first();
    const limit = Math.max(0, Number(limitRow?.value ?? 20));
    const usage = await env.DB.prepare(`INSERT INTO z36_ai_usage(telegram_id,usage_date,request_count) VALUES(?,?,1)
      ON CONFLICT(telegram_id,usage_date) DO UPDATE SET request_count=request_count+1
      WHERE request_count < ? RETURNING request_count`).bind(String(userId),day,limit).first();
    if (!usage) { await sendText(env,chatId,`⛔ سهمیه روزانه Cyber AI تکمیل شده است (${limit} درخواست). فردا دوباره تلاش کن.`); return; }
  }
  await env.DB.prepare("INSERT INTO zerynx_user_activity(telegram_id,activity_date,ai_requests) VALUES(?,date('now'),1) ON CONFLICT(telegram_id,activity_date) DO UPDATE SET ai_requests=ai_requests+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(String(userId)).run();
  const key=`AI_HISTORY:${userId}`; let history=[];
  try { history=JSON.parse(await env.BOT_STATE.get(key)||'[]'); if(!Array.isArray(history)) history=[]; } catch { history=[]; }
  history.push({role:'user',content:prompt}); history=history.slice(-12);
  try {
    const r=await retryTransient(()=>env.Cyber_AI.run(MODEL,{messages:[{role:'system',content:'تو دستیار فارسی ZERYNX AI هستی. دقیق، دوستانه و فنی پاسخ بده. در امنیت سایبری فقط راهنمایی قانونی و دفاعی ارائه کن.'},...history],max_tokens:1200}),{attempts:2,baseDelay:300});
    const answer=r?.response||r?.result?.response||'پاسخی دریافت نشد؛ دوباره تلاش کن.';
    history.push({role:'assistant',content:answer}); await env.BOT_STATE.put(key,JSON.stringify(history.slice(-12)),{expirationTtl:86400});
    await sendText(env,chatId,answer);
  } catch(e) {
    const diagnostic={
      name:String(e?.name||"Error").slice(0,100),
      message:String(e?.message||"").slice(0,500),
      code:String(e?.code||e?.cause?.code||"").slice(0,100),
      status:Number(e?.status||e?.cause?.status||0)||null
    };
    console.error("ZERYNX_WORKERS_AI_FAILURE",JSON.stringify(diagnostic));
    await sendText(env,chatId,'⚠️ ارتباط با Cyber AI برقرار نشد؛ چند لحظه بعد دوباره تلاش کن.');
  }
}

async function handleMessage(env,m,ctx) {
  if(!m?.from||!m.chat) return;
  const text=(m.text||'').trim();
  if(m.chat.type==='group'||m.chat.type==='supergroup') { if(!text) return; await groupMessage(env,m); return; }
  if(m.chat.type!=='private') return;
  const u=m.from, chatId=m.chat.id; const isNewUser=await ensureUser(env,u);
  if(isNewUser&&text.startsWith("/start")){
    const notificationTask=notifyNewUserToOwner(env,u,m).catch(error=>{
      console.warn("ZERYNX_NEW_USER_NOTIFICATION_FAILED",String(error?.message||error).slice(0,180));
    });
    if(ctx&&typeof ctx.waitUntil==="function") ctx.waitUntil(notificationTask);
    else await notificationTask;
  }
  if(await isAdmin(env,u.id)) {
    const messageWizardRaw = await env.BOT_STATE.get(`ADMIN_MESSAGE_WIZARD:${u.id}`);
    if(messageWizardRaw) {
      let state;try{state=JSON.parse(messageWizardRaw);}catch{state=null;}
      const permission=state?.type==="broadcast"?"broadcast":"support";
      if(!await hasAdminPermission(env,u.id,permission)){await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${u.id}`);await sendText(env,chatId,"مجوز این ارسال برای حساب شما فعال نیست.");return;}
      await handleAdminMessageWizard(env,m,messageWizardRaw); return;
    }
    const wizardRaw = await env.BOT_STATE.get(`PRODUCT_WIZARD:${u.id}`);
    if(wizardRaw) {
      if(!await hasAdminPermission(env,u.id,"shop")){await env.BOT_STATE.delete(`PRODUCT_WIZARD:${u.id}`);await sendText(env,chatId,"مجوز فروشگاه برای حساب شما فعال نیست.");return;}
      await handleProductWizardMessage(env,m,wizardRaw,text); return;
    }
    const adminWizardRaw = await env.BOT_STATE.get(`ADMIN_WIZARD:${u.id}`);
    if(adminWizardRaw) {
      let state;try{state=JSON.parse(adminWizardRaw);}catch{state=null;}
      const permission=state?.type==="proxy"?"proxy":state?.type==="article"?"articles":"challenges";
      if(!await hasAdminPermission(env,u.id,permission)){await env.BOT_STATE.delete(`ADMIN_WIZARD:${u.id}`);await sendText(env,chatId,"مجوز این ابزار برای حساب شما فعال نیست.");return;}
      await handleZ36WizardMessage(env,m,adminWizardRaw,text); return;
    }
  }
  if(!text && (m.photo || m.document || m.video)) {
    const incomingMode=await env.BOT_STATE.get(`MODE:${u.id}`);
    if(incomingMode && incomingMode.startsWith('challenge_submit:')) {
      const challengeId=Number(incomingMode.split(':')[1]);
      let media=null;
      if(m.photo) media={type:'photo',file_id:m.photo[m.photo.length-1].file_id,caption:m.caption||''};
      else if(m.video) media={type:'video',file_id:m.video.file_id,caption:m.caption||''};
      else if(m.document) media={type:'document',file_id:m.document.file_id,caption:m.caption||''};
      await env.BOT_STATE.delete(`MODE:${u.id}`);
      await submitChallengeAnswer(env,chatId,u.id,challengeId,m.caption||'',media); return;
    }
  }
  if(!text) return;
  if(/^\/(?:courseadd|sectionadd|coursepublish|sectionmedia|coursearchive)\b/i.test(text)){
    if(await isAdmin(env,u.id)) await sendText(env,chatId,'بخش دوره‌ها و دستورات مدیریتی آن حذف شده‌اند.');
    return;
  }
  if(/^\/(?:blackpass|pass|grantpass|revokepass)\b/i.test(text)){
    await sendText(env,chatId,'Black Pass به‌طور کامل از قابلیت‌های ربات حذف شده است.');
    return;
  }
  if(text==='/cancel') {
    await env.BOT_STATE.delete(`MODE:${u.id}`);
    await env.BOT_STATE.delete(`ADMIN_BALANCE_ACTION:${u.id}`);
    await env.BOT_STATE.delete(`PRODUCT_WIZARD:${u.id}`);
    await env.BOT_STATE.delete(`ADMIN_WIZARD:${u.id}`);
    await sendText(env,chatId,'✅ عملیات جاری لغو شد.',{reply_markup:keyboard(await isAdmin(env,u.id))});
    return;
  }
  if(text==='/id') { await sendText(env,chatId,`🆔 شناسه تلگرام: <code>${u.id}</code>`,{parse_mode:'HTML'}); return; }
  // Accept a setup token even if Telegram/client inserts line breaks while pasting it.
  // Whitespace is ignored on both sides; the secret itself must otherwise match exactly.
  const setAdminMatch=text.match(/^\/(?:setadmin|set_admin)(?:@[A-Za-z0-9_]+)?[ \t]+([\s\S]+)$/i)||text.match(/^SET_ADMIN[ \t]+([\s\S]+)$/i);
  if(setAdminMatch) {
    try {
      const existingAdmin=await env.BOT_STATE.get('ADMIN_ID');
      if(existingAdmin) {
        await sendText(env,chatId,String(existingAdmin)===String(u.id)
          ?'✅ این حساب از قبل ادمین اصلی است. از دکمه پنل مدیریت استفاده کن.'
          :'🔒 ادمین اصلی قبلاً تنظیم شده است؛ این دستور دیگر قابل استفاده نیست.');
        return;
      }
      const normalizeSetupToken=value=>String(value??'').replace(/\s+/g,'');
      const expected=normalizeSetupToken(env.ADMIN_SETUP_TOKEN);
      const provided=normalizeSetupToken(setAdminMatch[1]);
      if(!expected) {
        await sendText(env,chatId,'❌ Secret با نام ADMIN_SETUP_TOKEN در تنظیمات Worker تنظیم نشده است.');
        return;
      }
      if(!provided||provided!==expected) {
        await sendText(env,chatId,'❌ توکن راه‌اندازی ادمین معتبر نیست. مقدار Secret را در Cloudflare بررسی کن.');
        return;
      }
      await env.BOT_STATE.put('ADMIN_ID',String(u.id));
      console.info('ZERYNX_ADMIN_SETUP_COMPLETED');
      await sendText(env,chatId,'✅ ادمین اصلی ZERYNX ثبت شد.\nاکنون دسترسی کامل پنل مدیریت، توزیع کانفیگ و مدیریت Worker فعال است.',{reply_markup:keyboard(true)});
    } catch(error) {
      console.error('ZERYNX_ADMIN_SETUP_FAILED',String(error?.message||error).slice(0,300));
      await sendText(env,chatId,'⚠️ توکن تأیید شد، اما ثبت ادمین در فضای ذخیره‌سازی ناموفق بود. لاگ Worker را با شناسه ZERYNX_ADMIN_SETUP_FAILED بررسی کن.').catch(()=>{});
    }
    return;
  }
  if(await z36AdminCommand(env,m,text)) return;
  if(await adminCommand(env,m,text)) return;
  const adminNow=await isAdmin(env,u.id);
  const balanceAction=adminNow ? await env.BOT_STATE.get(`ADMIN_BALANCE_ACTION:${u.id}`) : null;
  if(balanceAction) {
    let state; try { state=JSON.parse(balanceAction); } catch { state=null; }
    if(state) { await adminAdjustBalance(env,m,state); return; }
  }
  const mode=await env.BOT_STATE.get(`MODE:${u.id}`);
  if(mode==='mines_bet') {
    if(text==='/cancel'){await env.BOT_STATE.delete(`MODE:${u.id}`);await sendText(env,chatId,'❌ شروع بازی مین لغو شد.');return;}
    const stake=Number(text.replace(/[,_٬\s]/g,''));
    if(!Number.isSafeInteger(stake)||stake<MIN_MINES_BET||stake>MAX_MINES_BET){await sendText(env,chatId,'❌ مبلغ باید عدد صحیح بین 10,000 ZP و سقف فنی اعلام‌شده باشد. دوباره مبلغ را بفرست یا /cancel.');return;}
    await env.BOT_STATE.delete(`MODE:${u.id}`);
    await createMine(env,chatId,u,stake);return;
  }
  if(mode && mode.startsWith('challenge_submit:') && !text.startsWith('/')) {
    const challengeId=Number(mode.split(':')[1]); await env.BOT_STATE.delete(`MODE:${u.id}`);
    await submitChallengeAnswer(env,chatId,u.id,challengeId,text); return;
  }
  if(mode && mode.startsWith('proxy_coupon:') && !text.startsWith('/')) {
    const productId=mode.split(':')[1]; await env.BOT_STATE.delete(`MODE:${u.id}`);
    await buyProxyProduct(env,chatId,u.id,productId,`coupon-${m.message_id}`,text.trim()); return;
  }
  if(adminNow && mode==='admin_search' && !text.startsWith('/')) {
    await env.BOT_STATE.delete(`MODE:${u.id}`); await adminSearch(env,chatId,text); return;
  }
  if((mode==='support'||mode==='website_order')&&!text.startsWith('/')) { await ticketMode(env,m,mode); return; }
  if(adminNow && text==='/start') { await mainMenu(env,chatId,u); return; }
  if(text.startsWith('/start')||text==='🏠 منوی اصلی') {
    if(!adminNow && !(await checkMembership(env,u.id))) { await membershipPrompt(env,chatId); return; }
    await mainMenu(env,chatId,u); return;
  }
  if(!adminNow && !(await checkMembership(env,u.id))) { await membershipPrompt(env,chatId); return; }
  if(text==='/wallet') { await showBalance(env,chatId,u.id); return; }
  if(text==='/daily') { await dailyReward(env,chatId,u); return; }
  if(text==='/shop') { await showShop(env,chatId); return; }
  if(text==='/mines') {
    if(m.chat.type!=='private'){await sendText(env,chatId,'💣 بازی مین فقط در گفت‌وگوی خصوصی قابل اجراست. برای شروع به ربات پیام بده و /mines را بفرست.');return;}
    await startMine(env,chatId,u); return;
  }
  if(text==='/score') { await showScore(env,chatId,u.id); return; }
  if(text==='/top') { await leaderboard(env,chatId); return; }
  if(text==='/rps' || text==='✊ سنگ‌کاغذقیچی') { await rpsStart(env,chatId,u); return; }
  if(text==='/help') { await sendText(env,chatId,'ℹ️ <b>راهنمای ZERYNX AI</b>\n/start منوی اصلی\n/wallet موجودی ZP\n/daily جایزه روزانه\n/shop فروشگاه\n/mines بازی مین رایگان\n/score آمار بازی\n/top رتبه‌بندی\n/id شناسه تلگرام\n/cancel لغو عملیات جاری\n\nانتقال خصوصی: <code>@username 1000</code>\nانتقال گروهی: روی پیام مقصد ریپلای کن و بنویس <code>انتقال 1000</code>',{parse_mode:'HTML',reply_markup:keyboard(await isAdmin(env,u.id))}); return; }
  if(text==='💎 موجودی ZP') { await showBalance(env,chatId,u.id); return; }
  if(text==='🎁 جایزه روزانه'||text==='🎁 دریافت جایزه روزانه') { await dailyReward(env,chatId,u); return; }
  if(text==='🛍️ فروشگاه') { await showShop(env,chatId); return; }
  if(text==='💸 انتقال ZP') { await env.BOT_STATE.put(`MODE:${u.id}`,'transfer'); await sendText(env,chatId,'💸 قالب انتقال:\n<code>@username 1000</code>',{parse_mode:'HTML'}); return; }
  if(mode==='transfer'&&text.startsWith('@')) { await env.BOT_STATE.delete(`MODE:${u.id}`); await privateTransfer(env,m); return; }
  if(text==='💣 بازی مین') {
    if(m.chat.type!=='private'){await sendText(env,chatId,'💣 بازی مین فقط در گفت‌وگوی خصوصی قابل اجراست. برای شروع به ربات پیام بده و /mines را بفرست.');return;}
    await startMine(env,chatId,u); return;
  }
  if(text==='📈 امتیاز بازی') { await showScore(env,chatId,u.id); return; }
  if(text==='🏆 رتبه‌بندی') { await leaderboard(env,chatId); return; }
  if(text==='🎫 پشتیبانی') { await env.BOT_STATE.put(`MODE:${u.id}`,'support'); await sendText(env,chatId,'🎫 مشکل یا درخواستت رو در یک پیام بنویس.'); return; }
  if(text==='🌐 سفارش سایت') { await env.BOT_STATE.put(`MODE:${u.id}`,'website_order'); await sendText(env,chatId,'🌐 امکانات و توضیحات سایت موردنظرت رو در یک پیام بنویس.'); return; }
  if(text==='🤖 Cyber AI') { await env.BOT_STATE.put(`MODE:${u.id}`,'ai'); await sendText(env,chatId,'🤖 Cyber AI فعال شد؛ سؤالت رو بفرست. برای خروج /start رو بزن.'); return; }
  if(mode==='ai'&&!text.startsWith('/')) { await aiReply(env,chatId,u.id,text); return; }
  if(text.startsWith('/')) return;
  await sendText(env,chatId,'از دکمه‌های زیر پیام یک قابلیت رو انتخاب کن یا /start رو بزن.',{reply_markup:keyboard()});
}

async function handleCallback(env,q) {
  const data=q.data||'';
  if(data.startsWith('menu:')) {
    const chatId = q.message?.chat?.id;
    if (!chatId || q.message?.chat?.type !== 'private') { await answerCb(env,q.id,'این منو فقط در گفت‌وگوی خصوصی کار می‌کند.',true); return; }
    const action = data.slice(5);
    const adminNow = await isAdmin(env,q.from.id);
    if (action === 'admin' && !adminNow) { await answerCb(env,q.id,'فقط ادمین اصلی اجازه دارد.',true); return; }
    if (!adminNow && !(await checkMembership(env,q.from.id))) {
      await answerCb(env,q.id,'اول عضویت هر سه کانال را تأیید کن.',true);
      await membershipPrompt(env,chatId); return;
    }
    await answerCb(env,q.id);
    if (action === 'home') { await mainMenu(env,chatId,q.from); return; }
    if (action === 'blackpass') { await sendText(env,chatId,'Black Pass حذف شده است؛ مقاله‌ها و پروکسی‌ها رایگان هستند.'); return; }
    if (action === 'admin') { await adminPanel(env,chatId); return; }
    if (action === 'balance') { await showBalance(env,chatId,q.from.id); return; }
    if (action === 'daily') { await dailyReward(env,chatId,q.from); return; }
    if (action === 'shop') { await showShop(env,chatId); return; }
    if (action === 'help') { const custom=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='help_static_text'").first().catch(()=>null); await sendText(env,chatId,custom?.value||'📘 راهنما: /help برای فهرست کامل و /help_ai، /help_wallet، /help_config، /help_shop، /help_proxy، /help_articles و /help_challenges، /help_referral، /help_qr، /help_speed و /help_support برای راهنمای هر بخش.',{reply_markup:inline([[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])}); return; }
    if (action === 'proxy') { await showProxyStore(env,chatId,q.from.id); return; }
    if (action === 'articles') { await showArticles(env,chatId); return; }
    if (action === 'courses') { await sendText(env,chatId,'بخش دوره‌ها از ربات حذف شده است.'); return; }
    if (action === 'challenges') { await showChallenges(env,chatId); return; }
    if (action === 'leaderboard') { await leaderboard(env,chatId); return; }
    if (action === 'rps') { await rpsStart(env,chatId,q.from); return; }
    if (action === 'score') { await showScore(env,chatId,q.from.id); return; }
    if (action === 'transfer') { await env.BOT_STATE.put(`MODE:${q.from.id}`,'transfer'); await sendText(env,chatId,'💸 قالب انتقال را بفرست:\n<code>@username 1000</code>',{parse_mode:'HTML',reply_markup:inline([[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])}); return; }
    if (action === 'mines') { await startMine(env,chatId,q.from); return; }
    if (action === 'support' || action === 'website') {
      const mode=action==='website'?'website_order':'support';
      await env.BOT_STATE.put(`MODE:${q.from.id}`,mode);
      const supportName=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='support_username'").first().catch(()=>null);
      const supportText=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='support_text'").first().catch(()=>null);
      const orderUrl=await env.DB.prepare("SELECT value FROM zerynx_app_settings WHERE key='order_url'").first().catch(()=>null);
      const contactUrl=String(supportName?.value||"").startsWith("http")?supportName.value:(supportName?.value?"https://t.me/"+String(supportName.value).replace(/^@/,""):"");
      const markup=[];
      if(action==='support'&&contactUrl) markup.push([{text:'💬 ارتباط مستقیم با پشتیبانی',url:contactUrl}]);
      if(action==='website'&&orderUrl?.value) markup.push([{text:'🌐 مشاهده لینک سفارش سایت',url:orderUrl.value}]);
      markup.push([{text:'🏠 منوی اصلی',callback_data:'menu:home'}]);
      const body=action==='website'
        ? '🌐 امکانات و توضیحات سایت موردنظرت را در یک پیام بنویس.'
        : (supportText?.value||'🎫 مشکل یا درخواستت را در یک پیام بنویس.');
      await sendText(env,chatId,body,{reply_markup:inline(markup)});
      return;
    }
    if (action === 'ai') { await env.BOT_STATE.put(`MODE:${q.from.id}`,'ai'); await sendText(env,chatId,'🤖 Cyber AI فعال شد؛ سؤالت را بفرست. برای خروج از دکمه منوی اصلی استفاده کن.',{reply_markup:inline([[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])}); return; }
    await sendText(env,chatId,'این گزینه شناخته نشد.',{reply_markup:keyboard(adminNow)}); return;
  }
  if(data==='check_membership') {
    if(await checkMembership(env,q.from.id)) { await answerCb(env,q.id,'عضویت تأیید شد! 🎉'); await mainMenu(env,q.message.chat.id,q.from); }
    else await answerCb(env,q.id,'عضویت هر سه کانال هنوز تأیید نشده است.',true);
    return;
  }
  if(data.startsWith('shop:page:')) {
    const chatId = q.message?.chat?.id;
    if (!chatId || q.message?.chat?.type !== 'private') { await answerCb(env,q.id,'این بخش فقط در گفت‌وگوی خصوصی کار می‌کند.',true); return; }
    if (!(await isAdmin(env,q.from.id)) && !(await checkMembership(env,q.from.id))) { await answerCb(env,q.id,'اول عضویت هر سه کانال را تأیید کن.',true); await membershipPrompt(env,chatId); return; }
    await answerCb(env,q.id); await showShop(env,chatId,Number(data.split(':')[2]) || 0); return;
  }
  if(data.startsWith('product:')) {
    const chatId=q.message?.chat?.id;
    if(!chatId || q.message?.chat?.type!=='private') { await answerCb(env,q.id,'این بخش فقط در گفت‌وگوی خصوصی کار می‌کند.',true); return; }
    if(!(await isAdmin(env,q.from.id)) && !(await checkMembership(env,q.from.id))) { await answerCb(env,q.id,'اول عضویت هر سه کانال را تأیید کن.',true); await membershipPrompt(env,chatId); return; }
    await answerCb(env,q.id); await showProduct(env,chatId,data.slice(8)); return;
  }
  if(data.startsWith('buy:')) { await buyProduct(env,q,data.slice(4)); return; }
  if(data.startsWith('rps:')) { if(q.message?.chat?.type!=='private'){await answerCb(env,q.id,'این بازی فقط در گفت‌وگوی خصوصی است.',true);return;} if(!(await isAdmin(env,q.from.id)) && !(await checkMembership(env,q.from.id))){await answerCb(env,q.id,'اول عضویت هر سه کانال را تأیید کن.',true);await membershipPrompt(env,q.message.chat.id);return;} await rpsChoice(env,q,data.slice(4)); return; }
  if(data==='mine:new') { await answerCb(env,q.id); await startMine(env,q.message?.chat?.id,q.from); return; }
  if(data.startsWith('mine:')) {
    const p=data.split(':');
    if(p[1]==='noop'){await answerCb(env,q.id,'این خانه قبلاً باز شده است.');return;}
    await mineCallback(env,q,p[1],p[2],p[3]);return;
  }
  if(data.startsWith('cash:')) { await answerCb(env,q.id,'برای برداشت از دکمه داخل بازی استفاده کن.',true); return; }
  if (data.startsWith('z36:')) {
    const chatId=q.message?.chat?.id;
    if(!chatId || q.message?.chat?.type!=='private'){await answerCb(env,q.id,'فقط در گفت‌وگوی خصوصی.',true);return;}
    if(!(await isAdmin(env,q.from.id)) && !(await checkMembership(env,q.from.id))){await answerCb(env,q.id,'اول عضو کانال‌ها شو.',true);await membershipPrompt(env,chatId);return;}
    const p=data.split(':'); await answerCb(env,q.id);
    if(p[1]==='passbuy'){await buyBlackPass(env,chatId,q.from.id,q.id);return;}
    if(p[1]==='proxylist'){await showProxyStore(env,chatId,q.from.id);return;}
    if(p[1]==='proxyitem'){await showProxyProduct(env,chatId,p[2]);return;}
    if(p[1]==='proxybuy'){await buyProxyProduct(env,chatId,q.from.id,p[2],q.id,null);return;}
    if(p[1]==='proxycoupon'){await env.BOT_STATE.put(`MODE:${q.from.id}`,`proxy_coupon:${p[2]}`,{expirationTtl:300});await sendText(env,chatId,'کد تخفیف را بفرست. برای لغو /cancel را بزن.');return;}
    if(p[1]==='article'){await showArticle(env,chatId,p[2]);return;}
    if(p[1]==='course'){await sendText(env,chatId,'بخش دوره‌ها از ربات حذف شده است.');return;}
    if(p[1]==='challenge'){await showChallenge(env,chatId,p[2]);return;}
    if(p[1]==='challenge_start'){await startChallengeEntry(env,chatId,q.from.id,p[2]);return;}
    if(p[1]==='challenge_submit'){await env.BOT_STATE.put(`MODE:${q.from.id}`,`challenge_submit:${p[2]}`,{expirationTtl:86400});await sendText(env,chatId,'پاسخ چالش را به‌صورت متن بفرست. برای لغو /cancel را بزن.');return;}
  }
  if(data.startsWith('z36admin:')) {
    if(!(await isAdmin(env,q.from.id))){await answerCb(env,q.id,'دسترسی ادمین لازم است.',true);return;}
    if(!(await legacyCallbackPermission(env,q.from.id,data))){await answerCb(env,q.id,'برای این بخش مجوز نداری.',true);return;}
    const chatId=q.message?.chat?.id; await answerCb(env,q.id);
    const p=data.split(':')[1];
    if(p==='pass'){await sendText(env,chatId,'Black Pass حذف شده و دیگر قابل خرید یا مدیریت نیست.');return;}
    if(p==='proxy'){await z36AdminProxy(env,chatId);return;}
    if(p==='proxy_new'){await startZ36Wizard(env,chatId,q.from.id,'proxy');return;}
    if(p==='article_new'){await startZ36Wizard(env,chatId,q.from.id,'article');return;}
    if(p==='pass_new'){await sendText(env,chatId,'Black Pass حذف شده است.');return;}
    if(p==='cancel_wizard'){await env.BOT_STATE.delete(`ADMIN_WIZARD:${q.from.id}`);await answerCb(env,q.id,'ثبت لغو شد.');await sendText(env,chatId,'❌ ثبت لغو شد.');return;}
    if(p==='confirm_proxy'){await answerCb(env,q.id);await commitZ36Wizard(env,chatId,q.from.id,'proxy');return;}
    if(p==='confirm_article'){await answerCb(env,q.id);await commitZ36Wizard(env,chatId,q.from.id,'article');return;}
    if(p==='confirm_pass'){await answerCb(env,q.id,'Black Pass حذف شده است.',true);return;}
    if(p==='discounts'){await z36AdminDiscounts(env,chatId);return;}
    if(p==='articles'){await z36AdminArticles(env,chatId);return;}
    if(p==='courses'){await sendText(env,chatId,'مدیریت دوره‌ها از ربات حذف شده است.');return;}
    if(p==='challenges'){await z36AdminChallenges(env,chatId);return;}
    if(p==='settings'){await z36AdminSettings(env,chatId);return;}
  }
  if(data.startsWith('admin:')) {
    if(!(await isAdmin(env,q.from.id))) { await answerCb(env,q.id,'⛔ دسترسی ادمین لازم است.',true); return; }
    if(!(await legacyCallbackPermission(env,q.from.id,data))) { await answerCb(env,q.id,'برای این عملیات مجوز نداری.',true); return; }
    const parts=data.split(':');
    if(parts[1]==='home') { await answerCb(env,q.id); await adminPanel(env,q.message.chat.id); return; }
    if(parts[1]==='extended') { await answerCb(env,q.id); await adminExtendedMenu(env,q.message.chat.id); return; }
    if(parts[1]==='products') { await answerCb(env,q.id); await adminProducts(env,q.message.chat.id); return; }
    if(parts[1]==='product_new') { await answerCb(env,q.id); await startProductWizard(env,q.message.chat.id,q.from.id); return; }
    if(parts[1]==='product_confirm') { await answerCb(env,q.id); await confirmProductCreation(env,q.message.chat.id,q.from.id); return; }
    if(parts[1]==='product_cancel') { await answerCb(env,q.id); await env.BOT_STATE.delete(`PRODUCT_WIZARD:${q.from.id}`); await sendText(env,q.message.chat.id,'❌ ثبت محصول لغو شد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])}); return; }
    if(parts[1]==='product_detail') { await answerCb(env,q.id); await adminProductDetail(env,q.message.chat.id,parts[2]); return; }
    if(parts[1]==='product_toggle') { const id=String(parts[2]); const p=await env.DB.prepare('SELECT is_active FROM shop_products_v34 WHERE id=?').bind(id).first(); if(!p){await answerCb(env,q.id,'محصول پیدا نشد.',true);return;} await env.DB.prepare('UPDATE shop_products_v34 SET is_active=?, updated_at='+nowSql()+' WHERE id=?').bind(p.is_active?0:1,id).run(); await answerCb(env,q.id,p.is_active?'محصول غیرفعال شد.':'محصول فعال شد.'); await adminProducts(env,q.message.chat.id); return; }
    if(parts[1]==='users') { await answerCb(env,q.id); await adminUsersPage(env,q.message.chat.id,Number(parts[2])||0); return; }
    if(parts[1]==='search') { await answerCb(env,q.id); await adminSearchPrompt(env,q.message.chat.id,q.from.id); return; }
    if(parts[1]==='user') { await answerCb(env,q.id); await adminUserDetail(env,q.message.chat.id,parts[2]); return; }
    if(parts[1]==='credit'||parts[1]==='debit') { await answerCb(env,q.id); await adminAdjustPrompt(env,q.message.chat.id,q.from.id,parts[2],parts[1]); return; }
    if(parts[1]==='stats') { await answerCb(env,q.id); await adminCommand(env,{from:q.from,chat:q.message.chat},'/stats'); return; }
    if(parts[1]==='tickets') { await answerCb(env,q.id); await adminCommand(env,{from:q.from,chat:q.message.chat},'/tickets'); return; }
    if(parts[1]==='broadcast') { await answerCb(env,q.id); await startAdminMessageWizard(env,q.message.chat.id,q.from.id,'broadcast'); return; }
    if(parts[1]==='direct') { await answerCb(env,q.id); await startAdminMessageWizard(env,q.message.chat.id,q.from.id,'direct'); return; }
    if(parts[1]==='message_button') {
      await answerCb(env,q.id);
      const raw=await env.BOT_STATE.get(`ADMIN_MESSAGE_WIZARD:${q.from.id}`);
      let state;try{state=JSON.parse(raw||'null')}catch{state=null;}
      if(!state||state.step!=='confirm'){await sendText(env,q.message.chat.id,'ابتدا محتوای پیام را ثبت کن.');return;}
      state.step='button_label';
      await env.BOT_STATE.put(`ADMIN_MESSAGE_WIZARD:${q.from.id}`,JSON.stringify(state),{expirationTtl:1800});
      await sendText(env,q.message.chat.id,'عنوان دکمه لینک را بفرست (حداکثر ۶۴ نویسه).');
      return;
    }
    if(parts[1]==='broadcast_pause') {
      await answerCb(env,q.id,'ارسال متوقف شد.');
      await env.BOT_STATE.put('ADMIN_BROADCAST_PAUSED','1',{expirationTtl:600});
      await env.DB.prepare("UPDATE zerynx_broadcast_campaigns SET status='paused' WHERE actor_id=? AND status='running'").bind(String(q.from.id)).run().catch(()=>{});
      await sendText(env,q.message.chat.id,'⏸ ارسال موقتاً متوقف شد.',{reply_markup:inline([[{text:'▶️ ادامه ارسال',callback_data:'admin:broadcast_resume'}],[{text:'🛑 لغو ارسال',callback_data:'admin:broadcast_cancel'}]])});
      return;
    }
    if(parts[1]==='broadcast_resume') {
      await answerCb(env,q.id,'ارسال ادامه پیدا می‌کند.');
      await env.BOT_STATE.delete('ADMIN_BROADCAST_PAUSED');
      await env.DB.prepare("UPDATE zerynx_broadcast_campaigns SET status='running' WHERE actor_id=? AND status='paused'").bind(String(q.from.id)).run().catch(()=>{});
      await sendText(env,q.message.chat.id,'▶️ ارسال ادامه پیدا کرد.');
      return;
    }
    if(parts[1]==='broadcast_cancel') {
      await answerCb(env,q.id,'درخواست لغو ثبت شد.');
      await env.BOT_STATE.delete('ADMIN_BROADCAST_PAUSED');
      await env.BOT_STATE.put('ADMIN_BROADCAST_CANCELLED','1',{expirationTtl:600});
      await env.DB.prepare("UPDATE zerynx_broadcast_campaigns SET status='cancelled',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE actor_id=? AND status IN ('running','paused')").bind(String(q.from.id)).run().catch(()=>{});
      await sendText(env,q.message.chat.id,'🛑 ارسال در اولین فرصت متوقف می‌شود.');
      return;
    }
    if(parts[1]==='message_confirm') { await answerCb(env,q.id); await confirmAdminMessage(env,q.message.chat.id,q.from.id); return; }
    if(parts[1]==='message_cancel') { await answerCb(env,q.id); await env.BOT_STATE.delete(`ADMIN_MESSAGE_WIZARD:${q.from.id}`); await sendText(env,q.message.chat.id,'❌ ارسال پیام لغو شد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'admin:home'}]])}); return; }
  }
  await answerCb(env,q.id,'این دکمه شناخته نشد.');
}


// ==================== ZERYNX v3.6 modules ====================
async function z36Setting(env,key,fallback='0') {
  const r=await env.DB.prepare('SELECT value FROM z36_settings WHERE key=?').bind(key).first();
  return r?.value ?? fallback;
}
async function z36Audit(env,actor,action,target='',details='') {
  try { await env.DB.prepare('INSERT INTO z36_audit_logs(actor_id,action,target_id,details) VALUES(?,?,?,?)').bind(String(actor),action,String(target||''),String(details||'').slice(0,3000)).run(); } catch(e){console.error('audit log',e);}
}
async function hasBlackPass(env,id) {
  if(await isAdmin(env,id)) return true;
  const r=await env.DB.prepare('SELECT expires_at FROM z36_black_pass WHERE telegram_id=?').bind(String(id)).first();
  return Number(r?.expires_at||0)>Math.floor(Date.now()/1000);
}
async function showBlackPass(env,chatId,id) {
  const row=await env.DB.prepare('SELECT expires_at FROM z36_black_pass WHERE telegram_id=?').bind(String(id)).first();
  const active=await hasBlackPass(env,id), price=Number(await z36Setting(env,'black_pass_price','35000000')), days=Number(await z36Setting(env,'black_pass_days','15'));
  const stock=Number(await z36Setting(env,'black_pass_stock','3'));
  const expiry=Number(row?.expires_at||0);
  let t=`🖤 <b>ZERYNX Black Pass</b>\n\nمدت اشتراک: <b>${days} روز</b>\nقیمت: <b>${zp(price)}</b>\nموجودی فروش: <b>${stock<0?'نامحدود':stock}</b>\nوضعیت شما: <b>${active?'فعال':'غیرفعال'}</b>`;
  if(active && expiry) t+=`\nانقضا: <code>${new Date(expiry*1000).toISOString().replace('T',' ').slice(0,16)} UTC</code>`;
  const rows=[];
  if(await isAdmin(env,id)) rows.push([{text:'🛡️ دسترسی ادمین فعال است',callback_data:'menu:proxy'}]);
  else if(stock!==0) rows.push([{text:active?'🔄 تمدید Black Pass':'🖤 خرید Black Pass',callback_data:'z36:passbuy'}]);
  else rows.push([{text:'⛔ ظرفیت فروش تمام شده',callback_data:'menu:blackpass'}]);
  rows.push([{text:'🌐 فروشگاه پروکسی',callback_data:'menu:proxy'}],[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]);
  await sendText(env,chatId,t,{parse_mode:'HTML',reply_markup:inline(rows)});
}
async function buyBlackPass(env,chatId,id,callbackId) {
  if(await isAdmin(env,id)){await sendText(env,chatId,'ادمین اصلی همیشه به Black Pass دسترسی دارد.');return;}
  const price=Number(await z36Setting(env,'black_pass_price','35000000'));
  const days=Number(await z36Setting(env,'black_pass_days','15'));
  if(!Number.isSafeInteger(price)||price<=0||!Number.isSafeInteger(days)||days<=0){await sendText(env,chatId,'تنظیمات قیمت یا مدت اشتراک معتبر نیست.');return;}
  await ensureUser(env,{id,first_name:'',username:''});
  const key=`blackpass:${id}:${callbackId}`;
  const existing=await env.DB.prepare('SELECT id FROM z36_black_pass_sales WHERE idempotency_key=?').bind(key).first();
  if(existing){await sendText(env,chatId,'این خرید قبلاً پردازش شده است.');return;}
  const current=await env.DB.prepare('SELECT expires_at FROM z36_black_pass WHERE telegram_id=?').bind(String(id)).first();
  const expiry=Math.max(Math.floor(Date.now()/1000),Number(current?.expires_at||0))+days*86400;
  const sqls=[
    env.DB.prepare(`UPDATE z36_settings SET value=value WHERE key='black_pass_stock' AND (CAST(value AS INTEGER)=-1 OR CAST(value AS INTEGER)>0) AND NOT EXISTS(SELECT 1 FROM z36_black_pass_sales WHERE idempotency_key=?)`).bind(key),
    env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?,updated_at=${nowSql()} WHERE telegram_id=? AND zp_balance>=? AND changes()=1`).bind(price,String(id),price),
    env.DB.prepare(`UPDATE z36_settings SET value=CASE WHEN CAST(value AS INTEGER)>0 THEN CAST(value AS INTEGER)-1 ELSE value END,updated_at=${nowSql()} WHERE key='black_pass_stock' AND changes()=1`),
    env.DB.prepare(`INSERT INTO z36_black_pass_sales(telegram_id,amount,days,idempotency_key,expires_at) SELECT ?,?,?,?,? WHERE changes()=1`).bind(String(id),price,days,key,expiry),
    env.DB.prepare(`INSERT INTO z36_black_pass(telegram_id,expires_at,granted_by) SELECT ?,?, 'purchase' WHERE changes()=1 ON CONFLICT(telegram_id) DO UPDATE SET expires_at=excluded.expires_at,updated_at=${nowSql()}`).bind(String(id),expiry),
    env.DB.prepare(`INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT ?,'SYSTEM',?,'black_pass',? WHERE changes()=1`).bind(String(id),price,key)
  ];
  try {
    const rs=await env.DB.batch(sqls);
    if(!rs[3]?.meta?.changes){await sendText(env,chatId,'خرید انجام نشد؛ موجودی ZP یا ظرفیت فروش کافی نیست.');return;}
    await z36Audit(env,id,'black_pass_purchase',id,`price=${price};days=${days}`);
    await sendText(env,chatId,`🖤 <b>Black Pass فعال شد!</b>\n\nمدت: ${days} روز\nانقضا: ${new Date(expiry*1000).toISOString().slice(0,16)} UTC\n\nاکنون می‌تونی وارد فروشگاه پروکسی بشی.`,{parse_mode:'HTML',reply_markup:inline([[{text:'🌐 ورود به فروشگاه پروکسی',callback_data:'menu:proxy'}],[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
  } catch(e){console.error('blackpass purchase',e);try{await env.DB.prepare("INSERT INTO z36_error_logs(source,error_message,details) VALUES('blackpass_purchase',?,?)").bind(String(e?.message||e),String(id)).run();}catch{}await sendText(env,chatId,'خرید با خطا مواجه شد. پیش از تلاش مجدد، سابقه خرید و موجودی را بررسی کن.');}
}
async function showProxyStore(env,chatId,id) {
  const r=await env.DB.prepare("SELECT id,name,description,stock FROM z36_proxy_products WHERE status='active' AND (stock=-1 OR stock>0) ORDER BY created_at DESC LIMIT 30").all();
  const rows=(r.results||[]).map(p=>[{text:"🆓 "+String(p.name).slice(0,40),callback_data:"zerynx:proxy:"+p.id}]);
  rows.push([{text:"🏠 منوی اصلی",callback_data:"menu:home"}]);
  await sendText(env,chatId,"🌐 <b>پروکسی‌های رایگان ZERYNX</b>\n\n"+((r.results||[]).map(p=>"• "+html(p.name)+" — "+(p.stock<0?"نامحدود":p.stock+" عدد")).join("\n")||"فعلاً موردی منتشر نشده است.")+"\n\nهمه موارد رایگان‌اند.",{parse_mode:"HTML",reply_markup:inline(rows)});
}
async function showProxyProduct(env,chatId,id) {
  const p=await env.DB.prepare("SELECT * FROM z36_proxy_products WHERE id=? AND status='active' AND (stock=-1 OR stock>0)").bind(String(id)).first();
  if(!p){await sendText(env,chatId,"این پروکسی موجود نیست.");return;}
  await sendText(env,chatId,"🌐 <b>"+html(p.name)+"</b>\n\n"+html(p.description||"")+"\n\nدسترسی: <b>رایگان</b>",{parse_mode:"HTML",reply_markup:inline([[{text:"🆓 دریافت رایگان",callback_data:"zerynx:proxy:"+p.id}],[{text:"⬅️ بازگشت",callback_data:"menu:proxy"}]])});
}
async function buyProxyProduct(env,chatId,id,productId,callbackId,couponCode=null) {
  if(!await hasBlackPass(env,id)){await sendText(env,chatId,'اشتراک Black Pass فعال لازم است.');return;}
  const p=await env.DB.prepare("SELECT * FROM z36_proxy_products WHERE id=? AND status='active' AND (stock=-1 OR stock>0)").bind(String(productId)).first();
  if(!p){await sendText(env,chatId,'پروکسی دیگر موجود نیست.');return;}
  const existing=await env.DB.prepare('SELECT id FROM z36_proxy_purchases WHERE telegram_id=? AND product_id=?').bind(String(id),String(productId)).first();
  if(existing){await sendText(env,chatId,'این محصول را قبلاً خریدی؛ خرید دوباره با همین شناسه مجاز نیست.');return;}
  let coupon=null, discount=0;
  if(couponCode){
    coupon=await env.DB.prepare("SELECT * FROM z36_discount_codes WHERE code=? COLLATE NOCASE AND status='active' AND (expires_at IS NULL OR expires_at>?) AND (max_uses=0 OR used_count<max_uses) AND (product_id IS NULL OR product_id=?)").bind(couponCode,Math.floor(Date.now()/1000),String(productId)).first();
    if(!coupon){await sendText(env,chatId,'کد تخفیف نامعتبر، منقضی، تمام‌شده یا برای محصول دیگری است. خرید لغو شد.');return;}
    discount=Math.min(Number(coupon.discount_amount),Math.max(0,Number(p.price)-1));
  }
  const finalPrice=Math.max(1,Number(p.price)-discount);
  const u=await getUser(env,id); const admin=await isAdmin(env,id);
  if(!admin && Number(u?.zp_balance||0)<finalPrice){await sendText(env,chatId,`موجودی کافی نیست. مبلغ پس از تخفیف: ${zp(finalPrice)}`);return;}
  const key=`proxy:${id}:${productId}:${callbackId}`;
  try {
    const stockGuard=env.DB.prepare(`UPDATE z36_proxy_products SET stock=stock WHERE id=? AND status='active' AND (stock=-1 OR stock>0) AND NOT EXISTS(SELECT 1 FROM z36_proxy_purchases WHERE telegram_id=? AND product_id=?)`).bind(String(productId),String(id),String(productId));
    const sqls=[stockGuard];
    if(!admin) {
      const couponClause = coupon ? `AND EXISTS(SELECT 1 FROM z36_discount_codes WHERE id=${Number(coupon.id)} AND status='active' AND (expires_at IS NULL OR expires_at>${Math.floor(Date.now()/1000)}) AND (max_uses=0 OR used_count<max_uses) AND (product_id IS NULL OR product_id='${String(productId).replace(/'/g,"''")}'))` : '';
      sqls.push(env.DB.prepare(`UPDATE users SET zp_balance=zp_balance-?,updated_at=${nowSql()} WHERE telegram_id=? AND zp_balance>=? AND changes()=1 ${couponClause}`).bind(finalPrice,String(id),finalPrice));
    } else sqls.push(env.DB.prepare(`UPDATE z36_proxy_products SET stock=stock WHERE id=? AND changes()=1`).bind(String(productId)));
    if(coupon) sqls.push(env.DB.prepare(`UPDATE z36_discount_codes SET used_count=used_count+1 WHERE id=? AND status='active' AND (expires_at IS NULL OR expires_at>?) AND (max_uses=0 OR used_count<max_uses) AND (product_id IS NULL OR product_id=?) AND changes()=1`).bind(coupon.id,Math.floor(Date.now()/1000),String(productId)));
    else sqls.push(env.DB.prepare(`UPDATE z36_proxy_products SET stock=stock WHERE id=? AND changes()=1`).bind(String(productId)));
    sqls.push(env.DB.prepare(`UPDATE z36_proxy_products SET stock=CASE WHEN stock>0 THEN stock-1 ELSE stock END,updated_at=${nowSql()} WHERE id=? AND changes()=1`).bind(String(productId)));
    sqls.push(env.DB.prepare(`INSERT INTO z36_proxy_purchases(telegram_id,product_id,product_name,amount,status,delivery_text,idempotency_key) SELECT ?,?,?,?,?,?,? WHERE changes()=1`).bind(String(id),String(productId),p.name,finalPrice,'paid',p.delivery_text||'',key));
    if(coupon) sqls.push(env.DB.prepare(`INSERT INTO z36_discount_redemptions(code_id,telegram_id,purchase_key,discount_amount) SELECT ?,?,?,? WHERE changes()=1`).bind(coupon.id,String(id),key,discount));
    if(!admin) sqls.push(env.DB.prepare(`INSERT INTO zp_transactions_v34(sender_id,receiver_id,amount,type,reference_id) SELECT ?,'SYSTEM',?,'proxy_purchase',? WHERE changes()=1`).bind(String(id),finalPrice,String(productId)));
    const results=await env.DB.batch(sqls);
    const purchase=await env.DB.prepare('SELECT id FROM z36_proxy_purchases WHERE idempotency_key=?').bind(key).first();
    if(!purchase){await sendText(env,chatId,'خرید ثبت نشد؛ احتمالاً موجودی کافی نیست، محصول تمام شده یا کد تخفیف هم‌زمان به سقف استفاده رسیده است.');return;}
    let sent=await sendText(env,chatId,`✅ <b>خرید ثبت شد</b>\nشماره سفارش: <code>${purchase.id}</code>\nمحصول: <b>${html(p.name)}</b>\nقیمت اصلی: ${zp(p.price)}\nتخفیف: ${zp(discount)}\nمبلغ پرداختی: <b>${zp(finalPrice)}</b>\n\n${html(String(p.delivery_text||'برای تحویل با پشتیبانی تماس بگیر.').slice(0,2200))}`,{parse_mode:'HTML'});
    if(p.delivery_file_id){const kind=p.delivery_file_type==='photo'?'photo':p.delivery_file_type==='video'?'video':'document';const method=kind==='photo'?'sendPhoto':kind==='video'?'sendVideo':'sendDocument';sent=await tg(env,method,{chat_id:chatId,[kind]:p.delivery_file_id,caption:String(p.name).slice(0,900)});}
    await env.DB.prepare("UPDATE z36_proxy_purchases SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(sent?.ok?'delivered':'delivery_issue',purchase.id).run();
    await env.DB.prepare("INSERT INTO z36_delivery_attempts(purchase_type,purchase_id,attempt_number,status,error_message) VALUES('proxy',?,?,?,?)").bind(purchase.id,1,sent?.ok?'success':'failed',sent?.ok?'':String(sent?.description||'send failed')).run();
    await z36Audit(env,id,'proxy_purchase',purchase.id,p.name);
  } catch(e){console.error('proxy purchase',e);try{await env.DB.prepare("INSERT INTO z36_error_logs(source,error_message,details) VALUES('proxy_purchase',?,?)").bind(String(e?.message||e),String(productId)).run();}catch{}await sendText(env,chatId,'خرید با خطا مواجه شد. پیش از تلاش مجدد، سابقه سفارش و موجودی را بررسی کن.');}
}
async function showArticles(env,chatId) {
 const r=await env.DB.prepare("SELECT id,title FROM z36_articles WHERE status='published' ORDER BY id DESC LIMIT 30").all();
 const rows=(r.results||[]).map(a=>[{text:String(a.title).slice(0,50),callback_data:`z36:article:${a.id}`}]);
 if(!rows.length) await sendText(env,chatId,'📰 فعلاً مقاله منتشرشده‌ای وجود ندارد.',{reply_markup:inline([[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
 else await sendText(env,chatId,'📰 <b>مقاله‌های ZERYNX</b>\nیک مقاله را انتخاب کن.',{parse_mode:'HTML',reply_markup:inline([...rows,[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
}
async function showArticle(env,chatId,id) {
 const a=await env.DB.prepare("SELECT * FROM z36_articles WHERE id=? AND status='published'").bind(Number(id)).first();
 if(!a){await sendText(env,chatId,'مقاله پیدا نشد یا منتشر نیست.');return;}
 await sendText(env,chatId,`📰 <b>${html(a.title)}</b>\n\n${html(a.body).slice(0,3700)}`,{parse_mode:'HTML',reply_markup:inline([[{text:'⬅️ مقاله‌ها',callback_data:'menu:articles'}],[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
}
async function showChallenges(env,chatId) {
 const r=await env.DB.prepare("SELECT id,title,subject,deadline_at FROM z36_challenges WHERE status='published' ORDER BY id DESC LIMIT 30").all();
 const rows=(r.results||[]).map(c=>[{text:`🧩 ${String(c.title).slice(0,45)}`,callback_data:`z36:challenge:${c.id}`}]);
 if(!rows.length){await sendText(env,chatId,'🧩 فعلاً چالش فعالی وجود ندارد.');return;}
 await sendText(env,chatId,'🧩 <b>چالش‌های امنیتی</b>\nچالش را انتخاب کن.',{parse_mode:'HTML',reply_markup:inline([...rows,[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
}
async function showChallenge(env,chatId,id) {
 const c=await env.DB.prepare("SELECT * FROM z36_challenges WHERE id=? AND status='published'").bind(Number(id)).first();
 if(!c){await sendText(env,chatId,'چالش پیدا نشد.');return;}
 const duration=Number(await z36Setting(env,`challenge_duration_${id}`,'0'));
 const deadline=duration>0?`${duration} دقیقه از زمان شروع`:c.deadline_at?new Date(Number(c.deadline_at)*1000).toISOString().slice(0,16)+' UTC':'بدون مهلت';
 await sendText(env,chatId,`🧩 <b>${html(c.title)}</b>\nموضوع: ${html(c.subject)}\n\n${html(c.description)}\n\n📜 قوانین:\n${html(c.rules)}\n\n💡 راهنما:\n${html(c.hints)}\n\nمهلت: ${deadline}`,{parse_mode:'HTML',reply_markup:inline([[{text:'🚀 شروع چالش',callback_data:`z36:challenge_start:${c.id}`}],[{text:'🏠 منوی اصلی',callback_data:'menu:home'}]])});
 const media=await env.DB.prepare('SELECT * FROM z36_challenge_media WHERE challenge_id=?').bind(Number(id)).all();
 for(const f of (media.results||[])){const method=f.media_type==='photo'?'sendPhoto':f.media_type==='video'?'sendVideo':'sendDocument';const field=f.media_type==='photo'?'photo':f.media_type==='video'?'video':'document';await tg(env,method,{chat_id:chatId,[field]:f.file_id,caption:String(f.caption||'').slice(0,900)});}
}
async function startChallengeEntry(env,chatId,userId,id) {
 const c=await env.DB.prepare("SELECT * FROM z36_challenges WHERE id=? AND status='published'").bind(Number(id)).first();
 if(!c){await sendText(env,chatId,'چالش فعال نیست.');return;}
 const now=Math.floor(Date.now()/1000);
 const duration=Number(await z36Setting(env,`challenge_duration_${id}`,'0'));
 const personalDeadline=duration>0?now+duration*60:null;
 const deadline=c.deadline_at?(personalDeadline?Math.min(Number(c.deadline_at),personalDeadline):Number(c.deadline_at)):personalDeadline;
 const prior=await env.DB.prepare('SELECT * FROM z36_challenge_entries WHERE challenge_id=? AND telegram_id=?').bind(Number(id),String(userId)).first();
 if(prior && !Number(prior.allow_resubmit)){await sendText(env,chatId,'برای این چالش قبلاً ورودی ثبت شده است.');return;}
 if(prior && prior.status!=='rejected'){await sendText(env,chatId,'این ورودی در حال بررسی یا قبلاً تأیید شده است.');return;}
 if(prior){await env.DB.prepare("UPDATE z36_challenge_entries SET started_at=?,deadline_at=?,status='active' WHERE id=?").bind(now,deadline,prior.id).run();}
 else await env.DB.prepare("INSERT INTO z36_challenge_entries(challenge_id,telegram_id,started_at,deadline_at,status) VALUES(?,?,?,?,'active')").bind(Number(id),String(userId),now,deadline).run();
 await env.BOT_STATE.put(`MODE:${userId}`,`challenge_submit:${id}`,{expirationTtl:86400});
 await sendText(env,chatId,'⏱️ زمان از همین حالا محاسبه می‌شود. پاسخ متنی‌ات را بفرست؛ برای ارسال فایل، فعلاً از پشتیبانی کمک بگیر.');
}
async function submitChallengeAnswer(env,chatId,userId,id,answer,media=null) {
 const entry=await env.DB.prepare("SELECT * FROM z36_challenge_entries WHERE challenge_id=? AND telegram_id=? AND status='active'").bind(Number(id),String(userId)).first();
 if(!entry){await sendText(env,chatId,'ورودی فعال پیدا نشد؛ دوباره از صفحه چالش شروع کن.');return;}
 const now=Math.floor(Date.now()/1000);
 if(entry.deadline_at && now>Number(entry.deadline_at)){await env.DB.prepare("UPDATE z36_challenge_entries SET status='expired' WHERE id=?").bind(entry.id).run();await sendText(env,chatId,'⏰ مهلت این چالش تمام شده است.');return;}
 await env.DB.batch([
 env.DB.prepare("INSERT INTO z36_challenge_submissions(entry_id,telegram_id,answer_text,media_json,submitted_at,status) VALUES(?,?,?,?,?,'pending')").bind(entry.id,String(userId),answer.slice(0,6000),JSON.stringify(media?[media]:[]),now),
 env.DB.prepare("UPDATE z36_challenge_entries SET status='submitted' WHERE id=?").bind(entry.id)
 ]);
 await z36Audit(env,userId,'challenge_submission',id,'text submission');
 await sendText(env,chatId,'✅ پاسخ ثبت شد و در انتظار بررسی ادمین است.');
 const admin=await env.BOT_STATE.get('ADMIN_ID');
 if(admin) {
   await sendText(env,admin,`🧩 پاسخ جدید چالش #${id} از کاربر ${userId}\n\n${answer.slice(0,2500)}\n\nبرای بررسی از دستور /challenge_review ${id} استفاده کن.`);
   if(media?.file_id){const method=media.type==='photo'?'sendPhoto':media.type==='video'?'sendVideo':'sendDocument';const field=media.type==='photo'?'photo':media.type==='video'?'video':'document';await tg(env,method,{chat_id:admin,[field]:media.file_id,caption:`پاسخ چالش #${id} از ${userId}`});}
 }
}
async function z36AdminPass(env,chatId) {
 const r=await env.DB.prepare("SELECT telegram_id,expires_at FROM z36_black_pass ORDER BY expires_at DESC LIMIT 15").all();
 await sendText(env,chatId,'🖤 <b>مدیریت Black Pass</b>\n\nقیمت، مدت و موجودی فروش را از فرم مرحله‌ای تنظیم کن.\n\nاشتراک‌ها:\n'+(r.results||[]).map(x=>`${x.telegram_id} — ${new Date(Number(x.expires_at)*1000).toISOString().slice(0,10)}`).join('\n'),{parse_mode:'HTML',reply_markup:inline([[{text:'➕ تنظیم Black Pass',callback_data:'z36admin:pass_new'}],[{text:'⬅️ پنل ادمین',callback_data:'z36admin:settings'}]])});
}
async function z36AdminProxy(env,chatId) {
 const r=await env.DB.prepare('SELECT id,name,price,stock,status FROM z36_proxy_products ORDER BY created_at DESC LIMIT 15').all();
 await sendText(env,chatId,'🌐 <b>مدیریت پروکسی</b>\n\nبرای ثبت پروکسی از فرم مرحله‌ای استفاده کن.\n\n'+(r.results||[]).map(x=>`${x.id} | ${html(x.name)} | رایگان | موجودی:${x.stock<0?'نامحدود':x.stock} | ${x.status}`).join('\n'),{parse_mode:'HTML',reply_markup:inline([[{text:'➕ ثبت پروکسی جدید',callback_data:'z36admin:proxy_new'}],[{text:'⬅️ پنل ادمین',callback_data:'z36admin:settings'}]])});
}
async function z36AdminDiscounts(env,chatId) {
 const r=await env.DB.prepare('SELECT id,code,discount_type,discount_value,max_uses,used_count,status FROM zerynx_discount_rules ORDER BY id DESC LIMIT 20').all();
 await sendText(env,chatId,'🎟️ <b>مدیریت تخفیف</b>\n/discount_help راهنمای ساخت کد\n/discount_create CODE percent|fixed VALUE MAX_USES EXPIRES_HOURS PRODUCT|-\n/discount_disable CODE\n/discount_list\n\n'+(r.results||[]).map(x=>`#${x.id} ${html(x.code)} · ${x.discount_type}:${x.discount_value} · ${x.used_count}/${x.max_uses||'∞'} · ${x.status}`).join('\n'),{parse_mode:'HTML'});
}
async function z36AdminArticles(env,chatId) {
 const r=await env.DB.prepare('SELECT id,title,status FROM z36_articles ORDER BY id DESC LIMIT 20').all();
 await sendText(env,chatId,'📰 <b>مدیریت مقاله‌ها</b>\nعنوان و متن مقاله را در دو پیام جدا وارد کن.\n\n'+(r.results||[]).map(x=>`#${x.id} ${html(x.title)} — ${x.status}`).join('\n'),{parse_mode:'HTML',reply_markup:inline([[{text:'➕ ثبت مقاله جدید',callback_data:'z36admin:article_new'}],[{text:'⬅️ پنل ادمین',callback_data:'z36admin:settings'}]])});
}
async function z36AdminChallenges(env,chatId) {
 const r=await env.DB.prepare('SELECT id,title,status,deadline_at FROM z36_challenges ORDER BY id DESC LIMIT 20').all();
 await sendText(env,chatId,'🧩 <b>مدیریت چالش‌ها</b>\n<code>/challengeadd TITLE | SUBJECT | MINUTES | DESCRIPTION</code>\n<code>/challengepublish ID</code>\n<code>/challengefields ID | RULES | HINTS | EVALUATION</code>\n<code>/challengemedia ID photo|document|video FILE_ID | CAPTION</code>\n<code>/challenge_review CHALLENGE_ID</code>\n<code>/challengeapprove SUBMISSION_ID</code>\n<code>/challengereject SUBMISSION_ID | NOTE</code>\n<code>/challengeresubmit ENTRY_ID</code>\n<code>/challengearchive ID</code>\n\n'+(r.results||[]).map(x=>`#${x.id} ${html(x.title)} — ${x.status}`).join('\n'),{parse_mode:'HTML'});
}
async function z36AdminSettings(env,chatId) {
 const r=await env.DB.prepare('SELECT key,value FROM z36_settings ORDER BY key').all();
 const errors=await env.DB.prepare('SELECT id,source,error_message,created_at FROM z36_error_logs ORDER BY id DESC LIMIT 5').all();
 await sendText(env,chatId,'⚙️ <b>تنظیمات نسخه ۳.۶</b>\n<code>/setting KEY VALUE</code>\nتنظیمات:\n'+(r.results||[]).map(x=>`${x.key} = ${x.value}`).join('\n')+'\n\n<b>آخرین خطاها</b>\n'+(errors.results||[]).map(x=>`#${x.id} ${html(x.source)}: ${html(x.error_message).slice(0,150)}`).join('\n'),{parse_mode:'HTML'});
}
async function startZ36Wizard(env,chatId,adminId,type){
 const states={
  proxy:{step:'name',name:'',stock:1,price:0,description:'',deliveryText:'',fileId:null,fileType:null},
  article:{step:'title',title:'',body:''},
  pass:{step:'price',price:35000000,days:15,stock:3}
 };
 const state={type,...states[type]};await env.BOT_STATE.put(`ADMIN_WIZARD:${adminId}`,JSON.stringify(state),{expirationTtl:1800});
 const prompt=type==='proxy'?'🌐 ثبت پروکسی جدید\nمرحله ۱: اسم پروکسی را بفرست.':type==='article'?'📰 ثبت مقاله جدید\nمرحله ۱: عنوان مقاله را بفرست.':'🖤 تنظیم Black Pass\nمرحله ۱: قیمت اشتراک را به ZP بفرست.';
 await sendText(env,chatId,prompt+'\nبرای لغو هر زمان /cancel را بفرست.');
}
async function handleZ36WizardMessage(env,m,raw,text){
 const id=m.from.id,chatId=m.chat.id;let s;try{s=JSON.parse(raw)}catch{await env.BOT_STATE.delete(`ADMIN_WIZARD:${id}`);await sendText(env,chatId,'حالت ثبت خراب شد؛ دوباره شروع کن.');return;}
 if(text==='/cancel'){await env.BOT_STATE.delete(`ADMIN_WIZARD:${id}`);await sendText(env,chatId,'❌ عملیات لغو شد.',{reply_markup:inline([[{text:'⬅️ پنل ادمین',callback_data:'z36admin:settings'}]])});return;}
 const put=async()=>env.BOT_STATE.put(`ADMIN_WIZARD:${id}`,JSON.stringify(s),{expirationTtl:1800});
 const ask=async msg=>{await put();await sendText(env,chatId,msg);};
 if(s.type==='proxy'&&s.step==='media'){
  if(m.photo?.length){s.fileId=m.photo[m.photo.length-1].file_id;s.fileType='photo';s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
  if(m.video?.file_id){s.fileId=m.video.file_id;s.fileType='video';s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
  if(m.document?.file_id){s.fileId=m.document.file_id;s.fileType='document';s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
  if(text==='/skip'){s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
  await sendText(env,chatId,'عکس، ویدیو یا فایل بفرست؛ یا /skip.');return;
 }
 if(!text||m.photo||m.video||m.document){await sendText(env,chatId,'این مرحله پاسخ متنی می‌خواهد.');return;}
 const num=()=>Number(text.replace(/[٬,،\s]/g,''));
 if(s.type==='proxy'){
  if(s.step==='name'){s.name=text.slice(0,120).trim();if(!s.name){await sendText(env,chatId,'اسم خالی است.');return;}s.step='stock';await ask('مرحله ۲: تعداد موجودی را بفرست. عدد -1 یعنی نامحدود.');return;}
  if(s.step==='stock'){const n=num();if(!Number.isSafeInteger(n)||n===0||n< -1){await sendText(env,chatId,'تعداد باید عدد صحیح مثبت یا -1 برای نامحدود باشد.');return;}s.stock=n;s.price=1;s.step='description';await ask('مرحله ۳: توضیحات پروکسی رایگان را بفرست؛ برای خالی گذاشتن /skip.');return;}
  if(s.step==='price'){const n=num();if(!Number.isSafeInteger(n)||n<=0){await sendText(env,chatId,'قیمت باید عدد صحیح مثبت باشد.');return;}s.price=n;s.step='description';await ask('مرحله ۴: توضیحات قبل از خرید را بفرست؛ این متن در صفحه پروکسی نمایش داده می‌شود. برای خالی گذاشتن /skip.');return;}
  if(s.step==='description'){s.description=text==='/skip'?'':text.slice(0,2500);s.step='deliveryText';await ask('مرحله ۵: متن بعد از خرید را بفرست؛ برای متن پیش‌فرض /skip.');return;}
  if(s.step==='deliveryText'){s.deliveryText=text==='/skip'?'برای تحویل با پشتیبانی تماس بگیر.':text.slice(0,2500);s.step='media';await ask('مرحله ۶ (اختیاری): عکس، ویدیو یا فایل کانفیگ را بفرست تا پس از خرید ارسال شود. برای رد کردن /skip.');return;}
 }
 if(s.type==='article'){
  if(s.step==='title'){s.title=text.slice(0,200).trim();if(!s.title){await sendText(env,chatId,'عنوان خالی است.');return;}s.step='body';await ask('مرحله ۲: متن کامل مقاله را بفرست.');return;}
  if(s.step==='body'){s.body=text.slice(0,12000);s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
 }
 if(s.type==='pass'){
  if(s.step==='price'){const n=num();if(!Number.isSafeInteger(n)||n<=0){await sendText(env,chatId,'قیمت باید عدد صحیح مثبت باشد.');return;}s.price=n;s.step='days';await ask('مرحله ۲: مدت اعتبار اشتراک به روز را بفرست.');return;}
  if(s.step==='days'){const n=num();if(!Number.isSafeInteger(n)||n<=0||n>3650){await sendText(env,chatId,'مدت باید بین ۱ تا ۳۶۵۰ روز باشد.');return;}s.days=n;s.step='stock';await ask('مرحله ۳: تعداد اشتراک قابل فروش را بفرست. عدد -1 یعنی نامحدود.');return;}
  if(s.step==='stock'){const n=num();if(!Number.isSafeInteger(n)||n< -1){await sendText(env,chatId,'موجودی باید صفر یا بیشتر باشد؛ -1 یعنی نامحدود.');return;}s.stock=n;s.step='confirm';await put();await confirmZ36Wizard(env,chatId,id,s);return;}
 }
 if(s.step==='confirm')await sendText(env,chatId,'برای ذخیره از دکمه تأیید استفاده کن.');
}
async function confirmZ36Wizard(env,chatId,id,s){
 const summary=s.type==='proxy'?`🌐 <b>پیش‌نمایش پروکسی</b>\nنام: ${html(s.name)}\nموجودی: ${s.stock<0?'نامحدود':s.stock}\nدسترسی کاربران: رایگان\nتوضیحات قبل خرید: ${html(s.description||'ندارد')}\nمتن بعد خرید: ${html(s.deliveryText||'ندارد')}\nرسانه: ${s.fileType||'ندارد'}`:s.type==='article'?`📰 <b>پیش‌نمایش مقاله</b>\nعنوان: ${html(s.title)}\n\n${html(s.body).slice(0,2200)}`:`🖤 <b>پیش‌نمایش Black Pass</b>\nقیمت: ${zp(s.price)}\nمدت: ${s.days} روز\nموجودی: ${s.stock<0?'نامحدود':s.stock}`;
 await sendText(env,chatId,summary.slice(0,3500),{parse_mode:'HTML',reply_markup:inline([[{text:'✅ تأیید و ذخیره',callback_data:`z36admin:confirm_${s.type}`}],[{text:'❌ لغو',callback_data:'z36admin:cancel_wizard'}]])});
}
async function commitZ36Wizard(env,chatId,id,type){
 const raw=await env.BOT_STATE.get(`ADMIN_WIZARD:${id}`);if(!raw){await sendText(env,chatId,'ثبت منقضی شده؛ دوباره شروع کن.');return;}let s;try{s=JSON.parse(raw)}catch{await env.BOT_STATE.delete(`ADMIN_WIZARD:${id}`);await sendText(env,chatId,'اطلاعات نامعتبر است.');return;}if(s.type!==type||s.step!=='confirm'){await sendText(env,chatId,'مراحل ثبت کامل نیستند.');return;}
 try{
  if(type==='proxy'){
   const productId=crypto.randomUUID();await env.DB.prepare("INSERT INTO z36_proxy_products(id,name,price,stock,description,delivery_text,delivery_file_id,delivery_file_type,status,created_by) VALUES(?,?,?,?,?,?,?,?,'active',?)").bind(productId,s.name,s.price,s.stock,s.description||'',s.deliveryText||'',s.fileId,s.fileType,String(id)).run();await z36Audit(env,id,'proxy_create',productId,s.name);await sendText(env,chatId,`✅ پروکسی ثبت شد.\nشناسه: <code>${productId}</code>`,{parse_mode:'HTML'});
  }else if(type==='article'){
   const r=await env.DB.prepare("INSERT INTO z36_articles(title,body,status,created_by) VALUES(?,?,'draft',?)").bind(s.title,s.body,String(id)).run();await z36Audit(env,id,'article_create',r.meta?.last_row_id,s.title);await sendText(env,chatId,`✅ مقاله به‌صورت پیش‌نویس ذخیره شد. شناسه: ${r.meta?.last_row_id}\nبرای نمایش به کاربران، آن را از مدیریت مقاله‌ها منتشر کن.`);
  }else if(type==='pass'){
   const pairs=[['black_pass_price',s.price],['black_pass_days',s.days],['black_pass_stock',s.stock]];for(const [key,value] of pairs)await env.DB.prepare('INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at='+nowSql()).bind(key,String(value)).run();await z36Audit(env,id,'black_pass_settings','',JSON.stringify({price:s.price,days:s.days,stock:s.stock}));await sendText(env,chatId,'✅ تنظیمات Black Pass ذخیره شد.');
  }
  await env.BOT_STATE.delete(`ADMIN_WIZARD:${id}`);await sendText(env,chatId,'', {reply_markup:inline([[{text:'⬅️ بازگشت به مدیریت',callback_data:type==='proxy'?'z36admin:proxy':type==='article'?'z36admin:articles':'z36admin:pass'}]])});
 }catch(e){console.error('z36 wizard commit',e);try{await env.DB.prepare("INSERT INTO z36_error_logs(source,error_message,details) VALUES('admin_wizard',?,?)").bind(String(e?.message||e),`${type}:${id}`).run()}catch{}await sendText(env,chatId,'❌ ذخیره انجام نشد. لاگ Worker را بررسی کن؛ اطلاعات فرم هنوز تا پایان زمان انقضا در KV می‌ماند.');}
}

async function z36AdminCommand(env,m,text) {
 const admin=await isAdmin(env,m.from?.id); if(!admin) return false;
 let x;
 if((x=text.match(/^\/setting\s+([a-z_]+)\s+(-?\d+)$/i))){
   const allowed=['ai_daily_limit','daily_reward','group_reward','group_reward_cooldown'];
   const value=Number(x[2]);
   const invalid=!allowed.includes(x[1]) || !Number.isSafeInteger(value) ||
     ((x[1]==='black_pass_price'||x[1]==='black_pass_days') && value<=0) ||
     (x[1]==='black_pass_stock' && value < -1) ||
     (!['black_pass_stock'].includes(x[1]) && value<0);
   if(invalid){await sendText(env,m.chat.id,'تنظیم نامعتبر است. قیمت و مدت باید مثبت باشند؛ موجودی فروش فقط می‌تواند -1 یا صفر و بیشتر باشد.');return true;}
   await env.DB.prepare("INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(x[1],x[2]).run();
   await z36Audit(env,m.from.id,'setting_update',x[1],x[2]); await sendText(env,m.chat.id,`تنظیم ${x[1]} روی ${x[2]} قرار گرفت.`);return true;
 }
 if((x=text.match(/^\/grantpass\s+(\d+)(?:\s+(\d+))?$/))){ await sendText(env,m.chat.id,'Black Pass حذف شده و دیگر قابل اعطا نیست.'); return true; }
 /* disabled legacy grantpass handler removed */
 if(false && (x=text.match(/^\/grantpass\s+(\d+)(?:\s+(\d+))?$/))){
   const days=Math.min(3650,Math.max(1,Number(x[2]||15))), exp=Math.floor(Date.now()/1000)+days*86400;
   await env.DB.prepare(`INSERT INTO z36_black_pass(telegram_id,expires_at,granted_by) VALUES(?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET expires_at=MAX(expires_at,excluded.expires_at),granted_by=excluded.granted_by,updated_at=${nowSql()}`).bind(x[1],exp,String(m.from.id)).run();
   await z36Audit(env,m.from.id,'pass_grant',x[1],`${days} days`);await sendText(env,m.chat.id,`اشتراک برای ${x[1]} فعال شد.`);return true;
 }
 if((x=text.match(/^\/revokepass\s+(\d+)$/))){ await sendText(env,m.chat.id,'Black Pass حذف شده است.'); return true; }
 if(false && (x=text.match(/^\/revokepass\s+(\d+)$/))){
   await env.DB.prepare('DELETE FROM z36_black_pass WHERE telegram_id=?').bind(x[1]).run();await z36Audit(env,m.from.id,'pass_revoke',x[1]);await sendText(env,m.chat.id,'اشتراک لغو شد.');return true;
 }
 if(text.startsWith('/proxyadd')){await sendText(env,m.chat.id,'برای ثبت پروکسی، از پنل ادمین ← فروشگاه پروکسی ← «ثبت پروکسی جدید» استفاده کن.');return true;}
 if((x=text.match(/^\/proxyarchive\s+(.+)$/))){
   await env.DB.prepare("UPDATE z36_proxy_products SET status='archived',updated_at=? WHERE id=?").bind(new Date().toISOString(),x[1].trim()).run();await z36Audit(env,m.from.id,'proxy_archive',x[1]);await sendText(env,m.chat.id,'پروکسی آرشیو شد؛ سابقه خریدها باقی می‌ماند.');return true;
 }
 if(text.startsWith('/discountadd')||text.startsWith('/discountdisable')){await sendText(env,m.chat.id,'از قالب جدید استفاده کن: /discount_create CODE percent|fixed VALUE MAX_USES EXPIRES_HOURS PRODUCT|- . راهنما: /discount_help');return true;}
 if(false && (x=text.match(/^\/discountadd\s+(\S+)\s+(\d+)(?:\s+(\d+))?(?:\s+(\S+))?$/))){
   const amount=Number(x[2]),max=Number(x[3]||0),product=x[4]&&x[4]!=='-'?x[4]:null;
   if(amount<=0){await sendText(env,m.chat.id,'مبلغ تخفیف باید مثبت باشد.');return true;}
   await env.DB.prepare("INSERT INTO z36_discount_codes(code,discount_amount,max_uses,product_id,created_by) VALUES(?,?,?,?,?)").bind(x[1],amount,max,product,String(m.from.id)).run();await z36Audit(env,m.from.id,'discount_create',x[1]);await sendText(env,m.chat.id,'کد تخفیف ساخته شد. توجه: اعمال کد روی خرید فعلاً از طریق این دستور انجام نمی‌شود و نیازمند انتخاب کد در فرایند پرداخت است.');return true;
 }
 if((x=text.match(/^\/discountdisable\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_discount_codes SET status='disabled' WHERE id=?").bind(Number(x[1])).run();await z36Audit(env,m.from.id,'discount_disable',x[1]);await sendText(env,m.chat.id,'کد غیرفعال شد.');return true;
 }
 if(text.startsWith('/articleadd')){await sendText(env,m.chat.id,'برای ثبت مقاله، از پنل ادمین ← مقاله‌ها ← «ثبت مقاله جدید» استفاده کن.');return true;}
 if((x=text.match(/^\/articlepublish\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_articles SET status='published',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await z36Audit(env,m.from.id,'article_publish',x[1]);await sendText(env,m.chat.id,'مقاله منتشر شد.');return true;
 }
 if((x=text.match(/^\/articlearchive\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_articles SET status='archived',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await z36Audit(env,m.from.id,'article_archive',x[1]);await sendText(env,m.chat.id,'مقاله آرشیو شد.');return true;
 }
 if((x=text.match(/^\/courseadd\s+(.+)$/s))){
   const a=x[1].split('|');if(a.length<2){await sendText(env,m.chat.id,'قالب: /courseadd TITLE | DESCRIPTION');return true;}
   const r=await env.DB.prepare("INSERT INTO z36_courses(title,description,status,created_by) VALUES(?,?,'draft',?)").bind(a[0].trim(),a.slice(1).join('|').trim(),String(m.from.id)).run();await sendText(env,m.chat.id,`دوره ساخته شد. شناسه: ${r.meta?.last_row_id}`);return true;
 }
 if((x=text.match(/^\/sectionadd\s+(\d+)\s+\|\s*([^|]+)\s*\|\s*([\s\S]+)$/))){
   await env.DB.prepare("INSERT INTO z36_course_sections(course_id,title,text_content,status) VALUES(?,?,?,'published')").bind(Number(x[1]),x[2].trim(),x[3].trim()).run();await sendText(env,m.chat.id,'بخش دوره اضافه شد.');return true;
 }
 if((x=text.match(/^\/coursepublish\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_courses SET status='published',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await sendText(env,m.chat.id,'دوره منتشر شد.');return true;
 }
 if((x=text.match(/^\/challengeadd\s+(.+)$/s))){
   const a=x[1].split('|').map(z=>z.trim());if(a.length<4){await sendText(env,m.chat.id,'قالب: /challengeadd TITLE | SUBJECT | MINUTES | DESCRIPTION');return true;}
   const minutes=Math.max(0,Number(a[2]));
   const r=await env.DB.prepare("INSERT INTO z36_challenges(title,subject,description,deadline_at,status,created_by) VALUES(?,?,?,NULL,'draft',?)").bind(a[0],a[1],a[3],String(m.from.id)).run();
   const challengeId=r.meta?.last_row_id;
   if(minutes>0) await env.DB.prepare("INSERT INTO z36_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(`challenge_duration_${challengeId}`,String(minutes)).run();
   await sendText(env,m.chat.id,`چالش ساخته شد. شناسه: ${challengeId}`);return true;
 }
 if((x=text.match(/^\/challengepublish\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_challenges SET status='published',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await sendText(env,m.chat.id,'چالش منتشر شد.');return true;
 }
 if((x=text.match(/^\/challenge_review\s+(\d+)$/))){
   const r=await env.DB.prepare("SELECT s.id,s.telegram_id,s.answer_text,s.submitted_at FROM z36_challenge_submissions s JOIN z36_challenge_entries e ON e.id=s.entry_id WHERE e.challenge_id=? AND s.status='pending' ORDER BY s.id").bind(Number(x[1])).all();
   const rows=[];for(const q of (r.results||[])){rows.push([{text:`#${q.id} user ${q.telegram_id}`,callback_data:`z36review:${q.id}`}]);}
   await sendText(env,m.chat.id,'پاسخ‌های در انتظار:\n'+((r.results||[]).map(q=>`#${q.id} user=${q.telegram_id}\n${q.answer_text.slice(0,180)}`).join('\n\n')||'ندارد'),{reply_markup:inline(rows)});return true;
 }
 if((x=text.match(/^\/challengeapprove\s+(\d+)$/))){
   const sub=await env.DB.prepare("SELECT * FROM z36_challenge_submissions WHERE id=? AND status='pending'").bind(Number(x[1])).first();if(!sub){await sendText(env,m.chat.id,'ارسال پیدا نشد یا بررسی شده.');return true;}
   await env.DB.batch([env.DB.prepare("UPDATE z36_challenge_submissions SET status='approved',reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending'").bind(String(m.from.id),Math.floor(Date.now()/1000),sub.id),env.DB.prepare("UPDATE z36_challenge_entries SET status='approved' WHERE id=?").bind(sub.entry_id)]);
   await z36Audit(env,m.from.id,'challenge_approve',sub.id);await sendText(env,sub.telegram_id,'🎉 پاسخ چالش امنیتی تو تأیید شد!');await sendText(env,m.chat.id,'پاسخ تأیید شد.');return true;
 }
 if((x=text.match(/^\/challengereject\s+(\d+)\s*\|\s*(.*)$/s))){
   const sub=await env.DB.prepare("SELECT * FROM z36_challenge_submissions WHERE id=? AND status='pending'").bind(Number(x[1])).first();if(!sub){await sendText(env,m.chat.id,'ارسال پیدا نشد.');return true;}
   await env.DB.batch([env.DB.prepare("UPDATE z36_challenge_submissions SET status='rejected',admin_note=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending'").bind(x[2],String(m.from.id),Math.floor(Date.now()/1000),sub.id),env.DB.prepare("UPDATE z36_challenge_entries SET status='rejected',allow_resubmit=0 WHERE id=?").bind(sub.entry_id)]);
   await sendText(env,sub.telegram_id,`پاسخ چالش رد شد.\nیادداشت ادمین: ${x[2]}`);await sendText(env,m.chat.id,'پاسخ رد شد. برای اجازه ارسال دوباره از /challengeresubmit ENTRY_ID استفاده کن.');return true;
 }
 if((x=text.match(/^\/challengeresubmit\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_challenge_entries SET allow_resubmit=1 WHERE id=? AND status='rejected'").bind(Number(x[1])).run();await sendText(env,m.chat.id,'ارسال مجدد فعال شد.');return true;
 }
 if((x=text.match(/^\/retryshop\s+(\d+)$/))){
   const purchase=await env.DB.prepare("SELECT * FROM shop_purchases_v34 WHERE id=? AND status IN ('paid','delivery_issue')").bind(Number(x[1])).first();
   if(!purchase){await sendText(env,m.chat.id,'سفارش پیدا نشد یا قبلاً تحویل شده است.');return true;}
   const product=await env.DB.prepare('SELECT * FROM shop_products_v34 WHERE id=?').bind(String(purchase.product_id)).first();
   if(!product){await sendText(env,m.chat.id,'محصول اصلی پیدا نشد؛ برای تحویل دستی بررسی کن.');return true;}
   const u=await getUser(env,purchase.telegram_id);
   await deliverProduct(env,purchase.telegram_id,product,purchase.id,u?.zp_balance||0,await isAdmin(env,purchase.telegram_id));
   await z36Audit(env,m.from.id,'shop_delivery_retry',purchase.id);
   await sendText(env,m.chat.id,'تلاش مجدد برای تحویل اجرا شد. وضعیت سفارش را بررسی کن.');return true;
 }
 if((x=text.match(/^\/sectionmedia\s+(\d+)\s+(photo|video|document)\s+(\S+)$/i))){
   const sec=await env.DB.prepare('SELECT id,media_json FROM z36_course_sections WHERE id=?').bind(Number(x[1])).first();
   if(!sec){await sendText(env,m.chat.id,'بخش دوره پیدا نشد.');return true;}
   let media=[];try{media=JSON.parse(sec.media_json||'[]');if(!Array.isArray(media))media=[];}catch{media=[];}
   media.push({type:x[2].toLowerCase()==='document'?'file':x[2].toLowerCase(),file_id:x[3]});
   await env.DB.prepare("UPDATE z36_course_sections SET media_json=?,content_type='mixed' WHERE id=?").bind(JSON.stringify(media),Number(x[1])).run();await sendText(env,m.chat.id,'رسانه به بخش دوره اضافه شد.');return true;
 }
 if((x=text.match(/^\/challengefields\s+(\d+)\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|\s*([\s\S]*)$/))){
   await env.DB.prepare("UPDATE z36_challenges SET rules=?,hints=?,evaluation_criteria=?,updated_at=? WHERE id=?").bind(x[2].trim(),x[3].trim(),x[4].trim(),new Date().toISOString(),Number(x[1])).run();await sendText(env,m.chat.id,'قوانین، راهنما و معیار ارزیابی ذخیره شد.');return true;
 }
 if((x=text.match(/^\/challengemedia\s+(\d+)\s+(photo|document|video)\s+(\S+)(?:\s*\|\s*([\s\S]*))?$/i))){
   await env.DB.prepare("INSERT INTO z36_challenge_media(challenge_id,media_type,file_id,caption) VALUES(?,?,?,?)").bind(Number(x[1]),x[2].toLowerCase(),x[3],(x[4]||'').trim()).run();await sendText(env,m.chat.id,'رسانه چالش اضافه شد.');return true;
 }
 if((x=text.match(/^\/proxyfile\s+(\S+)\s+(photo|document)\s+(\S+)$/i))){
   await env.DB.prepare("UPDATE z36_proxy_products SET delivery_file_type=?,delivery_file_id=?,updated_at=? WHERE id=?").bind(x[2].toLowerCase(),x[3],new Date().toISOString(),x[1]).run();await z36Audit(env,m.from.id,'proxy_file_update',x[1],x[2]);await sendText(env,m.chat.id,'فایل تحویل پروکسی ثبت شد.');return true;
 }
 if((x=text.match(/^\/retryproxy\s+(\d+)$/))){
   const p=await env.DB.prepare("SELECT * FROM z36_proxy_purchases WHERE id=? AND status IN ('paid','delivery_issue')").bind(Number(x[1])).first();
   if(!p){await sendText(env,m.chat.id,'سفارش پیدا نشد یا قبلاً تحویل شده است.');return true;}
   const prod=await env.DB.prepare('SELECT delivery_text,delivery_file_id,delivery_file_type FROM z36_proxy_products WHERE id=?').bind(p.product_id).first();
   let sent=await sendText(env,p.telegram_id,`📦 تحویل مجدد سفارش #${p.id}\n\n${html(p.delivery_text||prod?.delivery_text||'برای تحویل با پشتیبانی تماس بگیر.')}`,{parse_mode:'HTML'});
   if(prod?.delivery_file_id){const kind=prod.delivery_file_type==='photo'?'photo':prod.delivery_file_type==='video'?'video':'document';const method=kind==='photo'?'sendPhoto':kind==='video'?'sendVideo':'sendDocument';sent=await tg(env,method,{chat_id:p.telegram_id,[kind]:prod.delivery_file_id,caption:`تحویل مجدد سفارش #${p.id}`});}
   const attempt=await env.DB.prepare("SELECT COUNT(*) n FROM z36_delivery_attempts WHERE purchase_type='proxy' AND purchase_id=?").bind(p.id).first();
   await env.DB.prepare("INSERT INTO z36_delivery_attempts(purchase_type,purchase_id,attempt_number,status,error_message) VALUES('proxy',?,?,?,?)").bind(p.id,Number(attempt?.n||0)+1,sent?.ok?'success':'failed',sent?.ok?'':String(sent?.description||'send failed')).run();
   if(sent?.ok) await env.DB.prepare("UPDATE z36_proxy_purchases SET status='delivered',updated_at=? WHERE id=?").bind(new Date().toISOString(),p.id).run();
   await sendText(env,m.chat.id,sent?.ok?'تحویل مجدد انجام شد.':'ارسال مجدد ناموفق بود.');return true;
 }
 if((x=text.match(/^\/articleedit\s+(\d+)\s*\|\s*([^|]+)\s*\|\s*([\s\S]+)$/))){
   await env.DB.prepare("UPDATE z36_articles SET title=?,body=?,updated_at=? WHERE id=?").bind(x[2].trim(),x[3].trim(),new Date().toISOString(),Number(x[1])).run();await z36Audit(env,m.from.id,'article_edit',x[1]);await sendText(env,m.chat.id,'مقاله ویرایش شد.');return true;
 }
 if((x=text.match(/^\/coursearchive\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_courses SET status='archived',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await sendText(env,m.chat.id,'دوره آرشیو شد.');return true;
 }
 if((x=text.match(/^\/challengearchive\s+(\d+)$/))){
   await env.DB.prepare("UPDATE z36_challenges SET status='archived',updated_at=? WHERE id=?").bind(new Date().toISOString(),Number(x[1])).run();await sendText(env,m.chat.id,'چالش آرشیو شد.');return true;
 }
 if(text==='/z36stats'){
   const u=await env.DB.prepare('SELECT COUNT(*) n FROM users').first(),q=await env.DB.prepare('SELECT COUNT(*) n FROM z36_proxy_purchases').first();
   await sendText(env,m.chat.id,`آمار ZERYNX\nکاربران: ${u?.n||0}\nسوابق قدیمی پروکسی: ${q?.n||0}`);return true;
 }
 return false;
}