# راهنمای نصب NEXORA با GitHub و Cloudflare — فقط محیط آزمایشی

## معماری

- GitHub Private Repository: نگهداری سورس کد
- Cloudflare Workers Builds: دریافت کد از GitHub و Deploy خودکار
- Cloudflare Workers: اجرای Bot
- Cloudflare D1: پایگاه داده
- Telegram: رابط کاربران

GitHub محل اجرای دائمی Bot نیست. Cloudflare Worker آن را اجرا می‌کند.
برای این مسیر، روی Windows 10 نیازی به WSL یا نصب Node.js محلی نیست؛ Cloudflare در محیط Build خود Wrangler را اجرا می‌کند.

## 0. هشدار امنیتی

- فقط Bot Token ربات آزمایشی را استفاده کن.
- API Key پگلو را در Sandbox وارد نکن.
- توکن‌ها و کلیدها را هرگز در GitHub یا فایل سورس Commit نکن.
- کلید API پگلو که قبلاً در گفتگو افشا شده، قبل از هر استفاده واقعی باید تعویض شود.
- در این مرحله ربات Live ساخته یا Deploy نمی‌شود.

## 1. ساخت GitHub repository

1. وارد https://github.com شو و وارد حساب خودت شو.
2. روی `+` و سپس `New repository` کلیک کن.
3. Repository name: `nexora-bot`
4. Visibility: `Private`
5. گزینه Add a README را فعال نکن (پروژه خودش README دارد).
6. روی Create repository بزن.

## 2. آپلود فایل‌ها

1. فایل `NEXORA_Bot_Starter_v0.1.5.zip` را Extract کن.
2. وارد پوشه داخلی `nexora-bot` شو.
3. محتوای داخل این پوشه را آپلود کن، نه خود پوشه `nexora-bot` را.
4. در GitHub repository روی `Add file` > `Upload files` بزن.
5. همه فایل‌ها و پوشه‌های داخل پروژه را Drag & Drop کن.
6. مطمئن شو `wrangler.toml` و `package.json` مستقیماً در ریشه Repository دیده می‌شوند.
7. `.gitignore` را هم آپلود کن. اگر در Windows مخفی است، در File Explorer از View > Show > Hidden items آن را فعال کن.
8. Commit message: `Initial NEXORA sandbox source`
9. روی Commit changes بزن.

ساختار صحیح ریشه Repository:
- `package.json`
- `wrangler.toml`
- `.gitignore`
- `src/`
- `migrations/`
- `tests/`
- `docs/`
- `assets/`

## 3. ساخت Cloudflare D1 برای Sandbox

1. وارد https://dash.cloudflare.com شو.
2. یک حساب رایگان بساز/وارد شو.
3. از داشبورد، D1 SQL Database را باز کن.
4. Create Database را بزن.
5. نام را دقیقاً `nexora-sandbox` قرار بده.
6. Region را اگر نمی‌دانی روی حالت پیش‌فرض بگذار.
7. Create را بزن.
8. Database ID را کپی کن. این شناسه محرمانه مثل Bot Token نیست، ولی آن را فقط در فایل تنظیمات پروژه قرار بده.

## 4. جایگزینی Database ID در GitHub

1. در GitHub، فایل `wrangler.toml` را باز کن.
2. روی مداد Edit کلیک کن.
3. این خط را پیدا کن:

   `database_id = "REPLACE_WITH_SANDBOX_D1_DATABASE_ID"`

4. فقط متن داخل کوتیشن را با Database ID واقعی که از Cloudflare کپی کردی جایگزین کن.
5. مقدار `binding = "DB"`، `database_name = "nexora-sandbox"` و `migrations_dir = "migrations"` را تغییر نده.
6. Commit changes بزن.

## 5. ساخت ربات تست در تلگرام

1. در Telegram، گفتگوی رسمی `@BotFather` را باز کن.
2. `/newbot` را بفرست.
3. نام نمایشی: `NEXORA Test`
4. یک username یکتا که به `bot` ختم شود انتخاب کن، مثلاً `Nexora_Sandbox_YourSuffix_bot`.
5. BotFather یک Token می‌دهد.
6. Token را در جای امن نگه دار. آن را در GitHub یا گفتگو ارسال نکن.
7. فعلاً ربات اصلی NEXORA را نساز؛ فقط ربات تست.

## 6. ساخت Worker و اتصال GitHub

1. در Cloudflare Dashboard وارد `Workers & Pages` شو.
2. `Create application` را بزن.
3. گزینه GitHub را انتخاب کن.
4. اگر خواست، با GitHub وارد شو و اپلیکیشن Cloudflare Workers & Pages را مجاز کن.
5. فقط Repository خصوصی `nexora-bot` را برای دسترسی انتخاب کن.
6. Branch: `main`
7. Root directory: خالی بماند؛ چون `wrangler.toml` در ریشه Repository است.
8. Worker name باید دقیقاً `nexora-telegram-bot-test` باشد؛ این نام در `wrangler.toml` ثبت شده.
9. Build command: خالی
10. Deploy command را دقیقاً بگذار:

   `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`

11. برای مرحله اول فقط deploy شاخه `main` را فعال کن؛ Preview deployments را فعلاً خاموش نگه دار تا منابع تست و Preview قاطی نشوند.
12. `Save and Deploy` را بزن.
13. در بخش Deployments منتظر وضعیت Success بمان.
14. آدرس Worker که به `workers.dev` ختم می‌شود را کپی کن.

## 7. افزودن Secretها در Cloudflare

در Worker با نام `nexora-telegram-bot-test`:

1. Settings > Variables and Secrets > Add را باز کن.
2. Type را `Secret` انتخاب کن.
3. این سه Secret را اضافه کن:

   - `TELEGRAM_BOT_TOKEN` = توکن ربات تست از BotFather
   - `TELEGRAM_WEBHOOK_SECRET` = یک رشته تصادفی محرمانه (فقط حروف انگلیسی، عدد، `_` یا `-`)
   - `ADMIN_TELEGRAM_ID` = شناسه عددی حساب تلگرام مالک

4. مقادیر را ذخیره و Deploy کن.
5. فعلاً `PAGLU_API_KEY`، `LIVE_MODE_APPROVED` و توکن ربات اصلی را اضافه نکن.

برای پیدا کردن Telegram ID عددی خودت، از یک ربات شناسه‌یاب معتبر تلگرام استفاده کن؛ مقدار عددی را بردار، نه username.

## 8. تنظیم Webhook تلگرام از Windows PowerShell

PowerShell را باز کن و کد زیر را وارد کن. هر مقدار را فقط در پنجره خودت وارد کن؛ در چت نفرست.

```powershell
$token = Read-Host "Paste TEST bot token"
$worker = Read-Host "Paste Worker URL, e.g. https://nexora-telegram-bot-test.example.workers.dev"
$secret = Read-Host "Paste the exact TELEGRAM_WEBHOOK_SECRET saved in Cloudflare"

$body = @{
  url = "$worker/telegram/webhook"
  secret_token = $secret
  allowed_updates = @("message", "callback_query")
} | ConvertTo-Json

Invoke-RestMethod `
  -Uri "https://api.telegram.org/bot$token/setWebhook" `
  -Method Post `
  -ContentType "application/json" `
  -Body $body
```

پاسخ موفق باید `ok : True` را نشان دهد. اگر URL واردشده انتهایش `/` دارد، قبل از اجرای دستور آن را حذف کن.

## 9. تست سلامت Worker

در مرورگر باز کن:

`https://YOUR-WORKER-URL/health`

باید JSON شامل این موارد ببینی:
- `ok: true`
- `app: NEXORA`
- `mode: sandbox`

## 10. تست تلگرام

1. در Telegram ربات تست را باز کن.
2. `/start` بفرست.
3. منوی اصلی باید نمایش داده شود.
4. `/admin` را بفرست؛ فقط شناسه‌ای که در `ADMIN_TELEGRAM_ID` گذاشتی باید دسترسی بگیرد.
5. `/producthelp` را بفرست تا راهنمای دستورهای مدیریت محصول را ببینی.
6. ابتدا یک محصول دستی آزمایشی بساز و نمایش/موجودی آن را بررسی کن.
7. سفارش تستی را فقط در Sandbox آزمایش کن.

## 11. به‌روزرسانی‌های بعدی

از این پس هر تغییر کد:
1. در GitHub انجام می‌شود.
2. با Commit به شاخه `main` ذخیره می‌شود.
3. Cloudflare Workers Builds به‌طور خودکار Build/Deploy می‌کند.
4. نتیجه را در Cloudflare > Worker > Deployments بررسی می‌کنی.

## 12. مواردی که فعلاً انجام نده

- ربات Live نساز.
- کلید API پگلو را وارد نکن.
- به نوبیتکس پول واریز نکن.
- درگاه یا کارت پرداخت واقعی تنظیم نکن.
- `APP_MODE` را از `sandbox` به `live` تغییر نده.
- پلن پولی Cloudflare فعال نکن.

در صورت رسیدن به سقف رایگان، سرویس را متوقف می‌کنیم و بدون اجازه مالک ارتقا نمی‌دهیم.

## منابع رسمی

- Cloudflare Workers Builds: https://developers.cloudflare.com/workers/ci-cd/builds/
- Cloudflare D1: https://developers.cloudflare.com/d1/get-started/
- Cloudflare Secrets: https://developers.cloudflare.com/workers/configuration/secrets/
- Telegram BotFather: https://core.telegram.org/bots/tutorial
- Telegram Webhooks: https://core.telegram.org/bots/webhooks
