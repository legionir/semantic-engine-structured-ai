# بازبینی UI/UX — اولویت اول: موبایل عمودی

وضعیت: **baseline** (پیش از هر تغییر) · commit پایه: `5e0564e` (main) · تاریخ: ۱۴ آذر ۱۴۰۵

## روش

- کنسول به‌صورت محلی با `node bin/agent.js --serve 7777` و یک data root خالی اجرا شد (بدون endpoint واقعی مدل).
- Playwright + Chromium، viewport موبایل عمودی **390×844 @2x**، `isMobile` و `hasTouch` فعال.
- هر صفحه، تب، شیت و آیتم منوی More باز و عکس گرفته شد؛ هر جا محتوا اسکرول داشت، یک عکس `--scrolled` هم هست.
- برای هر صفحه یک audit خودکار ثبت شد (`_audit.json`): سرریز افقی، المان‌های بیرون از عرض صفحه، هدف لمسی کوچک‌تر از 40px، متن کوچک‌تر از 12px و خطاهای console.
- اسکریپت: `tools/capture-mobile.js` (پارامترها: مسیر خروجی و `light|dark`).

| پوشه | محتوا |
|---|---|
| `screenshots/light/` | 40 عکس، همهٔ صفحات و منوها، تم روشن |
| `screenshots/dark/` | 20 عکس، صفحات اصلی، تم تیره |

### فهرست عکس‌ها

| شماره | صفحه |
|---|---|
| 01–03 | صفحهٔ خانه: Home (ویجت‌ها)، Chat، Projects |
| 10–14 | کنسول: Chat، Terminal، Files، Projects، شیت More |
| 15–18 | Composer: Options، Command palette، Changes، Review |
| 20–39 | آیتم‌های More: New conversation، New project، History، Discussion، Templates، Processes، Preview، Schedules، Plan، Execution، Events، Logs، Usage، System، Settings، LLM settings، MCP، Skills، Agents، Notify |

---

## ۱. باگ‌ها (تأییدشده)

| # | شدت | کجا | مشکل | علت/محل |
|---|---|---|---|---|
| B1 | بالا | Schedules (27) | دکمهٔ **New job** در تم روشن نامرئی است (متن سفید روی زمینهٔ روشن chip) | `styles/theme-light.css:55` رنگ `.primary` را سفید می‌کند ولی `.chip.button.primary` زمینهٔ رنگی نمی‌گیرد |
| B2 | بالا | Notify (39) | رد شدن مجوز نوتیفیکیشن به‌صورت کارت قرمز **AGENT · FAILED** در خود گفتگو ثبت می‌شود | `app/conversations-controller.js:234` از `notifyError` استفاده می‌کند؛ باید toast/پیام کنار دکمه باشد |
| B3 | متوسط | Changes (17) | «پروژه git نیست» با رنگ قرمز خطا نشان داده می‌شود و 409 در console می‌آید | باید empty state خنثی با دکمهٔ «git init» باشد |
| B4 | متوسط | هدر (28، 29) | بعد از چند reload سریع، stream جواب **429** می‌گیرد، چیپ سلامت روی «reconnecting» می‌ماند و عنوان گفتگو خالی می‌شود؛ در Events چیپ «ok» نارنجی است (رنگ و وضعیت ناهمخوان) | backoff با jitter و نمایش وضعیت واقعی لازم است |
| B5 | متوسط | Options، LLM settings (15، 35) | «Could not load models: fetch failed» چهار بار تکرار می‌شود، بدون دکمهٔ Retry یا لینک به تنظیم endpoint؛ 502 در console | یک بنر واحد با اقدام |
| B6 | پایین | System (33) | دیسک «1048571.3 GB free»؛ واحد به TB تبدیل نمی‌شود و عدد خوانا نیست | formatter حجم |
| B7 | متوسط | چند صفحه | برچسب‌های بریده: Effort (`inhe…`، `med…`، `x-hi…`)، Usage (`30 d…`، `90 d…`)، Agents (`Discussion …`)، placeholder جست‌وجوی Logs و Events، فیلد Focus در Review | segmented control روی موبایل باید اسکرول افقی یا برچسب کوتاه داشته باشد |
| B8 | متوسط | Terminal، MCP (11، 36) | نوار کلیدهای ترمینال (تا 417px) و تب‌های MCP (تا 458px) از عرض 390 بیرون می‌زنند، بدون نشانهٔ اسکرول | fade لبه + scroll-snap |
| B9 | پایین | Agents (38) | Agents مثل صفحهٔ کامل باز می‌شود، بدون دکمهٔ بستن، برخلاف بقیهٔ شیت‌ها | ناوبری ناهمسان |
| B10 | پایین | کل اپ | فونت‌های `Plus Jakarta Sans` و `JetBrains Mono` تعریف شده‌اند ولی bundle نشده‌اند (فقط فونت ترمینال `@font-face` دارد)؛ روی هر دستگاه فونت متفاوتی رندر می‌شود | `app.css:55-56` |

## ۲. نواقص UX و قسمت‌های قابل ارتقا

**هدف لمسی (Touch targets)** — استاندارد Android حداقل 48dp و iOS حداقل 44pt است. نمونه‌های زیر حد:
چیپ سلامت 53×22، Changes و Review با ارتفاع 26، انتخاب Prompt/Auto با ارتفاع 16، دکمه‌های آیکونی composer 36×36، دکمه‌های Load/Edit/Delete قالب‌ها 28، checkboxهای Skills و Discussion 13×13، دکمه‌های Preview 29.

**تایپوگرافی** — ۱۳۱ قاعدهٔ CSS اندازهٔ فونت ≤11px دارند؛ در Command palette تا ۲۹ المان متنی زیر 12px دیده شد. فونت mono برای برچسب‌های غیرکدی (Personas، Agents، کارت‌های Usage و System) استفاده شده و صفحه را شلوغ و فنی نشان می‌دهد. فونت فارسی (مثلاً Vazirmatn) وجود ندارد.

**هدر و ناوبری**
- هدر موبایل فقط لوگو + دو چیپ دارد و نام پروژهٔ فعال دیده نمی‌شود؛ ردیف «CONVERSATION · New conversation» فضای عمودی می‌گیرد و قابل لمس نیست.
- شیت More بیست دکمه هم‌وزن دارد؛ شلوغ است و اولویت ندارد. Settings، LLM settings، MCP، Skills، Agents باید زیر یک «تنظیمات» جمع شوند.
- شیت‌ها ارتفاع‌های متفاوت دارند (Review و Plan خیلی کوتاه، بعضی تمام‌صفحه)، دستگیرهٔ کشیدن و swipe-to-dismiss ندارند و دکمهٔ Back اندروید آن‌ها را نمی‌بندد.

**Composer (هستهٔ کار)**
- placeholder چهار خطی است و قبل از تایپ ۲۰٪ صفحه را می‌گیرد.
- چهار دکمهٔ آیکونی عمودی کنار ورودی عرض متن را کم می‌کنند. پیشنهاد: ورودی تک‌خطی auto-grow، یک دکمهٔ «+» برای پیوست، palette و options، و دکمهٔ ارسال برجسته.
- رفتار با کیبورد موبایل (`visualViewport`) باید تست و اصلاح شود.

**Empty stateها** — فقط متن خاکستری در کادر نقطه‌چین؛ آیکون، توضیح کوتاه و یک اقدام اصلی ندارند (Home، Files، Projects، Plan، Execution، Processes).

**Settings** — صدها تنظیم در یک لیست بلند. پیشنهاد: دسته‌بندی با سرتیترهای sticky، حالت «پایه/پیشرفته»، فیلتر «فقط تغییرکرده‌ها»، جست‌وجوی sticky.

**بازخورد و حرکت** — toast برای موفقیت/خطا، skeleton هنگام بارگذاری، انیمیشن ورود و خروج شیت‌ها، احترام به `prefers-reduced-motion`.

**صفحات دیگر** — Preview: هر پورت چهار دکمه دارد و دکمه‌های غیرفعال تقریباً شبیه فعال‌ها هستند. Templates: پیش‌نمایش کد بلند است و باید جمع شود. Usage: کارت‌های صفر بدون داده فضا می‌گیرند.

**تم تیره** — کلیت خوب است؛ باید کنتراست متن‌های muted و حالت‌های disabled بررسی شود (WCAG AA).

---

## ۳. پلن اجرایی (موبایل عمودی اول)

هر فاز یک PR جدا، با عکس قبل و بعد در همین پوشه، `npm run lint` و `npm run test:ui` سبز، و حفظ قانون سقف ۵۰۰ خط هر فایل.

| فاز | محتوا | خروجی |
|---|---|---|
| **0. پایه** | design tokens (فاصله‌گذاری ۴/۸، مقیاس فونت ۱۲/۱۴/۱۶/۲۰/۲۴، radius، سایه، رنگ حالت‌ها)، bundle کردن فونت‌ها (Plus Jakarta Sans یا Inter، JetBrains Mono، Vazirmatn)، حداقل هدف لمسی ۴۴px، safe-area، تست رگرسیون بصری Playwright در 360×800، 390×844، 412×915 | `styles/tokens.css` + اسکریپت snapshot در CI |
| **1. پوسته و ناوبری** | هدر جمع‌وجور با سوییچر پروژه/گفتگو، نوار پایین با badge، More به‌شکل لیست گروه‌بندی‌شده با جست‌وجو، یک کامپوننت **Sheet** واحد (دستگیره، snap، swipe، Back، focus trap) | همهٔ شیت‌ها یکدست |
| **2. Chat و Composer** | composer جدید، کارت‌های پیام و tool call تاشو، کارت تأیید (approval) با دکمه‌های بزرگ، رفتار کیبورد، رفع B2 | جریان اصلی روان |
| **3. Terminal و Files** | نوار کلید قابل اسکرول (B8)، ردیف‌های ۴۸px فایل، breadcrumb، دکمهٔ اقدام شناور | |
| **4. پایش** | Plan، Execution، Events، Logs، Usage، System: کارت‌ها، فیلتر chip، رفع B4، B6، B7 | |
| **5. پیکربندی** | هاب تنظیمات (Settings، LLM، MCP، Skills، Agents)، Schedules، Templates، Preview؛ رفع B1، B5، B9 | |
| **6. صفحهٔ خانه** | ویجت‌ها، چت مستقیم، پروژه‌ها، empty stateها | |
| **7. تکمیل** | افقی/تبلت/دسکتاپ، تم تیره، RTL، دسترس‌پذیری WCAG AA، کارایی | |

## ۴. برای اجرای واقعی و تست همهٔ بخش‌ها چه لازم است

| مورد | چرا | وضعیت |
|---|---|---|
| دسترسی مخزن و برنچ | ساخت برنچ و PR | ✅ دارم |
| اجرای محلی سرور + Playwright | تست و عکس‌برداری | ✅ آماده |
| **endpoint واقعی مدل** (Base URL، API key، نام مدل) | بدون آن Chat، Execution، Plan، Approval، Discussion، Review، Usage و model pickerها فقط حالت خالی یا خطا نشان می‌دهند | ❌ لازم (از طریق فرم امن، نه در چت) |
| یک پروژهٔ git نمونه | تست Changes، Review، Files، History | می‌توانم خودم بسازم |
| دستگاه هدف و حداقل عرض | مثلاً Galaxy A26 (حدود 412×915) و حداقل 360 | تأیید شما |
| زبان و جهت UI | انگلیسی LTR یا فارسی RTL | تأیید شما |
| جهت برند | حفظ لوگو و گرادیان آبی-بنفش فعلی یا هویت تازه | تأیید شما |
| (اختیاری) آدرس سرور production | تست روی دیتای واقعی، با ورود امن | اختیاری |
