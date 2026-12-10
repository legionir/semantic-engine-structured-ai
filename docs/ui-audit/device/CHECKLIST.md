# Q7-4 · TalkBack on a real phone — checklist (for you, not CI)

CI already proves what a browser can (axe; contrast of every screen in both
themes; 200% text at 360 px — `ci/visual/contrast-routes.js`,
`ci/visual/zoom-check.js`, report in the `a11y-report` artifact). What only a
real screen reader on a real device can tell is below. Suggested device:
Galaxy A26 (or any Android 13+), Chrome stable, TalkBack on.

## Setup

- [ ] Settings → Accessibility → TalkBack: **on**. Speech rate default.
- [ ] Settings → Display → Font size: **largest**, and Display size: default
      (repeat the whole list once more with Font size default).
- [ ] Chrome → Settings → Accessibility → Text scaling: **200%**.
- [ ] Open the app's Home (`/`) signed in, light theme; repeat in dark.

Gestures: swipe right/left = next/previous item, double-tap = activate,
two-finger swipe = scroll, swipe up-then-down = local context menu.

## 1. Send a task → approve → result (acceptance criterion)

- [ ] Home: every quick action and tab is read with a name (no "button,
      unlabelled", no raw icon names).
- [ ] Open the console chat. The task box is read as an edit field with its
      label/hint; the approval-mode chip says its current value.
- [ ] Type a task with the on-screen keyboard; the **Run task** button is
      announced and reachable without scrolling past the keyboard.
- [ ] After Run: the run status is **announced on its own** (aria-live) —
      "running", then each state change — without moving focus.
- [ ] When an approval is needed: the approval is announced; focus can reach
      **Approve** and **Refuse**; the arguments being approved are readable
      line by line.
- [ ] Approve: the result is announced, and swiping lands on the answer text
      in reading order (question → steps → answer), not on hidden elements.
- [ ] A failed run: the error card is announced and its actions (Retry,
      Show more, Dismiss) are named.

## 2. Focus and navigation

- [ ] Opening any dialog/sheet (More, Settings, Files, Schedules…) moves
      focus into it; swiping never reaches the page behind it.
- [ ] Closing it (Back gesture or Close) returns focus to the button that
      opened it.
- [ ] Bottom tabs read "tab, N of 5, selected" (or equivalent) and the
      badge on More is read.
- [ ] Swipe order follows the visual order on every screen you visit.

## 3. Large text (Font size largest + Chrome 200%)

- [ ] No label cut off or overlapped (tabs, chips, dialog buttons, the
      More sheet's New conversation / New project).
- [ ] No sideways scrolling of the page (code, logs and tables may scroll
      inside their own box).
- [ ] The composer and **Run task** stay reachable with the sandbox banner
      shown.

## 4. Record the result

For each failed item: a screenshot or short screen recording (TalkBack
captions on: Settings → TalkBack → Advanced → Display speech output), saved
next to this file as `device/<date>-<item>.png|mp4`, plus one line below.

| Date | Device / Android / Chrome | Theme | Item | Result | Evidence |
|---|---|---|---|---|---|
|  |  |  |  |  |  |
