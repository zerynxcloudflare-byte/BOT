# راه‌اندازی کامل ZERYNX Bot Platform روی Cloudflare

این راهنما برای اجرای Worker بدون VPS و بدون پنل VPN خارجی است.

## 1) اتصال GitHub به Cloudflare

1. وارد Cloudflare Dashboard شو و از بخش **Workers & Pages** یک Worker جدید بساز یا Worker موجود را به GitHub وصل کن.
2. مخزن: `ZerynxIT/zerynx-bot-platform`
3. شاخه انتشار: `main`
4. Root directory: ریشه مخزن.
5. نام Worker باید دقیقاً `zerynx-bot-platform` باشد تا با `wrangler.toml` هماهنگ بماند.
6. در **Build configuration**:
   - Build command: `npm install && npm run check && npm test`
   - Deploy command: `npm run deploy`
   - Build output directory لازم نیست.
7. Deploy را اجرا کن. اسکریپت انتشار، migrationهای شماره‌دار D1 را با `--remote` اعمال می‌کند و سپس Worker را منتشر می‌کند. `npm run build` را به‌عنوان Deploy command نگذار؛ آن فقط dry-run است.

## 2) اتصال منابع Cloudflare

فایل `wrangler.toml` این Bindingها را تعریف کرده است. در تنظیمات Worker بررسی کن نام Bindingها دقیقاً این‌ها باشند:

| نوع | Binding | منبع |
|---|---|---|
| D1 Database | `DB` | `zerynx_bot_db` |
| KV Namespace | `BOT_STATE` | Namespace با ID ثبت‌شده در `wrangler.toml` |
| Workers AI | `Cyber_AI` | Workers AI |

شناسه D1 درج‌شده در مخزن: `7ffbce08-b349-49eb-87ef-c118a2c127b1`.

شناسه KV درج‌شده در مخزن: `aa16b09165754b8ba2be9ae73078524a`.

این مقادیر را با شناسه منابع حساب Cloudflare فعلی خودت تطبیق بده. اگر دیتابیس یا KV را در حساب دیگری ساخته‌ای، ID همان منبع جدید را در `wrangler.toml` جایگزین کن و دوباره Deploy بگیر. نام Binding را تغییر نده.

## 3) Secrets

در Worker برو به **Settings → Variables and Secrets** و موارد زیر را به‌صورت Secret اضافه کن؛ مقدار واقعی را در GitHub یا فایل `wrangler.toml` قرار نده.

| نام Secret | مقدار |
|---|---|
| `BOT_TOKEN` | توکن ربات از BotFather |
| `ADMIN_SETUP_TOKEN` | یک رمز راه‌اندازی قوی و یک‌بارمصرف که خودت می‌سازی |
| `VLESS_SECRET` | رشته تصادفی حداقل ۳۲ کاراکتری؛ برای فعال‌کردن موتور VLESS |
| `TELEGRAM_WEBHOOK_SECRET` | اختیاری؛ رشته امن برای اعتبارسنجی درخواست‌های وبهوک تلگرام |

برای حالت Worker-native پیشنهاد می‌شود `VLESS_SECRET` را تنظیم کنی تا ترکیب عادی ۳ کانفیگ VLESS و ۳ کانفیگ Trojan ساخته شود. اگر این Secret را نگذاری، موتور می‌تواند در صورت سالم‌بودن Trojan شش کانفیگ Trojan بسازد. مقدار آن را به هیچ‌کس نده.

## 4) Variables

در همان صفحه، بخش **Variables**:

| نام | مقدار |
|---|---|
| `VLESS_HOST` | hostname دقیق Worker، مانند `zerynx-bot-platform.<subdomain>.workers.dev`؛ بدون `https://` و بدون مسیر |
| `SUBSCRIPTION_HOST` | اختیاری؛ اگر خالی باشد از `VLESS_HOST` استفاده می‌شود |

hostname واقعی را از آدرس Worker در Cloudflare بردار؛ نمونه بالا فقط قالب است و مقدار واقعی حساب تو نیست.

موارد اختیاری:
- `VLESS_HOST_FALLBACKS`: نام دامنه‌های دیگری که واقعاً به همین Worker route شده‌اند، جداشده با کاما.
- `CLEAN_IP_POOL`: فهرست IPهای تمیز که از قبل از شبکه مقصد تست کرده‌ای؛ Worker خودش کیفیت IP را تضمین یا اسکن نمی‌کند.
- `VPN_NODE_TEMPLATE`: الگوی نام نودها.

## 5) حالت پنل VPN خارجی را فعال نکن

برای اجرای رایگان و بدون VPS، این موارد را تنظیم نکن و خالی بگذار:
- `PANEL_API_URL`
- `PANEL_ADMIN_USERNAME`
- `PANEL_ADMIN_PASSWORD`

در این حالت Worker-native فقط VLESS و Trojan روی WebSocket/TCP دارد. VMess، Shadowsocks، UDP و سهمیه حجمی واقعی در این حالت ارائه نمی‌شوند. حجم ترافیک نامحدود است؛ چون Worker-native بایت مصرفی را اندازه‌گیری نمی‌کند.

## 6) بررسی Deploy و دیتابیس

بعد از موفقیت Build و Deploy، آدرس زیر را در مرورگر باز کن:

`https://<WORKER_HOST>/health`

پاسخ سالم باید شامل این موارد باشد:
- `"ok": true`
- `"database": true`
- `"schema_version": 11`
- `"state": true`

اگر `schema_version` کمتر از 11 است یا درخواست خطا می‌دهد، قبل از تنظیم وبهوک لاگ Deploy و Binding دیتابیس را بررسی کن. اجرای اول Worker هم bootstrap نسخه‌دار D1 را دارد؛ اما برای Deploy عادی همچنان از اسکریپت `npm run deploy` استفاده کن.

## 7) اتصال وبهوک تلگرام

آدرس وبهوک باید این باشد:

`https://<WORKER_HOST>/telegram/webhook`

در یک REST API client گرافیکی، درخواست POST به این آدرس تلگرام بفرست:

`https://api.telegram.org/bot<BOT_TOKEN>/setWebhook`

بدنه JSON:
```json
{
  "url": "https://<WORKER_HOST>/telegram/webhook",
  "allowed_updates": ["message", "callback_query", "edited_message"]
}
```

اگر Secret با نام `TELEGRAM_WEBHOOK_SECRET` تنظیم کرده‌ای، همان مقدار را در بدنه نیز اضافه کن:
```json
"secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
```

این فیلد باید داخل همان شیء JSON بالا باشد. مقدار Secret باید دقیقاً با Secret ذخیره‌شده در Cloudflare یکی باشد. اگر آن را تنظیم نکرده‌ای، فیلد `secret_token` را نفرست.

پس از ثبت وبهوک، متد `getWebhookInfo` را بررسی کن. `url` باید به مسیر بالا اشاره کند و `last_error_message` نباید خطای جدید داشته باشد. توکن ربات یا Secretها را در اسکرین‌شات یا پیام عمومی قرار نده.

## 8) ثبت مدیر اصلی و راه‌اندازی بات

1. در تلگرام وارد گفت‌وگوی خصوصی با ربات خودت شو.
2. دستور زیر را با مقدار Secret خودت بفرست:
   `/setadmin <ADMIN_SETUP_TOKEN>`
3. این ثبت یک‌بار انجام می‌شود و شناسه تلگرام همان فرستنده به‌عنوان مدیر اصلی ذخیره می‌شود. دستور را در گروه نفرست.
4. پنل را با `/admin` باز کن.
5. از پنل، در صورت نیاز `/sync_commands` و `/sync_profile` را اجرا کن تا دستورات و اطلاعات عمومی بات با منو هماهنگ شوند.
6. پس از ثبت مدیر، Secret راه‌اندازی را از نظر امنیتی نگه‌داری کن و آن را در پیام‌ها یا گروه‌ها منتشر نکن.

## 9) تست عملکرد بات و تونل

- `/admin`: پنل مدیریت باید باز شود.
- `/admin_extended`: مرکز کنترل تکمیلی.
- از پنل، وضعیت سلامت، ظرفیت، فشار Worker و تنظیمات VPN را بررسی کن.
- حالت VPN را روی خودکار بگذار و دریافت کانفیگ را برای یک حساب آزمایشی اجرا کن.
- کاربر عادی باید شش رشته کانفیگ دریافت کند؛ سرویس پیش‌فرض ۴۸ ساعت اعتبار دارد.
- مدیر اصلی می‌تواند از گزینه «ساخت مجموعه خصوصی ۱۰ کانفیگی» برای حساب خودش استفاده کند. در Worker-native فقط حجم نامحدود قابل اعمال است.
- هر کانفیگ را در v2rayNG یا v2rayN وارد کن و علاوه بر تست latency، بازشدن HTTPS و انتقال واقعی داده را آزمایش کن. پاسخ `/health` یا ساخته‌شدن لینک به‌تنهایی اثبات نمی‌کند تونل در شبکه کاربر کار می‌کند.

## 10) محدودیت‌های مهم پلن رایگان و 1101

- سقف‌های داخلی بات محافظه‌کارانه‌اند و جایگزین سهمیه‌های واقعی Cloudflare نیستند.
- شمارنده روزانه بات فقط وبهوک تلگرام را می‌شمارد؛ ترافیک پروکسی و همه درخواست‌های Worker را به‌صورت جهانی اندازه‌گیری نمی‌کند.
- در فشار بالا، صدور سرویس جدید و اتصال‌های جدید متوقف می‌شوند؛ اتصال‌های برقرارشده عمداً به‌زور قطع نمی‌شوند.
- خطای سخت 1101/1102 را کد داخل همان درخواست نمی‌تواند مهار یا به‌صورت تضمینی پیشگیری کند. علت واقعی را در Workers → Logs/Observability بررسی کن.
- برای شروع با Free، ظرفیت را بالا نبر و ابتدا با یک یا دو کلاینت آزمایش کن.

## مواردی که نباید در GitHub ثبت شوند

هیچ‌وقت این مقادیر را در کد، README، Issues یا اسکرین‌شات عمومی قرار نده:
- `BOT_TOKEN`
- `ADMIN_SETUP_TOKEN`
- `VLESS_SECRET`
- `TELEGRAM_WEBHOOK_SECRET`
- رمز ورود پنل VPN خارجی
