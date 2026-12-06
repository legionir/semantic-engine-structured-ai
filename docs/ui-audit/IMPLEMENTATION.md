# راهنمای پیاده‌سازی قالب جدید (موبایل عمودی اول)

این سند می‌گوید طرح‌های `mockups/` دقیقاً چطور و در کدام فایل‌ها پیاده می‌شوند. ترتیب کار همان فازهای `README.md` است؛ این‌جا جزئیات فاز 0 و 1 کامل آمده و بقیهٔ فازها همین الگو را دنبال می‌کنند.

---

## 1. محدودیت‌هایی که طرح باید در آن‌ها بنشیند

| محدودیت | پیامد برای پیاده‌سازی |
|---|---|
| بدون build step (Preact + htm از `vendor/`) | کامپوننت‌ها ماژول ES ساده‌اند؛ CSS فایل‌های جدا با `<link>`؛ هیچ Tailwind/Sass/bundler |
| CSP: `style-src 'self'`، `font-src 'self'` | بدون `style=""` و `<style>` درون‌خطی (جز از مسیر `app/csp-style-bridge.js`)؛ فونت‌ها و آیکون‌ها self-host در `vendor/` |
| `ci/check-file-size.js`: هر فایل زیر 500 خط | CSS به فایل‌های کوچک کامپوننتی شکسته می‌شود؛ `dialogs.css` (1108 خط) و `panels.css` (736) باید تقسیم شوند |
| کنسول و صفحهٔ اول هر دو از `app.css` و `theme-light.css` استفاده می‌کنند | توکن‌های جدید با alias برای متغیرهای قدیمی می‌آیند تا کنسول تا فاز 2 نشکند |

---

## 2. ساختار فایل‌های جدید

```
web/public/
  vendor/fonts/
    plus-jakarta-sans-{400,500,600,700,800}.woff2   ← جدید (OFL، از @fontsource)
    vazirmatn-{400,500,700}.woff2                    ← جدید (OFL، برای فارسی)
    jetbrains-mono-{400,700}.woff2                   ← موجود
  vendor/icons.js                                    ← جدید: ~35 آیکون lucide (ISC) به‌صورت رشتهٔ SVG
  styles/
    tokens.css          ← رنگ، فاصله، تایپ، radius، سایه، motion؛ روشن و تیره
    base.css            ← @font-face، reset، تایپوگرافی پایه، focus-visible، reduced-motion
    ui/
      button.css  card.css  chip.css  list-row.css  sheet.css
      tabbar.css  appbar.css  composer.css  toast.css  skeleton.css
    home/
      home-shell.css  home-dashboard.css  home-chat.css  home-projects.css
  ui/                   ← کامپوننت‌های مشترک صفحهٔ اول و کنسول
    icon.js  sheet.js  toast.js  motion.js  haptics.js  pressable.js  list-row.js
```

`styles/home.css` (480 خط) بعد از فاز 1 حذف می‌شود.

---

## 3. لایهٔ توکن (`styles/tokens.css`)

```css
:root{
  /* فاصله */  --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:20px; --sp-6:24px; --sp-8:32px;
  /* تایپ */   --fs-xs:12px; --fs-sm:13px; --fs-md:15px; --fs-lg:17px; --fs-xl:22px; --fs-2xl:28px;
  /* گوشه */   --r-sm:10px; --r-md:14px; --r-lg:20px; --r-xl:28px; --r-full:999px;
  /* لمس */    --tap:44px; --row:60px;
  /* حرکت */   --dur-1:120ms; --dur-2:200ms; --dur-3:240ms; --ease:cubic-bezier(.2,.8,.2,1);
  /* رنگ روشن */
  --bg:#F6F7FB; --surface:#FFF; --surface-2:#F1F3F9; --line:rgba(15,23,42,.07);
  --text:#0B1020; --text-2:#475069; --text-3:#8A93A9;
  --accent:#5B5BF6; --accent-soft:rgba(91,91,246,.10);
  --grad:linear-gradient(135deg,#4F6BFF,#7C5CFA 55%,#A855F7);
  --ok:#12B76A; --warn:#F79009; --danger:#F04438;
  --sh-1:0 1px 2px rgba(16,24,40,.04),0 1px 3px rgba(16,24,40,.06);
  --sh-2:0 8px 24px -6px rgba(16,24,40,.12);
}
:root[data-theme="dark"]{ --bg:#07090F; --surface:#10141F; --surface-2:#171C2A; /* … */ }

/* alias برای کد قدیمی تا فاز 2 */
:root{ --panel: var(--surface); --muted: var(--text-3); /* … فهرست کامل با grep روی var(-- */ }
```

- مقادیر دقیقاً همان‌هایی است که در `mockups/source/build.js` استفاده شده؛ mockup مرجع بصری است.
- تم با `data-theme` روی `<html>` (همان `theme.js` فعلی) تعیین می‌شود؛ `theme-light.css` به‌تدریج خالی و حذف می‌شود (B1 همین‌جا رفع می‌شود).
- همهٔ اندازه‌های زیر 12px با `--fs-xs` جایگزین می‌شوند (131 قاعده).

---

## 4. کامپوننت‌های مشترک (`web/public/ui/`)

| ماژول | رفتار | جایگزین چه چیزی |
|---|---|---|
| `icon.js` | `Icon({name, size})` → SVG از `vendor/icons.js`، `aria-hidden` | آیکون‌های پراکنده و کاراکترهای متنی |
| `sheet.js` | `Sheet({open, onClose, snap:['half','full']})`: دستگیره، swipe-down با Pointer Events، snap، `history.pushState` تا Back اندروید ببندد، focus trap، `inert` روی پس‌زمینه، انیمیشن با transform | همهٔ شیت‌ها و مودال‌های موبایل (B9 و ناهمگونی شیت‌ها) |
| `toast.js` | `toast(text, {action:'Undo', onAction, tone})`، صف، 4 ثانیه، `aria-live="polite"` | `confirm()` (B12)، کارت قرمز اعلان (B2)، پیام‌های خطای تکراری (B5) |
| `motion.js` | `transition(fn)` با View Transitions API اگر باشد، وگرنه بی‌انیمیشن؛ احترام به `prefers-reduced-motion` | تعویض تب‌ها |
| `pressable.js` + `button.css` | حالت pressed با `scale(.97)` در 120ms، حداقل 44px | همهٔ دکمه‌ها |
| `haptics.js` | `tap()`، `success()`، `error()` با `navigator.vibrate`؛ تنظیم خاموش/روشن | — |
| `list-row.js` | ردیف 60px: آیکون، عنوان، زیرعنوان، متا، chevron؛ swipe-action اختیاری | فهرست گفتگو، More، Settings |

---

## 5. فاز 0: پایه (یک PR)

1. فونت‌ها را در `vendor/fonts/` اضافه کن و `vendor/LICENSES.md` و `manifest.json` را به‌روز کن (B10).
2. `tokens.css` و `base.css` را بساز و در `index.html` و `home.html` قبل از `app.css` لینک کن.
3. alias متغیرهای قدیمی را اضافه کن؛ هیچ ظاهری نباید عوض شود جز فونت و حداقل اندازهٔ متن.
4. `ui/icon.js`، `ui/toast.js`، `ui/sheet.js`، `ui/motion.js` را با تست‌های واحد اضافه کن (`test/ui/`).
5. **تست رگرسیون بصری:** `docs/ui-audit/tools/capture-mobile.js` را به `ci/visual/` منتقل کن؛ snapshot در 360×800، 390×844، 412×915، روشن و تیره؛ آستانهٔ اختلاف 0.1٪.
6. **ممیزی خودکار:** اسکریپتی که هر عنصر قابل لمس زیر 44px، متن زیر 12px و overflow افقی را گزارش کند (منطق آن در `_audit.json` همین شاخه هست) و در CI fail کند.

**معیار پذیرش:** `npm run lint` و `npm run test:ui` سبز؛ snapshotها جز فونت تغییری ندارند؛ گزارش ممیزی تولید می‌شود.

---

## 6. فاز 1: صفحهٔ اول (Home، Chat، Projects)

### 6.1 پوسته (`home.html`، `home/home.js`)
- ترتیب تب‌ها: **Home · Chat · Projects**؛ تب‌بار پایین با کپسول فعال (`styles/ui/tabbar.css`)، `padding-bottom: env(safe-area-inset-bottom)`.
- App bar: لوگو، جست‌وجو، اعلان، آواتار. دکمهٔ «Theme · System» به شیت آواتار می‌رود (تم، Open console، خروج). «Open console» تکراری حذف می‌شود.
- تعویض تب با `motion.transition()`؛ موقعیت اسکرول هر تب در یک `Map` نگه داشته می‌شود.

### 6.2 Home (`home/dashboard.js` جدید + `home/widgets.js`)
| بخش طرح | منبع داده | توضیح |
|---|---|---|
| خوش‌آمد و تاریخ | سمت کلاینت (`Intl.DateTimeFormat`) | صبح/عصر/شب بر اساس ساعت دستگاه |
| نوار وضعیت | `GET /api/health` (status، `gateway.active_runs`)، `GET /api/chats/models` | چیپ سبز/نارنجی/قرمز؛ لمس → شیت جزئیات |
| اقدام‌های سریع | لینک‌ها: `/console?new=task`، تب Chat، شیت پروژهٔ جدید، `/console#terminal` | New task با گرادیان |
| کارت «ادامه» | `GET /api/conversations` (آخرین گفتگوی busy یا آخرین به‌روزشده) و `GET /api/interrupted` | پیشرفت از تعداد قدم‌های plan؛ اگر چیزی نیست، کارت پنهان |
| ویجت‌ها | `GET /api/dashboard` + stream موجود | نسخهٔ فشرده 168×132 در اسکرول افقی با `scroll-snap`؛ حذف فقط در حالت «Edit» با toast و Undo؛ خط مسیر فایل به Settings منتقل می‌شود |

**رفع B11** در `agent/dashboard/WidgetStore.js`: به‌جای «والد وجود نداشت»، شرط «خود پوشهٔ widgets وجود نداشت» (`fs.existsSync(dir)` قبل از `mkdir`) + تست در `test/` که روی root تازه دو ویجت نمونه ببیند.

### 6.3 Chat (`home/chat.js` → تقسیم به `chat-view.js`، `chat-composer.js`، `chat-sheet.js`)
- `<select>` گفتگوها حذف؛ عنوان گفتگو وسط app bar با فلش → `Sheet` گفتگوها: جست‌وجو، گروه Pinned/Today/Yesterday، پیش‌نمایش آخرین پیام، swipe برای حذف با Undo.
- پیام کاربر حباب گرادیانی (`border-radius: 20px 20px 6px 20px`)، پاسخ مدل تمام‌عرض بدون حباب؛ کد با `markdown.js` موجود + دکمهٔ Copy؛ نوار اقدام زیر پاسخ.
- **Composer شناور:** textarea خودبزرگ‌شونده (1 تا 6 خط، بدون resize handle)، ردیف پایین: «+» (پیوست)، چیپ مدل (باز کردن شیت مدل به‌جای `<select>`)، دکمهٔ ارسال گرد 40px. موقعیت با `visualViewport` بالای کیبورد.
- empty state: سه chip پیشنهادی که متن را در composer می‌گذارند.
- ارسال optimistic؛ نشانگر تایپ سه‌نقطه تا رسیدن اولین توکن؛ دکمهٔ «پرش به آخر» وقتی کاربر بالا اسکرول کرده.

### 6.4 Projects (`home/projects.js` جدید)
- عنوان بزرگ، جست‌وجو (فیلتر سمت کلاینت)، چیپ‌های All/Running/Waiting/Recent با شمارنده.
- کارت پروژه: آواتار رنگی (رنگ از hash نام)، badge وضعیت، برنچ، زمان نسبی، نوار پیشرفت.
- **تغییر سمت سرور لازم:** `GET /api/projects` الان فقط رکورد رجیستری می‌دهد. یک فیلد خلاصه اضافه شود: `{ busy, pendingApprovals, branch, updatedAt }` (از `shared.conversations.busy(id)` که در `web/server/routes/projects.js` موجود است، صف approvals و `git rev-parse --abbrev-ref HEAD` با cache). تست contract در `test:contracts`.
- FAB «New project» → شیت با نام، مسیر یا clone (از `app/project-clone.js` موجود استفاده شود).

**معیار پذیرش فاز 1:** snapshotهای سه تب در 390×844 حداکثر با اختلاف جزئی مطابق mockup؛ ممیزی 44px و 12px بدون خطا در این سه صفحه؛ B11 و B12 بسته؛ `lint` و `test:ui` سبز؛ عکس قبل و بعد در `docs/ui-audit/phase-1/`.

---

## 7. راه‌اندازی تدریجی و امن

- پرچم `?ui=next` (ذخیره در `localStorage`) کلاس `ui-next` را روی `<html>` می‌گذارد؛ استایل‌های جدید زیر این کلاس می‌آیند تا PR فاز 1 بدون شکستن کاربران فعلی merge شود. بعد از تأیید شما پیش‌فرض می‌شود و کد قدیمی حذف.
- هر فاز یک PR draft، با عکس قبل و بعد و ویدیوی کوتاه از تعامل (Playwright `recordVideo`).

---

## 8. فازهای بعد با همین الگو

| فاز | فایل‌های اصلی | نکتهٔ پیاده‌سازی |
|---|---|---|
| 2. پوسته و ناوبری کنسول | `index.html`، `app/mobile-tabs.js`، `app/panels-controller.js`، `styles/shell.css` | More sheet به گروه‌ها (کار، پایش، پیکربندی) با `list-row`؛ نام پروژه در هدر؛ همهٔ پنل‌ها روی `ui/sheet.js` |
| 3. Chat کنسول | `app/composer-view.js`، `app/chat.js`، `app/event-view.js` | همان composer و پیام‌های فاز 1؛ کارت tool-call جمع‌شونده؛ approval به‌صورت شیت با دو دکمهٔ بزرگ |
| 4. Terminal و Files | `styles/terminal.css`، `app/files-view.js` | نوار کلید با اسکرول افقی و snap (B8)؛ ردیف فایل 56px؛ اقدام‌ها در شیت |
| 5. پایش | `plan-view.js`، `logs-view.js`، `usage` | کارت‌های خلاصه، فیلتر چیپ، skeleton؛ B6 (TB)، B7 (برش متن) |
| 6. پیکربندی | `settings`، `mcp-view.js`، `schedules-view.js` | هاب تنظیمات گروه‌بندی‌شده؛ B1؛ تب‌های MCP اسکرولی |
| 7. تکمیل | همه | تبلت/دسکتاپ، RTL کامل با Vazirmatn و `dir="rtl"`، WCAG AA، Lighthouse موبایل ≥ 90، INP < 200ms |

---

## 9. تست روی دستگاه واقعی
- Playwright با پروفایل‌های Pixel 7 و Galaxy A-series (360×800).
- Chrome اندروید واقعی از طریق `chrome://inspect` برای کیبورد، safe-area و haptic.
- axe-core در CI برای کنتراست و برچسب‌ها.
