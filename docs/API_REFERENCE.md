# Loot Paglu API — خلاصه استخراج‌شده از مستند HTML پیوست

Base URL: `https://lootpaglu.in`

Authentication: تمام درخواست‌ها باید هدر زیر را داشته باشند:

`X-API-Key: <secret>`

Global rate limit: 3 requests per second per IP.

## Endpoints

### GET /api/v1/me

پاسخ نمونه شامل `userId`, `wallet_inr`, `wallet_crypto`, `total_spent`.

### GET /api/v1/products

پاسخ نمونه:
- `status`
- `services[]`
  - `service_id`
  - `name`
  - `available_stock`
  - `requires_shein_verification`
  - `prices.upiPrice`
  - `prices.cryptoPrice`

### POST /api/v1/order

Body:
- `service_id`
- `quantity`
- `currency` با نمونه‌های `inr` و `crypto`

Header اختیاری اما strongly recommended:
- `Idempotency-Key: <unique UUID>`

پاسخ موفق شامل `order_id`, `total_cost`, `amountDeducted`, `new_balance`, `products[]` است.

خطاهای مستند:
- 400 موجودی ناکافی
- 400 Out of Stock
- 404 Service ID نامعتبر یا غیرفعال

### GET /api/v1/orders?page=1&limit=50

حداکثر `limit` برابر ۲۰۰ است.

### GET /api/v1/order/{id}

جزئیات یک سفارش، از جمله `delivered_products`.

### GET /api/v1/stats

شامل `deposits`, `sales`, `products_breakdown`.

## خطاهای عمومی

- 401: کلید API مفقود یا نامعتبر
- 429: عبور از محدودیت نرخ
- 503: API توسط مدیر متوقف شده است

## مواردی که مستند ارائه‌شده مشخص نمی‌کند

- endpoint لغو سفارش
- endpoint بازپرداخت
- webhook تأمین‌کننده
- endpoint نرخ ارز Nobitex
- معنای دقیق و precision واحد `wallet_crypto` و `cryptoPrice`
- تضمین حضور محصولات با موجودی صفر در فهرست `/products`

تا زمان تأیید تأمین‌کننده، این موارد نباید فرض شوند.
