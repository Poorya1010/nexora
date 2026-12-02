# NEXORA | نکسورا

ربات فروشگاهی تلگرام برای محصولات دیجیتال، با معماری Cloudflare Workers + D1 و مخزن GitHub.

> این مخزن در وضعیت اسکلت اجرایی فاز آغازین است. هنوز توکن تلگرام، کلید API تأمین‌کننده، شناسه ادمین، دیتابیس‌های Cloudflare و اطلاعات پرداخت واقعی تنظیم نشده‌اند. بنابراین استقرار عملیاتی یا خرید واقعی انجام نشده است.

## تصمیم‌های ثابت

- نام عمومی: **NEXORA | نکسورا**
- لوگو: `assets/nexora-logo.png`
- منوی فارسی دو ستونه
- کاتالوگ ترکیبی: محصولات Paglu API و محصولات دستی مالک
- امکان override محتوای محصول API و مدیریت توضیحات محصول دستی
- سفارش دستی توسط مدیر بدون فراخوانی API سفارش تأمین‌کننده
- قالب پیام فارسی Premium با پشتیبانی اختیاری Custom Emoji و fallback استاندارد
- عضویت اجباری فقط در نقطه شروع خرید؛ مشاهده کاتالوگ آزاد است.
- محصولات با موجودی صفر حذف نمی‌شوند و باید «موجود نیست» نمایش داده شوند.
- پرداخت مشتری: دستی؛ اطلاعات کارت/حساب بعداً وارد می‌شود.
- کیف پول تأمین‌کننده: Crypto / USDT، با نیاز به تأیید واحد و قیمت‌های دقیق.
- نرخ سود: Gross Margin واقعی؛ پیش‌فرض ۲۰٪، قابل تغییر از پنل.
- محیط Sandbox برای ثبت سفارش آزمایشی سرتاسری، بدون پول واقعی و بدون سفارش واقعی تأیید شده است.
- نسخه آزمایشی و نسخه اصلی باید Bot Token، Worker و D1 جدا داشته باشند.
- نسخه تست هیچ‌وقت نباید به endpoint ثبت سفارش واقعی Paglu وصل شود.
- Live فقط با تأیید صریح مالک مجاز است.
- در اتمام سهمیه رایگان، سرویس متوقف می‌شود؛ ارتقای پولی خودکار ممنوع است.

## فرمول سود

`Sale Price = Total Cost / (1 - Gross Margin Rate)`

مثال: بهای تمام‌شده ۱۰۰ و حاشیه سود ۲۰٪، قیمت فروش ۱۲۵ و سود ناخالص ۲۵.

مقادیر مالی در هسته قیمت‌گذاری با واحد خرد پول (integer minor units) ذخیره می‌شوند. گرد کردن فعلی به بالا انجام می‌شود تا حاشیه سود هدف با گرد کردن کاهش نیابد. تعداد رقم اعشار و ارز پایه فروش هنوز باید تعیین شود.

## فناوری

- Cloudflare Workers
- Cloudflare D1
- Telegram Bot API / Webhook
- GitHub
- JavaScript ES Modules
- Node built-in test runner
- Wrangler برای توسعه و انتشار

## شروع محلی

1. Node.js نسخه LTS را نصب کن.
2. فایل `.dev.vars.example` را به `.dev.vars` کپی کن.
3. برای تست محلی، `APP_MODE=sandbox` را نگه دار.
4. شناسه دیتابیس Sandbox را در `wrangler.toml` قرار بده.
5. وابستگی توسعه را نصب کن:

   `npm install`

6. Migration را روی دیتابیس محلی اجرا کن:

   `npm run db:migrate:local`

7. تست‌های موجود را اجرا کن:

   `npm test`

8. Worker محلی را اجرا کن:

   `npm run dev:sandbox`

## Secretها

مقادیر واقعی را در GitHub یا فایل‌های commit شده قرار نده.

Secretهای لازم:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET` (فقط برای Live اجباری است؛ در Sandbox لازم نیست)
- `ADMIN_TELEGRAM_ID`
- `PAGLU_API_KEY`
- `LIVE_MODE_APPROVED` فقط برای محیط Live و فقط بعد از تأیید مالک

برای Sandbox، یک Bot Token جداگانه الزامی است؛ توکن نسخه تست و نسخه اصلی نباید مشترک باشند. هر Bot Token فقط یک webhook فعال دارد. کلید API پگلو را در محیط تست تنظیم نکن.

## اتصال Cloudflare

- یک D1 با نام `nexora-sandbox` بساز و شناسه آن را در بخش اصلی `wrangler.toml` قرار بده.
- برای Live یک D1 مستقل با نام `nexora-live` بساز و شناسه آن را در `[env.live]` قرار بده.
- هیچ‌گاه D1 محیط Sandbox و Live را یکی نکن.
- ابتدا فقط Sandbox را Deploy کن.
- Live به‌صورت پیش‌فرض با `LIVE_MODE_APPROVED` قفل است.

## Webhook

پس از Deploy آزمایشی، آدرس Worker را دریافت کن و Webhook را با `secret_token` تنظیم کن. مسیر:

`https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/telegram/webhook`

در Sandbox بررسی Webhook Secret غیرفعال است تا راه‌اندازی اولیه ساده شود. در Live، `TELEGRAM_WEBHOOK_SECRET` اجباری است و حتماً باید فعال باشد.

## مدیریت کاتالوگ و سفارش دستی (نسخه 0.1.4)

دستورهای مدیریتی فقط برای `ADMIN_TELEGRAM_ID` مجاز هستند. جزئیات کامل در `docs/CATALOG_ADMIN_GUIDE.md` آمده است.

- `/producthelp` — راهنمای مدیریت کاتالوگ
- `/addproduct ID|نام|قیمت|ارز|موجودی|توضیح کوتاه` — افزودن محصول دستی
- `/editproduct ID|field|value` — ویرایش متن و مشخصات محصول
- `/hideproduct ID` و `/showproduct ID` — مخفی/نمایان کردن
- `/deleteproduct ID` — حذف فقط محصول دستی
- `/manualorder TELEGRAM_ID|عنوان سفارش|مبلغ|ارز|یادداشت` — ثبت سفارش دستی
- `/deliverorder ORDER_ID|متن تحویل` — تحویل دستی سفارش

برای محصول API، همگام‌سازی نام اصلی/موجودی/قیمت تأمین‌کننده را تازه می‌کند ولی overrideهای محتوایی مدیر را حفظ می‌کند. موجودی محصولات Paglu دستی تغییر نمی‌کند. محصول دستی به API سفارش تأمین‌کننده متصل نیست.

## Custom Emoji تلگرام

قالب پیام از شناسه‌های Custom Emoji با Telegram `MessageEntity` پشتیبانی می‌کند. شناسه‌ها با `/setemoji role|custom_emoji_id` در D1 ذخیره می‌شوند. نقش‌ها: `brand`, `sparkle`, `product`, `available`, `unavailable`, `premium`, `lightning`, `shield`.

برای ارسال Custom Emoji در پیام‌های مستقیم، طبق Bot API 9.4 مالک ربات باید Telegram Premium داشته باشد. مقدار `TELEGRAM_OWNER_PREMIUM=YES` را فقط پس از تأیید این شرط تنظیم کن. اگر شناسه‌ها تنظیم نشده یا ارسال Custom Emoji رد شود، پیام با Unicode emoji عادی ارسال می‌شود. هیچ شناسه‌ای از قبل فرض نشده است.

## API تأمین‌کننده

مستند Loot Paglu در فایل پروژه و در `docs/API_REFERENCE.md` خلاصه شده است.

نکات مستند:
- Base URL: `https://lootpaglu.in`
- احراز هویت با `X-API-Key`
- سقف ۳ درخواست در ثانیه به‌ازای هر IP
- مسیرها: `/api/v1/me`, `/api/v1/products`, `/api/v1/order`, `/api/v1/orders`, `/api/v1/order/{id}`, `/api/v1/stats`
- برای ثبت سفارش از `Idempotency-Key` استفاده شود.
- endpoint لغو یا refund در سند ارائه‌شده وجود ندارد.
- endpoint و قالب رسمی نرخ Nobitex در سند تأمین‌کننده وجود ندارد و باید جداگانه بررسی شود.

## وضعیت توسعه

نسخه 0.1.4 شامل پایه‌های اجرایی، schema، API client، هسته Gross Margin، گارد Live/Sandbox، کاتالوگ ترکیبی اولیه، دستورات اولیه مدیریت محصول/سفارش دستی، امکان خرید Sandbox برای محصولات دستی و لایه Custom Emoji اختیاری است. این نسخه هنوز پنل مدیریتی گرافیکی/گفتگومحور کامل و گردش‌کار خرید زنده کامل ندارد. برنامه کامل محیط آزمایش در `docs/SANDBOX_TEST_PLAN.md` آمده است. گردش‌کار کامل پرداخت، تمام پنل مدیریت، پوشش کامل قابلیت‌های نقشه راه، همگام‌سازی زمان‌بندی‌شده و تست سرتاسری هنوز باید در فازهای بعدی ساخته و آزموده شوند.


## نصب با GitHub و Cloudflare

راهنمای کامل نصب فقط محیط آزمایشی را در `docs/GITHUB_DEPLOYMENT_GUIDE_FA.md` بخوان. در این روش GitHub مخزن کد است و Cloudflare Workers اجراکننده ربات؛ روی Windows 10 برای مسیر GitHub-to-Cloudflare نیازی به WSL نیست.


## تنظیم صحیح Secret در Cloudflare (نسخه 0.1.8)

`TELEGRAM_BOT_TOKEN` باید در **Runtime Variables and Secrets** خود Worker ثبت شود؛ قرار دادن آن در `Settings > Build > Build variables and secrets` کافی نیست. متغیرهای Build فقط در محیط CI در دسترس‌اند و کد Worker در زمان اجرای درخواست آن‌ها را از `env` دریافت نمی‌کند.

مسیر صحیح: `Workers & Pages > nexora > Settings > Variables and Secrets > Add > Secret`.

در `wrangler.toml` نام Worker با نام Worker موجود در Cloudflare برابر `nexora` تنظیم شده و `secrets.required` حضور `TELEGRAM_BOT_TOKEN` را هنگام deploy اعتبارسنجی می‌کند. مقدار واقعی Secret را هرگز در GitHub یا `wrangler.toml` قرار نده.

در Sandbox (`APP_MODE=sandbox`) کد بررسی `TELEGRAM_WEBHOOK_SECRET` را رد می‌کند؛ بنابراین این Secret برای تست اولیه اجباری نیست. در Live احراز هویت Webhook همچنان اجباری است.

### عیب‌یابی سلامت Runtime (نسخه 0.1.8)

مسیر `/health` علاوه بر زنده‌بودن Worker، وضعیت اتصال D1، وجود جدول‌های اصلی، وجود Secret توکن، شناسه مدیر و کلید API تأمین‌کننده را فقط به‌صورت true/false گزارش می‌کند؛ هیچ مقدار محرمانه‌ای برگردانده نمی‌شود. فیلد `ready` زمانی true است که D1 در دسترس باشد، جدول‌های اصلی وجود داشته باشند و `TELEGRAM_BOT_TOKEN` در Runtime تعریف شده باشد. در Live، Webhook Secret نیز لازم است.

اگر `checks.telegram_bot_token_configured` برابر false باشد، مشکل با تغییر کد حل نمی‌شود: Secret باید در تنظیمات Runtime همان Worker ثبت و Deploy شود. قرار دادن آن در Build variables کافی نیست.

**هشدار هنگام به‌روزرسانی:** مقدار واقعی `database_id` موجود در `wrangler.toml` مخزن خودت را حفظ کن. فایل نمونه این بسته ممکن است مقدار جایگزین داشته باشد؛ آن را با شناسه واقعی D1 خودت جایگزین کن و هرگز مقدار واقعی را با متن `REPLACE_WITH_SANDBOX_D1_DATABASE_ID` جایگزین نکن.
