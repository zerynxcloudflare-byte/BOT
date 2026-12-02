# ZERYNX AI — کانفیگ رایگان | ZERYNX AI.

ربات تلگرام ZERYNX روی Cloudflare Workers، D1، KV و Workers AI.

## معماری و محدودیت‌ها
- نام Worker مقصد: `zerynx-bot-platform`؛ تنظیمات آن در `wrangler.toml` نگهداری می‌شود.
- یک Cloudflare Worker و دیتابیس فعلی D1 با نام `zerynx_bot_db`.
- Bindingها: `DB` برای D1، `Cyber_AI` برای Workers AI و `BOT_STATE` برای KV.
- اگر KV متصل نباشد، سازگاری KV از جدول D1 با نام `zerynx_kv_state` استفاده می‌کند. KV برای نشست‌ها و وضعیت مشترک برنامه استفاده می‌شود؛ شمارنده‌های محدودیت دقیقه‌ای همیشه با UPSERT اتمیک در D1 ثبت می‌شوند تا درخواست‌های هم‌زمان سقف را دور نزنند.
- از R2 استفاده نمی‌شود.
- پروفایل سخت‌گیرانه Free: حداکثر ۱۰٬۰۰۰ آپدیت روزانه، ۱۰ درخواست در دقیقه برای کل ربات و ۵ درخواست در دقیقه برای هر کاربر. این سقف‌ها در کد enforce می‌شوند و تنظیمات قدیمی/بالاتر دیتابیس نمی‌توانند آن‌ها را دور بزنند؛ مدیر می‌تواند سقف‌ها را پایین‌تر بیاورد.
- کنترل فشار تطبیقی از ۶۵٪ ظرفیت، با آستانه D1 برابر ۳۵۰ms؛ در فشار بالا AI و ایجاد سرویس VPN جدید موقتاً متوقف می‌شوند. سرویس‌های فعال پنل خارجی قطع نمی‌شوند.
- محدودیت‌ها از دستورات ادمین قابل تنظیم‌اند: `/daily_request_limit`, `/system_limits`, `/pressure_config`, `/pressure_on`, `/pressure_off`.
- Cloudflare داخل Worker متریک مستقیم CPU/RAM یا امکان گرفتن کنترل از خطاهای سخت‌افزاری 1101/1102 را در اختیار کد نمی‌گذارد؛ برای این خطاها lease پردازش آپدیت ۹۰ ثانیه‌ای، پاسخ 5xx برای retry تلگرام و پردازش idempotent فراهم شده است.
- لاگ خطا و Audit Log در D1 و Cloudflare Observability ثبت می‌شود.
- دکمه‌های Inline با سبک رنگی معنایی `primary`, `success`, `danger` ارسال می‌شوند.

## قابلیت‌های کاربران
- Cyber AI فارسی با تاریخچه مکالمه و سهمیه روزانه.
- کیف پول ZP، موجودی، جایزه روزانه، انتقال خصوصی و گروهی، رتبه‌بندی و امتیازهای ثبت‌شده.
- فروشگاه محصولات، تحویل متن/رسانه، سابقه خرید و تلاش مجدد برای تحویل.
- کد تخفیف واقعی در فرایند خرید فروشگاه: درصدی یا مبلغ ثابت، محدودیت محصول، تاریخ انقضا، سقف کل و سقف هر کاربر.
- کانفیگ دستی یا خودکار VPN؛ هزینه 20,000 ZP فقط پس از موفقیت تحویل.
- سقف مستقل تولید/تحویل کانفیگ: حداکثر ۱٬۰۰۰ درخواست موفق جدید در روز، جدا از محدودیت وبهوک تلگرام؛ شمارنده با شناسه درخواست یکتا رزرو می‌شود تا retry باعث مصرف چندباره سهمیه نشود. پس از تکمیل سقف، دریافت جدید تا روز بعد متوقف می‌شود. سقف واقعی تابع فشار و محدودیت‌های Free کلودفلر است.
- موتور Worker-native برای VLESS و Trojan روی WebSocket/TCP در مسیرهای `/vless` و `/trojan` فعال است؛ سرویس عادی شش کانفیگ ترکیبی (۳ VLESS + ۳ Trojan) با اعتبار ۴۸ ساعت می‌سازد. VLESS با HMAC و Trojan با SHA-224 احراز هویت می‌شوند؛ هر دو اعتبارنامهٔ مستقل هر کاربر، انقضا، محدودیت صف، timeout و امکان لغو ادمین دارند. IPهای تمیز تست‌شده از منوی ادمین وارد می‌شوند و نام نودها قالب‌پذیر است. این حالت فقط TCP و ترافیک نامحدود دارد؛ برای VMess و Shadowsocks و سهمیهٔ حجمی/روزانه باید backend سازگار با Xray/sing-box تنظیم شود تا ترکیب ۲ VLESS، ۱ VMess، ۲ Shadowsocks و ۱ Trojan را بسازد. Workers در این معماری UDP/WARP calls را اجرا نمی‌کند.
- حالت دستی کانفیگ: متن ثبت‌شده توسط ادمین با فرم مرحله‌ای `/config_wizard`. حالت خودکار بدون VPS با موتور Worker-native VLESS/Trojan فعال است؛ در صورت تنظیم `PANEL_API_URL` و اطلاعات ورود، موتور پنل ترکیب چهارپروتکلی و سهمیه‌های کل/روزانه را تحویل می‌دهد. لینک ناقص/تکراری/نامعتبر رد می‌شود و در صورت شکست تحویل، مبلغ طبق منطق بازپرداخت برمی‌گردد.
- پروکسی‌ها و مقاله‌ها برای کاربران رایگان‌اند. بخش دوره‌ها از منوی کاربر و پنل مدیریت حذف شده است.
- روزانه دو مقاله دفاعی AI و یک چالش امنیتی دفاعی با لاگ مصنوعی؛ مقاله‌های تولیدشدهٔ AI روز قبل جایگزین می‌شوند و مقاله‌های دستی حفظ می‌شوند.
- چالش‌ها دارای قوانین، راهنما، معیار ارزیابی، مهلت و بررسی پاسخ توسط ادمین هستند.
- لینک دعوت؛ پاداش پیش‌فرض 5,000,000 ZP فقط پس از ثبت کاربر جدید و تأیید عضویت در کانال‌های اجباری.
- QR ساز برای URLهای HTTP/HTTPS و صفحه تست سرعت با محدودیت حجم.
- مأموریت‌های روزانه با پاداش ZP برای فعالیت، تکمیل بازی Mines و دعوت موفق؛ هر مأموریت روزانه فقط یک بار قابل دریافت است.
- کارت پروفایل کاربر و رتبه‌بندی هفتگی فعال‌ترین کاربران و دعوت‌کنندگان.
- پشتیبانی، تیکت و سفارش سایت.
- راهنمای کلی و راهنمای جداگانهٔ هر بخش با `/help` و `/help_SECTION`.
- اعلان قابلیت‌های جدید با امکان فعال/غیرفعال‌کردن اعلان‌ها.

## موارد حذف‌شده یا غیرفعال
- Black Pass از منو و مسیرهای خرید/مدیریت حذف شده است.
- بخش دوره‌ها از منوی کاربر، راهنما، پنل مدیریت و دستورات مدیریتی حذف شده است؛ داده‌های قدیمی دوره‌ها در دیتابیس دست‌نخورده باقی می‌مانند.
- بازی Mines فعال است اما رایگان و بدون شرط‌بندی ZP اجرا می‌شود؛ امتیاز، برد و باخت در سابقه بازی ثبت می‌شود و رتبه‌بندی جداگانه امتیاز بازی دارد. هر نوع شرط‌بندی با ZP غیرفعال است. بازی RPS حذف شده است.
- ابزار مستقل مدیریت فایل برای کاربران ارائه نمی‌شود؛ رسانه‌های محتوایی/تحویل موجود در بخش‌های فعلی، ابزار عمومی مدیریت فایل نیستند.

## پنل مدیریت
- داشبورد آمار، مصرف AI، محدودیت‌ها و خطاهای اخیر.
- مدیریت کاربران، جست‌وجو، افزایش/کاهش ZP و پیام خصوصی.
- پیام همگانی با پیش‌نمایش و تأیید.
- افزودن/حذف ادمین و نقش‌های محدود `admin`, `support`, `content`.
- بن/آنبن کاربران و مدیریت کانال‌های اجباری.
- مدیریت محصولات فروشگاه و تحویل سفارش‌ها.
- مدیریت کانفیگ دستی، ساخت/لغو سرویس اختصاصی هر کاربر، اعتبار صفر=بدون انقضا، سهمیه صفر=نامحدود (در حالت پنل)، واردکردن IPهای Nova Radar و قالب نام نودها.
- مدیریت کد تخفیف، مقاله، پروکسی و چالش.
- تنظیم پاداش‌ها، سقف AI، سقف روزانه کل درخواست‌ها، محدودیت دقیقه‌ای و آستانه کنترل فشار. سقف‌های Free در کد سقف سخت دارند؛ ادمین فقط می‌تواند آن‌ها را پایین‌تر بیاورد و خاموش‌کردن کنترل فشار روی این پلن اثر ندارد.
- روشن/خاموش‌کردن هر قابلیت با `/feature_toggle NAME on|off` و مشاهده با `/feature_status`.
- توقف/ادامه AI و تولید محتوای روزانه.
- ساخت و انتشار اعلان قابلیت‌های جدید.
- همگام‌سازی دستورات و نام/توضیحات عمومی بات برای بهترشدن معرفی در تلگرام.

### دستورات مدیریتی جدید
- `/admin_extended` یا دکمه «مرکز کنترل» — داشبورد تکمیلی.
- `/ai_limit N` — سقف روزانه AI برای هر کاربر؛ صفر یعنی غیرفعال.
- `/ai_global_limit N` — سقف روزانه AI کل سیستم؛ صفر یعنی بدون سقف کلی.
- `/daily_request_limit N` — سقف روزانه کل آپدیت‌ها؛ پیش‌فرض ۱۰۰٬۰۰۰، صفر به سقف امن Free تبدیل می‌شود.
- `/system_limits USER_PER_MIN GLOBAL_PER_MIN` — سقف درخواست هر کاربر (۱ تا ۵) و کل سیستم (۵ تا ۱۰) در دقیقه.
- `/pressure_config PERCENT DB_MS` — تنظیم آستانه فشار؛ بازه مجاز ۵۰ تا ۸۰٪ و ۲۰۰ تا ۱۰۰۰ms تأخیر D1.
- `/pressure_on` — اطمینان از فعال‌بودن محافظ؛ `/pressure_off` در پلن Free عمداً مسدود است.
- `/feature_toggle NAME on|off`, `/feature_status` — کنترل مستقل قابلیت‌ها.
- `/system_pause`, `/system_resume`, `/system_status` — توقف AI/تولید محتوا، ادامه و مشاهده وضعیت.
- `/discount_help` — راهنمای تخفیف.
- `/discount_create CODE percent|fixed VALUE MAX_USES EXPIRES_HOURS PRODUCT|-` — ساخت کد.
- `/discount_disable CODE`, `/discount_list` — غیرفعال‌سازی و فهرست کدها.
- `/notice_create VERSION | TITLE | BODY`, `/notice_publish ID` — ساخت و ارسال اعلان.
- `/sync_commands` — ثبت فهرست دستورات تلگرام.
- `/sync_profile` — تنظیم نام و توضیحات بات.
- `/content_generate` — اجرای دستی تولید دو مقاله و یک چالش روزانه.

### دستورات قبلی مهم
- `/config_wizard` — فرم سه‌مرحله‌ای تنظیم کانفیگ دستی؛ `/config_set`, `/config_enable`, `/config_disable`, `/config_status` — تأمین و کنترل کانفیگ دستی.
- `/missions`, `/profile`, `/top_week` — مأموریت‌ها، کارت پروفایل و رتبه‌بندی هفتگی.
- `/vpn_admin`, `/vpn_mode auto|manual`, `/vpn_enable`, `/vpn_disable`, `/vpn_status`.
- `/vpn_limit 1..500`, `/vpn_pause [minutes]`, `/vpn_resume`, `/vpn_reconcile`.
- `/channel_add @channel | عنوان | https://t.me/channel`, `/channel_list`, `/channel_enable ID`, `/channel_disable ID`, `/channel_remove ID`.
- ادمین اصلی: `/admin_add ID admin|support|content`, `/admin_remove ID`, `/admin_list`.
- `/ban ID | دلیل`, `/unban ID`, `/referral_reward AMOUNT`.
- پشتیبانی: `/tickets`, `/ticket_show ID`, `/reply ID | متن`, `/ticket_close ID`, `/ticket_reopen ID`.
- محتوا: `/article_create عنوان | متن`, `/article_publish ID`, `/article_archive ID`.
- دوره‌ها و چالش‌ها: راهنمای دستورات در پنل مربوطه نمایش داده می‌شود.

## Cloudflare bindings و secrets
Worker:
- نام: `zerynx-bot-platform`

Bindings:
- D1: `DB` → دیتابیس `zerynx_bot_db`
- Workers AI: `Cyber_AI`
- KV: `BOT_STATE` (برای نشست‌ها و وضعیت مشترک برنامه؛ شمارنده‌های محدودیت دقیقه‌ای همیشه اتمیک در D1 ذخیره می‌شوند)

Secrets:
- ضروری: `BOT_TOKEN`
- ضروری: `ADMIN_SETUP_TOKEN`
- برای حالت خودکار: `PANEL_ADMIN_USERNAME` و `PANEL_ADMIN_PASSWORD` به‌صورت Secret؛ فقط در صورت استفاده از پنل VPN مستقل لازم‌اند.
- برای حالت دستی: نیازی به متغیرهای پنل یا VPN نیست.
- اختیاری: `TELEGRAM_WEBHOOK_SECRET`

Worker variable برای حالت خودکار:
- `PANEL_API_URL` — آدرس API پنل مستقل؛ باید HTTPS باشد و subscription URL هم‌مبدأ با همین API برگرداند.

برای حالت Worker-native، مقدار `VLESS_HOST` را با hostname دقیق Worker (بدون https:// و مسیر) تنظیم کن؛ این مقدار برای تولید VLESS/Trojan و لینک اشتراک لازم است. مقدار `VLESS_SECRET` را به‌صورت Secret تصادفی حداقل ۳۲ کاراکتری ثبت کن تا موتور VLESS فعال شود؛ اگر تنظیم نشود، موتور Trojan می‌تواند مسیر جایگزین تولید شش کانفیگ را فراهم کند. در این حالت UDP و سهمیه حجمی واقعی پشتیبانی نمی‌شود. متغیرهای پنل خارجی را فقط در صورت داشتن backend سازگار تنظیم کن.

## بررسی و Deploy
نسخهٔ توسعه از GitHub Actions تست می‌شود. تنظیمات پیشنهادی برای Cloudflare Workers Builds (Settings → Builds):

- Build command:
```bash
npm install && npm run check && npm test
```
- Deploy command:
```bash
npm run deploy
```

این Deploy command ابتدا migrationهای معوق D1 را به‌ترتیب اجرا می‌کند و بعد Worker را منتشر می‌کند. دستور پیش‌فرض `npx wrangler deploy` را جایگزین نکن؛ چون migrationهای دیتابیس را اجرا نمی‌کند. `npm run build` فقط dry-run است و Deploy تولیدی نیست.

دستورات محلی:

```bash
npm install
npm run check
npm test
npm run deploy
```

`npm run deploy` ابتدا migrationهای معوق D1 را روی دیتابیس Remote اعمال می‌کند و سپس Worker را Deploy می‌کند. برای اجرای دستی جداگانه:

```bash
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

Cron روزانه روی ساعت 05:00 UTC تنظیم شده است. پس از Deploy، از پنل ادمین `/sync_commands` و `/sync_profile` را اجرا کن.

## حفاظت از اطلاعات موجود
Migrationها باید فقط از مسیر `npm run deploy` و به‌ترتیب اجرا شوند؛ Migration مربوط به STALKER ساختار گزارش‌ها را جابه‌جا می‌کند، اما موجودی‌های ZP یا ردیف‌های کاربران را بازنویسی/حذف نمی‌کند. تنظیمات اولیه با `INSERT OR IGNORE` ثبت می‌شوند و مقادیر تنظیم‌شده موجود بازنویسی نمی‌شوند.

<!-- build trigger: 2026-11-26 / refresh-2 -->
.
<!-- docs-only build refresh: 2026-11-26 / refresh-3 -->
<!-- Build refresh: 2026-11-27; documentation-only change to trigger a fresh Cloudflare build. -->
<!-- Build refresh: 2026-11-28; trigger connected Cloudflare Git build for tight-term-27ac. -->
<!-- Build refresh: 2026-11-28; documentation-only trigger for zerynx-bot-platform. -->
<!-- Build refresh: 2026-11-28; rebuild admin control-center menu on zerynx-bot-platform. -->

<!-- build-trigger: 2026-12-01-free-tier-hardening -->


### VPN protocol mix and Worker runtime boundary

The external panel must return exactly six unique, syntactically valid links: 2 VLESS, 1 VMess, 2 Shadowsocks and 1 Trojan. The Worker validates this exact mix before activating the account; if the panel ignores the requested protocolMix or returns a malformed/incorrect mix, the account is disabled and no configs are delivered. Worker-native mode currently implements VLESS only and is deliberately not presented as the six-protocol service. A compatible panel/engine is required for the full mix.

The /vless edge handler has a local failure boundary: synchronous setup/import failures are logged with a request ID and return HTTP 503 rather than escaping the route. This reduces one class of uncaught Worker exceptions; it cannot guarantee against Cloudflare platform/runtime faults or CPU/memory exhaustion.

<!-- Build refresh: 2026-12-01; README-only trigger after correcting D1 and KV bindings. -->
