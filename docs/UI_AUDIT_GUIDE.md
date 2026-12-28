# راهنمای تست مرورگر و ناظر هوشمند امپراطور

## این ابزار چه می‌کند؟
- ورود با حساب مدیر آزمایشی از طریق Chromium و Playwright.
- پیمایش مسیرهای اصلی قابل مشاهده برای همان نقش.
- فهرست‌کردن دکمه‌ها، لینک‌ها، فرم‌ها و ورودی‌های قابل مشاهده.
- کلیک واقعی روی تب‌ها، منوهای باز/بسته‌شونده و کنترل‌های ناوبری امن.
- بررسی مقصد anchorها و درخواست GET فقط برای لینک‌های داخلی کم‌خطر و بدون query.
- بررسی خطاهای Console، JavaScript، درخواست‌های شبکه و پاسخ‌های 5xx.
- اسکرین‌شات دسکتاپ/موبایل و گزارش JSON/HTML.
- ارسال گزارش پاک‌سازی‌شده به تب «تست جامع» ناظر هوشمند، در صورت دسترسی مالک.

## محدودیت‌های صریح
این اسکنر عمداً عملیات مالی، ثبت، ویرایش، حذف، پرداخت، تسویه، ارسال پیام، خروج، ایمپورت/اکسپورت و هر دکمه‌ای با عملکرد نامعلوم را اجرا نمی‌کند. این کنترل‌ها با وضعیت «نیازمند سناریو» یا «فقط فهرست‌شده» گزارش می‌شوند. اجرای خودکار بدون سناریوی برگشت‌پذیر می‌تواند حتی در محیط staging داده را خراب کند.

تست عملیات تغییردهنده باید با `tests/e2eButtonsAndForms.test.mjs` روی سرور محلی و `DATA_DIR` موقت اجرا شود. این تست از داده ساختگی استفاده می‌کند و پس از پایان، پوشه موقت را پاک می‌کند.

اسکنر به‌صورت پیش‌فرض لینک خارجی را شبکه‌ای بررسی نمی‌کند. با ورودی دستی GitHub Actions می‌توان HEAD را برای لینک‌های خارجی فعال کرد. مسیرهای دارای query، مسیرهای API و مسیرهای حساس/تغییردهنده خودکار فراخوانی نمی‌شوند.

## حفاظت از سرور اصلی
- `QA_BASE_URL` باید HTTPS و میزبان دارای `test`، `staging` یا `qa` باشد؛ localhost برای تست توسعه مجاز است.
- تمام درخواست‌ها به origin سرور اصلی `https://emperor-leather.weblines.ir` از مرورگر تست مسدود می‌شوند؛ نه فقط درخواست‌های API.
- اگر صفحه ورود یا برنامه به origin دیگری هدایت شود، تست متوقف می‌شود.
- هرگز `QA_ALLOW_NON_TEST_HOST=1` را برای تست عادی تنظیم نکنید.
- رمزها فقط در متغیرهای محیطی/Actions Secrets هستند؛ داخل سورس، پرامپت، ZIP یا گزارش قرار نمی‌گیرند.

## نصب محلی (Node.js 22+)
```bash
npm install
npx playwright-core install chromium
```

PowerShell:
```powershell
$env:QA_BASE_URL="https://emperor-test.weblines.ir"
$env:QA_EMAIL="test-admin@example.com"
$env:QA_PASSWORD="<رمز مدیر آزمایشی>"
npm run test:ui-audit
```

macOS/Linux:
```bash
QA_BASE_URL="https://emperor-test.weblines.ir" \
QA_EMAIL="test-admin@example.com" \
QA_PASSWORD="<رمز مدیر آزمایشی>" \
npm run test:ui-audit
```

## GitHub Actions
در مخزن GitHub از Settings → Secrets and variables → Actions این Secretها را بسازید:
- `QA_BASE_URL` (اختیاری؛ پیش‌فرض `https://emperor-test.weblines.ir`)
- `QA_EMAIL`
- `QA_PASSWORD`

سپس Actions → `Emperor Staging UI Audit` → Run workflow را اجرا کنید. بررسی لینک‌های خارجی به‌صورت پیش‌فرض خاموش است؛ فقط در صورت نیاز و با آگاهی آن را فعال کنید.

گزارش‌ها و تصاویر در Artifact با نام `emperor-staging-ui-audit` قرار می‌گیرند. اگر ورود با حساب مالک موفق باشد، گزارش به ناظر هوشمند همان سرور آزمایشی نیز ارسال می‌شود.

## خروجی‌ها
- `artifacts/ui-audit/ui-audit-report.json`
- `artifacts/ui-audit/ui-audit-report.html`
- `artifacts/ui-audit/route-*.png`
- `artifacts/ui-audit/mobile-navigation.png`

## معنی وضعیت‌ها
- `tested`: تعامل امن انجام شد یا مقصد لینک به‌طور محدود بررسی شد.
- `failed`: آزمون اجراشده شکست خورد.
- `skipped`: مورد شناسایی شد اما برای جلوگیری از تغییر داده اجرا نشد.
- `blocked`: مورد ناامن/متصل به سرور اصلی مسدود شد.
- `disabled`: کنترل غیرفعال بود.
- `inventory_only`: فقط فهرست شد؛ عملکرد آن تأیید نشده است.

## چه چیزی «تست کامل» محسوب می‌شود؟
برای اعلام پوشش کامل باید همه این‌ها سبز باشند:
1. `npm run build`
2. `npm test` (شامل E2E محلی در صورت نصب Chromium)
3. `npm run test:ui-audit` روی staging
4. بررسی گزارش و صفرکردن موارد `failed`، تعیین تکلیف `skipped` و `inventory_only`

حتی با صفر خطا، وجود کنترل‌های `inventory_only` به معنی تست‌نشدن عملکرد آن‌هاست؛ پس گزارش نباید «تمام دکمه‌ها موفق بودند» تعبیر شود.
