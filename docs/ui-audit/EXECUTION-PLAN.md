# پلن اجرایی کامل: UI موبایل، UX روان و رفع همهٔ یافته‌ها

وضعیت: پیش‌نویس برای تأیید · برنچ `ui/mobile-portrait-audit` · تاریخ: ۱۶ آذر ۱۴۰۵
اولویت: **موبایل عمودی** (مرجع 390×844، حداقل 360×800، هدف Galaxy A26 حدود 412×915)

این سند نقشهٔ کل کار است. جزئیات هر تسک (توضیح، مشکل، علت و محل در کد، راه‌حل، پیاده‌سازی، معیار پذیرش) در فایل‌های `plan/` آمده تا هر فایل زیر سقف ۵۰۰ خط بماند.

| فایل | محتوا |
|---|---|
| [`plan/01-foundation-shell.md`](plan/01-foundation-shell.md) | فاز ۰ پایه (توکن، فونت، کامپوننت‌ها، ممیزی خودکار) و فاز ۲ پوسته و ناوبری کنسول |
| [`plan/02-first-page.md`](plan/02-first-page.md) | فاز ۱ صفحهٔ اول: Home، Chat، Projects، شیت گفتگوها (**دارای mockup نهایی**) |
| [`plan/03-chat-console.md`](plan/03-chat-console.md) | فاز ۳ چت کنسول: پیام‌ها، composer، Options، Command palette، Changes، Review، تأیید، وضعیت اجرا، New conversation، New project، History، Discussion |
| [`plan/04-workspace-monitor.md`](plan/04-workspace-monitor.md) | فاز ۴ و ۵: Terminal، Files، Projects کنسول، Processes، Preview، Schedules، Templates، Plan، Execution، Events، Logs، Usage، System، Notify |
| [`plan/05-configure.md`](plan/05-configure.md) | فاز ۶ پیکربندی: Settings، LLM settings، MCP، Skills، Agents |
| [`plan/06-runtime-fixes.md`](plan/06-runtime-fixes.md) | فاز R: رفع همهٔ یافته‌های سیستمی R1 تا R44 از تست واقعی |
| [`plan/07-qa-rollout.md`](plan/07-qa-rollout.md) | فاز ۷: تکمیل، دسترس‌پذیری، RTL، کارایی، تست دستگاه، انتشار تدریجی |

منابع: [`README.md`](README.md) (ممیزی، B1 تا B12)، [`IMPLEMENTATION.md`](IMPLEMENTATION.md) (توکن‌ها و ساختار فایل)، [`../real-test/FINDINGS.md`](../real-test/FINDINGS.md) (R1 تا R44، U1 تا U11)، `screenshots/` (۴۰ عکس روشن، ۲۰ تیره)، `mockups/`.

---

## ۱. اصل کار: صفحه‌هایی که mockup ندارند

فقط چهار صفحه طرح نهایی دارند: **Home، Chat، Projects و شیت گفتگو** (روشن و تیره). بقیهٔ ۲۸ صفحه و بخش که در اسکرین‌شات‌ها دیده می‌شوند با این قاعده پوشش داده می‌شوند:

1. **همان زبان طراحی:** همان توکن‌ها (`styles/tokens.css`) و همان ۹ الگوی پایه (بخش ۲). هیچ صفحه‌ای استایل اختصاصی بیرون از این الگوها نمی‌سازد مگر در سند ثبت شده باشد.
2. **طرح پیشنهادی مکتوب در همین پلن:** برای هر صفحه بخشی به نام «طرح پیشنهادی» آمده که چیدمان را از بالا به پایین، کامپوننت هر بخش، اقدام اصلی و حالت‌های خالی/بارگذاری/خطا را تعیین می‌کند.
3. **mockup پیش از کد (گیت بازبینی):** اولین گام هر تسک بدون mockup، ساختن یک PNG روشن و تیره با همان ابزار `mockups/source/build.js` است (`mockups/<screen>-light.png`). کد آن صفحه فقط بعد از تأیید شما شروع می‌شود. این گیت در معیار پذیرش هر تسک تکرار شده.
4. **قبل/بعد:** هر تسک عکس قبل (از `screenshots/light`) و بعد را در `docs/ui-audit/after/` می‌گذارد.

## ۲. الگوهای پایهٔ مشترک (برای همهٔ صفحات)

| الگو | کاربرد | تعریف کوتاه |
|---|---|---|
| **P1 App bar** | همهٔ صفحات | 56px، لوگو یا Back، عنوان، حداکثر دو آیکون اقدام؛ عنوان بزرگ 28px که با اسکرول به 17px جمع می‌شود |
| **P2 Bottom nav** | پوسته | حداکثر ۵ تب، کپسول فعال، blur، `safe-area-inset-bottom`، badge عددی |
| **P3 Sheet** | همهٔ پنل‌های More و مودال‌ها | دستگیره، عنوان + زیرعنوان + یک اقدام، snap نیمه/تمام، swipe-down، Back اندروید، focus trap؛ دکمه‌های پایین sticky |
| **P4 List row** | فهرست‌ها | 56 تا 60px: آیکون، عنوان، زیرعنوان، متا، chevron یا سوییچ؛ swipe-action اختیاری |
| **P5 Card** | آمار، پروژه، ویجت | گوشهٔ 20، سایهٔ sh-1، عنوان 13/600 کم‌رنگ + عدد 22/700 |
| **P6 Segmented / Chip scroller** | فیلترها و تب‌های داخلی | اسکرول افقی با scroll-snap و fade لبه؛ هرگز برچسب بریده (B7) |
| **P7 Empty state** | هر فهرست خالی | آیکون 40px، تیتر یک‌خطی، توضیح دوخطی، یک دکمهٔ اصلی |
| **P8 Banner** | خطای قابل اقدام، هشدار | یک بنر در بالای صفحه با رنگ soft و دکمهٔ اقدام (Retry، تنظیم)؛ هرگز تکرار در هر فیلد (B5) |
| **P9 Toast + Undo** | نتیجهٔ کار، حذف | پایین بالای nav، ۴ ثانیه، `aria-live`؛ جایگزین `confirm()` و کارت خطای جعلی (B2، B12) |
| **P10 Form field** | فرم‌ها و تنظیمات | برچسب 13/600، کمک 12/400، ورودی 48px گوشهٔ 14، خطای درون‌خطی زیر فیلد |
| **P11 Status chip** | وضعیت اجرا و سلامت | یک منبع حقیقت، رنگ = وضعیت (ok سبز، warn نارنجی، error قرمز، idle خاکستری)، لمس → جزئیات |

قواعد حرکت، لمس، کیبورد و اتصال همان بخش «UX نرم و روان» در `README.md` (۹ قاعده) است و برای همهٔ صفحات اجباری است.

## ۳. فازها و ترتیب

| فاز | عنوان | وابستگی | PR |
|---|---|---|---|
| R-a | اصلاحات حیاتی runtime (R34، R27، R1–R3، R26 حالت native) | — | ۱ PR سمت agent |
| ۰ | پایه: توکن، فونت، کامپوننت، ممیزی CI | — | ۱ PR |
| ۱ | صفحهٔ اول (mockup دارد) | ۰ | ۱ PR |
| ۲ | پوسته و ناوبری کنسول، More hub | ۰ | ۱ PR |
| ۳ | چت کنسول و جریان اجرا | ۲، R-a | ۱ PR |
| ۴ | Terminal، Files، Projects، Processes، Preview | ۲ | ۱ PR |
| ۵ | پایش: Plan، Execution، Events، Logs، Usage، System، Notify | ۲ | ۱ PR |
| ۶ | پیکربندی: Settings، LLM، MCP، Skills، Agents، Schedules، Templates | ۲ | ۱ PR |
| R-b | بقیهٔ runtime (هزینه، لاگ، usage، ابزارها) | R-a | ۱ تا ۲ PR |
| ۷ | تکمیل، RTL، دسترس‌پذیری، کارایی، انتشار | همه | ۱ PR |

فاز R-a موازی با فاز ۰ اجرا می‌شود چون فایل‌های مشترک ندارند. هر PR به‌صورت draft باز می‌شود و فقط بعد از توافق ready می‌شود.

## ۴. ماتریس پوشش صفحات (همهٔ اسکرین‌شات‌ها)

| عکس | صفحه/بخش | mockup | تسک |
|---|---|---|---|
| 01 | Home (ویجت‌ها) | ✅ light/dark-home | F1-1، F1-2 |
| 02 | Home › Chat | ✅ light/dark-chat | F1-3 |
| 03 | Home › Projects | ✅ light/dark-projects | F1-4 |
| — | شیت گفتگوها | ✅ light/dark-sheet | F1-5 |
| 10 | کنسول › Chat | ➖ از mockup Chat مشتق | C3-1، C3-2 |
| 11 | Terminal | ❌ | W4-1 |
| 12 | Files | ❌ | W4-2 |
| 13 | کنسول › Projects | ➖ از mockup Projects | W4-3 |
| 14 | شیت More | ➖ از mockup sheet | S2-3 |
| 15 | Composer › Options | ❌ | C3-3 |
| 16 | Command palette | ❌ | C3-4 |
| 17 | Changes | ❌ | C3-5 |
| 18 | Review | ❌ | C3-6 |
| 20 | New conversation / فهرست گفتگو | ➖ از mockup sheet | C3-9 |
| 21 | New project | ❌ | C3-10 |
| 22 | History | ❌ | C3-11 |
| 23 | Discussion | ❌ | C3-12 |
| 24 | Templates | ❌ | W4-6 |
| 25 | Processes | ❌ | W4-4 |
| 26 | Preview | ❌ | W4-5 |
| 27 | Schedules | ❌ | W4-7 |
| 28 | Plan | ❌ | M5-1 |
| 29 | Execution | ❌ | M5-2 |
| 30 | Events | ❌ | M5-3 |
| 31 | Logs | ❌ | M5-4 |
| 32 | Usage | ❌ | M5-5 |
| 33 | System | ❌ | M5-6 |
| 34 | Settings | ❌ | G6-1 |
| 35 | LLM settings | ❌ | G6-2 |
| 36 | MCP | ❌ | G6-3 |
| 37 | Skills | ❌ | G6-4 |
| 38 | Agents | ❌ | G6-5 |
| 39 | Notify | ❌ | M5-7 |
| — | کارت تأیید (approval)، کارت خطا/لغو، نوار وضعیت اجرا (از تست واقعی) | ❌ | C3-7، C3-8 |
| — | صفحهٔ ورود/توکن و آفلاین | ❌ | S2-5 |

❌ = بدون mockup: گیت «mockup پیش از کد» (بخش ۱) اجباری است. ➖ = مشتق از mockup موجود؛ mockup کوچک فقط برای بخش‌های تازه.

## ۵. ماتریس ردیابی یافته‌ها → تسک

| یافته | تسک |
|---|---|
| B1 دکمهٔ نامرئی New job | W4-7 |
| B2 کارت FAILED برای نوتیفیکیشن | M5-7 |
| B3 «not a git repository» قرمز | C3-5، RT-23 |
| B4 429 و reconnecting | S2-4 |
| B5 «Could not load models» تکراری | C3-3، G6-2 |
| B6 دیسک 1048571 GB | M5-6 |
| B7 برچسب‌های بریده | F0-4 (P6)، C3-3، M5-5، G6-5 |
| B8 سرریز کلیدهای ترمینال و تب MCP | W4-1، G6-3 |
| B9 Agents بدون دکمهٔ بستن | G6-5 |
| B10 فونت bundle نشده | F0-2 |
| B11 ویجت نمونه ساخته نمی‌شود | F1-2 |
| B12 `confirm()` بومی | F0-3، F1-2 |
| U1، U10 زمان UTC | Q7-3 |
| U2 هدر Execution بریده | M5-2 |
| U3 کارت GIT و degraded بی‌توضیح | C3-8، M5-6 |
| U4 خطا بدون Retry | C3-8 |
| U5 مدل‌ها بعد از افزودن پروایدر | G6-2 |
| U6، U11 Agents/Monitor/Logs دور از دسترس | S2-2، C3-8 |
| U7 وضعیت متناقض STOPPED/FAILED | C3-8، RT-18 |
| U8 اسپینر ارسال بعد از لغو | C3-2 |
| U9 Thinking بریده | C3-1 |
| R1–R44 | `plan/06-runtime-fixes.md` جدول اول آن فایل (هر R به یک تسک RT-*) |

## ۶. تعریف «تمام‌شده» برای هر تسک

- معیارهای پذیرش همان تسک برقرار است و در PR با عکس یا خروجی تست نشان داده شده.
- برای صفحهٔ بدون mockup: mockup روشن و تیره تأیید شده و پیاده‌سازی با آن مطابقت دارد.
- `npm run lint` و `npm run test:ui` سبز؛ تست‌های واحد جدید برای منطق تازه؛ هیچ فایلی بالای ۵۰۰ خط.
- ممیزی خودکار (F0-5) روی آن صفحه: صفر overflow افقی، صفر هدف لمسی زیر 44px، صفر متن زیر 12px، صفر خطای console.
- در 360، 390 و 412 عرض، روشن و تیره، snapshot ثبت شده.
- بدون secret، بدون `.env`، بدون `style=""` درون‌خطی (CSP).

## ۷. تصمیم‌های باز (قبل از شروع لازم)

| تصمیم | پیش‌فرض پیشنهادی |
|---|---|
| دستگاه هدف و حداقل عرض | Galaxy A26 (412×915)، حداقل 360 |
| زبان UI | انگلیسی LTR در فاز ۱ تا ۶، زیرساخت RTL و فارسی در فاز ۷ |
| هویت برند | حفظ لوگو و گرادیان آبی-بنفش |
| ترتیب | R-a و ۰ هم‌زمان، بعد ۱ |
| PR | یک draft برای هر فاز |
