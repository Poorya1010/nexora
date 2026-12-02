# راهنمای اصلاح و استقرار NEXORA روی Worker موجود — نسخه 0.1.8

این راهنما برای وضعیت فعلی پروژه نوشته شده است؛ Worker موجود Cloudflare نام `nexora` دارد و مخزن GitHub کاربر `Poorya1010/nexora` است. هدف فقط اصلاح اتصال ربات آزمایشی است؛ ساخت Worker یا دیتابیس جدید لازم نیست.

## اطلاعات فعلی پروژه

- GitHub repository: `Poorya1010/nexora`
- Branch: `main`
- Cloudflare Worker: `nexora`
- Worker URL: `https://nexora.pooryarezazadeh1.workers.dev`
- Webhook path: `/telegram/webhook`
- Mode: `sandbox`
- Database binding: `DB` — دیتابیس فعلی را حفظ کن و شناسه آن را تغییر نده.

## 1. اصلاح Wrangler config در GitHub

1. در GitHub وارد مخزن `Poorya1010/nexora` شو.
2. فایل `wrangler.toml` را باز کن و Edit را بزن.
3. خط اول باید دقیقاً این باشد:

```toml
name = "nexora"
```

4. بخش زیر را در انتهای فایل اضافه کن، اگر از قبل وجود ندارد:

```toml
[secrets]
required = ["TELEGRAM_BOT_TOKEN"]
```

5. **مهم:** بخش `[[d1_databases]]` را دست نزن. مقدار واقعی `database_id` باید دقیقاً همان شناسه دیتابیس فعلی Sandbox باقی بماند. آن را با `REPLACE_WITH_SANDBOX_D1_DATABASE_ID` جایگزین نکن.
6. Commit changes را بزن.

این تنظیم باعث می‌شود Wrangler هنگام Deploy نبودن Secret الزامی را با خطای روشن گزارش کند.

## 2. افزودن Secret در Runtime — نه Build

این مهم‌ترین مرحله است. مقدار توکن در تصویری که قبلاً ارسال شد داخل تنظیمات Build بود. آن مقدار به کد Worker در زمان اجرای درخواست نمی‌رسد.

مسیر صحیح:

1. Cloudflare Dashboard را باز کن.
2. از `Workers & Pages` وارد Worker به نام `nexora` شو.
3. تب `Settings` را باز کن.
4. بخش مستقل **Variables and Secrets** را پیدا کن.
5. وارد `Build` یا `Build variables and secrets` نشو. آن بخش فقط برای محیط CI/Build است.
6. در بخش مستقل Variables and Secrets روی `Add` بزن.
7. Type را `Secret` انتخاب کن.
8. Variable name را دقیقاً `TELEGRAM_BOT_TOKEN` بگذار.
9. Value را با توکن ربات تست پر کن.
10. Save و سپس **Deploy** را بزن.

وجود `TELEGRAM_BOT_TOKEN` در `Settings > Build > Build variables and secrets` به‌تنهایی کافی نیست. کد در `src/integrations/telegram.js` مقدار را از `env.TELEGRAM_BOT_TOKEN` می‌خواند؛ بنابراین Secret باید Runtime binding همان Worker باشد.

## 3. سایر تنظیمات Runtime

بعد از اینکه `/start` پاسخ داد، متغیرهای زیر را هم در همان بخش مستقل Runtime بررسی کن:

- `ADMIN_TELEGRAM_ID` — نوع Variable؛ مقدار شناسه عددی مدیر
- `APP_MODE` — نوع Variable؛ مقدار `sandbox`
- `TELEGRAM_CHANNEL_ID` — نوع Variable؛ مقدار `@EXORA6`

در `wrangler.toml` دو مورد آخر به‌عنوان `[vars]` تعریف شده‌اند. اگر Runtime داشبورد را به‌عنوان منبع تنظیمات نگه می‌داری، مطمئن شو مقدارها با آن‌ها تناقض ندارند.

در Sandbox، `TELEGRAM_WEBHOOK_SECRET` برای اعتبارسنجی درخواست اجباری نیست. در Live حتماً باید فعال باشد.

## 4. بررسی انتشار

1. در Cloudflare وارد `nexora > Deployments` شو.
2. آخرین Deployment باید وضعیت `Success` داشته باشد.
3. شناسه Script Version باید نسبت به نسخه قبلی تغییر کرده باشد.
4. اگر Build به دلیل نبود Secret متوقف شد، به معنی آن است که Runtime Secret هنوز برای همان Worker ثبت نشده است؛ به Build variables چیزی اضافه نکن.

## 5. تست سلامت و تلگرام

در مرورگر باز کن:

`https://nexora.pooryarezazadeh1.workers.dev/health`

باید پاسخ JSON شامل این موارد باشد:

- `ok: true` یعنی Worker پاسخ می‌دهد.
- `app: "NEXORA"`
- `mode: "sandbox"`
- `ready: true` یعنی پیش‌نیازهای اصلی Runtime حاضرند.
- `checks.telegram_bot_token_configured: true` یعنی توکن در Runtime همان Worker قابل‌خواندن است.
- `checks.database_reachable: true`، `checks.core_schema_ready: true` و `checks.catalog_schema_ready: true` یعنی D1 متصل است و migrationهای اصلی و کاتالوگ اعمال شده‌اند.

اگر `ready` برابر false است، آرایه `missing` نام بررسی‌هایی را نشان می‌دهد که رد شده‌اند. هیچ مقدار Secret در خروجی `/health` نمایش داده نمی‌شود. اگر `telegram_bot_token_configured` برابر false باشد، توکن هنوز به نسخه فعال Worker نرسیده است؛ کد سورس به‌تنهایی قادر به ایجاد یا بازیابی Secret حساب Cloudflare نیست.

سپس در تلگرام به ربات تست `/start` بفرست.

اگر پاسخ نداد:

1. Cloudflare > `nexora` > `Observability` > `Logs` را باز کن.
2. فقط رخداد جدید بعد از زمان ارسال `/start` را بررسی کن.
3. مقدار `code` را بخوان.
4. اگر `TELEGRAM_BOT_TOKEN_MISSING` بود، Runtime Secret هنوز در نسخه فعال در دسترس نیست.
5. اگر کد خطای دیگری بود، همان خطای جدید باید جداگانه بررسی شود.

## 6. نکات امنیتی و عملیاتی

- توکن ربات را در GitHub، فایل سورس یا چت قرار نده.
- توکن قبلی در گفتگو افشا شده است؛ قبل از استفاده عمومی باید در BotFather تعویض شود.
- Sandbox را به Live تغییر نده.
- API Key تأمین‌کننده یا اطلاعات پرداخت واقعی را وارد نکن.
- Webhook را بی‌دلیل حذف یا دوباره تنظیم نکن؛ ابتدا خطای Logs را بررسی کن.
- در صورت اتمام سهمیه رایگان، سرویس باید متوقف بماند؛ ارتقای پولی خودکار انجام نشود.

## منابع رسمی Cloudflare

- Workers Builds: https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
- Secrets: https://developers.cloudflare.com/workers/configuration/secrets/
