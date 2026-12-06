# فاز ۱: صفحهٔ اول (Home، Chat، Projects، شیت گفتگو)

این چهار بخش **mockup نهایی** دارند: `mockups/light-home.png`، `light-chat.png`، `light-projects.png`، `light-sheet.png` و نسخهٔ تیره. mockup مرجع بصری است؛ جزئیات فایل‌به‌فایل در `IMPLEMENTATION.md` بخش ۶. بازگشت به [پلن اصلی](../EXECUTION-PLAN.md).

---

### F1-1 · پوسته و هدر صفحهٔ اول (عکس 01 تا 03)
- **توضیح:** اولین چیزی که کاربر می‌بیند.
- **مشکل:** «Theme · System» به‌شکل دکمهٔ بزرگ در هدر؛ «Open console» دو بار (هدر و اولین کارت Projects)؛ ترتیب تب‌ها Chat · Home · Projects.
- **علت/محل:** `web/public/home.html`، `home/home.js`، `styles/home.css` (480 خط).
- **راه‌حل:** App bar (P1): لوگو، جست‌وجو، اعلان، آواتار؛ تم و Open console و خروج در شیت آواتار. تب‌ها **Home · Chat · Projects**، کپسول فعال، blur، safe-area.
- **پیاده‌سازی:** `styles/home/home-shell.css`، `ui/sheet.js` برای شیت آواتار؛ موقعیت اسکرول هر تب در `Map`؛ تعویض تب با `motion.transition()`.
- **معیار پذیرش:** مطابقت با mockup در 390×844 (اختلاف snapshot فقط جزئی)؛ «Open console» یک بار؛ هر عنصر ≥44px؛ حذف `styles/home.css`.

### F1-2 · Home (عکس 01 و home-with-data) · B11، B12
- **مشکل:** فقط ویجت یا «NO WIDGETS YET»؛ بدون خوش‌آمد، وضعیت یا اقدام سریع؛ مسیر فایل ویجت‌ها با فونت mono؛ سطل حذف همیشه دیده می‌شود؛ ویجت‌های نمونه روی نصب تازه ساخته نمی‌شوند (B11)؛ حذف با `confirm()` (B12).
- **علت/محل:** B11: `agent/dashboard/WidgetStore.js` در `seedOnce` فقط وقتی کپی می‌کند که پوشهٔ والد نبوده، و سرور آن را زودتر می‌سازد. B12: `home/widgets.js:173`.
- **راه‌حل (مطابق mockup):** خوش‌آمد با تاریخ (`Intl.DateTimeFormat`)؛ نوار وضعیت (سلامت، مدل اصلی، اجراهای فعال)؛ چهار اقدام سریع (New task با گرادیان، Quick chat، New project، Terminal)؛ کارت «ادامه» با پیشرفت plan؛ ویجت‌های فشرده 168×132 در اسکرول افقی؛ حذف فقط در حالت Edit با toast و Undo؛ مسیر فایل به Settings.
- **پیاده‌سازی:** `home/dashboard.js` جدید؛ داده از `/api/health`، `/api/chats/models`، `/api/conversations`، `/api/interrupted`، `/api/dashboard`. B11: شرط «خود پوشهٔ widgets وجود ندارد یا خالی است و فایل نشانهٔ seed نیست» + فایل `.seeded`.
- **معیار پذیرش:** روی data root تازه دو ویجت Weather و Bitcoin دیده می‌شوند (تست واحد در `test/`)؛ حذف ویجت → toast با Undo که آن را برمی‌گرداند؛ کارت «ادامه» وقتی کاری نیست پنهان است؛ وقتی مدل تنظیم نشده، نوار وضعیت بنر P8 «یک مدل وصل کنید» با لینک به LLM settings نشان می‌دهد؛ مطابقت با mockup.

### F1-3 · Chat صفحهٔ اول (عکس 02)
- **مشکل:** انتخاب گفتگو `<select>` بومی؛ textarea نصف‌عرض با دستگیرهٔ resize؛ انتخاب مدل، پیوست و ارسال سه کنترل با ارتفاع متفاوت؛ empty state فقط متن فنی؛ دکمهٔ حذف 30×30 کنار «+».
- **علت/محل:** `home/chat.js`.
- **راه‌حل (مطابق mockup):** عنوان گفتگو وسط app bar با ▾ → شیت گفتگو (F1-5)؛ پیام کاربر حباب گرادیانی، پاسخ مدل تمام‌عرض؛ کد با Copy؛ اقدام‌های زیر پاسخ (Copy، Retry)؛ composer شناور (textarea خودبزرگ‌شونده ۱ تا ۶ خط، «+»، چیپ مدل که شیت مدل باز می‌کند، ارسال گرد)؛ سه chip پیشنهادی در empty state.
- **پیاده‌سازی:** تقسیم به `home/chat-view.js`، `chat-composer.js`، `chat-sheet.js`؛ `ui/viewport.js` برای کیبورد؛ ارسال optimistic؛ نشانگر تایپ؛ دکمهٔ «پرش به آخر».
- **معیار پذیرش:** با کیبورد باز، composer دقیقاً بالای کیبورد و آخرین پیام دیده می‌شود؛ پیام در <100ms در فهرست ظاهر می‌شود؛ خطای ارسال پیام را با Retry درون‌خطی نگه می‌دارد؛ هیچ `<select>` بومی؛ مطابقت با mockup روشن و تیره.

### F1-4 · Projects صفحهٔ اول (عکس 03)
- **مشکل:** فقط فهرست نام و «No projects yet. Add one from the console»؛ وضعیت، برنچ، پیشرفت، جست‌وجو و ساخت پروژه ندارد.
- **علت/محل:** `home/home.js`؛ `GET /api/projects` فقط رکورد رجیستری می‌دهد.
- **راه‌حل (مطابق mockup):** عنوان بزرگ، جست‌وجو، چیپ‌های All/Running/Waiting/Recent با شمارنده، کارت پروژه (آواتار رنگی از hash نام، badge وضعیت، برنچ، زمان نسبی، نوار پیشرفت)، FAB «New project» → شیت C3-10.
- **پیاده‌سازی:** `home/projects.js`؛ سمت سرور در `web/server/routes/projects.js` فیلد خلاصهٔ `{busy, pendingApprovals, branch, updatedAt, planDone, planTotal}`.
- **معیار پذیرش:** پروژهٔ در حال اجرا با badge سبز و نوار پیشرفت و پروژهٔ منتظر تأیید با badge نارنجی دیده می‌شود؛ ساخت پروژه بدون رفتن به کنسول؛ empty state P7 با دکمهٔ «New project»؛ تست API برای فیلد خلاصه؛ مطابقت با mockup.

### F1-5 · شیت گفتگو (mockup sheet؛ استفاده در صفحهٔ اول و کنسول)
- **مشکل:** فهرست گفتگو در کنسول (عکس 20) فقط یک ردیف با دکمهٔ قرمز Delete همیشه‌پیدا و تاریخ `05/12/2026, 20:22:23`.
- **راه‌حل (مطابق mockup):** دستگیره، عنوان + «New»، جست‌وجو، گروه Pinned/Today/Yesterday/Older، ردیف 60px با پیش‌نمایش آخرین پیام و زمان نسبی، swipe-left برای حذف با Undo، long-press برای Pin/Rename.
- **پیاده‌سازی:** `ui/conversation-sheet.js` مشترک؛ `app/conversations-controller.js` و `home/chat-sheet.js` از آن استفاده می‌کنند.
- **معیار پذیرش:** یک کامپوننت در هر دو جا؛ حذف بدون دیالوگ و با Undo؛ جست‌وجو روی عنوان و متن آخرین پیام؛ Back اندروید شیت را می‌بندد؛ مطابقت با mockup.

### معیار پذیرش کلی فاز ۱
- snapshotهای سه تب و شیت در 390×844 روشن و تیره با mockup مطابق‌اند (اختلاف فقط در داده).
- ممیزی F0-5 روی ۴ صفحه بدون خطا؛ B11 و B12 بسته؛ `lint` و `test:ui` سبز.
- ویدیوی کوتاه Playwright (`recordVideo`) از: باز کردن Home → New task → ارسال → شیت گفتگو → Projects.
