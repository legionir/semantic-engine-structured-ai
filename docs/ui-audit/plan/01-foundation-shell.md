# فاز ۰ (پایه) و فاز ۲ (پوسته و ناوبری)

قالب هر تسک: **توضیح** · **مشکل** · **علت/محل** · **راه‌حل** · **پیاده‌سازی** · **معیار پذیرش**.
بازگشت به [پلن اصلی](../EXECUTION-PLAN.md).

---

## فاز ۰: پایه

### F0-1 · لایهٔ توکن طراحی
- **توضیح:** همهٔ رنگ، فاصله، تایپ، گوشه، سایه و حرکت از یک فایل بیاید تا ۲۸ صفحهٔ بدون mockup خودبه‌خود هم‌زبان mockupها شوند.
- **مشکل:** مقادیر پراکنده در `app.css`، `theme-light.css`، `dialogs.css` (1108 خط) و `panels.css`؛ ۱۳۱ قاعده فونت ≤11px؛ تم روشن با override تکه‌ای (ریشهٔ B1).
- **علت/محل:** `web/public/styles/*.css`، نبود منبع واحد.
- **راه‌حل:** `styles/tokens.css` با مقادیر بخش ۳ `IMPLEMENTATION.md` (روشن و تیره با `data-theme`) + alias برای متغیرهای قدیمی تا کد فعلی نشکند.
- **پیاده‌سازی:** ساخت `tokens.css` و `base.css`؛ لینک در `index.html` و `home.html` قبل از `app.css`؛ `grep -o 'var(--[a-z0-9-]*' | sort -u` برای فهرست alias؛ جایگزینی همهٔ `font-size` زیر 12px با `var(--fs-xs)`؛ تقسیم `dialogs.css` و `panels.css` به فایل‌های زیر ۵۰۰ خط.
- **معیار پذیرش:** هیچ مقدار رنگ hex خارج از `tokens.css` در فایل‌های جدید؛ `grep` صفر `font-size` زیر 12px؛ snapshot کنسول جز فونت و اندازهٔ حداقل متن تغییری ندارد؛ هر فایل CSS زیر ۵۰۰ خط.

### F0-2 · bundle فونت‌ها (B10)
- **توضیح:** فونت یکسان روی همهٔ دستگاه‌ها.
- **مشکل:** `Plus Jakarta Sans` و `JetBrains Mono` در CSS نام برده شده ولی فایلشان نیست؛ هر دستگاه فونت دیگری نشان می‌دهد.
- **علت/محل:** `app.css:55-56`؛ فقط فونت ترمینال `@font-face` دارد.
- **راه‌حل:** self-host در `vendor/fonts/` (OFL): Plus Jakarta Sans 400/500/600/700/800، JetBrains Mono 400/700، Vazirmatn 400/500/700؛ `font-display: swap`؛ preload فقط 400 و 700.
- **پیاده‌سازی:** کپی از `@fontsource`؛ `@font-face` در `base.css`؛ به‌روزرسانی `vendor/LICENSES.md`.
- **معیار پذیرش:** در DevTools › Rendered fonts فقط همین سه خانواده؛ CSP `font-src 'self'` بدون خطا؛ حجم کل فونت‌های preload‌شده زیر 120KB.

### F0-3 · کامپوننت‌های مشترک `web/public/ui/`
- **توضیح:** الگوهای P1 تا P11 پلن اصلی به‌صورت ماژول ES بدون build.
- **مشکل:** هر پنل شیت، دکمه و empty state خودش را می‌سازد؛ رفتارها ناهمسان (B9، شیت‌های بی‌دستگیره، `confirm()` در B12).
- **راه‌حل و پیاده‌سازی:**
  - `icon.js` + `vendor/icons.js` (حدود ۴۰ آیکون lucide، ISC)
  - `sheet.js`: snap نیمه/تمام، swipe-down با Pointer Events، `history.pushState` برای Back اندروید، focus trap، `inert` پس‌زمینه، فقط transform/opacity
  - `toast.js`: صف، Undo، `aria-live="polite"`، tone (ok/warn/error)
  - `list-row.js`، `empty-state.js`، `banner.js`، `segmented.js` (P6 با scroll-snap و fade)، `field.js` (P10)، `status-chip.js` (P11)
  - `pressable.js` (scale .97 در 120ms)، `motion.js` (View Transitions با fallback)، `haptics.js` (قابل خاموش)
  - CSS هر کدام در `styles/ui/<name>.css`
- **معیار پذیرش:** تست واحد در `test/ui/` برای sheet (باز/بستن با Back و Escape، focus trap)، toast (Undo فراخوانی callback)، segmented (برچسب کامل بدون ellipsis در 360px)؛ هیچ `confirm(`، `alert(` یا `prompt(` در `web/public` باقی نمی‌ماند (بعد از فاز ۶).

### F0-4 · قاعدهٔ «هرگز برچسب بریده» (پایهٔ B7)
- **مشکل:** Effort (`inhe…`، `med…`)، Usage (`30 d…`)، Agents (`Discussion …`)، placeholderهای Logs/Events/Review بریده‌اند.
- **راه‌حل:** همهٔ segmented controlها از `ui/segmented.js`؛ برچسب کوتاه موبایل (`aria-label` کامل) یا اسکرول افقی؛ placeholder کوتاه و توضیح کامل به‌صورت متن کمکی.
- **معیار پذیرش:** ممیزی F0-5 قاعدهٔ «text-overflow فعال با scrollWidth > clientWidth» را بررسی می‌کند و در همهٔ ۴۰ صفحه صفر مورد دارد.

### F0-5 · ممیزی خودکار و رگرسیون بصری در CI
- **توضیح:** معیارهای پذیرش همهٔ تسک‌ها با ماشین سنجیده شوند.
- **مشکل:** `_audit.json` نشان داد ۸ تا ۱۵ هدف لمسی کوچک و ۳ تا ۲۹ متن ریز در هر صفحه؛ این بدون CI دوباره برمی‌گردد.
- **پیاده‌سازی:** انتقال `docs/ui-audit/tools/capture-mobile.js` به `ci/visual/`؛ اجرای همهٔ ۳۲ مسیر در 360×800، 390×844، 412×915، روشن و تیره؛ قواعد: overflow افقی، هدف لمسی زیر 44px، متن زیر 12px، متن بریده، خطای console، کنتراست (axe-core)؛ snapshot با آستانهٔ 0.1٪؛ گزارش JSON + HTML.
- **معیار پذیرش:** `npm run test:visual` روی main فعلی گزارش baseline می‌سازد؛ در هر PR فاز، صفحات آن فاز با صفر خطا عبور می‌کنند؛ زمان اجرا زیر ۵ دقیقه.

### F0-6 · پرچم `ui-next`
- **راه‌حل:** `?ui=next` (در `localStorage`) کلاس `ui-next` روی `<html>`؛ استایل‌های جدید زیر این کلاس تا merge فازها کاربران فعلی را نشکند.
- **معیار پذیرش:** بدون پرچم، snapshotها با baseline برابرند؛ با پرچم، طرح جدید؛ حذف پرچم در فاز ۷.

---

## فاز ۲: پوسته و ناوبری کنسول

### S2-1 · App bar کنسول (عکس 10 تا 39، همهٔ صفحات کنسول)
- **مشکل:** هدر فقط لوگو + چیپ `ok` (53×22) + چیپ `IDLE`؛ نام پروژه دیده نمی‌شود؛ ردیف «CONVERSATION · New conversation» یک ردیف کامل می‌گیرد و قابل لمس نیست.
- **طرح پیشنهادی (بدون mockup):** ردیف واحد 56px: چپ لوگو کوچک؛ وسط دو خط «نام پروژه ▾» (13/600 کم‌رنگ) و «عنوان گفتگو ▾» (15/700)؛ راست یک `status-chip` ترکیبی (نقطهٔ رنگی + `Idle`/`Running 2/7`/`Waiting`). لمس عنوان → شیت گفتگوها (F1-5)، لمس پروژه → شیت پروژه، لمس چیپ → شیت وضعیت (سلامت، مدل، sandbox، اجراهای فعال).
- **پیاده‌سازی:** `index.html`، `app/conversation-tabs-view.js`، `app/health-controller.js`، `styles/ui/appbar.css`؛ حذف ردیف CONVERSATION.
- **معیار پذیرش:** هدر یک ردیف و حداکثر 56px + safe-area؛ هر عنصر لمسی ≥44px؛ نام پروژه و گفتگو همیشه دیده می‌شود (ellipsis فقط وسط نام طولانی با title کامل)؛ mockup روشن/تیره تأیید شده.

### S2-2 · نوار پایین کنسول (U6، U11)
- **مشکل:** پنج تب Terminal · Files · Chat · Projects · More؛ Chat وسط ولی همه هم‌وزن؛ Plan/Execution/Logs که هنگام اجرا مهم‌ترین‌اند فقط زیر More هستند (اسکریپت تست هم پیدایشان نکرد).
- **راه‌حل:** ترتیب **Chat · Files · Terminal · Run · More**. تب **Run** جدید = هاب پایش (Plan، Execution، Events، Logs به‌صورت segmented بالای صفحه) با badge «۳/۷» یا نقطهٔ قرمز هنگام خطا. Projects به سوییچر هدر (S2-1) و Home منتقل می‌شود.
- **پیاده‌سازی:** `app/mobile-tabs.js`، `app/panels-controller.js`، `styles/ui/tabbar.css`؛ `data-testid` پایدار برای هر تب (برای اسکریپت‌های تست و U11).
- **معیار پذیرش:** از صفحهٔ چتِ در حال اجرا، Plan و Logs با یک لمس باز می‌شوند؛ badge پیشرفت با هر `plan_update` به‌روز می‌شود؛ Playwright با `getByTestId('tab-run')` همهٔ زیرصفحه‌ها را عکس می‌گیرد؛ حفظ اسکرول هر تب.

### S2-3 · More hub (عکس 14)
- **مشکل:** ۲۰ دکمهٔ هم‌وزن در شبکهٔ دوستونی، متن ریز (۱۲ مورد)، بدون جست‌وجو؛ اولویت ندارد.
- **طرح پیشنهادی (مشتق از mockup sheet):** Sheet تمام‌صفحه با: جست‌وجوی sticky بالا؛ کارت پروژهٔ فعال (نام، مسیر کوتاه، دو اقدام New conversation / New project)؛ سه گروه با `list-row` 56px و آیکون رنگی: **کار** (Commands، History، Discussion، Templates، Processes، Preview، Schedules)، **پایش** (Usage، System، Notifications؛ بقیه در تب Run)، **پیکربندی** (Settings که LLM، MCP، Skills، Agents را در خود دارد). هر ردیف زیرعنوان یک‌خطی و متای زنده دارد (مثلاً «۲ در حال اجرا»، «۰ سرور»).
- **پیاده‌سازی:** `app/panels-controller.js`، `ui/list-row.js`، `ui/sheet.js`.
- **معیار پذیرش:** ≤ ۱۲ ردیف سطح اول؛ جست‌وجو با تایپ ۲ حرف فیلتر می‌کند و نتیجهٔ زیرصفحه‌های Settings را هم می‌آورد؛ swipe-down و Back می‌بندند؛ mockup تأیید شده.

### S2-4 · اتصال و stream (B4)
- **مشکل:** بعد از چند reload سریع، stream جواب 429 می‌گیرد؛ چیپ روی «reconnecting» می‌ماند، عنوان گفتگو خالی می‌شود، در Events چیپ «ok» نارنجی است.
- **علت/محل:** `app/stream-controller.js`، `app/health-controller.js`؛ retry بدون jitter و رنگ چیپ از دو منبع.
- **راه‌حل:** backoff نمایی با jitter (1، 2، 4، 8 تا سقف 30 ثانیه) و احترام به `Retry-After`؛ وضعیت اتصال جدا از وضعیت سلامت؛ بنر P8 آرام «در حال اتصال دوباره…» زیر هدر بعد از ۳ ثانیه قطعی؛ عنوان گفتگو از cache محلی نگه داشته می‌شود.
- **معیار پذیرش:** تست: ۱۰ reload پشت‌سرهم → هیچ حلقهٔ 429 و بعد از رفع، اتصال در ≤30s برمی‌گردد؛ چیپ هرگز «ok» نارنجی نیست؛ عنوان خالی نمی‌شود.

### S2-5 · ورود، آفلاین و خطای کلی (بدون عکس)
- **توضیح:** صفحاتی که در اسکرین‌شات نیستند ولی کاربر موبایل حتماً می‌بیند.
- **طرح پیشنهادی:** صفحهٔ توکن: لوگو، یک فیلد 48px با نمایش/پنهان، دکمهٔ اصلی 56px، پیام خطای درون‌خطی؛ آفلاین: P7 با دکمهٔ «تلاش دوباره»؛ 401: بازگشت به صفحهٔ توکن با toast.
- **پیاده‌سازی:** `app/auth-transport.js`، `app/logout-controller.js`.
- **معیار پذیرش:** حالت‌ها در تست Playwright با `route.abort()` و پاسخ 401 بازتولید و عکس گرفته می‌شوند؛ mockup تأیید شده.

### S2-6 · رفتار کیبورد و safe-area سراسری
- **راه‌حل:** یک helper در `ui/viewport.js` که `--kb-inset` را از `visualViewport` می‌سازد؛ composer، شیت‌های دارای فرم و Terminal از آن استفاده می‌کنند.
- **معیار پذیرش:** روی Chrome اندروید واقعی: باز شدن کیبورد هیچ فیلد فعالی را نمی‌پوشاند؛ nav پایین هنگام کیبورد پنهان می‌شود؛ بدون پرش صفحه.
